// Run against a built dt. Only synthetic homes, loopback and local test projects.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const binary=path.resolve(process.env.DT_BINARY || 'native/target/debug/dt'+(process.platform==='win32'?'.exe':''));
async function fixture(t,extra={},env={}) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt personal '));
  const file=path.join(home,'config.json');
  const write=(name,data)=>{
    const f=path.join(home,name);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,typeof data==='string'?data:JSON.stringify(data));
  };
  write('config.json',{envs:{dev:{}},tools:{enable:['all']},tests:{compileCheck:false,waitMs:15000},...extra});
  write('cache/dev/catalog.txt','pg billing shop.parcel ~2: id int\n');
  write('cache/work/orders.json',{id:'orders',path:path.join(home,'work/orders'),sha:'fixture',project:'T',repo:'orders',createdAt:new Date().toISOString()});
  write('work/orders/test/a.test.cjs',"require('node:test')('fixture',()=>{})");
  if(extra.execution){
    const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:path.join(home,'work/orders'),env:{PATH:process.env.PATH,HOME:home}});
    git('init','-q');git('add','test');git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','fixture');
  }
  const server=require('node:net').createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  let child,log='',id=0;
  const url='http://127.0.0.1:'+port;
  async function rpc(method,params) {
    const r=await fetch(url+'/mcp',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params}),signal:AbortSignal.timeout(30000)});
    const body=await r.json();
    if(!r.ok||body.error)throw Error(JSON.stringify(body));
    return body.result;
  }
  async function call(name,args={},placement={}) {
    const result=await rpc('tools/call',{name:'dt',arguments:{name,arguments:args,...placement}});
    const text=result.content[0].text;
    if(result.isError)throw Error(text);
    try{return JSON.parse(text);}catch{return text;}
  }
  async function stop(signal='SIGINT'){
    if(child && child.exitCode===null && !child.signalCode){
      const ended=once(child,'close');
      child.kill(signal);
      await ended;
    }
  }
  t.after(async()=>{await stop();await fs.promises.rm(home,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  async function start(config=file){
    const clean={PATH:process.env.PATH,HOME:home,TMPDIR:home,DT_PORT:String(port),DT_LOG:'quiet',...env};
    if(process.platform==='win32')Object.assign(clean,{SystemRoot:process.env.SystemRoot,TEMP:os.tmpdir()});
    child=spawn(binary,['--config',config],{cwd:home,env:clean,stdio:['ignore','ignore','pipe']});
    child.stderr.on('data',d=>{log+=d;});
    for(let i=0;i<250 && child.exitCode===null;i++){
      try {await rpc('ping');return;}catch{await delay(60);}
    }
    throw Error('Startup failed '+log);
  }
  return {url,home,start,stop,call,rpc,write};
}
test('config directory and config.json share the same home and sibling .env',async t=>{
  const f=await fixture(t,{files:{receipts:{type:'local',path:'${RECEIPTS}'}}});
  f.write('.env','RECEIPTS=./test receipts\n');
  f.write('test receipts/from-dotenv.txt','ok');
  for(const name of [f.home,'config.json']){
    await f.start(name);
    const home=(await f.rpc('dev-tool/ide',{action:'configHome'})).value;
    assert.equal(fs.realpathSync.native(home),fs.realpathSync.native(f.home));
    assert.match(JSON.stringify(await f.call('files_list',{store:'receipts'})),/from-dotenv.txt/);
    await f.stop();
  }
});
test('local MCP, registry, cache, real build and restart',async t=>{
  const f=await fixture(t);
  await f.start();
  assert.deepEqual((await f.rpc('tools/list')).tools.map(x=>x.name),['dt']);
  assert.equal((await fetch(f.url+'/admin')).status,404);
  assert.equal((await f.rpc('tools/call',{name:'find',arguments:{}})).isError,true);
  assert.match(JSON.stringify(await f.call('tool_search',{query:'find'})),/find/);
  assert.match(JSON.stringify(await f.call('tool_describe',{name:'find'})),/find/);
  assert.match(JSON.stringify(await f.call('find',{q:'parcel'})),/shop.parcel/);
  await assert.rejects(f.call('find',{}, {runOn:'pc'}),/overrides/);
  await assert.rejects(f.call('test_run',{workspace:'orders'},{runOn:'missing'}),/Unknown runOn/);
  const run=await f.call('test_run',{workspace:'orders'});
  assert.equal(run.outcome,'passed',JSON.stringify(run));
  assert.equal(run.execution.host.placement,'local');
  await f.stop();await f.start();
  assert.match(JSON.stringify(await f.call('result_read',{id:run.view.split('/').at(-1),all:true})),/passed/);
});
test('personal startup ignores inherited server credentials, team policy and runner settings',async t=>{
  const f=await fixture(t,{},{
    DT_API_KEY:'inherited-test-only',DT_SECURITY_PROFILE:'team',DT_TRUST_NETWORK:'1',
    DT_RUNNER_URL:'http://127.0.0.1:1',DT_RUNNER_TOKEN:'inherited-test-only'
  });
  await f.start(f.home);
  assert.deepEqual((await f.rpc('tools/list')).tools.map(x=>x.name),['dt']);
  const run=await f.call('test_run',{workspace:'orders'});
  assert.equal(run.outcome,'passed',JSON.stringify(run));
  assert.equal(run.execution.host.placement,'local');
});
test('shipped config and blank example API key start in personal mode',async t=>{
  const f=await fixture(t);
  for(const name of ['config.json','.env']){
    const source=name==='config.json'?'config.example.json':'.env.example';
    f.write(name,fs.readFileSync(path.resolve(__dirname,'../..',source),'utf8'));
  }
  await f.start(f.home);
  assert.deepEqual((await f.rpc('tools/list')).tools.map(x=>x.name),['dt']);
});
test('a configured API key, team profile or access token still requires the protected launcher',async t=>{
  for(const [server,env] of [
    [{apiKey:'${DT_API_KEY}'},'DT_API_KEY=fixture-only'],
    [{apiKey:'fixture-only'},''],
    [{apiKey:'${OTHER_REQUIRED_KEY}'},''],
    [{accessTokens:[{id:'viewer',token:'fixture-only-test-token'}]},'']
  ]){
    const f=await fixture(t,{server});
    f.write('.env',env);
    await assert.rejects(f.start(),/unprotected local/);
  }
});
test('refuse protected profile',async t=>{
  const f=await fixture(t,{server:{securityProfile:'team'}});
  await assert.rejects(f.start(),/unprotected local/);
});

async function sshFixture(t,execution){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ssh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.copyFileSync(path.join(__dirname,'ssh-fixture.cjs'),path.join(dir,'ssh'));
  fs.chmodSync(path.join(dir,'ssh'),0o755);
  const f=await fixture(t,{execution,envs:{dev:{postgres:{shop:'postgres://test@private.invalid:5432/shop'}}}},{PATH:dir+path.delimiter+process.env.PATH});
  await f.start();
  f.events=()=>fs.readFileSync(path.join(f.home,'events'),'utf8').split('\n').slice(0,-1).map(s=>JSON.parse(s));
  for(let n=0;n<100;n++) {
    if(fs.existsSync(path.join(f.home,'events')) && f.events().length>=Object.keys(execution.workers).length)return f;
    await delay(50);
  }
  assert.fail('SSH connections did not start');
}
test('PC default, offline build, laptop network and restart without redispatch',{skip:process.platform==='win32'},async t=>{
  const f=await sshFixture(t,{workers:{pc:{ssh:'me@pc'}},runOn:'pc',networkVia:'offline'});
  const selected=await f.call('test_targets');
  assert.equal(selected.runOn,'pc');
  assert.equal(selected.access,undefined);
  const contract=await f.call('tool_describe',{name:'test_run'});
  assert.match(contract.description,/runOn/);
  assert.equal(contract.inputSchema.properties.service_lease,undefined);
  assert.equal((await f.call('test_targets',{probe:selected.defaultTarget,profile:'node'})).probe.ready,true);
  let offline;
  for(const networkVia of ['offline','local']){
    const result=await f.call('test_run',{workspace:'orders'},networkVia==='local'?{networkVia}:{});
    assert.equal(result.outcome,'passed',JSON.stringify(result));
    assert.equal(result.execution.host.worker,'pc');
    assert.equal(result.execution.networkVia,networkVia);
    if(networkVia==='offline')offline=result.job;
    const event=f.events().at(-1);
    assert.deepEqual(event.files,['test/a.test.cjs']);
    assert.equal(event.routes,Number(networkVia==='local'));
  }
  await f.stop();
  const cfg=JSON.parse(fs.readFileSync(path.join(f.home,'config.json')));
  cfg.execution.runOn='local';cfg.execution.networkVia='direct';
  f.write('config.json',cfg);
  await f.start();
  const previous=await f.call('test_run',{job:offline});
  assert.equal(previous.outcome,'passed',JSON.stringify(previous));
  assert.equal(previous.remote.worker,'pc');
  const history=await f.call('test_run',{workspace:'orders',remote_history:true,target:selected.defaultTarget});
  assert.match(JSON.stringify(history),new RegExp(f.events().find(e=>e.run).run));
  assert.equal(f.events().filter(e=>e.run).length,2);
});
test('two SSH peers, concurrent DNS exits and laptop database via box',{skip:process.platform==='win32'},async t=>{
  const f=await sshFixture(t,{workers:{pc:{ssh:'me@pc'},box:{ssh:'box'}}});
  fs.cpSync(path.join(f.home,'work/orders'),path.join(f.home,'work/parcels'),{recursive:true});
  f.write('cache/work/parcels.json',{id:'parcels',path:path.join(f.home,'work/parcels'),sha:'fixture',project:'T',repo:'parcels',createdAt:new Date().toISOString()});
  f.write('exercise-network','1');
  const builds=await Promise.all(['pc','box'].map(runOn=>f.call('test_run',{workspace:runOn==='pc'?'orders':'parcels'},
    {runOn,networkVia:runOn==='pc'?'box':'pc'})));
  for(const result of builds)assert.equal(result.outcome,'passed',JSON.stringify(result));
  assert.deepEqual(f.events().filter(e=>e.dns==='build.invalid').map(e=>e.host).sort(),['box','pc']);
  const result=await f.call('test_run',{workspace:'orders'},{runOn:'pc',networkVia:'direct'});
  assert.equal(result.outcome,'passed',JSON.stringify(result));
  assert.equal(f.events().filter(e=>e.dns).at(-1).host,'pc');
  for(const host of ['box','pc']){
    await assert.rejects(f.call('pg_query',{sql:'select 1',db:'shop'},{networkVia:host}),new RegExp('fixture on '+host));
    assert.deepEqual(f.events().slice(-2),[{host,dns:'private.invalid'},{host,tcp:'192.0.2.12',port:5432}]);
  }
});
test('a disconnected peer never redirects a job or query to the laptop',{skip:process.platform==='win32'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-absent-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.copyFileSync(path.join(__dirname,'ssh-fixture.cjs'),path.join(dir,'ssh'));
  fs.chmodSync(path.join(dir,'ssh'),0o755);
  const f=await fixture(t,{execution:{workers:{pc:{ssh:'missing'}},runOn:'pc'},
    envs:{dev:{postgres:{shop:'postgres://test@private.invalid:5432/shop'}}}},{PATH:dir+path.delimiter+process.env.PATH});
  await f.start();
  const result=await f.call('test_run',{workspace:'orders'});
  assert.equal(result.state,'failed');
  assert.match(result.error,/disconnected/);
  await assert.rejects(f.call('pg_query',{sql:'select 1',db:'shop'},{networkVia:'pc'}),/disconnected/);
  assert.equal((await f.call('test_run',{workspace:'orders'},{runOn:'local'})).outcome,'passed');
});

test('actual OpenSSH verifies a disposable host, probes and reverse forwards MCP',{skip:process.platform==='win32',timeout:45000},async t=>{
  const {Server,utils}=require('ssh2');
  const crypto=require('node:crypto'), net=require('node:net');
  const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ssh-client-'));
  const credential=crypto.randomBytes(32).toString('hex');
  const sessions=new Set(), reverse=new Set();
  let active;
  const worker=require('node:http').createServer((req,res)=>{
    if(req.url!=='/v1/probe'||req.headers.authorization!=='Bearer '+credential)return res.writeHead(401).end();
    res.end(JSON.stringify({protocol:'dt.worker/v1',generationFence:true,reportParts:true,host:false,ready:true,missing:[],slots:1}));
  }).listen(0,'127.0.0.1');
  await once(worker,'listening');
  const ssh=new Server({hostKeys:[key]},client=>{
    sessions.add(client);
    client.on('close',()=>sessions.delete(client)).on('error',()=>{});
    client.on('authentication',ctx=>ctx.method==='publickey'?ctx.accept():ctx.reject());
    client.on('request',(accept,reject,name,{bindAddr,bindPort})=>{
      if(name!=='tcpip-forward'||bindAddr!=='127.0.0.1'||![14000,14200].includes(bindPort))return reject();
      reverse.add(bindPort);accept();
    });
    client.on('session',accept=>accept().on('exec',(open,reject,info)=>{
      if(!info.command.includes('.local/share/dev-tool/worker.key'))return reject();
      active=client;
      open().write(credential+'\n');
    }));
    client.on('tcpip',(accept,reject,info)=>{
      if(info.destIP!=='127.0.0.1'||info.destPort!==4101)return reject();
      const channel=accept(), socket=net.connect(worker.address().port,'127.0.0.1');
      socket.on('error',()=>channel.destroy());channel.on('error',()=>socket.destroy());
      socket.pipe(channel).pipe(socket);
    });
  });
  ssh.listen(0,'127.0.0.1');await once(ssh,'listening');
  t.after(()=>{
    for(const session of sessions)session.end();
    ssh.close();worker.closeAllConnections();worker.close();fs.rmSync(dir,{recursive:true,force:true});
  });
  const port=ssh.address().port;
  const identity=path.join(dir,'identity'),cfg=path.join(dir,'ssh_config');
  require('node:child_process').execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',identity]);
  fs.writeFileSync(path.join(dir,'known'),'[127.0.0.1]:'+port+' ssh-rsa '+utils.parseKey(key).getPublicSSH().toString('base64')+'\n');
  fs.writeFileSync(cfg,['Host isolated','HostName 127.0.0.1','Port '+port,'IdentitiesOnly yes','IdentityAgent none',
    'GlobalKnownHostsFile /dev/null','UserKnownHostsFile "'+dir+'/known"','IdentityFile "'+identity+'"',''].join('\n'));
  const f=await fixture(t,{execution:{workers:{pc:{ssh:'me@isolated'}},runOn:'pc',networkVia:'offline'}},{DT_SSH_CONFIG:cfg});
  await f.start();
  for(let i=0;i<100&&!active;i++)await delay(60);
  assert.ok(active);
  assert.deepEqual([...reverse].sort(),[14000,14200]);
  const {defaultTarget}=await f.call('test_targets');
  assert.equal((await f.call('test_targets',{probe:defaultTarget,profile:'node'})).probe.ready,true);
  const channel=await new Promise((resolve,reject)=>active.forwardOut('127.0.0.1',14000,'127.0.0.1',12345,(err,ch)=>err?reject(err):resolve(ch)));
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'});
  channel.write('POST /mcp HTTP/1.1\r\nHost: dt-gateway:8443\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: '+body.length+'\r\n\r\n'+body);
  let reply='';
  for await(const data of channel)reply+=data;
  assert.match(reply,/"name":"dt"/);
});

test('embedded MCP needs no tools on PATH and cleans up on SIGTERM',
  {skip:!process.env.DT_BINARY || process.platform==='win32'},async t=>{
    const f=await fixture(t,{}, {PATH:''});
    await f.start();
    assert.deepEqual((await f.rpc('tools/list')).tools.map(v=>v.name),['dt']);
    await f.stop('SIGTERM');
    assert.equal(fs.readdirSync(f.home).some(name=>name.startsWith('dt-runtime-')),false);
  });
