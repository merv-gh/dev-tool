const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ui-trace-'));Object.assign(process.env,{DT_HOME:home,DT_STATE_BACKEND:'legacy',DT_LOG:'quiet',DT_NO_DOCTOR:'1'});for(const k of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR'])delete process.env[k];fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},server:{publicUrl:'http://localhost:4000'}}));
const U=require('../lib/ui-trace'),B=require('../lib/ui-trace-browser'),A=require('../lib/access'),Layout=require('../web/ui-trace-layout');
const recipe=()=>({title:'Look up an order',recipe:{url:'https://app.example/login',steps:[{action:'fill',selector:'[name=password]',value:'{{password}}'},{action:'click',role:'button',name:'Sign in'},{action:'navigate',url:'https://app.example/orders'},{action:'fill',selector:'[name=orderId]',value:'{{orderId}}'},{action:'click',role:'button',name:'Search'}]},services:[],fields:[{service:'orders',repo:'P/orders',sha:'a'.repeat(40),file:'Orders.java',line:12,db:'orders',object:'sales.orders',column:'status',reason:'SQL UPDATE at Orders.java:12'}],transports:[]});
const analysis={id:'analysis-orders',repo:'P/orders',sha:'a'.repeat(40)};
const flow={flowMap:{entries:['entry'],nodes:[{id:'entry',kind:'entry',file:'Orders.java',line:3,code:'lookup(orderId)'},{id:'condition',kind:'decision',file:'Orders.java',line:6,code:'orderId > 0',assumptions:['tenant must match']},{id:'save',kind:'call',file:'Orders.java',line:12,code:'updateStatus(id, status)',changes:[{target:'status',expression:'APPROVED'}]}],edges:[{from:'entry',to:'condition',kind:'control',evidence:{relation:'CFG'}},{from:'condition',to:'save',kind:'control',polarity:'true',evidence:{relation:'CFG'}},{from:'entry',to:'save',kind:'data',evidence:{relation:'REACHING_DEF'}}],ports:[],assumptions:[{detail:'Path feasibility unknown'}]},gaps:[]};
for(const n of flow.flowMap.nodes)Object.assign(n,{repo:analysis.repo,sha:analysis.sha});
const exchange={id:'e'.repeat(24),at:'2026-11-13T08:00:00Z',request:{method:'GET',url:'https://api.example/orders/42'},response:{status:200},route:{path:'/orders/<id>',candidates:[{service:'orders',method:'GET',path:'/orders/{id}',where:'Orders.java:3'}]},gaps:[]};
function dependencies(extra={}) {return {passport:()=>({service:'orders',env:'dev',repo:{project:'P',repo:'orders',sha:analysis.sha},effective:{endpoints:[]}}),analyses:()=>[analysis],loadAnalysis:()=>analysis,query:async(a,from)=>{assert.equal(a.id,analysis.id);assert.deepEqual(from,{kind:'method',file:'Orders.java',line:3});return structuredClone(flow);},describe:name=>name==='orders:sales.orders'?[{db:'orders',object:'sales.orders',kind:'table',columns:[{name:'id',type:'bigint'},{name:'status',type:'text'}]}]:[],...extra};}
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/observations').close();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
test('recipes use optimistic immutable revisions and remain private to principal and task',async()=>{
 const scope={multiUser:true,principalId:'alice',storyId:'T-42',role:'user'};
 await A.run(scope,async()=>{const a=U.save({id:'orders',definition:recipe(),expected_revision:null});assert.equal(a.revision.length,64);assert.throws(()=>U.save({id:'orders',definition:recipe(),expected_revision:null}),/changed/);const d=recipe();d.title='Read order status';const b=U.save({id:'orders',definition:d,expected_revision:a.revision});assert.notEqual(a.revision,b.revision);assert.equal(U.get('orders',a.revision).definition.title,'Look up an order');assert.equal(U.list().recipes.length,1);});
 for(const s of [{...scope,storyId:'T-43'},{...scope,principalId:'bob'}])A.run(s,()=>{assert.equal(U.list().recipes.length,0);assert.throws(()=>U.get('orders'),/unavailable/);});
 assert.throws(()=>U.get('../orders'),/Invalid/);
});
test('locator replay validates credentials, bounds and executable data without retaining runtime values',()=>{
 const def=recipe().recipe,before=JSON.stringify(def),runtime={password:'x"; throw new Error("oops") //',orderId:42},resolved=B.resolve(def,runtime);assert.equal(resolved.steps[0].value,runtime.password);assert.equal(JSON.stringify(def),before);
 const functionText=B.code(resolved);assert.doesNotThrow(()=>new Function('return ('+functionText+')'));assert.throws(()=>B.resolve(def,{}),/Missing runtime/);
 assert.throws(()=>B.validate({url:'file:///tmp/a',steps:[]}),/http/);assert.throws(()=>B.validate({url:'https://user:pass@app.example',steps:[]}),/credentials/);assert.throws(()=>B.validate({url:'https://app.example?token=secret',steps:[]}),/runtime/);assert.throws(()=>B.validate({url:'https://app.example',steps:[{action:'fill',selector:'[name=password]',value:'secret'}]}),/runtime/);
 assert.throws(()=>B.validate({url:'https://app.example',steps:[{action:'evaluate',value:'process.env'}]}),/Unsupported/);assert.throws(()=>B.validate({...def,steps:Array(41).fill(def.steps[1])}),/40/);
});
test('diagram preserves observed, static, declared and catalog edges from UI down to an exact field',async()=>{
 const r=await U.graph({recipe:{id:'orders',revision:'r',definition:recipe()},env:'dev',exchanges:[exchange]},dependencies());
 assert.equal(r.proof.distributedExecution,'unknown');assert.equal(r.proof.fieldValues,'unverified');assert.equal(r.counts.fields,1);assert.equal(r.counts.states,3);assert.ok(r.edges.every(e=>e.id&&r.nodes.some(n=>n.id===e.from)&&r.nodes.some(n=>n.id===e.to)));
 assert.equal(r.edges.find(e=>e.from==='ui').certainty,'observed');assert.equal(r.edges.find(e=>e.kind==='field-binding').certainty,'declared');assert.equal(r.edges.find(e=>e.kind==='data').evidence.relation,'REACHING_DEF');assert.ok(r.gaps.some(g=>g.kind==='static-assumption'));
 const column=r.nodes.find(n=>n.kind==='column'),draft=U.queryDraft(column,'dev');assert.equal(draft.db,'orders');assert.match(draft.sql,/SELECT "status" FROM "sales"\."orders" WHERE FALSE LIMIT 20/);
 const folded=Layout.project(r),open=Layout.project(r,['service:orders']);assert.equal(folded.containers.length,0);assert.equal(open.containers.length,1);assert.equal(open.canvas.extensions.containers.length,1);assert.ok(open.canvas.edges.some(e=>e.EdgeKind==='dashed'&&e.Color==='orange'));assert.ok(open.canvas.edges.some(e=>e.Color==='green'));for(const n of folded.nodes){const expandedNode=open.nodes.find(m=>m.id===n.id);assert.equal(expandedNode.x,n.x);assert.equal(expandedNode.y,n.y);}assert.ok(open.nodes.length>folded.nodes.length);assert.ok(folded.edges.some(e=>e.from==='service:orders'&&e.to===column.id));assert.ok(open.canvas.nodes.some(n=>n.id==='orders:condition'));
});
test('missing and wrong-revision analyses, ambiguous routes, absent columns and unmatched bindings stay gaps',async()=>{
 for(const analyses of [[],[{...analysis,sha:'b'.repeat(40)}]]){const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[exchange]},dependencies({analyses:()=>analyses,query:()=>assert.fail('wrong revision must not query')}));assert.equal(r.counts.states,0);assert.ok(r.gaps.some(g=>g.kind==='analysis-missing'));}
 const e=structuredClone(exchange);e.route.candidates.push({...e.route.candidates[0],service:'other'});const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[e]},dependencies({describe:()=>[]}));assert.ok(r.gaps.some(g=>g.kind==='route-ambiguous'));assert.ok(r.edges.filter(e=>e.kind==='handler-candidate').every(e=>e.certainty==='candidate'));assert.ok(r.gaps.some(g=>g.kind==='database-identity-unresolved'));assert.ok(r.gaps.some(g=>g.kind==='field-binding-unmatched'));
});
test('explicit downstream transport follows one exact ingress and cycles are bounded',async()=>{
 const d=recipe();d.transports=[{service:'orders',repo:'P/orders',sha:'a'.repeat(40),file:'Orders.java',line:12,target_service:'audit',method:'POST',path:'/audit',reason:'Explicit AuditClient request'}];
 const audit={...analysis,id:'audit',repo:'P/audit'},r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({analyses:()=>[analysis,audit],passport:s=>({env:'dev',repo:{project:'P',repo:s,sha:analysis.sha},effective:{endpoints:[{method:'POST',path:'/audit',file:'Audit.java',line:5}]}}),loadAnalysis:id=>id==='audit'?audit:analysis,query:async(a,from)=>{if(a.id==='audit'){assert.equal(from.file,'Audit.java');return {flowMap:{entries:['a'],nodes:[{id:'a',kind:'entry',file:'Audit.java',line:5}],edges:[],ports:[],assumptions:[]},gaps:[]};}return structuredClone(flow);}}));
 assert.equal(r.counts.services,2);assert.ok(r.edges.some(e=>e.from==='orders:save'&&e.to==='service:audit'&&e.certainty==='declared'));assert.ok(r.nodes.some(n=>n.id==='audit:a'));
});
test('function output lineage retains SQL expression provenance down to a table column',async()=>{
 const d=recipe();d.fields[0].object='sales.order_status';const r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({describe:key=>key==='orders:sales.order_status'?[{db:'orders',object:'sales.order_status',kind:'function',arg_list:[{name:'status',type:'text',mode:'table'}]}]:[{db:'orders',object:'sales.orders',kind:'table',columns:[{name:'status',type:'text'}]}],fieldLineage:()=>({fields:[{field:'status',expression:'o.status',line:4,reads:['sales.orders.status']}]})}));
 assert.ok(r.nodes.some(n=>n.kind==='function'));assert.equal(r.counts.fields,2);assert.ok(r.edges.some(e=>e.evidence?.expression==='o.status'&&e.certainty==='static'));assert.equal(U.queryDraft(r.nodes.find(n=>n.kind==='function'),'dev'),null);assert.equal(U.queryDraft(r.nodes.find(n=>n.kind==='column'&&n.objectKind==='function'),'dev'),null);assert.match(U.queryDraft(r.nodes.find(n=>n.kind==='column'&&n.objectKind==='table'),'dev').sql,/WHERE FALSE LIMIT 20/);
});
test('old source field bindings cannot silently attach to a new commit at the same line',async()=>{
 const next={...analysis,sha:'c'.repeat(40)},nextFlow=structuredClone(flow);for(const n of nextFlow.flowMap.nodes)n.sha=next.sha;
 const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[exchange]},dependencies({analyses:()=>[next],loadAnalysis:()=>next,passport:()=>({env:'dev',repo:{project:'P',repo:'orders',sha:next.sha},effective:{endpoints:[]}}),query:async()=>nextFlow}));
 assert.equal(r.counts.states,3);assert.equal(r.counts.fields,0);assert.ok(r.gaps.some(g=>g.kind==='field-binding-unmatched'));
});
test('browser adapter closes on success, suppresses credential-bearing failures and honors cancellation',async()=>{
 const C=require('../lib/api-client'),E=require('../lib/execution'),names=['browserOpen','browserRecipe','browserAction','browserCapture','browserClose'],original=Object.fromEntries(names.map(k=>[k,C[k]]));let closed=0;
 try{
  Object.assign(C,{browserOpen:async()=>({session:'isolated'}),browserRecipe:async({recipe})=>{assert.equal(recipe.steps[0].value,'runtime-secret');return {url:'https://app.example/orders?token=runtime-secret',completed:5};},browserAction:async()=>({imageData:[{mimeType:'image/png',data:'aGVsbG8='}]}),browserCapture:async()=>({exchanges:[exchange],gaps:[]}),browserClose:async()=>{closed++;}});
  const r=await E.run({kind:'test'},()=>B.capture(recipe().recipe,{password:'runtime-secret',orderId:42}));assert.equal(closed,1);assert.ok(r.state.image);assert.ok(!r.state.url.includes('runtime-secret'));
  C.browserRecipe=async()=>{throw Error('password=runtime-secret');};await assert.rejects(B.capture(recipe().recipe,{password:'runtime-secret',orderId:42}),e=>e.code==='DT_UI_REPLAY_FAILED'&&!e.message.includes('runtime-secret'));assert.equal(closed,2);
  const controller=new AbortController();C.browserRecipe=async()=>{controller.abort('cancel recipe');E.check();};await assert.rejects(E.run({kind:'test',signal:controller.signal},()=>B.capture(recipe().recipe,{password:'runtime-secret',orderId:42})),e=>e.code==='DT_CANCELLED');assert.ok(closed>=3);
 }finally{Object.assign(C,original);}
});
test('tool discovery, metadata-only default and native inline response retain compact model output',async()=>{
 const T=require('../lib/tools');const save=await T.call('ui_trace_save',{id:'empty',expected_revision:null,definition:recipe()});assert.ok(save.revision);
 const specs=await T.schemas({profile:'api'});assert.ok(specs.some(t=>t.name==='ui_trace'));const r=await T.call('ui_trace',{id:'empty',waitMs:30000});assert.equal(r.counts.requests,0);assert.ok(r.view);assert.ok(Buffer.byteLength(JSON.stringify(r))<8192);
 const saved=U.retained(r.view.split('/').pop());assert.equal(saved.protocol,'dt.ui-trace/v1');const html=require('../lib/views').render('ui-trace',saved,{id:'fixture',story:'T-42'});assert.match(html,/Open interactive UI-to-database diagram/);assert.match(require('../lib/views').policy(require('../lib/views').get('ui-trace')),/allow-popups-to-escape-sandbox/);
});
test('typed database and HTTP ports retain partial paths and stop cycles without inventing targets',async()=>{
 const f=structuredClone(flow),save=f.flowMap.nodes.find(n=>n.id==='save');save.ports=['read','opaque','loop','unqualified'];f.flowMap.ports=[
  {id:'read',portType:'db-read',certainty:'static',boundary:{db:'orders',table:'sales.orders',columns:['status','absent']},evidence:{file:'Orders.java',line:12}},
  {id:'opaque',portType:'http-egress',boundary:{path:'/unknown'},evidence:{}},
  {id:'loop',portType:'http-egress',boundary:{target_service:'orders',path:'/orders/{id}',method:'GET'},evidence:{file:'Orders.java',line:12}},
  {id:'unqualified',portType:'db-write',boundary:{table:'unknown'},evidence:{}}
 ];let queries=0;
 const r=await U.graph({recipe:{definition:recipe()},env:'dev',state:{image:{mimeType:'image/png',data:'aGVsbG8='}},exchanges:[exchange]},dependencies({query:async()=>{queries++;return f;}}));
 assert.equal(queries,1);assert.equal(r.counts.fields,1);assert.ok(r.edges.some(e=>e.kind==='database-boundary'&&e.certainty==='static'));for(const kind of ['column-unresolved','http-target-unresolved','database-object-unresolved'])assert.ok(r.gaps.some(g=>g.kind===kind),kind);assert.ok(!r.gaps.some(g=>g.kind==='screenshot-unavailable'));
});
test('unavailable source and ambiguous downstream handlers report gaps instead of hiding partial results',async()=>{
 const scenarios=[
  {deps:{passport:()=>{throw Error('missing');}},gap:'passport-unavailable'},
  {deps:{passport:()=>({env:'uat'})},gap:'environment-mismatch'},
  {deps:{query:async()=>{throw Error('worker unavailable');}},gap:'joern-unavailable'},
  {deps:{query:async()=>({flowMap:{entries:[]}})},gap:'entry-unresolved'}
 ];for(const s of scenarios){const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[structuredClone(exchange)]},dependencies(s.deps));assert.ok(r.gaps.some(g=>g.kind===s.gap),s.gap);assert.equal(r.counts.states,0);assert.ok(r.nodes.some(n=>n.kind==='request'));}
 const e=structuredClone(exchange);e.route.candidates[0]={service:'orders',method:'GET',path:'/orders/{id}'};
 const p={env:'dev',repo:{project:'P',repo:'orders',sha:analysis.sha},effective:{endpoints:[{method:'GET',path:'/orders/{id}',file:'A.java',line:1},{method:'GET',path:'/orders/{id}',file:'B.java',line:1}]}};
 const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[e]},dependencies({passport:()=>p,query:()=>assert.fail('ambiguous ingress must not query')}));assert.ok(r.gaps.some(g=>g.kind==='downstream-handler-ambiguous'));assert.ok(r.gaps.some(g=>g.kind==='handler-unresolved'));
});
test('reviewed handler bindings carry reasons; unsupported function lineage stays explicit',async()=>{
 const d=recipe();d.services=[{service:'orders',analysis:analysis.id,entry:{kind:'method',file:'Orders.java',line:3},reason:'Reviewed controller'}];d.fields[0].object='sales.order_status';
 for(const fieldLineage of [()=>({fields:[]}),()=>{throw Error('unavailable');}]){
  const r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({describe:()=>[{db:'orders',object:'sales.order_status',kind:'function',arg_list:[{name:'status',type:'text',mode:'table'}]}],fieldLineage}));assert.ok(r.edges.some(e=>e.kind==='entry-binding'&&e.certainty==='declared'&&e.evidence.reason==='Reviewed controller'));assert.ok(r.gaps.some(g=>g.kind.startsWith('function-lineage-')));assert.equal(r.counts.fields,1);
 }
 const invalid=recipe();invalid.transports=[{...invalid.fields[0],target_service:'audit',method:'POST',path:'/audit',sha:'b'.repeat(40)}];const r=await U.graph({recipe:{definition:invalid},env:'dev',exchanges:[exchange]},dependencies());assert.ok(r.gaps.some(g=>g.kind==='transport-binding-unmatched'));
});
test('retained rebuilds preserve observations, reject foreign recipes and expose exact tool discovery',async()=>{
 const T=require('../lib/tools'),first=await T.call('ui_trace',{id:'empty',waitMs:30000}),previous=first.view.split('/').pop();
 assert.equal((await T.call('ui_trace_list',{id:'empty'})).id,'empty');assert.equal((await T.call('ui_trace_list',{q:'nothing-matches'})).recipes.length,0);
 const rebuilt=await T.call('ui_trace',{id:'empty',previous,waitMs:30000});assert.ok(rebuilt.gaps.some(g=>g.kind==='retained-browser-state'));
 U.save({id:'foreign',definition:recipe(),expected_revision:null});await assert.rejects(U.collect({id:'foreign',previous}),/different recipe/);await assert.rejects(U.run({job:'unavailable'}),/unavailable/);await assert.rejects(U.run({}),/id or job/);assert.throws(()=>U.retained('missing'),/unavailable/);
 const large=U.retained(previous);large.gaps=Array.from({length:100},()=>({kind:'large',detail:'x'.repeat(2000),service:'orders'}));const compact=U.present(large);assert.ok(Buffer.byteLength(JSON.stringify(compact))<8192);assert.equal(compact.previewTruncated,true);assert.equal(U.retained(compact.view.split('/').pop()).gaps.length,100);
});
test('large request fan-outs expose every clipping budget and retain no dangling graph edges',async()=>{
 const d=recipe();d.fields=[];const exchanges=Array.from({length:55},(_,i)=>({...structuredClone(exchange),id:String(i),route:{candidates:[{service:'s'+i,method:'GET',path:'/orders/{id}',where:'Orders.java:3'}]}}));exchanges[0].route.candidates.push(...Array.from({length:8},(_,i)=>({service:'extra'+i,method:'GET',path:'/orders/{id}',where:'Orders.java:3'})));
 const analyses=exchanges.flatMap(e=>e.route.candidates).map(c=>({id:c.service,repo:'P/'+c.service,sha:analysis.sha}));
 const r=await U.graph({recipe:{definition:d},env:'dev',exchanges},dependencies({passport:s=>({env:'dev',repo:{project:'P',repo:s,sha:analysis.sha},effective:{}}),analyses:()=>analyses,loadAnalysis:id=>analyses.find(a=>a.id===id),query:async a=>{const nodes=Array.from({length:35},(_,i)=>({id:'n'+i,code:'state '+i,file:'Orders.java',line:i+1,repo:a.repo,sha:a.sha})),edges=[];for(let i=0;i<35;i++)for(let j=i+1;j<35&&edges.length<130;j++)edges.push({from:'n'+i,to:'n'+j,kind:'control'});return {flowMap:{entries:['n0'],nodes,edges,ports:[],assumptions:[]}};}}));
 assert.equal(r.nodes.length,600);assert.equal(r.edges.length,1500);assert.equal(r.counts.requests,50);for(const kind of ['request-budget','route-budget','service-budget','node-budget','edge-budget'])assert.ok(r.gaps.some(g=>g.kind===kind),kind);assert.equal(r.gaps.filter(g=>g.kind==='node-budget').length,1);const ids=new Set(r.nodes.map(n=>n.id));assert.ok(r.edges.every(e=>ids.has(e.from)&&ids.has(e.to)));assert.equal(new Set(r.edges.map(e=>e.id)).size,r.edges.length);assert.equal(r.proof.complete,false);
});
test('manual correction contracts reject unpinned sources and incomplete transport evidence before saving',()=>{
 const d=recipe();assert.throws(()=>U.validate({...d,fields:[{...d.fields[0],sha:'main'}]}),/full sha/);assert.throws(()=>U.validate({...d,services:[{service:'orders',entry:{line:3}}]}),/exact analysis/);assert.throws(()=>U.validate({...d,transports:[{...d.fields[0],target_service:'audit',method:'POST'}]}),/Transport bindings/);assert.throws(()=>U.validate({...d,fields:'sales.orders.status'}),/must be an array/);assert.throws(()=>U.validate({...d,title:''}),/title/);assert.throws(()=>U.get('empty','main'),/revision/);
});
test('static asset fan-out cannot consume the API request budget or hide a cached handler',async()=>{
 const assets=Array.from({length:60},(_,i)=>({id:'asset'+i,request:{method:'GET',url:'https://app.example/assets/chunk-'+i+'.js'},response:{status:200},route:{candidates:[]}})),font={id:'font',request:{method:'GET',url:'https://app.example/font?id=1'},response:{status:200,headers:{'content-type':'font/woff2'}},route:{candidates:[]}},matched=structuredClone(exchange);matched.id='matched-asset-url';matched.request.url='https://api.example/orders/receipt.svg';
 const r=await U.graph({recipe:{definition:recipe()},env:'dev',exchanges:[...assets,font,exchange,matched]},dependencies());assert.equal(r.counts.requests,2);assert.equal(r.counts.states,3);assert.ok(r.exchanges.some(e=>e.id===matched.id));assert.ok(r.gaps.some(g=>g.kind==='static-assets-omitted'&&g.detail.startsWith('61 ')));assert.ok(!r.gaps.some(g=>g.kind==='request-budget'));
});
test('a multi-service fan-out reaches shared procedures and tables with bounded cycles and exact identities',async()=>{
 const d=recipe();d.fields=[];d.transports=[{service:'orders',repo:analysis.repo,sha:analysis.sha,file:'Orders.java',line:12,target_service:'audit',method:'POST',path:'/audit',reason:'Reviewed HTTP transport'}];
 const audit={...analysis,id:'audit',repo:'P/audit'},models=[analysis,audit],db=[{db:'orders',object:'sales.record',kind:'procedure',signature:'p_id bigint',arg_list:[],uses:[{db:'orders',source:'db',target:'sales.persist',role:'calls'}]},{db:'orders',object:'sales.persist',kind:'procedure',signature:'p_id bigint',arg_list:[],uses:[{db:'orders',source:'db',target:'sales.audit',role:'write'},{db:'orders',source:'db',target:'sales.record',role:'calls'}]},{db:'orders',object:'sales.audit',kind:'table',columns:[{name:'status',type:'text'}]}];
 d.database_links=[{db:'orders',object:'sales.persist',signature:'p_id bigint',target_db:'orders',target_object:'sales.audit',columns:['status'],reason:'Reviewed INSERT column'}];
 const r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({analyses:()=>models,loadAnalysis:id=>models.find(a=>a.id===id),passport:s=>({env:'dev',repo:{project:'P',repo:s,sha:analysis.sha},effective:{endpoints:[{method:'POST',path:'/audit',file:'Orders.java',line:3}],dbCalls:[{file:'Orders.java',line:12,db:'orders',name:'sales.record'}]}}),query:async a=>{const f=structuredClone(flow);for(const n of f.flowMap.nodes)n.repo=a.repo;return f;},describe:key=>db.filter(o=>key===o.db+':'+o.object)}));
 assert.equal(r.counts.services,2);assert.equal(r.nodes.filter(n=>n.kind==='procedure').length,2);assert.equal(r.nodes.filter(n=>n.kind==='table').length,1);assert.equal(r.counts.fields,1);assert.equal(r.groups.length,2);assert.ok(r.gaps.some(g=>g.kind==='database-cycle'));assert.ok(r.edges.some(e=>e.evidence?.reason==='Reviewed INSERT column'&&e.certainty==='declared'));assert.ok(r.edges.some(e=>e.evidence?.kind==='catalog-sql-dependency'&&e.certainty==='static'));assert.ok(r.nodes.some(n=>n.id==='audit:save'));
 const l=Layout.project(r,['service:orders','service:audit']);assert.equal(l.containers.length,2);assert.ok(l.nodes.some(n=>n.kind==='procedure'));assert.equal(new Set(r.nodes.map(n=>n.id)).size,r.nodes.length);
});
test('models patch only reviewed definitions, preserve revisions and correct an unknown gateway route',async()=>{
 const T=require('../lib/tools'),d=recipe(),first=await T.call('ui_trace_save',{id:'manual-route',expected_revision:null,definition:d});const services=[{service:'orders',analysis:analysis.id,entry:{kind:'method',file:'Orders.java',line:3},method:'GET',path:'/orders/{id}',reason:'Gateway route reviewed manually'}],databases=[{...d.fields[0],column:undefined,object:'sales.close_order',signature:'p_id bigint'}];
 const edited=await T.call('ui_trace_edit',{id:'manual-route',expected_revision:first.revision,patch:{services,databases}});assert.deepEqual(edited.definition.recipe,first.definition.recipe);assert.equal(U.get('manual-route',first.revision).definition.services.length,0);assert.equal(edited.definition.databases[0].object,'sales.close_order');await assert.rejects(T.call('ui_trace_edit',{id:'manual-route',expected_revision:first.revision,patch:{title:'stale'}}),/changed/);assert.throws(()=>U.edit({id:'manual-route',expected_revision:edited.revision,patch:{nodes:[]}}),/reviewed binding/);
 const e=structuredClone(exchange);e.route.candidates=[];const r=await U.graph({recipe:edited,env:'dev',exchanges:[e]},dependencies({describe:key=>key==='orders:sales.close_order'?[{db:'orders',object:'sales.close_order',kind:'procedure',signature:'p_id bigint',uses:[]}]:dependencies().describe(key)}));assert.equal(r.counts.services,1);assert.ok(r.edges.some(e=>e.evidence?.kind==='manual-route-binding'&&e.certainty==='declared'));assert.ok(r.nodes.some(n=>n.kind==='procedure'));assert.ok(!r.gaps.some(g=>g.kind==='route-unresolved'));assert.ok(r.exchanges[0].route.candidates.length===0,'observed attribution was not rewritten');
 const removed=U.edit({id:'manual-route',expected_revision:edited.revision,patch:{databases:[]}});assert.equal(removed.definition.databases.length,0);
});
test('overloaded routines require signatures and never inherit another overload’s dependency union',async()=>{
 const d=recipe();d.fields=[];d.databases=[{...recipe().fields[0],object:'sales.persist',signature:'bigint',columns:[]}];d.database_links=[{db:'orders',object:'sales.persist',signature:'bigint',target_db:'orders',target_object:'sales.audit',columns:['status'],reason:'Reviewed bigint overload'}];const describe=key=>key==='orders:sales.persist'?['bigint','text'].map(signature=>({db:'orders',object:'sales.persist',kind:'procedure',signature,uses:[{source:'db',db:'orders',target:'sales.wrong_union',role:'write'}]})):key==='orders:sales.audit'?[{db:'orders',object:'sales.audit',kind:'table',columns:[{name:'status',type:'text'}]}]:[];
 const r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({describe}));assert.equal(r.nodes.filter(n=>n.kind==='procedure').length,1);assert.ok(r.gaps.some(g=>g.kind==='routine-dependencies-ambiguous'));assert.ok(!r.nodes.some(n=>n.object==='sales.wrong_union'));assert.equal(r.counts.fields,1);
 delete d.databases[0].signature;const ambiguous=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({describe}));assert.equal(ambiguous.nodes.filter(n=>n.kind==='procedure').length,0);assert.ok(ambiguous.gaps.some(g=>g.kind==='database-identity-unresolved'));assert.ok(ambiguous.gaps.some(g=>g.kind==='database-link-unmatched'));
});
test('deep procedure chains stop at the published budget and unresolved declarations remain visible',async()=>{
 const d=recipe();d.fields=[];d.databases=[{...recipe().fields[0],object:'sales.p0',signature:'',columns:[]}];d.database_links=[{db:'orders',object:'sales.not_reached',target_db:'other',target_object:'sales.audit',reason:'Unreached reviewed link'}];let reads=0;
 const r=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies({describe:key=>{reads++;const i=Number(key.split('sales.p')[1]);return [{db:'orders',object:'sales.p'+i,kind:'procedure',signature:'',uses:[{db:'orders',source:'db',target:'sales.p'+(i+1),role:'calls'}]}];}}));assert.equal(r.counts.routines,9);assert.equal(reads,9);assert.ok(r.gaps.some(g=>g.kind==='database-budget'));assert.ok(r.gaps.some(g=>g.kind==='database-link-unmatched'));
 d.databases[0].sha='b'.repeat(40);const stale=await U.graph({recipe:{definition:d},env:'dev',exchanges:[exchange]},dependencies());assert.equal(stale.counts.routines,0);assert.ok(stale.gaps.some(g=>g.kind==='database-binding-unmatched'));
});
test('manual database corrections validate identity and reason and remain private to the authenticated story',()=>{
 const d=recipe(),binding={...d.fields[0],columns:['status']};assert.throws(()=>U.validate({...d,databases:[{...binding,reason:''}]}),/Database bindings/);assert.throws(()=>U.validate({...d,database_links:[{db:'orders',object:'sales.a',target_db:'orders',target_object:'sales.b'}]}),/reason/);assert.throws(()=>U.validate({...d,databases:[{...binding,columns:['status',null]}]}),/field names/);assert.throws(()=>U.validate({...d,fields:[{...d.fields[0],signature:42}]}),/signatures/);assert.throws(()=>U.edit({id:'manual-route',patch:{title:'Missing revision'}}),/expected_revision/);A.run({multiUser:true,principalId:'other-user',storyId:'private',role:'user'},()=>assert.throws(()=>U.edit({id:'manual-route',expected_revision:'a'.repeat(64),patch:{title:'Foreign'}}),/unavailable/));
});
test('executed SQL requires a unique Joern site and a real browser exchange',async()=>{
 const definition={...recipe(),fields:[]};
 const browser={...exchange,source:{kind:'playwright-mcp'}};
 const query=async()=>{
   const result=structuredClone(flow);
   result.flowMap.nodes.push({...result.flowMap.nodes[2],id:'read',line:15,code:'row.getString("status")'});
   return result;
 };
 const inspect=(e,observeSql)=>U.graph({recipe:{definition},env:'dev',exchanges:[e],responsePointer:'/status'},dependencies({observeSql,query}));
 const observation={file:'Orders.java',line:12,call:'updateStatus(id, status)',readCall:'row.getString("status")',requestId:'test',db:'orders',table:'sales.orders',column:'status',statement:'SELECT status FROM sales.orders'};
 const model=await inspect(browser,()=>observation);
 assert.equal(model.nodes.find(n=>n.kind==='sql').observation.site,'orders:save');
 assert.equal(model.proof.runtime,'browser-requests-and-correlated-sql');
 assert.equal(model.proof.fieldValues,'unverified');
 assert.equal(model.edges.find(e=>e.kind==='sql-correlation').certainty,'observed');
 assert.equal(model.counts.fields,1);
 for(const source of [{kind:'playwright-mcp',mock:true},{kind:'import'}]){
   const missing=await inspect({...exchange,source},()=>assert.fail('synthetic exchange must not consult runtime evidence'));
   assert.equal(missing.proof.runtime,'browser-requests-only');
   assert.equal(missing.counts.fields,0);
 }
 const wrong=await inspect(browser,()=>({...observation,line:3}));
 assert.ok(wrong.gaps.some(g=>g.kind==='sql-site-unresolved'));
 assert.equal(wrong.counts.fields,0);
});
