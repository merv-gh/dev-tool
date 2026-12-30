const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-panels-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
process.env.DT_HOME=home;
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{},qa:{}}}));
const {request}=require('../lib/ide');
const tool=(name,args={})=>request({action:'panelTool',name,args,env:'dev'});
const topics=path.join(home,'cache/dev/kafka');
fs.mkdirSync(topics,{recursive:true});
for(let i=0;i<103;i++){
  const topic='orders-'+i;
  fs.writeFileSync(path.join(topics,topic+'.json'),JSON.stringify({topic,messages:i,samples:[],fields:{order:'number'}}));
}
test.after(async()=>{
  await require('../lib/isolate').stop();
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});
test('storage, explicit rebuild and paged offline catalog search share environment and revision',async()=>{
  assert.deepEqual(await request({action:'environments'}),['dev','qa']);
  const refresh=await tool('catalog_sync',{what:'index'});
  assert.match(refresh.html,/catalog_sync/);
  const state=await request({action:'storage',env:'dev'});
  assert.equal(state.stats.index.catalogLines,103);
  const args={action:'catalog',env:'dev',kind:'kafka'};
  const page=await request(args);
  assert.equal(page.items.length,100);
  assert.ok(page.cursor);
  const more=await request({...args,cursor:page.cursor,generation:page.generation});
  assert.equal(more.items.length,3);
  assert.equal((await request({...args,env:'qa'})).items.length,0);
  const item=(await request({...args,q:'orders-100'})).items[0];
  assert.equal(item.name,'orders-100');
  assert.match((await request({action:'compare',env:'dev',other:'qa',item})).html,/orders-100/);
  assert.match((await tool('kafka_topic',{topic:item.name,env:'qa'})).html,/orders-100/);
  await assert.rejects(request({...args,env:'missing'}),/configured/);
  await assert.rejects(tool('workspace_delete'),/Unknown sidebar/);
});
test('catalog identities preserve databases, API verbs and kinds',()=>{
  const {resource}=require('../lib/ide-panels');
  assert.equal(resource('pg billing public.orders [view] ~1: id int').type,'Views');
  assert.equal(resource('pgfn billing public.tax(a int) -> int').key,'billing:public.tax');
  assert.equal(resource('api shop GET /orders [code]').key,'shop GET /orders');
  for(const kind of ['svc','es','consul'])assert.equal(resource(kind+' orders 1').name,'orders');
});
test('TLA+ and semantic commands use real saved renderers',async()=>{
  const diagram=await tool('tla_path',{steps:['billing | calculate','kafka: refund.created']});
  assert.equal(diagram.view,'tla-path');
  assert.match(diagram.html,/refund.created/);
  const analyses=await tool('which_analyses_exist');
  assert.equal(analyses.view,'semantic-analysis');
});
test('attach and compose use the linked context and never overwrite an existing script',async()=>{
  const T=require('../lib/tools');
  const workspace=(await T.call('workspace_create',{name:'payments'})).id;
  const {id:context}=await request({action:'createContext',workspace,title:'Issue'});
  const args={workspace,context};
  const reference={env:'dev',kind:'kafka',name:'orders-100'};
  const {path:file}=await request({...args,action:'attach',reference});
  assert.deepEqual(JSON.parse((await T.call('context_read',{id:context,path:file})).content),reference);
  const create={...args,action:'newPlaybook',name:'orders',step:{tool:'kafka_topic',args:{topic:reference.name,env:'dev'}}};
  const saved=await request(create);
  await assert.rejects(request(create),/changed/);
  const {revision}=await request({...args,...saved,action:'read'});
  const record=await request({...args,...saved,action:'run',revision});
  assert.equal((await request({...args,...record,action:'result'})).ok,true);
});
test('cached Elasticsearch and Consul details do not need a live connection',async()=>{
  fs.mkdirSync(path.join(home,'cache/dev/es'),{recursive:true});
  fs.writeFileSync(path.join(home,'cache/dev/es/receipts.json'),JSON.stringify({index:'receipts',fields:{payment:'keyword'}}));
  fs.writeFileSync(path.join(home,'cache/dev/consul.json'),JSON.stringify({services:{billing:{instances:[{id:'billing-prod-123'}]}}}));
  const inspect=(kind,name)=>request({action:'inspect',item:{kind,name,env:'dev'}});
  assert.match((await inspect('es','receipts')).html,/keyword/);
  assert.match((await inspect('consul','billing')).html,/billing-prod-123/);
});
test('a pending analysis is polled by job id without resubmitting its source request',async()=>{
  const {request:panel}=require('../lib/ide-panels');
  const pending=await panel({action:'panelTool',name:'semantic_index',env:'dev',args:{repo:'work/a'}},
    async()=>({state:'running',job:'abc'}));
  assert.deepEqual(pending,{running:true,poll:{job:'abc',waitMs:10000}});
});
