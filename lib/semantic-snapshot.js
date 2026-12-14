// Merge ordered records from two immutable projections in the query worker.
// Location shifts and generation-local IDs are not behavioral changes.
const clip=v=>typeof v==='string'&&v.length>2200?v.slice(0,2200)+'…':v;
function effect(r,c){
  const detail={type:r.portType,boundary:r.boundary,code:c?.code||r.code};
  const args=(c?.arguments||[]).filter(a=>a.index>0).sort((a,b)=>a.index-b.index).map(a=>a.code);
  let names=[];
  if(r.repository){
    detail.queryKind=r.repository.origin;
    detail.sql=r.repository.sql;
  }else if(r.portType.startsWith('db-')&&args.length){
    names=['Statement'];
    if(c?.name==='update')for(let i=1;i<args.length;i++)names.push('Parameter '+i);
    if(/^"[^"]*"$/.test(args[0])){
      try{detail.sql=JSON.parse(args[0]);}catch{}
      if(detail.sql){
        const tables=require('./passport/extract').sqlRefs(detail.sql).map(t=>t.table);
        if(tables.length&&!r.boundary)detail.boundary={table:tables.join(', ')};
      }
    }
  }else if(r.portType==='kafka-produce'&&['send','sendDefault'].includes(c?.name)){
    const topic=c.name==='send'?['Topic']:[];
    const fields=[[],['Value'],['Key','Value'],['Partition','Key','Value'],['Partition','Timestamp','Key','Value']];
    names=args.length===1&&topic.length?['Record / message']:[...topic,...fields[args.length-topic.length]||[]];
  }else if(r.portType==='http-egress'&&/RestTemplate\./.test(c?.methodFullName)){
    names=c.name==='exchange'?['Request / URL','Method','Entity']:/^(post|put)/.test(c.name)?['URL','Body']:['URL'];
  }
  if(args.length)detail.inputs=Object.fromEntries(args.map((a,i)=>[names[i]||'Argument '+(i+1),clip(a)]));
  return detail;
}
function locate(a,r,origin){
  const s=origin(a,r.file);
  return {repo:s.repo,sha:s.sha,file:s.file,line:r.line,column:r.column,workspace:s.repo===a.repo?a.workspace:undefined,revisionKey:s.revisionKey};
}
function* records(a,db,origin,counts,onlyPorts){
  db.function('source_key',{deterministic:true},file=>{
    const s=origin(a,file);
    return JSON.stringify([s.repo,s.file]);
  });
  const sql=`SELECT r.raw, source_key(r.file) AS src, CASE WHEN r.type='symbol' THEN r.full_name ELSE coalesce(m.full_name,'') END AS handler,
    CASE r.type WHEN 'port' THEN 0 WHEN 'symbol' THEN 1 WHEN 'guard' THEN 2 WHEN 'fact' THEN 3 ELSE 4 END AS rank
    FROM records r LEFT JOIN records m ON m.type='symbol' AND m.id=r.method
    WHERE r.type IN (${onlyPorts?"'port'":"'port','symbol','guard','fact','call'"})
    ORDER BY rank,src,handler,r.name,r.line,json_extract(r.raw,'$.column'),r.id`;
  const call=db.prepare("select raw from records where type='call' and id=?");
  let previous,occurrence=0;
  for(const {raw,src,handler,rank} of db.prepare(sql).iterate()){
    const r=JSON.parse(raw);
    const group=JSON.stringify([rank,src,handler,r.name||'']);
    occurrence=group===previous?occurrence+1:0;previous=group;
    const c=r.type==='port'&&r.call?JSON.parse(call.get(String(r.call))?.raw||'null'):null;
    const location=locate(a,c||r,origin);
    if(r.repository?.file)location.declaration=locate(a,r.repository,origin);
    const detail=r.type==='symbol'?{signature:r.fullName,bodyDigest:r.bodyDigest,returns:r.returnType}:
      r.type==='port'?effect(r,c):
      r.type==='fact'?{code:r.expression,kind:r.kind}:r.type==='guard'?{guard:r.expression,kind:r.kind}:{signature:r.methodFullName,code:r.code,dispatch:r.dispatch};
    counts[r.type]=(counts[r.type]||0)+1;
    yield {key:[rank,src,handler||'',r.name||'',occurrence],method:String(r.caller||r.method||r.id),category:r.type,detail,location,handler};
  }
}
function order(a,b){
  if(!a)return 1;
  if(!b)return -1;
  for(let i=0;i<a.key.length;i++){
    const x=a.key[i],y=b.key[i];
    if(x===y)continue;
    return typeof x==='number'?x-y:Buffer.compare(Buffer.from(x),Buffer.from(y));
  }
  return 0;
}
// Match identical effects before matching destinations, so a new first send
// does not change every subsequent send. Retain source order within each pass.
function pairPorts(left,right){
  const matches=new Map(),used=new Set();
  for(const key of [d=>JSON.stringify(d),d=>JSON.stringify([d.type,d.boundary]),d=>d.type]){
    const buckets=new Map();
    for(const r of right)if(!used.has(r)){
      const k=key(r.detail);
      if(!buckets.has(k))buckets.set(k,[]);
      buckets.get(k).push(r);
    }
    for(const bucket of buckets.values())bucket.reverse();
    for(const l of left)if(!matches.has(l)){
      const r=buckets.get(key(l.detail))?.pop();
      if(r){matches.set(l,r);used.add(r);}
    }
  }
  // Compare relative source position only among matched effects. Insertions
  // shift absolute line numbers without reordering the surviving operations.
  const positions=new Map(right.filter(r=>used.has(r)).map((r,i)=>[r,i+1]));
  let index=0;
  const pairs=left.map(l=>{
    const r=matches.get(l);
    if(r&&positions.get(r)!==++index){
      l.detail.sourceOrder=index;
      r.detail.sourceOrder=positions.get(r);
    }
    return [l,r];
  });
  return [...pairs,...right.filter(r=>!used.has(r)).map(r=>[null,r])];
}
function tracer(a,db,origin,changes,limits){
  const callers=db.prepare(`select c.raw from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 17`);
  const method=db.prepare("select raw from records where type='symbol' and id=?");
  const entry=db.prepare("select raw from records where type='port' and method=? and json_extract(raw,'$.portType') in ('http-ingress','kafka-consume') limit 1");
  const cache=new Map();
  let budget=12000;
  return id=>{
    if(cache.has(id))return cache.get(id);
    const queue=[[id,[]]],seen=new Set();
    let best=[],score=-1;
    while(queue.length&&seen.size<96&&budget>0){
      const [key,path,via,callback]=queue.shift();
      if(seen.has(key))continue;
      seen.add(key);budget--;
      const m=method.get(key);
      if(!m)continue;
      const r=JSON.parse(m.raw),start=entry.get(key);
      const frame={...locate(a,via||r,origin),name:clip(r.fullName),callback,site:changes.get(key),entry:start&&JSON.parse(start.raw).boundary};
      const next=[frame,...path];
      const rank=(next.some(f=>f.site)?100:0)+(start?50:0)+next.length;
      if(rank>score){best=next;score=rank;}
      if(start)continue;
      const parents=callers.all(key);
      if(parents.length>16||next.length>=24&&parents.length)limits.partial=true;
      if(next.length<24)for(const p of parents.slice(0,16)){
        const c=JSON.parse(p.raw);
        queue.push([String(c.caller),next,c,c.callbackTargets?.map(String).includes(key)||undefined]);
      }
    }
    if(queue.length)limits.partial=true;
    cache.set(id,best);
    return best;
  };
}
function snapshot(analyses,databases,origin,args){
  const pair=analyses.length===2,counts=analyses.map(()=>({})),changes={},rows=[];
  const sides=databases.map((db,i)=>records(analyses[i],db,origin,counts[i],!pair));
  if(!pair)for(const {type,n} of databases[0].prepare("select type,count(*) n from records where type!='port' group by type").all())counts[0][type]=n;
  let left=pair?sides[0].next().value:null,right=sides.at(-1).next().value,total=0;
  const offset=args.offset||0,limit=200;
  const sites=analyses.map(()=>new Map()),unchanged=[],limits={};
  const project=r=>r&&({...r.location,...Object.fromEntries(Object.entries(r.detail).map(([k,v])=>[k,clip(v)]))});
  const pending=[];
  function compare(before,after){
    const {category,handler}=after||before;
    if(before&&after&&JSON.stringify(before.detail)===JSON.stringify(after.detail)){
      if(category==='port'&&!/ingress|consume/.test(after.detail.type)){
        if(unchanged.length<4000)unchanged.push([before,after]);else limits.partial=true;
      }
      return;
    }
    const change=!pair?'detected':!before?'added':!after?'removed':'changed';
    changes[change]=(changes[change]||0)+1;
    if(pair&&category!=='port')for(const [i,r] of [before,after].entries()){
      if(!r)continue;
      const old=sites[i].get(r.method);
      if(!old&&sites[i].size>=30000){limits.partial=true;continue;}
      if(!old||old.category==='symbol'||category==='guard'||category==='fact'&&old.category==='call')sites[i].set(r.method,{category,...project(r)});
    }
    if(total++<offset||rows.length>=limit)return;
    const row={category,handler:clip(handler),change,before:project(before),after:project(after)};
    rows.push(row);
    if(category==='port')pending.push([row,before,after]);
  }
  while(left||right){
    const cmp=order(left,right),first=cmp<=0?left:right;
    if(first.category==='port'){
      const same=r=>r&&order({...r,key:[...r.key.slice(0,-1),first.key.at(-1)]},first)===0;
      const l=[],r=[];
      while(same(left)){l.push(left);left=sides[0].next().value;}
      while(same(right)){r.push(right);right=sides.at(-1).next().value;}
      for(const pair of pairPorts(l,r))compare(...pair);
    }else{
      compare(cmp<=0?left:null,cmp>=0?right:null);
      if(cmp<=0)left=sides[0].next().value;
      if(cmp>=0)right=sides.at(-1).next().value;
    }
  }
  const trace=databases.map((db,i)=>tracer(analyses[i],db,origin,sites[i],limits));
  for(const [row,l,r] of pending){
    if(l)row.before.frames=trace[0](l.method);
    if(r)row.after.frames=trace.at(-1)(r.method);
  }
  const impacted=[];
  if(total&&pair)for(const [l,r] of unchanged){
    const before=trace[0](l.method),after=trace[1](r.method);
    if(![...before,...after].some(f=>f.site))continue;
    if(impacted.length>=60){limits.partial=true;break;}
    impacted.push({category:'port',handler:r.handler,change:'potential',before:{...project(l),frames:before},after:{...project(r),frames:after}});
  }
  return {impacted,pathsLimited:!!limits.partial,counts,changes,rows,total,offset,nextOffset:offset+limit<total?offset+limit:null,gaps:[],
    truncated:databases.some(db=>JSON.parse(db.prepare("select value from metadata where key='coverage'").get().value).summary.truncated)};
}
module.exports={snapshot};
