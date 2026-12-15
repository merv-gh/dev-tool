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
    if(detail.sql&&r.repository.params?.length===args.length)detail.paramNames=r.repository.params;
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
// Retained local writes are candidates. Never select one of several setters
// as the runtime winner without branch execution evidence.
function entityReader(a,db,origin){
  const read=db.prepare("select raw from records where type in ('call','fact') and method=? and line<=? order by line, json_extract(raw,'$.column') limit 1001");
  return (port,call,detail,location)=>{
    if(!call||!/^save(?:AndFlush)?$/.test(port.repository?.method)||detail.sql)return;
    const receiver=detail.inputs?.['Argument 1'];
    if(!/^(?:this\.)?[\w$]+$/.test(receiver||''))return;
    const records=read.all(String(port.method),call.line);
    if(records.length>1000){location.incompleteWrites=true;return;}
    const writes=[],values=new Map(),mapping=port.repository.mapping;
    let uncertain=false;
    for(const {raw} of records){
      const r=JSON.parse(raw);
      if(r.line===call.line&&!(r.column&&call.column&&r.column<call.column))continue;
      let field,value;
      if(r.type==='fact'&&r.kind==='transformation'){
        const m=/^(?:[\w$.<>]+\s+)*([\w$.]+)\s*=(?!=)\s*(.+?);?$/s.exec(r.expression);
        if(!m)continue;
        if(m[1]===receiver){writes.length=0;uncertain=false;continue;}
        if(!m[1].startsWith(receiver+'.')){
          values.set(m[1],values.has(m[1])?null:{...locate(a,r,origin),expression:clip(m[2])});
          continue;
        }
        field=m[1].slice(receiver.length+1);value=m[2];
        if(!/^[\w$]+$/.test(field))continue;
      }else if(r.type==='call'&&/^set[A-Z]/.test(r.name)){
        const owner=r.arguments?.find(x=>x.index===0)?.code||r.code?.split('(')[0].split('.').slice(0,-1).join('.');
        const args=r.arguments?.filter(x=>x.index>0);
        if(owner!==receiver||args?.length!==1)continue;
        field=r.name.slice(3).replace(/^[A-Z](?![A-Z])/,v=>v.toLowerCase());
        value=args[0].code;
      }else continue;
      const meta=mapping?.fields?.find(x=>x.name===field);
      if(meta?.transient)continue;
      if(writes.length>=80){uncertain=true;break;}
      writes.push({...locate(a,r,origin),receiver,field,columnName:meta?.column,value:clip(value),
        source:values.get(value)||undefined,code:r.code||r.expression,
        declaration:meta&&locate(a,{file:mapping.file,line:meta.line},origin)});
    }
    if(uncertain)location.incompleteWrites=true;
    if(writes.length){
      location.writes=writes;
      detail.entityValues=writes.map(({field,columnName,value,source})=>[field,columnName,value,source?.expression]);
    }
  };
}
function* records(a,db,origin,counts,onlyPorts,bindings){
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
  const writes=entityReader(a,db,origin);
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
    if(r.type==='port'&&r.repository){
      if(r.repository.source)location.sqlSource=locate(a,r.repository.source,origin);
      writes(r,c,detail,location);
    }
    if(r.type==='port'&&detail.inputs?.Statement&&!detail.sql){
      const site={...location,inputs:{Statement:detail.inputs.Statement}};
      bindings({method:String(r.method)},site);
      const source=site.sources?.[detail.inputs.Statement];
      if(source&&/^"[^"]*"$/.test(source.expression)){
        try{
          const literal=JSON.parse(source.expression);
          if(typeof literal==='string'){detail.sql=literal;location.declaration=source;}
        }catch{}
      }
    }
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
function tracer(a,db,origin,changes,limits,single=false){
  const excerpts=single&&db.prepare("select raw from records where method=? and type in ('guard','fact') order by line, id limit 6");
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
      // The outgoing call and the enclosing declaration have different lines.
      // Keep both so the tree can order siblings by call site and link either.
      const frame={...locate(a,via||r,origin),name:clip(r.fullName),callback,site:changes.get(key),
        declarationLine:r.line,call:via?.code?.slice(0,480),
        params:r.parameters?.filter(p=>p.index>0).slice(0,12).map(p=>p.name).join(', ').slice(0,200),
        entry:start&&JSON.parse(start.raw).boundary};
      if(single)frame.excerpts=excerpts.all(key).map(({raw})=>{
        const item=JSON.parse(raw);
        return {line:item.line,kind:item.kind,category:item.type,code:item.expression?.slice(0,320)};
      });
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
// Bind only unique earlier local assignments. These are source candidates,
// never a claim about which assignment executed on a given path.
function assignments(a,db,origin,limits){
  const symbol=db.prepare("select raw from records where type='symbol' and id=?");
  const caller=db.prepare("select c.raw from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 2");
  const read=db.prepare("select raw from records where type='fact' and method=? and line<=? limit 401");
  return (record,site)=>{
    if(!site?.inputs)return;
    const variables=new Set(Object.values(site.inputs).filter(v=>/^[a-zA-Z_$][\w$]*$/.test(v)));
    if(!variables.size)return;
    const found=new Map(),rows=read.all(record.method,site.line);
    if(rows.length>400){limits.partial=true;return;}
    for(const {raw} of rows){
      const f=JSON.parse(raw);
      if(f.kind!=='transformation'||f.textTruncated)continue;
      const m=/^(?:[\w$.<>]+\s+)*([a-zA-Z_$][\w$]*)\s*=(?!=)\s*(.+?);?$/s.exec(f.expression);
      if(!m||!variables.has(m[1]))continue;
      found.set(m[1],found.has(m[1])?null:{...locate(a,f,origin),expression:clip(m[2])});
    }
    if(!site.inputs.Statement||Object.keys(site.inputs).length>1){
      const params=JSON.parse(symbol.get(record.method)?.raw||'null')?.parameters||[];
      const incoming=params.filter(p=>p.index>0&&variables.has(p.name)&&!found.has(p.name));
      if(incoming.length){
        const parents=caller.all(record.method);
        if(parents.length===1){
          const c=JSON.parse(parents[0].raw);
          if(!c.targetsTruncated&&c.targets?.length===1&&!c.callbackTargets?.length)for(const p of incoming){
            const arg=c.arguments?.find(x=>x.index===p.index);
            if(arg?.code)found.set(p.name,{...locate(a,c,origin),expression:clip(arg.code),caller:true});
          }
        }
      }
    }
    const unique=[...found].filter(([,v])=>v);
    if(unique.length)site.sources=Object.fromEntries(unique);
  };
}
function snapshot(analyses,databases,origin,args){
  const pair=analyses.length===2,counts=analyses.map(()=>({})),changes={},rows=[];
  const limits={},bindings=databases.map((db,i)=>assignments(analyses[i],db,origin,limits));
  const sides=databases.map((db,i)=>records(analyses[i],db,origin,counts[i],!pair,bindings[i]));
  if(!pair)for(const {type,n} of databases[0].prepare("select type,count(*) n from records where type!='port' group by type").all())counts[0][type]=n;
  let left=pair?sides[0].next().value:null,right=sides.at(-1).next().value,total=0;
  const offset=args.offset||0,limit=200;
  const sites=analyses.map(()=>new Map()),unchanged=[];
  const project=r=>r&&({...r.location,...Object.fromEntries(Object.entries(r.detail).filter(([k])=>k!=='entityValues').map(([k,v])=>[k,k==='sql'?v:clip(v)]))});
  const pending=[],sqlContext=[],selected=[],inventories=analyses.map(()=>[]);
  function compare(before,after){
    const {category,handler}=after||before;
    if(before&&after&&JSON.stringify(before.detail)===JSON.stringify(after.detail)){
      if(category==='port'&&after.detail.sql){
        const {statement,destination}=require('./semantic-effects');
        const parsed=statement(after.detail);
        if(parsed&&sqlContext.length<500){
          sqlContext.push({target:destination(after.detail,parsed).target,columns:[...parsed.mentions].slice(0,128),
            handler:clip(handler),sql:clip(after.detail.sql),before:before.location,after:after.location});
        }else if(parsed)limits.partial=true;
      }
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
    if(category==='port'){pending.push([row,before,after]);if(!pair)selected.push(after);}
  }
  while(left||right){
    const cmp=order(left,right),first=cmp<=0?left:right;
    if(first.category==='port'){
      const same=r=>r&&order({...r,key:[...r.key.slice(0,-1),first.key.at(-1)]},first)===0;
      const l=[],r=[];
      while(same(left)){if(inventories[0].length<limit)inventories[0].push(left);l.push(left);left=sides[0].next().value;}
      while(same(right)){if(pair&&inventories[1].length<limit)inventories[1].push(right);r.push(right);right=sides.at(-1).next().value;}
      for(const pair of pairPorts(l,r))compare(...pair);
    }else{
      compare(cmp<=0?left:null,cmp>=0?right:null);
      if(cmp<=0)left=sides[0].next().value;
      if(cmp>=0)right=sides.at(-1).next().value;
    }
  }
  const trace=databases.map((db,i)=>tracer(analyses[i],db,origin,sites[i],limits,!pair));
  for(const [row,l,r] of pending){
    if(l)bindings[0](l,row.before);
    if(r)bindings.at(-1)(r,row.after);
    if(l)row.before.frames=trace[0](l.method);
    if(r)row.after.frames=trace.at(-1)(r.method);
  }
  const impacted=[];
  if(total&&pair)for(const [l,r] of unchanged){
    const before=trace[0](l.method),after=trace[1](r.method);
    if(![...before,...after].some(f=>f.site))continue;
    if(impacted.length>=60){limits.partial=true;break;}
    const row={category:'port',handler:r.handler,change:'potential',before:{...project(l),frames:before},after:{...project(r),frames:after}};
    bindings[0](l,row.before);bindings[1](r,row.after);
    impacted.push(row);
  }
  // A standalone reading must not inherit the diff's changed-caller preference.
  // Read each side independently, including identical sites, from the open DBs.
  const versions=pair?inventories.map((ports,i)=>{
    const state={},walk=tracer(analyses[i],databases[i],origin,new Map(),state,true);
    const rows=[];
    let bytes=0;
    for(const port of ports){
      const after=project(port);
      bindings[i](port,after);
      after.frames=walk(port.method);
      const row={category:'port',handler:clip(port.handler),change:'detected',before:null,after};
      bytes+=Buffer.byteLength(JSON.stringify(row));
      if(bytes>3000000&&rows.length)break;
      rows.push(row);
    }
    const total=counts[i].port||0;
    return {rows,total,nextOffset:rows.length<total?rows.length:null,pathsLimited:!!state.partial};
  }):undefined;
  const listings=analyses.map((a,i)=>require('./semantic-listing').listing(a,databases[i],
    pair?inventories[i].slice(0,versions[i].rows.length):selected,r=>locate(a,r,origin),args.listingSource===true,args.testSuggestions===true));
  return {listings,versions,impacted,sqlContext,pathsLimited:!!limits.partial,counts,changes,rows,total,offset,nextOffset:offset+limit<total?offset+limit:null,gaps:[],
    truncated:databases.some(db=>JSON.parse(db.prepare("select value from metadata where key='coverage'").get().value).summary.truncated)};
}
module.exports={snapshot};
