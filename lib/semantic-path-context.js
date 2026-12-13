// Source context supplements selected paths. None of these facts asserts dominance or execution.
const {digest}=require('./semantic-protocol');
const caches=new WeakMap();
const cache=a=>{if(!caches.has(a))caches.set(a,{hierarchies:new Map()});return caches.get(a);};
const records=(a,type,method,limit=401)=>a.db.prepare('select raw from records where type=?'+(method===undefined?'':' and method=?')+' order by file,line,id limit ?').all(...(method===undefined?[type,limit]:[type,String(method),limit])).map(r=>JSON.parse(r.raw));
function origin(a,r){const s=(a.sources||a.manifest?.sources||[]).filter(s=>s.prefix&&r.file?.startsWith(s.prefix+'/')).sort((x,y)=>y.prefix.length-x.prefix.length)[0];return{...r,analysisId:a.id,repo:s?.repo||r.repo||a.repo,sha:s?.sha||r.sha||a.sha,file:s?r.file.slice(s.prefix.length+1):r.file,locator:{analysisId:a.id,generation:a.id,nodeId:String(r.id)}};}
function hierarchy(a,receiver){const cached=cache(a);if(cached.hierarchies.has(receiver))return cached.hierarchies.get(receiver);const all=cached.types||(cached.types=records(a,'type',undefined,10001)),byName=new Map();for(const t of all){if(!byName.has(t.fullName))byName.set(t.fullName,[]);byName.get(t.fullName).push(t);}const levels=[],queue=[{name:receiver,depth:0}],seen=new Set();let incomplete=all.length>10000;while(queue.length&&levels.length<100){const t=queue.shift();if(seen.has(t.name))continue;seen.add(t.name);const matches=byName.get(t.name)||[];if(matches.length!==1){if(t.name!=='java.lang.Object')incomplete=true;levels.push({...t,missing:!matches.length,ambiguous:matches.length>1});continue;}const row=matches[0];levels.push({...t,type:origin(a,row)});for(const name of row.inherits||[])if(name!=='java.lang.Object'){if(t.depth<16)queue.push({name,depth:t.depth+1});else incomplete=true;}}const result={levels,incomplete:incomplete||queue.length>0};if(cached.hierarchies.size<200)cached.hierarchies.set(receiver,result);return result;}
function inherited(graph,selector){const out=[];for(const a of graph.byAnalysis.values()){
 if(selector.analysisId&&selector.analysisId!==a.id)continue;
 const h=hierarchy(a,selector.receiver),root=h.levels.find(l=>l.depth===0);
 if(!root?.type||root.ambiguous)continue;
 if(selector.repo&&selector.repo!==root.type.repo)continue;
 const {receiver,repo,sha,...methodSelector}=selector;if(sha&&root.type.sha!==sha)continue;
 const methods=graph.selectSymbols(a,methodSelector,201),nearest=new Map();
 if(methods.length>200)graph.gaps.push({kind:'inheritance-selector-budget',detail:'More than 200 matching methods; narrow the method signature to avoid incomplete inherited selection',receiver});
 for(const m of methods){const level=h.levels.find(l=>l.name===m.owner);if(!level)continue;const key=m.methodSignature||m.signature,previous=nearest.get(key);if(!previous||level.depth<previous.depth)nearest.set(key,{depth:level.depth,methods:[m]});else if(level.depth===previous.depth)previous.methods.push(m);}
 for(const v of nearest.values())for(const m of v.methods)out.push({...m,receiverBinding:{receiver,declaredOwner:m.owner,depth:v.depth,ancestry:h.levels.map(l=>({name:l.name,depth:l.depth,...(l.type?{repo:l.type.repo,sha:l.type.sha,file:l.type.file}:{missing:l.missing,ambiguous:l.ambiguous})})),status:'retained-type-inheritance',runtime:'unknown'}});
 if(h.incomplete)graph.gaps.push({kind:'inheritance-gap',detail:'The receiver hierarchy is incomplete; index the exact internal-library closure with composite:true',receiver});
 }
 if(!out.length)graph.gaps.push({kind:'inherited-entry-missing',receiver:selector.receiver,detail:'No exact inherited method bound to this receiver. Retain the exact service/library closure and reindex with composite:true.'});
 return out;
}
function collect(graph,args,from,to){
 const methods=[],facts=[],gaps=[],queue=[],seen=new Set(),excludedMethods=new Set();let truncated=false;
 const push=(a,m,depth,via)=>{if(m)queue.push({a,m,depth,via});};
 for(const n of from){const a=graph.byAnalysis.get(n.analysisId);if(!a)continue;if(n.kind==='method')push(a,n,0,'selected entry');else if(n.kind==='call'){const row=a.db.prepare("select method from records where type='call' and id=?").get(n.locator.nodeId);push(a,graph.local(a,row?.method),0,'source call owner');}else for(const id of n.handlerCandidates||[])push(a,graph.nodes.get(id),0,'entry port');}
 if(args.from?.kind==='line')for(const a of graph.byAnalysis.values()){const matched=graph.selectSymbols(a,args.from,201);if(matched.length===1)push(a,matched[0],0,'line owner');else gaps.push({kind:'context-line-owner',detail:'The line owner is missing or ambiguous; no method context was guessed'});}
 const deadline=Date.now()+Math.min(10000,args.budgetMs||5000),receiver=args.from?.receiver||from.find(n=>n.receiverBinding)?.receiverBinding.receiver;
 while(queue.length&&methods.length<40&&Date.now()<deadline){const {a,m,depth,via}=queue.shift(),key=a.id+':'+m.locator.nodeId;if(seen.has(key))continue;seen.add(key);
 const meta=JSON.parse(a.db.prepare("select value from metadata where key='coverage'").get().value);
 if(!meta.meta?.capabilities?.pathContext){gaps.push({kind:'context-projection-missing',analysisId:a.id,detail:'This retained projection predates path-context facts; reindex to collect lambda bodies, transformations and inheritance'});continue;}
 methods.push({...m,via,depth});
 const append=r=>{if(facts.length>=600){truncated=true;return;}facts.push({...origin(a,r),owner:m.signature,method:m.id,contextVia:via,applicability:'reachable-method source context; applicability to a selected value/CFG path is unproven'});};
 const batches=['guard','fact','call'].map(type=>records(a,type,m.locator.nodeId));truncated ||=batches.some(rows=>rows.length>400);const local=batches.flatMap(rows=>rows.slice(0,400)),callbackRoles=new Map();
 for(const r of local)if(r.kind==='pipeline-stage')for(const signature of r.lambdaTargets||[]){if(!callbackRoles.has(signature))callbackRoles.set(signature,new Set());callbackRoles.get(signature).add(`${r.name} callback`);}
 for(const r of local){append({...r,expression:r.expression||r.code,kind:r.type==='call'?'call-site':r.kind==='return'&&via==='filter callback'?'stream-filter-predicate':r.kind==='return'&&m.returnType==='boolean'?'predicate-return':r.kind==='return'&&/^(map|flatMap)/.test(via)?'stream-mapping':r.type==='guard'?['FOR','WHILE','DO'].includes(r.kind)?'loop':r.kind==='IF'?'conditional':r.kind:r.kind,status:'source-context',...(r.kind==='return'&&(via==='filter callback'||m.returnType==='boolean')?{predicate:(r.expression||'').replace(/^return\s+|;$/g,''),outcome:'unknown',assumption:via==='filter callback'?'Callback predicate source; stream invocation and element acceptance are not proven':'Helper predicate source; callsite outcome, dominance and feasibility remain unproven'}:{}),...(r.type==='guard'&&['FOR','WHILE','DO'].includes(r.kind)?{iterations:'unknown',assumption:'Loop iterations and exit conditions are not unrolled or proven'}:{}),...(r.kind==='pipeline-stage'?{stage:r.name,assumption:r.javaStream?'Stream execution requires a terminal operation; callback invocation, order, exceptions and cardinality are unverified':'Name-based pipeline candidate; Java stream identity and callback execution remain unverified'}:{})});
  if(r.lambdaTargetsTruncated)truncated=true;
  for(const signature of r.lambdaTargets||[]){const targets=graph.selectSymbols(a,{signature},21);if(targets.length===1&&depth<12)push(a,targets[0],depth+1,callbackRoles.get(signature)?.size===1?[...callbackRoles.get(signature)][0]:'lambda/method reference');else gaps.push({kind:'callback-unresolved',detail:'Callback target is missing, ambiguous or outside the depth budget',signature});}
 }
 // Follow exact retained call targets. Abstract calls retain every compatible candidate;
 // an explicitly selected receiver narrows candidates only through retained inheritance.
 graph.loadCalls(m);
 for(const edge of graph.adjacency.get(m.id)||[]){let target=graph.nodes.get(edge.to);if(target?.kind!=='method')continue;
  let targets=[target];if(target.abstract){
   // Use the same typed call-site bindings as the retained value graph.
   // An entry receiver cannot constrain a different injected object.
   const siblings=(graph.adjacency.get(m.id)||[]).filter(e=>e.kind==='virtual-dispatch'&&e.evidence?.nodeId===edge.evidence?.nodeId);
   targets=siblings.map(e=>graph.nodes.get(e.to)).filter(Boolean);
   if(!targets.length&&!a.capabilities?.callbackBindings){
    const chain=receiver?hierarchy(a,receiver):null;
    const h=chain?.levels.some(l=>l.name===target.owner)?chain:null;
    const symbols=cache(a).symbols||(cache(a).symbols=records(a,'symbol',undefined,10001));truncated ||=symbols.length>10000;
    for(const row of symbols){
     if(row.name!==target.name||row.abstract||row.signature!==target.methodSignature)continue;
     if(!hierarchy(a,row.owner).levels.some(l=>l.name===target.owner))continue;
     if(h&&!h.levels.some(l=>l.name===row.owner)){excludedMethods.add(String(row.id));continue;}
     targets.push(graph.symbol(a,row));
    }
   }
   append({id:String(edge.evidence?.nodeId||edge.id),type:'fact',kind:'dispatch',expression:target.signature,repo:edge.evidence?.repo,sha:edge.evidence?.sha,receiver:receiver||null,candidates:targets.map(n=>({signature:n.signature,repo:n.repo,file:n.file,line:n.line})),status:'candidate-dispatch',file:edge.evidence?.file,line:edge.evidence?.line});
   gaps.push({kind:'dispatch-runtime-unknown',detail:'Spring bean selection, proxies and runtime dispatch remain unverified'});
  }
  for(const n of targets)if(depth<12)push(graph.byAnalysis.get(n.analysisId),n,depth+1,target.abstract?'candidate virtual dispatch':edge.kind);else{truncated=true;gaps.push({kind:'context-depth-budget',detail:'Reachable body is outside the context depth budget'});}
 }
 }
 truncated ||=queue.length>0||Date.now()>=deadline;
 if(truncated)gaps.push({kind:'context-budget',detail:'Context is bounded to 40 bodies, 600 facts and depth 12; additional reachable facts remain unexamined'});
 const constraints=graph.receiverConstraints();
 const bindings=receiver?constraints.dispatch.flatMap(d=>{const selected=[];for(const a of graph.byAnalysis.values()){const row=a.db.prepare("select raw from records where type='call' and id=?").get(d.callId);if(!row)continue;const call=origin(a,JSON.parse(row.raw));for(const id of d.targets){const target=graph.local(a,id);if(!target||target.abstract)continue;selected.push({call:{kind:'call',repo:call.repo,name:call.name,file:call.file,line:call.line,column:call.column},target:{kind:'method',signature:target.signature,repo:target.repo},parameters:target.parameters.filter(p=>p.index>0).map(p=>({index:p.index,name:p.name})),receiver,status:'declared-receiver-positional-binding'});}}return selected;}).slice(0,4):[];
 const unique=[...new Map(facts.map(f=>[digest([f.analysisId,f.kind,f.id,f.owner,f.expression]),f])).values()];
 return{protocol:'dt.path-context/v1',status:!methods.length?'unavailable':truncated?'bounded':'collected',methods,facts:unique,gaps,truncated,receiver:receiver||null,complete:!truncated&&!gaps.length,bindings,receiverConstraints:receiver?{...constraints,status:'declared-receiver-filter',meaning:'Selected receiver narrows retained implicit-this call targets; it does not prove Spring bean wiring'}:null,scope:'Bounded reachable source bodies, including callbacks and candidate dispatch. These facts do not prove invocation, dominance, loop counts, stream execution or path feasibility.'};
}
function compare(before,after){const projection=c=>{const result=new Map();for(const m of c?.methods||[])result.set('body:'+JSON.stringify([m.repo,m.file,m.signature]),{kind:'body',repo:m.repo,file:m.file,signature:m.signature,line:m.line,bodyDigest:m.bodyDigest});for(const f of c?.facts||[]){const key=JSON.stringify([f.repo,f.file,f.owner,f.kind]);if(!result.has(key))result.set(key,[]);result.get(key).push(f);}return result;},maps=[projection(before),projection(after)],changes=[];const normalized=v=>Array.isArray(v)?v.map(({expression,kind,name,lambdaTargets,candidates,javaStream,textTruncated})=>({expression,kind,name,lambdaTargets,candidates:candidates?.map(({signature,repo})=>({signature,repo})),javaStream,textTruncated})):v&&{bodyDigest:v.bodyDigest};for(const key of new Set([...maps[0].keys(),...maps[1].keys()])){const a=maps[0].get(key),b=maps[1].get(key);if(JSON.stringify(normalized(a))!==JSON.stringify(normalized(b)))changes.push({change:!a?'added':!b?'removed':'changed',before:a,after:b});}return changes;}
module.exports={inherited,collect,compare,hierarchy};
