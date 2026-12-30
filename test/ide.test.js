const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path=require('node:path'), os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ide-'));
for (const k of Object.keys(process.env)) if(k.startsWith('DT_')) delete process.env[k];
process.env.DT_HOME=home;
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const T=require('../lib/tools'), W=require('../lib/workspace'), {request}=require('../lib/ide');
let workspace,other,context,session;
const clientPath=path.join(home,'ide-client.cjs');
require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../extensions/vscode/client.ts')],
  outfile:clientPath,platform:'node',bundle:true});
const {client}=require(clientPath);
test.before(async()=>{
  workspace=(await T.call('workspace_create',{name:'payments'})).id;
  other=(await T.call('workspace_create',{name:'payments'})).id;
  context=(await request({action:'createContext',workspace,title:'Refund'})).id;
  session={workspace,context};
});
test.after(async()=>{
  await require('../lib/isolate').stop();
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});
test('checkout identity and context links agree with dev-tool',async()=>{
  const all=await request({action:'workspaces'});
  assert.equal(all.length,2);
  assert.equal(all.find(w=>w.id===workspace).folder,fs.realpathSync(W.checkId(workspace).path));
  assert.deepEqual(all.find(w=>w.id===other).contexts,[]);
  await assert.rejects(request({workspace:other,context,action:'list'}),/linked/);
  const file='notes/progress.md';
  const {revision}=await request({...session,action:'read',file});
  const save={...session,action:'save',file,revision,content:'Read by MCP'};
  await request(save);
  assert.equal((await T.call('context_read',{id:context,path:'progress.md'})).content,save.content);
  await assert.rejects(request(save),/changed/);
  await assert.rejects(request({...session,action:'read',file:'notes/../config.json'}));
  await assert.rejects(request({...session,action:'read',file:'notes/calls/record.json'}));
});
test('exact scripts, shared discovery, revision conflicts and nested files',async()=>{
  for (const id of [context+'/check','unrelated/example'])
    await T.call('script_save',{id,description:'Check',steps:[{set:{sample:42}}]});
  const file='playbooks/'+context+'/check.json';
  assert.deepEqual((await request({...session,action:'list'})).playbooks,[file]);
  assert.ok((await request({...session,action:'list',all:true})).playbooks.includes('playbooks/unrelated/example.json'));
  const r=await request({...session,action:'read',file});
  const save={...session,action:'save',file,revision:r.revision,content:r.content.replace('42','43')};
  await request(save);
  assert.equal((await T.call('script_get',{id:context+'/check'})).steps[0].set.sample,43);
  await assert.rejects(request(save),/changed/);
  await assert.rejects(request({...session,action:'read',file:'playbooks/check.json'}),/Exact/);
});
test('the container client uses its private socket and /ide is never a TCP route',async t=>{
  const socket=path.join(home,'ide.sock');
  process.env.DT_IDE_SOCKET=socket;
  const srv=require('../server').personal(0);
  t.after(()=>{srv.close();delete process.env.DT_IDE_SOCKET;});
  await require('node:events').once(srv,'listening');
  // The TCP port is deliberately unused when a socket is set.
  assert.equal((await client(0,socket)('workspaces')).length,2);
  assert.equal(fs.statSync(socket).mode&0o777,0o600);
  assert.equal((await fetch('http://127.0.0.1:'+srv.address().port+'/ide',{method:'POST'})).status,404);
});
test('a pinned script runs through the registry and retains real assertions without replay',async()=>{
  const id=context+'/amount',file='playbooks/'+id+'.json';
  const save=value=>T.call('script_save',{id,description:'Amount',steps:[{set:{amount:value},
    assertions:[{name:'Amount check',path:'amount',op:'equal',value:42}]}]});
  await save(42);
  const {revision}=await request({...session,action:'read',file});
  const run=await request({...session,action:'run',file,revision});
  const reopen=()=>request({...session,action:'result',...run});
  assert.equal((await reopen()).ok,true);
  assert.match((await reopen()).html,/Amount check/);
  await save(41);
  await assert.rejects(request({...session,action:'run',file,revision}),/changed/);
  await assert.rejects(T.call('script_run',{id,expected_revision:revision}),/changed/);
  assert.equal((await reopen()).stale,true);
  assert.equal((await request({...session,action:'list'})).runs.length,1);
  const {revision:updated}=await request({...session,action:'read',file});
  const failed=await request({...session,action:'run',file,revision:updated});
  assert.equal((await request({...session,action:'result',...failed})).ok,false);
  await assert.rejects(request({...session,action:'result',file:'notes/progress.md'}));
});
test('retained visualizations require the correct id and renderer',async()=>{
  const result=require('../lib/results').saveView('table',[{order:'unique-order-123'}]).split('/').pop();
  const args={workspace,action:'view',result,view:'table'};
  assert.match((await request(args)).html,/unique-order-123/);
  await assert.rejects(request({...args,view:'json'}),/matching/);
});
test('nested notes round trip and unlinking revokes reads and edits on an already-open document',async()=>{
  const {id}=await request({action:'createContext',workspace,title:'Nested notes'});
  const args={workspace,context:id,file:'notes/design/plan.md'};
  await T.call('context_write',{id,path:'design/plan.md',content:'draft'});
  assert.ok((await request({...args,action:'list'})).notes.includes(args.file));
  const {revision}=await request({...args,action:'read'});
  const save={...args,action:'save',revision,content:'updated'};
  const updated=await request(save);
  assert.notEqual(updated.revision,revision);
  assert.equal((await request({...args,action:'read'})).content,'updated');
  await T.call('context_update',{id,workspaces:[other]});
  await assert.rejects(request({...args,action:'read'}),/linked/);
  await assert.rejects(request({...save,revision:updated.revision}),/linked/);
  assert.equal((await request({...args,workspace:other,action:'read'})).content,'updated');
});
test('failed edits leave the stored script intact and preserve advanced fields on save',async()=>{
  const id=context+'/advanced';
  const args={...session,file:'playbooks/'+id+'.json'};
  const definition={description:'Test',steps:[{set:{amount:4}}],before:'// setup',vars:{a:42}};
  await T.call('script_save',{id,...definition});
  const {revision,content}=await request({...args,action:'read'});
  const save={...args,action:'save',revision};
  await assert.rejects(request({...save,content:'{'}));
  await assert.rejects(request({...save,content:JSON.stringify({...definition,id:'other'})}),/identity/);
  await request({...save,content:content.replace('Test','Edited')});
  const result=await T.call('script_get',{id});
  assert.equal(result.description,'Edited');
  assert.equal(result.before,definition.before);
  assert.deepEqual(result.vars,definition.vars);
});
test('each built-in palette renderer accepts its matching retained view',async()=>{
  const views=require('../lib/views');
  for(const {name,builtin} of views.list()){
    if(!builtin)continue;
    const data=name==='capabilities'?await require('../lib/capability-map').graph():views.get(name).sample;
    const result=require('../lib/results').saveView(name,data).split('/').pop();
    const response=await request({action:'view',workspace,view:name,result});
    assert.equal(response.title,name);
    assert.match(response.html,/Content-Security-Policy/,name);
  }
});
test('personal MCP serves desktop VS Code and regular dt calls on one port without a socket',async t=>{
  const srv=require('../server').personal(0);
  t.after(()=>srv.close());
  await require('node:events').once(srv,'listening');
  const url='http://127.0.0.1:'+srv.address().port+'/mcp';
  let id=0;
  const rpc=async(method,params={},headers={})=>(await fetch(url,{method:'POST',
    headers:{'content-type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})})).json();
  assert.equal((await rpc('initialize')).result.capabilities.experimental['dev-tool/ide'].version,1);
  assert.deepEqual((await rpc('tools/list')).result.tools.map(t=>t.name),['dt']);
  assert.ok((await rpc('dev-tool/ide',{action:'workspaces'})).result.value.some(w=>w.id===workspace));
  const args={...session,file:'notes/progress.md'};
  const {revision}=(await rpc('dev-tool/ide',{...args,action:'read'})).result.value;
  const save={...args,action:'save',revision,content:'Desktop edit'};
  assert.ok((await rpc('dev-tool/ide',save)).result.value.revision);
  assert.match((await rpc('dev-tool/ide',save)).error.message,/changed/);
  const desktop=client(srv.address().port,'');
  const [inventory,document]=await Promise.all([
    desktop('list',session),desktop('read',args)
  ]);
  assert.ok(inventory.notes.includes(args.file));
  assert.equal(document.content,save.content);
  await assert.rejects(desktop('save',save),/changed/);
  const read=await rpc('tools/call',{name:'dt',arguments:{name:'context_read',arguments:{id:context,path:'progress.md'}}});
  assert.equal(JSON.parse(read.result.content[0].text).content,save.content);
  assert.match((await rpc('dev-tool/ide',{action:'workspaces'},{origin:'https://example.invalid'})).error,/local MCP/);
});
test('standard server does not offer the personal IDE extension',async t=>{
  const srv=require('../server').start({port:0});
  t.after(()=>srv.close());
  await require('node:events').once(srv,'listening');
  const res=await fetch('http://127.0.0.1:'+srv.address().port+'/mcp',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'dev-tool/ide',params:{action:'workspaces'}})});
  assert.equal((await res.json()).error.code,-32601);
  await assert.rejects(client(srv.address().port,'')('workspaces'),/desktop-compatible/);
});
