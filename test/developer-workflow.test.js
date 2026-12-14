const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-journey-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_RATE_PER_SEC:'0',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tools:{workerHeapMb:0},scripts:{starters:false},tests:{compileCheck:false}}));
const T=require('../lib/tools'),A=require('../lib/access'),W=require('../lib/workspace');
const actor=(storyId,principalId='alice')=>({storyId,principalId,role:'user',multiUser:true});
const call=(name,args={})=>T.call(name,args,{source:'openapi'});
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();fs.rmSync(home,{recursive:true,force:true});});

test('project selection survives tool rounds and refuses stale saves, wrong stories and revoked grants',async()=>{
 const project='billing';
 const workspace=await A.run(actor('A'),async()=>{
  await call('global_context_open',{id:project});
  return (await call('global_context_call',{id:project,tool:'workspace_create',arguments:{name:'billing'}})).id;
 });
 const file={workspace,path:'Price.txt'};
 await A.run(actor('B'),async()=>{
  assert.equal((await call('workspace_resume',{project})).choices[0].id,workspace);
  const selected=await call('workspace_resume',{project,workspace});
  assert.equal(selected.state,'selected');
  const create={...file,content:'one',expected_revision:null,check:false,request_id:'create-price'};
  const saved=await call('workspace_write',create);
  assert.equal((await call('workspace_write',create)).replayed,true);
  await assert.rejects(call('workspace_write',{...create,content:'changed'}),/different save/);
  assert.equal(saved.receipt.project,project);
  assert.equal((await call('workspace_resume')).lastSave.revision,saved.revision);
  const read=await call('workspace_read',file);
  assert.equal(read.text,'one');
  await assert.rejects(call('workspace_write',{...file,content:'stale'}),/expected_revision/);
  await call('workspace_write',{...file,content:'two',expected_revision:read.revision,check:false});
  await assert.rejects(call('workspace_write',{...file,content:'stale',expected_revision:read.revision}),e=>e.statusCode===409);
  await assert.rejects(call('workspace_resume',{clear:true,revision:'old'}),e=>e.statusCode===409);
  await assert.rejects(call('test_run',{workspace,files:[{path:'Price.txt',content:'stale'}]}),/expected_revision/);
  assert.equal((await call('workspace_write',create)).current,false);
  assert.equal((await call('workspace_read',file)).text,'two');
 });
 for(const user of [actor('C'),actor('B','bob')])await A.run(user,async()=>{
  assert.equal((await call('workspace_resume')).selected,null);
  await assert.rejects(call('workspace_read',file),/no workspace/);
 });
 await A.run({...actor('B'),tools:['workspace_read','workspace_resume']},()=>assert.rejects(call('workspace_read',file),/not available/));
 await A.run(actor('B'),async()=>{
  await call('workspace_resume',{clear:true});
  await assert.rejects(call('workspace_read',file),/no workspace/);
 });
});
test('failed batch preflight preserves earlier files and mixed changes require review',async()=>{
 const {id}=await W.create({name:'batch'});
 const file='src/main/java/Price.java';
 const v=W.write(id,file,{content:'class Price {}'});
 W.write(id,'ui.ts',{content:'export const fee=1;'});
 assert.throws(()=>W.writeBatch(id,[{path:file,content:'oops',expected_revision:v.revision},{path:'ui.ts',content:'two',expected_revision:null}]),/changed/);
 assert.equal(W.read(id,file).revision,v.revision);
 const plan=await require('../lib/workspace-coverage').plan(id);
 assert.deepEqual(plan.manualReview,['ui.ts']);
});
test('publication checks exact HEAD, tree, base, full inventory and changed branches',()=>{
 const {assess}=require('../lib/change-proof'),java='src/main/java/X.java';
 const candidate={tree:'t',head:'h',files:[java,'src/test/java/Test.java']};
 const proof={head:'h',tree:'t',unchanged:true,outcome:'passed',counts:{passed:1},coverage:{id:'r'}};
 const file={path:java,mapped:true,counts:{covered:1},lines:[{missedBranches:0}]};
 const report={id:'r',base:'h',available:true,state:'measured',testOutcome:'passed',summary:{fullyCovered:true,complete:true},files:[file]};
 assert.equal(assess(candidate,proof,report).ready,true);
 for(const patch of [{stale:true},{base:'other'},{id:'other'},{files:[]},{files:[{...file,deleted:true}]},{files:[{...file,lines:[{missedBranches:1}]}]}])
   assert.equal(assess(candidate,proof,{...report,...patch}).ready,false);
 for(const path of ['a.ts','ui.tsx','db/V1.sql','lib/G.java','settings.gradle','src/main/resources/test/config.yml'])
   assert.equal(assess({...candidate,files:[java,path]},proof,report).ready,false);
 for(const patch of [{head:'other'},{tree:'other'},{unchanged:false},{outcome:'failed'}])
   assert.equal(assess(candidate,{...proof,...patch},report).ready,false);
});
test('graph projection keeps exact consumer owners, excludes lookalikes and preserves missing evidence',async()=>{
 for(const [service,topic,env] of [['billing','order_created','dev'],['archive','order_created_old','dev'],['uat-only','order_created','uat']]){
  const dir=path.join(require('../lib/passport').DIR,service);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'passport.json'),JSON.stringify({service,env,repo:{project:'P',repo:service,sha:'a'.repeat(40)},effective:{consumes:[{topic,file:'Listener.java',line:9}]}}));
 }
 const result=await call('change_investigate',{target:'order_created'});
 assert.deepEqual(result.consumers,['billing']);
 assert.match(result.summary,/billing/);
 assert.equal(result.state,'partial');
 assert.ok(result.gaps.some(g=>g.kind==='no-retained-match'));
 assert.equal((await call('change_investigate',{target:'absent_xyz'})).state,'unresolved');
 await A.run({...actor('A'),tools:['change_investigate']},()=>assert.rejects(call('change_investigate',{target:'order_created'}),/not available/));
 for(const [query,name] of [['who consumes order_created','change_investigate'],['resume my workspace','workspace_resume'],['who calls this method','change_investigate']]){
   const search=await call('tool_search',{query,limit:5});
   assert.equal(search.tools[0].name,name);
 }
});
test('a checkout writer excludes other editors during asynchronous work but permits its own compile fixes',async()=>{
 const {id}=await W.create({name:'guarded'});
 let finish;
 const writing=W.exclusive(id,async()=>{
  W.write(id,'file',{content:'initial'});
  await new Promise(resolve=>{finish=resolve;});
  W.write(id,'file',{content:'compiled'});
 });
 assert.throws(()=>W.write(id,'file',{content:'lost'}),e=>e.statusCode===409);
 finish();await writing;
 assert.equal(W.read(id,'file',{lineNumbers:false}).text,'compiled');
});
test('OpenAPI dispatch preserves create-only semantics inside tool_execute',async()=>{
 const {id:workspace}=await W.create({name:'nested'});
 const file={workspace,path:'one',content:'existing',check:false};
 W.write(workspace,file.path,file);
 await assert.rejects(call('tool_execute',{name:'workspace_write',arguments:{...file,content:'replacement'}}),e=>e.statusCode===409);
 assert.equal(W.read(workspace,file.path,{lineNumbers:false}).text,'existing');
});
test('a fresh coordinator restores the exact selection and a previous binding cannot save after switching back',async()=>{
 const user=actor('restart');
 await A.run(user,async()=>{
  const first=await W.create({name:'one'}),second=await W.create({name:'two'});
  const selected=await call('workspace_resume',{workspace:first.id,revision:null});
  const save={workspace:first.id,path:'persist.txt',content:'retained',expected_revision:null,check:false,binding:selected.revision};
  const receipt=await call('workspace_write',save);
  const probe=require('node:child_process').execFileSync(process.execPath,['-e',`
    const a=require('./lib/access'), t=require('./lib/tools');
    a.run(JSON.parse(process.argv[1]),async()=>{
      const resumed=await t.call('workspace_resume',{},{source:'openapi'});
      const file=await t.call('workspace_read',{workspace:resumed.selected.id,path:'persist.txt'},{source:'openapi'});
      process.stdout.write(JSON.stringify([resumed.selected.id,resumed.lastSave.revision,file.text]),()=>process.exit(0));
    }).catch(e=>{console.error(e);process.exit(1)});
  `,JSON.stringify(user)],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:20000});
  assert.deepEqual(JSON.parse(probe),[first.id,receipt.revision,'retained']);
  const next=await call('workspace_resume',{workspace:second.id,revision:selected.revision});
  await assert.rejects(call('workspace_write',{...save,expected_revision:receipt.revision}),e=>e.statusCode===409);
  await call('workspace_resume',{workspace:first.id,revision:next.revision});
  await assert.rejects(call('workspace_write',{...save,expected_revision:receipt.revision}),/Selection changed/);
 });
});

test('workspace_write reports flexible matches and refuses stale or partially applied edits',async()=>{
 const {id:workspace}=await W.create({name:'multiline'});
 const file={workspace,path:'Service.java',check:false};
 const content='class Service {\r\n    run();\r\n    end();\r\n}\r\n';
 const created=await call('workspace_write',{...file,content,expected_revision:null});
 const change={...file,expected_revision:created.revision,edits:[{find:'run();\\nend();',replace:'start();\\nend();'}]};
 await assert.rejects(call('workspace_write',{...change,edits:[{...change.edits[0],exact:true}]}),/matched 0 times/);
 await assert.rejects(call('workspace_write',{...change,edits:[...change.edits,{find:'missing',replace:'bad'}]}),/edit 2.*No edits saved/);
 assert.equal((await call('workspace_read',file)).text,content);
 const saved=await call('workspace_write',change);
 assert.deepEqual(saved.adjustedEdits,[{edit:1,line:2,matchedBy:'escaped newlines and indentation'}]);
 assert.equal((await call('workspace_read',file)).text,content.replace('run','start'));
 await assert.rejects(call('workspace_write',change),e=>e.statusCode===409);
 const next={find:'start();\n    end();',replace:'stop();'};
 assert.throws(()=>W.writeBatch(workspace,[{path:file.path,edits:[next]},{path:'absent',edits:[next]}]),/no file/);
 assert.equal(W.read(workspace,file.path).revision,saved.revision);
});

test('workspace_read line ranges agree with edit locations and preserve mixed separators',async()=>{
 const {id:workspace}=await W.create({name:'mixed-lines'});
 const file={workspace,path:'mixed.txt'};
 const content='a\rb\r\nc\u2028d\u2029e\n';
 const created=await call('workspace_write',{...file,content,check:false});
 assert.equal(created.lines,6);
 assert.equal((await call('workspace_read',file)).text,content);
 const range=await call('workspace_read',{...file,from:2,to:4});
 assert.equal(range.text,'b\r\nc\u2028d');
 assert.equal(range.lines,6);
 const saved=await call('workspace_write',{...file,edits:[{find:'c\nd',replace:'x\ny'}],check:false});
 assert.equal(saved.adjustedEdits[0].line,3);
 assert.equal((await call('workspace_read',file)).text,'a\rb\r\nx\u2028y\u2029e\n');
});
