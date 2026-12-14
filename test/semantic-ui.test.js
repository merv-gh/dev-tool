const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-semantic-ui-'));
process.env.DT_HOME=home;process.env.DT_LOG='quiet';fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const T=require('../lib/tools'),R=require('../lib/results');
const server=require('../server').start({port:0,host:'127.0.0.1'});let base;
test.before(()=>new Promise(resolve=>server.on('listening',()=>{base='http://127.0.0.1:'+server.address().port;resolve();})));
test.after(async()=>{await new Promise(resolve=>server.close(resolve));await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
test('semantic tools expose strict named queries, retained revisions and native saved views while the worker is unavailable',async()=>{
 const schemas=await T.schemas(),profile=await T.schemas({profile:'semantic'});for(const name of ['semantic_capabilities','semantic_index','semantic_search','semantic_query','semantic_trace','semantic_ports','passport_adjustments','passport_adjust'])assert.ok(profile.some(tool=>tool.name===name),name);
 const query=schemas.find(tool=>tool.name==='semantic_query');assert.equal(query.inputSchema.additionalProperties,false);assert.ok(query.inputSchema.properties.mode.enum.includes('dataflow'));assert.ok(query.inputSchema.properties.revisionSet);assert.ok(query.inputSchema.properties.job);
 await assert.rejects(()=>T.call('semantic_query',{operation:'paths',scalaScript:'cpg.all.l'}),error=>error.code==='DT_ARGUMENT_INVALID'&&/unknown property/.test(error.message));
 const capabilities=await T.call('semantic_capabilities',{});assert.equal(capabilities.configured,false);assert.equal(R.load(capabilities.view.split('/').pop()).view,'semantic-analysis');
 const retained=await T.call('semantic_index',{versions:true});assert.deepEqual(retained.analyses,[]);assert.ok(retained.view);
 const missing=await T.call('semantic_search',{query:'OrderController'});assert.equal(missing.ready,false);assert.ok(missing.gaps.length);assert.ok(missing.view);assert.ok((await T.schemas({profile:'direct'})).some(tool=>tool.name==='code_search'));
});
test('Open WebUI receives native inline embed headers for semantic and port results',async()=>{
 for(const [name,args,view]of [['semantic_trace',{},'semantic-path-trace'],['semantic_capabilities',{},'semantic-analysis'],['semantic_ports',{service:'not-yet-indexed'},'passport-ports']]){const response=await fetch(base+'/oapi/'+name,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args)});assert.equal(response.status,200);assert.equal(response.headers.get('content-disposition'),'inline');assert.match(response.headers.get('location'),/\/show\/[a-z0-9]+\?embed=1$/);const body=await response.json();assert.equal(body[0],'embed');const url=new URL(response.headers.get('location'));const page=await fetch(base+url.pathname+url.search),html=await page.text();assert.equal(page.status,200);assert.match(html,new RegExp('dtInline.describe\\(META.view'));assert.match(html,new RegExp('"view":"'+view+'"'));assert.match(page.headers.get('content-security-policy'),/connect-src 'none'/);}
});
test('passport ports use the same native presenter and retain manual evidence and adjustment revision',async()=>{
 const saved=await T.call('passport_adjust',{service:'manual-ui-example',env:'dev',repo:null,revision:null,expected_revision:null,reason:'User supplied gateway declaration',operations:[{action:'add',port:{type:'http-ingress',boundary:{method:'GET',path:'/orders',host:null},handler:{file:null,line:null,signature:null}}}]});
 assert.ok(saved.revision);assert.equal(R.load(saved.view.split('/').pop()).view,'passport-ports');assert.equal(saved.ports[0].evidence.origin,'manual');assert.ok(saved.gaps.length);
 const read=await T.call('passport_adjustments',{service:'manual-ui-example',env:'dev',repo:null,revision:null});assert.equal(read.revision,saved.revision);assert.ok(read.view);
});
function renderView(name,data){const html=fs.readFileSync(path.join(__dirname,'../web/views/'+name+'.html'),'utf8'),elements=new Map(),$=selector=>{if(!elements.has(selector))elements.set(selector,{textContent:'',innerHTML:'',value:'',style:{},hidden:false,querySelectorAll(){return[];}});return elements.get(selector);};const dt={$: $,esc:value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),prettyJson:value=>{try{return JSON.stringify(value,null,2);}catch{return String(value);}},title(value){$('[data-title]').textContent=value;},json(element,value){element.value=value;}};for(const [,script]of html.matchAll(/<script>([\s\S]*?)<\/script>/g))vm.runInNewContext(script,{DATA:data,META:{},dt,URLSearchParams,document:{addEventListener(){},querySelectorAll(){return[];}}});return $;}
test('semantic view preserves full revisions, scoped proof, gaps, source hierarchy and guard status without interpreting markup',()=>{
 const sha='1'.repeat(40),$=renderView('semantic-analysis',{operation:'paths',mode:'reachability',analyses:[{repo:'SHOP/orders',sha,id:'analysis-1'}],results:[{kind:'call-reachability',nodes:[{id:'a',name:'<script>',file:'src/Order.java',line:8,repo:'SHOP/orders'}],conditions:[{expression:'total > 0',status:'path_condition',file:'src/Order.java',line:10}],edges:[],proof:{status:'candidate'}}],gaps:[{kind:'unknown-boundary'}],proof:{status:'candidate',feasibility:'unknown'}});
 assert.ok($('#sm-identities').innerHTML.includes(sha));assert.match($('#sm-tree-items').innerHTML,/src\/Order.java/);assert.match($('#sm-results').innerHTML,/path_condition/);assert.match($('#sm-results').innerHTML,/&lt;script&gt;/);assert.ok(!$('#sm-results').innerHTML.includes('<script>'));assert.match($('#sm-meaning').textContent,/do not establish/);assert.equal($('#sm-gaps').open,true);
});
test('port view separates detected/manual origin and disabled findings, with an editable Admin identity link',()=>{
 const $=renderView('passport-ports',{identity:{service:'orders',env:'dev',repo:'SHOP/orders',revision:'2'.repeat(40)},revision:'edit-revision',ports:[{id:'p1',type:'http-ingress',evidence:{origin:'manual',reason:'gateway config'},handler:{file:null,signature:null},boundary:{path:'/orders'}}],disabled:[{id:'old'}],gaps:[{kind:'source-unknown'}]});assert.match($('#pp-ports').innerHTML,/manual/);assert.match($('#pp-ports').innerHTML,/unknown/);assert.equal($('#pp-disabled').hidden,false);assert.match($('#pp-edit').href,/service=orders/);assert.match($('#pp-edit').href,/revision=2222/);
});
test('composed data-flow views expose separate CPG segments and declared boundary mappings',()=>{
 const $=renderView('semantic-analysis',{operation:'paths',mode:'dataflow',results:[{kind:'composed-dataflow',nodes:[{id:'a',name:'producer'}],segments:[{analysisId:'analysis-a',status:'static-dataflow',paths:[]}],boundaries:[{kind:'kafka-transport',status:'declared',mappings:[{from:'payload.id',to:'order.id'}]}],proof:{status:'partial-lineage'}}]});assert.match($('#sm-results').innerHTML,/not a single end-to-end Joern path/);assert.match($('#sm-results').innerHTML,/Local CPG segments/);assert.match($('#sm-results').innerHTML,/declared/);assert.match($('#sm-results').innerHTML,/payload.id/);
});
test('older saved CPG paths display recorded code and explicitly missing source locations',()=>{
 const $=renderView('semantic-analysis',{operation:'slice',mode:'dataflow',results:[{kind:'data-flow',nodes:[{nodeId:'123',label:'METHOD_PARAMETER_IN',code:'id: string',line:1}],proof:{status:'static-dataflow'}}]});assert.match($('#sm-results').innerHTML,/id: string/);assert.match($('#sm-results').innerHTML,/METHOD_PARAMETER_IN/);assert.match($('#sm-results').innerHTML,/Source file not recorded/);assert.equal($('#sm-tree').hidden,true);
});
test('branch comparison shows both exact snapshots, changed sink expressions and conservative caveats',()=>{
 const data={operation:'compare',mode:'dataflow',comparison:{before:{repo:'P/payments',sha:'a'.repeat(40),sourceDigest:'old-digest',status:'static-dataflow',paths:1},after:{repo:'P/payments',sha:'a'.repeat(40),sourceDigest:'new-digest',status:'static-dataflow',paths:1},unchanged:2},results:[{category:'data-flow',change:'added',after:{nodes:[{file:'src/Pay.java',line:9,code:'gross - rebate',repo:'P/payments'},{file:'src/Pay.java',line:10,code:'payable',repo:'P/payments'}],caveats:['Predicate coupling is conservative.']}}],gaps:[{kind:'unresolved-call'}],proof:{status:'static-comparison'}};
 const $=renderView('semantic-analysis',data);assert.equal($('#sm-comparison').hidden,false);assert.match($('#sm-comparison').innerHTML,/old-digest/);assert.match($('#sm-comparison').innerHTML,/new-digest/);assert.match($('#sm-results').innerHTML,/Before/);assert.match($('#sm-results').innerHTML,/After/);assert.match($('#sm-results').innerHTML,/Predicate coupling/);assert.match($('#sm-results').innerHTML,/gross - rebate/);assert.match($('#sm-summary').textContent,/2 unchanged/);assert.equal($('#sm-gaps').open,false);
 const failed=renderView('semantic-analysis',{...data,results:[],proof:{status:'inconclusive'}});assert.equal(failed('#sm-gaps').open,true);assert.match(failed('#sm-results').innerHTML,/could not establish both sides/);
 const empty=renderView('semantic-analysis',{...data,results:[]});assert.match(empty('#sm-results').innerHTML,/does not establish behavioral equivalence/);
});

test('Open WebUI polling embeds completed Joern job views without a separate visualization call',async()=>{
 const J=require('../lib/jobs');
 const job=J.start('semantic:query:fixture','semantic paths',async()=>({operation:'paths',mode:'dataflow',results:[{kind:'data-flow',nodes:[{file:'App.java',line:9,code:'orders.save(order)'}]}]}));
 await J.wait(job);
 const response=await fetch(base+'/oapi/tool_execute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'job_get',arguments:{job:job.id}})});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-disposition'),'inline');
 const [embed,value]=await response.json();
 assert.equal(embed,'embed');
 const saved=R.load(R.referenceId(value.view));
 assert.equal(saved.view,'semantic-analysis');
 assert.equal(saved.data.results[0].nodes[0].code,'orders.save(order)');
});
