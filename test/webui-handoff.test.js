const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-webui-chat-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_RATE_PER_SEC:'0'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tools:{workerHeapMb:0},scripts:{starters:false},tests:{compileCheck:false}}));
const A=require('../lib/access'),W=require('../lib/workspace'),T=require('../lib/tools');
let server,base;
async function start(){
  server=require('../server').start({port:0,host:'127.0.0.1'});
  await new Promise(resolve=>server.once('listening',resolve));
  base='http://127.0.0.1:'+server.address().port;
}
test.before(start);
test.after(async()=>{server.close();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
function chat(id,user='alice'){return {'x-openwebui-chat-id':id,'x-openwebui-user-id':user};}
async function invoke(headers,name,args={},status=200){
  const direct=name==='workspace_resume';
  const r=await fetch(base+'/oapi/'+(direct?name:'tool_execute'),{method:'POST',headers:{...headers,'content-type':'application/json'},
    body:JSON.stringify(direct?args:{name,arguments:args})});
  const body=await r.json();
  assert.equal(r.status,status,JSON.stringify(body).slice(0,400));
  if(name==='workspace_list')return body.result;
  return body[0]==='embed'?body[1]:body;
}

test('fresh Open WebUI chats recover the same Git tree, guarded saves and downloadable patch after restart',async()=>{
  const a=chat('first'),b=chat('second'),c=chat('third');
  const workspace=(await invoke(a,'workspace_create',{name:'price'})).id;
  const file={workspace,path:'Price.txt'};
  const saved=await invoke(a,'workspace_write',{...file,content:'one\n',expected_revision:null,check:false});
  await new Promise(resolve=>server.close(resolve));await start();
  const initial=await invoke(b,'workspace_patch',{workspace});
  assert.match(initial.patch,/\+one/);
  const r=await fetch(base+new URL(initial.download,base).pathname,{headers:b});
  assert.equal(r.status,200);assert.match(await r.text(),/\+one/);
  const resumed=await invoke(b,'workspace_resume');
  assert.equal(resumed.selected.id,workspace);
  assert.equal(resumed.changes.files[0].path,file.path);
  const read=await invoke(b,'workspace_read',file);
  assert.equal(read.revision,saved.revision);
  await invoke(b,'workspace_write',{...file,content:'two\n',expected_revision:read.revision,check:false,request_id:'save'});
  await invoke(a,'workspace_write',{...file,content:'old',expected_revision:read.revision,check:false},409);
  assert.equal((await invoke(a,'workspace_read',file)).text,'two\n');
  assert.match((await invoke(b,'code_read',{repo:'work/'+workspace,path:file.path})).text,/two/);
  const hits=await invoke(b,'code_search',{repo:'work/'+workspace,pattern:'two'});
  assert.equal(hits.files,1);
  assert.match((await invoke(c,'workspace_patch')).patch,/\+two/);
  for(const user of [chat('four','bob'),chat('first','bob')]){
    assert.deepEqual(await invoke(user,'workspace_list'),[]);
    const denied=await invoke(user,'workspace_patch',{workspace},404);
    assert.equal(denied.code,'DT_NOT_FOUND');
    assert.match(denied.error,/workspace_resume/);
  }
  assert.deepEqual(await invoke({'x-dt-story':'separate'},'workspace_list'),[]);
  assert.equal((await invoke(b,'workspace_resume',{local:true})).total,0);
  const second=(await invoke(a,'workspace_create',{name:'another'})).id;
  assert.equal((await invoke(c,'workspace_resume')).state,'choose');
  await invoke(c,'workspace_patch',{},409);
  assert.equal((await invoke(c,'workspace_resume',{workspace:second})).selected.id,second);
  assert.equal((await invoke(b,'workspace_resume')).selected.id,workspace);
  assert.match((await invoke(c,'workspace_patch',{workspace})).patch,/\+two/);
});

test('same principal only, live permissions and no leakage to bound tokens or global scopes',async()=>{
  const actor=(chat,principalId='dev')=>({storyId:chat,webui:{chat,user:'user'},principalId,multiUser:true});
  const {id}=await A.run(actor('one'),()=>W.create({name:'secret'}));
  await A.run(actor('two'),async()=>{
    assert.equal((await T.call('workspace_resume',{})).selected.id,id);
    const restricted={...actor('two'),tools:['workspace_resume','workspace_list']};
    await A.run(restricted,()=>assert.rejects(T.call('workspace_patch',{workspace:id}),{code:'DT_ACCESS_DENIED'}));
  });
  for(const other of [actor('one-more','other'),{...actor('bound'),storyBound:true},{...actor('three'),webui:undefined}]){
    await A.run(other,async()=>assert.deepEqual(await T.call('workspace_list',{}),[]));
  }
});

test('older personal Open WebUI checkout is recoverable without reopening the old chat',async()=>{
  const storyId=require('node:crypto').randomUUID();
  const id=await A.run({...A.LEGACY,storyId},async()=>{
    const {id}=await W.create({name:'legacy'});
    W.write(id,'old.txt',{content:'original'});
    const file=path.join(A.scopedDirectory(path.join(home,'cache/work')),id+'.json');
    const data=JSON.parse(fs.readFileSync(file));
    delete data.chatCheckout;
    fs.writeFileSync(file,JSON.stringify(data));
    return id;
  });
  const headers=chat('after-upgrade');
  assert.match((await invoke(headers,'workspace_patch',{workspace:id})).patch,/original/);
  assert.equal((await invoke(headers,'workspace_resume',{workspace:id})).selected.id,id);
});

test('open reuses a unique remote checkout across chats without resetting it, fresh stays separate',async()=>{
  const actor=chat=>({principalId:'git',storyId:chat,multiUser:true,webui:{chat,user:'git'}});
  const dir=path.join(home,'remote');
  fs.mkdirSync(dir);
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:dir});
  git('init','-q','-b','main');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial');
  const opts={project:'P',repo:'repo',ref:'main',url:require('node:url').pathToFileURL(dir).href,resumeChat:true};
  const {id}=await A.run(actor('open'),()=>W.open(opts));
  await A.run(actor('open'),()=>W.write(id,'original.txt',{content:'retained'}));
  await A.run(actor('reopen'),async()=>{
    const w=await W.open(opts);
    assert.equal(w.id,id);
    assert.equal(w.otherChat,true);
    assert.equal((await T.call('workspace_read',{workspace:id,path:'original.txt'})).text,'retained');
    assert.notEqual((await W.open({...opts,fresh:true})).id,id);
  });
  await A.run(actor('third'),()=>assert.rejects(W.open(opts),{code:'DT_WORKSPACE_CONFLICT'}));
});

test('one multi-file receipt survives a retry and detects edits from another WebUI chat',async()=>{
  const a=chat('batch-a','casey'),b=chat('batch-b','casey');
  const workspace=(await invoke(a,'workspace_create',{name:'batch'})).id;
  await invoke(a,'workspace_resume',{workspace});
  const paths=['first.txt','second.txt'];
  const files=paths.map(path=>({path,content:'before'}));
  await invoke(a,'workspace_write',{workspace,files});
  const read=await invoke(a,'workspace_read',{workspace,paths});
  const save={workspace,files:paths.map(path=>({path,find:'before',replace:'after'})),expected_revision:read.revision,request_id:'save-group'};
  const result=await invoke(a,'workspace_write',save);
  assert.equal(result.receipt.files.length,2);
  assert.equal((await invoke(a,'workspace_write',save)).current,true);
  await invoke(b,'workspace_resume',{workspace});
  const next=await invoke(b,'workspace_read',{workspace,paths});
  assert.equal(next.revision,result.revision);
  await invoke(b,'workspace_write',{workspace,path:paths[0],expected_revision:result.files[0].revision,content:'newer'});
  const retry=await invoke(a,'workspace_write',save);
  assert.ok(retry.replayed&&!retry.current);
  await invoke(a,'workspace_write',{workspace,files,expected_revision:next.revision},409);
  assert.deepEqual((await invoke(a,'workspace_read',{workspace,paths})).files.map(f=>f.text),['newer','after']);
});

test('batch edit without copied hashes is pinned to one chat, selection and read snapshot',async()=>{
  const a=chat('implicit-a','ellis'),b=chat('implicit-b','ellis');
  const workspace=(await invoke(a,'workspace_create',{name:'pinned'})).id;
  const paths=['first.txt','second.txt'];
  const files=paths.map(path=>({path,content:'before'}));
  await invoke(a,'workspace_resume',{workspace});
  await invoke(a,'workspace_write',{workspace,files});
  await invoke(b,'workspace_resume',{workspace});
  const save={workspace,files:paths.map(path=>({path,find:'before',replace:'after'}))};
  await invoke(a,'workspace_read',{workspace,paths});
  await invoke(b,'workspace_write',save,400);
  await invoke(a,'workspace_write',{workspace,files},409);
  await invoke(a,'workspace_write',{workspace,files:save.files.slice(1)},400);
  await invoke(a,'workspace_resume',{workspace});
  await invoke(a,'workspace_write',save,400);
  await invoke(a,'workspace_read',{workspace,paths});
  await invoke(b,'workspace_read',{workspace,paths});
  const wrote=await invoke(a,'workspace_write',{...save,request_id:'pair'});
  assert.equal(wrote.files.length,2);
  assert.ok((await invoke(a,'workspace_write',{...save,request_id:'pair'})).replayed);
  await invoke(b,'workspace_write',save,409);
  assert.deepEqual((await invoke(b,'workspace_read',{workspace,paths})).files.map(f=>f.text),['after','after']);
});
