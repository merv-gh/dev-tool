// Exercise dt's actual OpenAPI transport and Git writes in a disposable home.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-review-'));
for (const key of Object.keys(process.env)) if (key.startsWith('DT_')) delete process.env[key];
Object.assign(process.env, { DT_HOME:home, DT_NO_DOCTOR:'1', DT_LOG:'quiet', DT_RATE_PER_SEC:'0' });
fs.writeFileSync(path.join(home,'config.json'), JSON.stringify({
  envs:{demo:{}}, tests:{compileCheck:false}, scripts:{starters:false}, tools:{workerHeapMb:0}
}));
const server = require('../../server').start({port:0});

async function replay() {
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function call(chat, tool, args, expected=200) {
    const headers = {'content-type':'application/json'};
    if (chat) headers['x-openwebui-chat-id'] = chat;
    const r = await fetch(base+'/oapi/'+tool, {method:'POST', headers, body:JSON.stringify(args)});
    const body = await r.json();
    assert.equal(r.status, expected, JSON.stringify(body));
    return body[0] === 'embed' ? body[1] : body;
  }
  const out = {profiles:{}, rankings:{}};
  for (const profile of ['assisted','direct','develop','semantic-read','lean-find','all']) {
    const doc = await (await fetch(base+'/openapi/'+profile+'.json')).json();
    out.profiles[profile] = {operations:Object.keys(doc.paths).length, characters:JSON.stringify(doc).length};
  }
  for (const query of ['resume my workspace','who consumes order_created','who uses sales.orders',
    'who calls this method','trace order total to kafka','changed branch coverage','what happens from checkout']) {
    out.rankings[query] = (await call('A','tool_search',{query,limit:5})).tools.map(t=>t.name);
  }
  const {id:workspace} = await call('A','workspace_create',{name:'orders'});
  const file = {workspace,path:'note.txt'};
  const write = args => call('A','workspace_write',{...file,check:false,...args});
  const first = await write({content:'v1',expected_revision:null});
  const task = await call('A','continuation_create',{task_id:'ORD-1',title:'Review orders',workspaces:[workspace]});
  await call('B','continuation_attach',{id:task.id});
  const resumed = await call('B','continuation_get',{});
  assert.ok(resumed.attached && resumed.workspaces.includes(workspace));
  const visible = {};
  for (const chat of ['A','B','']) {
    const list = await call(chat,'workspace_list',{});
    visible[chat||'noHeader'] = JSON.stringify(list).includes(workspace);
  }
  assert.deepEqual(visible,{A:true,B:false,noHeader:false});
  const unavailable = await fetch(base+'/oapi/workspace_read', {
    method:'POST', headers:{'content-type':'application/json','x-openwebui-chat-id':'B'},
    body:JSON.stringify(file)
  });
  assert.equal(unavailable.ok,false);
  assert.match(await unavailable.text(), /no workspace/i);
  await write({content:'v2',expected_revision:first.revision});
  await call('A','workspace_write',{...file,content:'stale',expected_revision:first.revision,check:false},409);
  assert.equal((await call('A','workspace_read',file)).text,'v2');
  await call('A','workspace_write',{...file,content:'stale',check:false},409);
  const after = await call('A','workspace_read',file);
  assert.equal(after.text,'v2');
  assert.ok((await call('B','workspace_resume',{})).linkedOnly.includes(workspace));
  out.story = {linkedInB:true, directReadStatus:unavailable.status, visible, staleRevisionStatus:409, blindOverwriteStatus:409,retained:after.text};

  await call('A','global_context_open',{id:'billing'});
  const project = (chat,tool,args)=>call(chat,'global_context_call',{id:'billing',tool,arguments:args});
  const w = await project('A','workspace_create',{name:'billing'});
  const src = {workspace:w.id,path:'src/main/java/Price.java'};
  const receipt = await project('A','workspace_write',{...src,check:false,content:'class Price {}',expected_revision:null});
  await call('B','workspace_resume',{project:'billing',workspace:w.id});
  const read = await call('B','workspace_read',src);
  assert.equal(receipt.revision,read.revision);
  await project('B','workspace_write',{workspace:w.id,path:'ui.ts',content:'export const fee = 1;',check:false});
  const plan = await project('B','workspace_coverage_plan',{workspace:w.id});
  out.project = {readBackInB:read.text,revisionMatched:true,changed:['Price.java','ui.ts'],planned:plan.files.map(f=>f.path),manualReview:plan.manualReview};
  assert.deepEqual(out.project.planned,[src.path]);
  assert.deepEqual(plan.manualReview,['ui.ts']);
  if(process.argv.includes('--ollama')) {
    for(const [service,role] of [['order-service','produces'],['payment-service','consumes']]) {
      const dir=path.join(require('../../lib/passport').DIR,service);
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,'passport.json'),JSON.stringify({service,env:'demo',
        repo:{project:'SHOP',repo:service,sha:'a'.repeat(40)},effective:{[role]:[{topic:'order_created',file:'Events.java',line:9}]}}));
    }
    await call('B','workspace_write',{workspace:w.id,path:'Price.txt',content:'price=20',expected_revision:null,check:false});
    const graph=await call('B','change_investigate',{target:'order_created'});
    assert.deepEqual(graph.consumers,['payment-service']);
    assert.deepEqual(graph.producers,['order-service']);
    out.ollama=await require('./assisted')(base,call,w.id);
  }
  console.log(JSON.stringify(out,null,2));
}
replay().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  await new Promise(resolve=>server.close(resolve));
  await require('../../lib/isolate').stop();
  await require('../../lib/state-store').close();
  await require('../../lib/observations').close();
  fs.rmSync(home,{recursive:true,force:true});
});
