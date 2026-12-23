// Project one immutable Joern flow map. Keep path membership, reaching
// definitions and repository mapping evidence distinct.
const {sqlRefs,sqlCalls,stringLiterals}=require('./passport/extract');
const indexBy=(rows,key)=>new Map(rows.map(row=>[row[key],row]));
function group(rows,key) {
  const groups=new Map();
  for(const row of rows){
    if(!groups.has(row[key]))groups.set(row[key],[]);
    groups.get(row[key]).push(row);
  }
  return groups;
}
function location(n,base){
  const {repo,sha,file,line,workspace,revisionKey}=n;
  const result={repo,sha,file,line,revisionKey,workspace:workspace||undefined};
  if(!file||!line||repo?.startsWith('work/'))return result;
  const link=require('../web/source-flow').links(result,{bitbucketUrl:base}).find(([label])=>label==='Open in Bitbucket');
  if(link)result.url=link[1];
  return result;
}
function effects(n,ports,base,diagramEntry){
  const found=new Map(),add=(kind,target,extra={})=>{
    const key=kind+' '+target;
    if(!found.has(key))found.set(key,{kind,target,...extra});
  };
  for(const id of n.ports||[]){
    const p=ports.get(id);
    if(!p||['scheduled','http-ingress'].includes(p.portType))continue;
    // Calling a listener as an ordinary Java method does not receive a record.
    const consumer=p.portType==='kafka-consume';
    if(consumer&&!diagramEntry)continue;
    const b=p.boundary||{},e=p.evidence||{};
    const target=[b.schema,b.function||b.table].filter(Boolean).join('.')||b.topic||
      [b.method,b.host||b.service,b.path||b.route].filter(Boolean).join(' ')||JSON.stringify(b);
    add(p.portType,target,{scope:consumer?'entry':p.callId?'site':'method',origin:e.origin,sql:e.sql,
      declaration:e.owner&&location(e,base),mapping:e.mapping&&location(e.mapping,base)});
  }
  // SQL text is evidence only at a call site. Never attach a nested SQL
  // literal from an enclosing return/assignment to a second operation.
  if(['call','decision'].includes(n.kind)){
    for(const arg of n.arguments||[]){
      const expr=arg.expression||'';
      if(!/^\s*"/.test(expr))continue;
      for(const {value:sql} of stringLiterals(expr)){
        if(!/^\s*(select|with|insert|delete|update|call|merge|truncate|perform|\{\s*call)\b/i.test(sql))continue;
        for(const ref of sqlRefs(sql))add('db-'+ref.access,ref.table,{origin:'SQL literal',sql});
        for(const fn of sqlCalls(sql))add('db-function',fn,{origin:'SQL literal',sql});
      }
    }
  }
  return [...found.values()];
}

// A short-circuit expression often has both CFG successors contracted to
// the same aggregate decision. Exclude only a forced contradictory outcome.
function forced(previous,n){
  if(!previous||previous.node.kind!=='decision')return;
  const left=previous.node.code?.trim(),whole=n.code?.trim();
  if(!left||!whole?.startsWith(left))return;
  const rest=whole.slice(left.length).trimStart();
  if(rest.startsWith('||')&&previous.truth==='true')return 'true';
  if(rest.startsWith('&&')&&previous.truth==='false'&&!rest.includes('||'))return 'false';
}

const {outputWrites}=require('./entry-output');

// Keep the full set of occurrence links for the interactive diagram. The
// ordinary entry_exits result only walks backwards from exits and effects.
function diagramFlow(rows,result,sites){
  const edges=[],parameters=[],writes=[];
  let omitted=0;
  const edge=(from,to,via)=>{
    if(edges.length<4096)edges.push({from,to,via});
    else omitted++;
  };
  for(const [to,r] of rows.entries()){
    for(const [from,label] of r.parents)edge(from,to,label);
    if(r.returned!==undefined&&rows[r.returned].node.kind==='return')edge(r.returned,to,'callee');
    if(r.node.kind!=='entry'&&r.parameters.length){
      if(r.frame.parent)edge(r.frame.at,to,'binding');
      else for(const p of r.parameters)parameters.push({name:p.name,to});
    }
    for(const change of r.node.changes||[])if(change.target)writes.push({name:change.target,at:to});
  }
  const fields=(result.output||[]).map(([id,k,at])=>({...sites[id].fields[k],at}));
  return {edges,parameters,writes,fields,omitted};
}

function report(raw,base,{diagram=false}={}){
  const m=raw.flowMap,methods=indexBy(m.methods,'id'),nodes=indexBy(m.nodes,'id'),ports=indexBy(m.ports||[],'id');
  const outgoing=kind=>group(m.edges.filter(e=>e.kind===kind),'from');
  const control=outgoing('control'),calls=outgoing('call');
  const data=group(m.edges.filter(e=>e.kind==='data'),'to');
  const paths=[],sites={},keys=new Map(),gaps=new Set((raw.gaps||[]).map(g=>g.kind)),unplaced=[];
  const root=methods.get(nodes.get(m.entries[0])?.method);
  const assumptions=[...(m.assumptions||[]).map(x=>x.detail),
    'Fields are syntax hints from returned receivers, literal builder chains and constructor positions. Missing writes may reflect defaults, aliasing or incomplete evidence.',
    'Each branch assumes its displayed predicate. Unknown branches, dispatch targets and normal continuation after opaque calls are possibilities.',
    'Data links use earlier reaching definitions in the same invocation. Expression matches, name matches and positional bindings are syntax hints. Other reaching definitions remain in the map. SQL calls are candidates, not executed statements.'];
  let truncated=!!raw.truncated,visits=0;
  function limit(reason){truncated=true;gaps.add(reason);}
  function ref(n,truth,call){
    const key=JSON.stringify([n.id,truth,call?.to]);
    if(keys.has(key))return keys.get(key);
    const id='s'+(keys.size+1),method=methods.get(n.method);
    keys.set(key,id);
    const fx=effects(n,ports,base,diagram&&n.kind==='entry'&&n.id===m.entries[0]);
    const target=methods.get(nodes.get(call?.to)?.method);
    sites[id]={kind:n.kind,code:n.code,method:method?.name,source:location({...method,...n,workspace:method?.workspace,revisionKey:method?.revisionKey||n.revisionKey},base),
      ...(truth?{assume:truth}:{}),...(fx.length?{effects:fx}:{}),
      ...(target?{calls:target.signature||target.name,bindings:call.bindings,certainty:call.certainty}:{}),
      ...(n.exit||target?.abstract?{opaque:true}:{}),...(n.textTruncated?{excerpt:true}:{}),
      ...(['entry','return','exit'].includes(n.kind)?{type:method?.returnType||'unknown'}:{})};
    return id;
  }
  function finish(prefix,reason){
    // Branches share their queued prefix. Return indices and definition
    // links must stay local to the completed alternative.
    const rows=prefix.map(step=>({...step}));
    const steps=rows.map(r=>r.id),links=[],inputs=new Set(),byFrame=new Map();
    const last=rows.at(-1),needed=new Set();
    // Use occurrence indices internally. A repeated call to the same helper
    // must not pull a definition from its previous invocation.
    for(const [i,r] of rows.entries()){
      if(!byFrame.has(r.frame))byFrame.set(r.frame,{ids:new Map(),writes:new Map(),fields:new Map()});
      const {ids,writes,fields}=byFrame.get(r.frame),n=r.node;
      const incoming=new Map(),expression=n.changes?.[0]?.expression||n.code||'';
      const reads=new Set(n.reads||[]);
      const definitions=new Set((data.get(n.id)||[]).map(e=>ids.get(e.from)));
      // Joern can also connect two consumers of the same variable. Keep
      // those edges on the graph, not in the expression's producer list.
      const words=new Set(expression.split(/[^\w$]+/)),mentions=name=>words.has(name);
      for(const name of reads){
        const j=writes.get(name);
        if(j!==undefined&&mentions(name))incoming.set(j,definitions.has(j)?'Joern':'name');
      }
      // A local DTO may be populated one setter at a time and then
      // returned or passed to save(). Retain the last write per field.
      for(const name of reads){
        if(!mentions(name))continue;
        for(const j of fields.get(name)?.values()||[])incoming.set(j,definitions.has(j)?'Joern':'field hint');
      }
      for(const j of ids.values()){
        const source=rows[j].node;
        if(!['call','decision'].includes(source.kind)||!source.code||!expression.includes(source.code))continue;
        if(definitions.has(j)||source.line===n.line)incoming.set(j,definitions.has(j)?'Joern':'expression');
      }
      r.parents=incoming;
      r.parameters=(methods.get(n.method)?.parameters||[]).filter(p=>p.index!==0&&reads.has(p.name)&&mentions(p.name)&&!writes.has(p.name));
      ids.set(n.id,i);
      for(const change of n.changes||[]){
        writes.set(change.target,i);
        fields.delete(change.target);
      }
      const qualified=n.receiver&&/^set[A-Z]/.test(n.code)?n.receiver+'.'+n.code:n.code;
      const mutation=n.kind==='call'?/^([\w$]+)\.set([A-Z][\w$]*)\s*\(/.exec(qualified):
        /^([\w$]+)\.([\w$]+)$/.exec(n.changes?.[0]?.target||'');
      if(mutation&&mutation[1]!=='this'){
        const [,object,field]=mutation;
        if(!fields.has(object))fields.set(object,new Map());
        r.field=n.kind==='call'&&!/^[A-Z]{2}/.test(field)?field[0].toLowerCase()+field.slice(1):field;
        fields.get(object).set(r.field,i);
        // Setting another field is not itself a read of the prior value.
        for(const [j,label] of incoming)if(label==='field hint'&&rows[j].object===object)incoming.delete(j);
        r.object=object;
      }
      if(r.frame.parent&&['exit','return'].includes(n.kind)){
        rows[r.frame.at].returned=i;
      }
    }
    function follow(i){
      if(needed.has(i))return;
      needed.add(i);const r=rows[i],n=r.node;
      if(r.returned!==undefined&&rows[r.returned].node.kind==='return'){
        links.push([r.returned,i,'callee']);follow(r.returned);
      }
      for(const [j,label] of r.parents){links.push([j,i,label]);follow(j);}
      if(n.kind==='entry')return;
      for(const p of r.parameters){
        if(!r.frame.parent)inputs.add(p.name);
        else if(r.frame.at!==undefined){links.push([r.frame.at,i,'binding']);follow(r.frame.at);}
      }
    }
    follow(rows.length-1);
    const result={steps,exit:last.id,outcome:reason||last.node.kind,inputs:[...inputs],sources:[...needed].sort((a,b)=>a-b).map(i=>steps[i])};
    if(result.outcome==='return'){
      result.output=outputWrites(rows,sites,limit,gaps);
      for(const [,,offset] of result.output)follow(offset);
      result.sources=[...needed].sort((a,b)=>a-b).map(i=>steps[i]);
      result.inputs=[...inputs];
    }
    const returnLinks=links.length;
    rows.forEach((r,i)=>{if(sites[r.id].effects)follow(i);});
    // Keep occurrence identity across repeated helper invocations and loops.
    result.linkOffsets=links.map(([a,b])=>[a,b]);
    result.links=links.map(([a,b,label],i)=>[steps[a],steps[b],label,i<returnLinks?'exit':'effect']);
    if(diagram)result.flow=diagramFlow(rows,result,sites);
    paths.push(result);
  }
  // Breadth first across branches, explicit stack for call/return continuations.
  // One back edge can reach the same condition again to take its exit.
  const queue=m.entries.map(id=>({id,frame:{},rows:[]}));
  while(queue.length&&paths.length<128&&visits++<20000){
    const {id,frame,rows}=queue.shift(),node=nodes.get(id);
    if(!node){limit('missing-state');continue;}
    const seen=rows.filter(r=>r.frame===frame&&r.node.id===id).length;
    if(seen){limit('loop-bounded');if(seen>1)continue;}
    if(rows.length>=512){limit('path-length');continue;}
    const next=control.get(id)||[],targets=calls.get(id)||[];
    const add=(truth,call)=>[...rows,{node,frame,truth,id:ref(node,truth,call)}];
    const push=(id,frame,rows)=>{
      if(queue.length>=1024){limit('frontier-budget');return;}
      queue.push({id,frame,rows});
    };
    if(node.kind==='throw'){finish(add());continue;}
    if(['return','exit'].includes(node.kind)){
      if(!frame.parent)finish(add());
      else if(frame.resume)push(frame.resume,frame.parent,add());
      else {limit('missing-continuation');finish(add(),'incomplete');}
      continue;
    }
    if(!next.length&&!targets.length){limit('missing-control-edge');finish(add(),'incomplete');continue;}
    for(const edge of next.length?next:[{}]){
      const decision=node.kind==='decision',truth=decision?(edge.polarity||'unknown'):undefined;
      const known=decision&&forced(rows.at(-1),node);
      if(known&&truth!==known&&truth!=='unknown')continue;
      if(!targets.length){push(edge.to,frame,add(truth));continue;}
      for(const call of targets){
        let recursive=false;
        for(let f=frame;f;f=f.parent)if(f.entry===call.to||m.entries.includes(call.to))recursive=true;
        if(recursive){limit('recursive-call');finish(add(truth,call),'incomplete');continue;}
        push(call.to,{parent:frame,entry:call.to,at:rows.length,resume:edge.to},add(truth,call));
      }
    }
  }
  if(queue.length)limit('path-budget');
  const attached=new Set(m.nodes.flatMap(n=>n.ports||[]));
  for(const p of ports.values())if(!attached.has(p.id))unplaced.push({kind:p.portType,boundary:p.boundary,source:location(p,base)});
  if(unplaced.length)gaps.add('unplaced-boundary');
  const entry=root&&{name:root.name,signature:root.signature,returns:root.returnType,parameters:root.parameters,source:location(root,base)};
  return {protocol:'dt.entry-exits/v1',entry,paths,sites,unplaced,assumptions,gaps:[...gaps],truncated,complete:false,behaviorVerified:false};
}

function preview(r){
  const clip=(s,n=140)=>s?.length>n?s.slice(0,n)+'…':s;
  const paths=[],sites={},exits={};
  const out={entry:r.entry,view:r.view,mapView:r.mapView,job:r.job,complete:false,behaviorVerified:false,
    truncated:r.truncated,gaps:r.gaps,assumptions:r.assumptions,pathCount:r.paths.length,
    exits,paths,sites,unplaced:r.unplaced.slice(0,6),unplacedCount:r.unplaced.length,
    hint:'Follow step IDs in order. Sources include syntax hints. Expand the view for SQL, bindings and labeled data links. Use all:true for all retained paths.'};
  for(const [index,p] of r.paths.entries()){
    if(p.outcome==='incomplete')continue;
    const site=r.sites[p.exit];
    const exit=exits[p.exit]||={code:clip(site.code),type:site.type,paths:[]};
    exit.paths.push(index+1);
  }
  for(const [index,p] of r.paths.entries()){
    const extra={};
    for(const id of p.steps){
      if(sites[id]||extra[id])continue;
      const s=r.sites[id],src=s.source;
      extra[id]={step:[s.assume,s.kind,clip(s.code)].filter(Boolean).join(' '),
        at:src.url||[src.repo,src.file,src.line].join(':'),opaque:s.opaque,
        effects:s.effects?.map(e=>[e.scope==='method'?'method only':null,e.kind,e.target].filter(Boolean).join(' ')),
        bindings:s.bindings?.map(b=>b.parameter+' ← '+clip(b.expression,60))};
    }
    const values=p.sources.map(id=>r.sites[id].code).join(' → ');
    const candidate={path:index+1,when:p.steps.filter(id=>r.sites[id].assume).map(id=>r.sites[id].assume+' · '+clip(r.sites[id].code,100)),
      effects:p.steps.flatMap(id=>(sites[id]||extra[id]).effects||[]),value:clip(values,500),
      flow:p.steps.join(' → '),exit:p.exit,outcome:p.outcome,inputs:p.inputs,sources:p.sources};
    if(Buffer.byteLength(JSON.stringify({...out,sites:{...sites,...extra},paths:[...paths,candidate]}))>15000)break;
    Object.assign(sites,extra);paths.push(candidate);
  }
  out.omittedPaths=r.paths.length-paths.length;
  if((!paths.length&&r.paths.length)||Buffer.byteLength(JSON.stringify(out))>16000){
    const first=r.paths[0];
    return {view:r.view,mapView:r.mapView,job:r.job,pathCount:r.paths.length,complete:false,behaviorVerified:false,
      truncated:r.truncated,gaps:r.gaps.slice(0,10),example:first&&{outcome:first.outcome,code:clip(r.sites[first.exit].code),type:r.sites[first.exit].type},
      omittedPaths:r.paths.length,hint:'Open view or use result_read on the retained paths. Paths exceed the inline budget.'};
  }
  return out;
}

async function queryEntry(a,options){
  const S=require('./semantic-code'),present=require('./tools-semantic').present;
  if(!a.job&&Boolean(a.analysis)===Boolean(a.revisionSet))throw Error('Choose exactly one analysis or revisionSet from semantic_index.');
  const args=a.job?{job:a.job}:{analysis:a.analysis,revisionSet:a.revisionSet,env:a.env,operation:'flowmap',maxMethods:40,maxHops:30,maxStates:400,budgetMs:30000,
    from:/^(?:port|code):/.test(a.entry)?{id:a.entry}:{kind:'method',name:a.entry,...(a.signature?{signature:a.signature}:{})}};
  const raw=await S.query({...args,waitMs:a.waitMs??30000});
  if(raw.operation&&raw.operation!=='flowmap')throw Error('Use an entry flowmap job.');
  if(['running','queued'].includes(raw.state))return raw;
  if(!raw.flowMap||raw.error)return raw;
  if(raw.flowMap.entries.length===1)return {raw,report:report(raw,require('./config').getPersonal().bitbucket.url,options)};
  const mapView=present(raw,{view:'semantic-flow-map',title:'Entry control and data graph'}).view;
  return {ready:false,selection:{resolved:false},job:raw.job,mapView,gaps:raw.gaps,ambiguity:raw.ambiguity,
    guidance:'Select one retained method by exact name and optional signature. Inspect semantic_search or the flow map gaps.'};
}
async function run(a){
  const value=await queryEntry(a);
  if(['running','queued'].includes(value.state))return {...value,next:{tool:'entry_exits',arguments:{job:value.job}}};
  if(!value.report)return value;
  const {raw,report:result}=value,present=require('./tools-semantic').present;
  const mapView=present(raw,{view:'semantic-flow-map',title:'Entry control and data graph'}).view;
  const saved=present({...result,mapView,job:raw.job},{view:'entry-exits',title:'Exit paths · '+result.entry?.name});
  return a.all?saved:{...preview(saved),visualizationError:saved.visualizationError};
}
module.exports={run,report,preview,queryEntry};
