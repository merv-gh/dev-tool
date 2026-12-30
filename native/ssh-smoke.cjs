// Disposable local OpenSSH client + ssh2 server. No user keys, agent or corporate network.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {generateKeyPairSync}=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {Server,utils}=require('ssh2');
const {once}=require('node:events');
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-ssh-'));
const key=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const host=utils.parseKey(key).getPublicSSH().toString('base64');
let token,issued;
const single=process.argv.includes('--single-home');
const children=[],forwards=[],sessions=new Set();
let privateService,model;
const useHttps=process.env.DT_TEST_NATIVE_HTTPS==='1';
const synthetic='dt-private.test',address='192.0.2.18';
async function privateFixture(config){
 const cert=path.join(home,'cert.crt'),key=path.join(home,'cert.key');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
  '-subj','/CN='+synthetic,'-addext','subjectAltName=DNS:'+synthetic,
  '-keyout',key,'-out',cert],{stdio:'ignore'});
 const ca=fs.readFileSync(cert,'utf8');
 let requests=0,held;
 const clientReady=new Promise(resolve=>{held=resolve});
 privateService=require('node:https').createServer({key:fs.readFileSync(key),cert:ca},(req,res)=>{
  if(req.socket.remoteAddress===address&&req.socket.servername===synthetic&&req.url==='/hold'){
   res.write('open');held();return;
  }
  if(req.socket.remoteAddress!==address||req.socket.servername!==synthetic||req.url!='/probe'){
   res.writeHead(403).end();return;
  }
  requests++;
  res.end('private-ok');
 });
 privateService.listen(0,address);await once(privateService,'listening');
 const port=privateService.address().port;
 config.execution.routes={approved:{worker:'lab',environment:'dev',dependency:'fixture',host:synthetic,port,
  vpnInterface:'dt-fixture',allowedAddresses:[address+'/32'],ttlSeconds:180}};
 config.execution.routes.denied={...config.execution.routes.approved,allowedAddresses:['192.0.2.19/32']};
 for(const name of ['approved','denied'])config.tests.targets[name]={
  worker:'lab',principals:['lab-ui'],reviewed:true,kind:'live-dev',allowLive:true,environment:'dev',effects:'read-only',
  deployment:{revision:'fixture-1'},dependencies:[{id:'fixture',environment:'dev',kind:'https',access:'read-only'}],
  routes:[name],env:{SERVICE_URL:'https://'+synthetic+':'+port}
 };
 return async(gradleWorkspace)=>{
  const {id:workspace}=await tool('workspace_create',{name:'httpscheck'});
  const data=await tool('test_run',{workspace,target:'approved',files:[{path:'secure.test.cjs',expected_revision:null,content:`
   const https=require('node:https'),a=require('node:assert/strict');
   require('node:test')('through private tunnel',async()=>{
    const body=await new Promise((resolve,reject)=>{
     https.get(process.env.SERVICE_URL+'/probe',{ca:${JSON.stringify(ca)},timeout:8000},res=>{
      let out='';res.on('data',c=>out+=c).on('end',()=>resolve(out));
     }).on('error',reject).on('timeout',function(){this.destroy(Error('timeout'))});
    });
    a.equal(body,'private-ok');
   })`}]});
  assert.equal(data.outcome,'passed',JSON.stringify(data));
  assert.deepEqual(data.execution.host.admission.requested,{slots:1,memoryMib:3120,cpuMillis:2125});
  assert.equal(requests,1);
  const usage=async job=>{
   for(let i=0;i<30;i++){
    const audit=(await tool('job_get',{job})).remote.routeUsage[0];
    if(audit.state!=='pending')return audit;
    await delay(100);
   }
   throw Error('Route accounting was never closed');
  };
  const entry=await usage(data.job);
  assert.equal(entry.route,'approved');
  assert.equal(entry.connections,1);
  assert(entry.bytesSent>0&&entry.bytesReceived>0);
  assert(!JSON.stringify(entry).includes(address));
  const failure=await tool('test_run',{workspace,target:'denied'}).catch(e=>({error:e.message}));
  assert.match(failure.error,/address outside route/);
  assert.equal(requests,1);
  const denied=(await tool('test_run',{workspace,target:'denied',remote_history:true})).runs[0];
  assert.equal(denied.routeUsage[0].firstDenial,'dns_or_address');
  console.log('Verified TLS hostname, VPN interface binding, route audit and wrong address denial');
  if(gradleWorkspace){
   // Only the public certificate enters the build. Use normal hostname
   // verification and trust only the generated certificate for this client.
   let gradle=await tool('test_run',{workspace:gradleWorkspace,target:'approved',tests:['smoke.TunnelTest'],files:[
    {path:'testca.crt',expected_revision:null,content:ca},
    {path:'src/test/java/smoke/TunnelTest.java',expected_revision:null,content:`package smoke;
      public class TunnelTest {
        @org.junit.Test public void approvedService() throws Exception {
          java.security.KeyStore store=java.security.KeyStore.getInstance("PKCS12");
          store.load(null,null);
          try (java.io.InputStream in=new java.io.FileInputStream("testca.crt")) {
            store.setCertificateEntry("fixture",java.security.cert.CertificateFactory.getInstance("X.509").generateCertificate(in));
          }
          var managers=javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
          managers.init(store);
          var tls=javax.net.ssl.SSLContext.getInstance("TLS");
          tls.init(null,managers.getTrustManagers(),null);
          var url=java.net.URI.create(System.getenv("SERVICE_URL")+"/probe");
          var request=java.net.http.HttpRequest.newBuilder(url).timeout(java.time.Duration.ofSeconds(10)).build();
          var client=java.net.http.HttpClient.newBuilder().sslContext(tls).build();
          var response=client.send(request,java.net.http.HttpResponse.BodyHandlers.ofString());
          org.junit.Assert.assertEquals(200,response.statusCode());
          org.junit.Assert.assertEquals("private-ok",response.body());
        }
      }`}
   ]});
   for(let i=0;i<5 && gradle.state==='running';i++)
     gradle=await tool('test_run',{workspace:gradleWorkspace,job:gradle.job});
   assert.equal(gradle.outcome,'passed',JSON.stringify(gradle));
   assert.equal(gradle.counts.passed,1);
   assert.equal(requests,2);
   console.log('Docker Gradle and JUnit private HTTPS request passed');
  }
  if(process.env.DT_TEST_NATIVE_FLAP==='1'){
   // Only the explicit, disposable CI dummy device is eligible.
   const [nic]=JSON.parse(execFileSync('ip',['-j','-d','address','show','dev','dt-fixture']));
   assert.equal(nic.linkinfo.info_kind,'dummy');
   assert(nic.addr_info.some(a=>a.local===address&&a.prefixlen===32));
   const link=state=>execFileSync('sudo',['-n','ip','link','set','dev','dt-fixture',state]);
   const test=tool('test_run',{workspace,target:'approved',tests:['hold.test.cjs'],files:[{
    path:'hold.test.cjs',expected_revision:null,content:`
    require('node:test')('held stream loses VPN',async()=>new Promise((resolve,reject)=>{
     require('node:https').get(process.env.SERVICE_URL+'/hold',{ca:${JSON.stringify(ca)},timeout:8000},res=>{
      res.resume();res.on('aborted',resolve).on('end',()=>reject(Error('response unexpectedly completed')));
     }).on('error',reject).on('timeout',function(){this.destroy(Error('timeout'))});
    }))`
   }]});
   await Promise.race([clientReady,test.then(()=>{throw Error('Missing open socket')})]);
   try{
    link('down');
    const interrupted=await test;
    const closed=await usage(interrupted.job);
    assert.equal(closed.state,'interface_changed');
    assert.equal(closed.connections,1);
    assert.equal(interrupted.outcome,'passed');
    console.log('Active HTTPS stream closed on interface loss');
   }finally{link('up')}
  }
 };
}
const server=new Server({hostKeys:[key]},client=>{
 sessions.add(client);
 client.on('close',()=>sessions.delete(client));
 client.on('error',()=>{});
 client.on('authentication',ctx=>ctx.method==='publickey'?ctx.accept():ctx.reject());
 if(single)client.on('session',accept=>{
   accept().on('exec',(open,reject,info)=>{
     if(!issued || !info.command.includes('native/provision-worker.sh'))return reject();
     const stream=open();
     stream.write(issued);
     stream.exit(0);
     stream.end();
   });
 });
 client.on('request',(accept,reject,name,{bindAddr,bindPort})=>{
   if(name!=='tcpip-forward'||bindAddr!=='127.0.0.1'||![14000,14200].includes(bindPort))return reject?.();
   const listener=net.createServer(socket=>{
     socket.on('error',()=>socket.destroy());
     client.forwardOut(bindAddr,bindPort,'127.0.0.1',socket.remotePort,(err,stream)=>{
       if(err)return socket.destroy();
       stream.on('error',()=>socket.destroy());
       socket.pipe(stream).pipe(socket);
     });
   });
   forwards.push(listener);
   // Like sshd, release the reverse port when its SSH session ends. A
   // recovered coordinator must be able to acquire both forwards again.
   client.once('close',()=>listener.close());
   listener.listen(bindPort,bindAddr,()=>accept());
 });
 client.on('tcpip',(accept,reject,info)=>{
   if(info.destIP!=='127.0.0.1'||info.destPort!==4101)return reject();
   const s=net.connect(4101,'127.0.0.1');
   const ch=accept();
   s.on('error',()=>ch.destroy());ch.on('error',()=>s.destroy());s.pipe(ch).pipe(s);
 });
});
let n=0;
async function tool(name,args,story='ssh-test'){
 const resp=await fetch('http://127.0.0.1:14000/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json','x-dt-story':story},body:JSON.stringify({id:++n,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(125000)});
 const body=await resp.json();
 if(body.result.isError)throw Error(body.result.content[0].text);
 return JSON.parse(body.result.content[0].text);
}
async function databaseSmoke(workspace){
 const base={workspace,target:'lab-pg'};
 const list=async()=> (await tool('test_targets',{probe:'lab-pg',workspace,profile:'node'})).probe.databases;
 const file=(path,content)=>({path,expected_revision:null,content});
 const persistent={mode:'persistent',name:'reference'};
 const prepare=(postgres,files)=>tool('test_run',{...base,postgres:{...postgres,prepare_only:true},files});
 const seed="create table sample(id int primary key); insert into sample values (7);";
 const check=n=>"do $$ begin if (select sum(id) from sample) is distinct from "+n+" then raise exception 'wrong data'; end if; end $$;";
 const first=await prepare({...persistent,revision:'new',seed_path:'seed.sql'},[file('seed.sql',seed)]);
 assert.equal(first.outcome,'database-prepared',JSON.stringify(first));
 const revision=first.execution.host.postgres.savedRevision;
 assert.match(revision,/^[a-f0-9]{64}$/);
 assert.equal((await list())[0].revision,revision);
 const clone={mode:'template',name:'reference',revision};
 const run=(postgres,files)=>tool('test_run',{...base,tests:['app.test.cjs'],postgres,files});
 const copy=await run({...clone,seed_path:'copy.sql'},[file('copy.sql',check(7)+' delete from sample;')]);
 assert.equal(copy.outcome,'passed',JSON.stringify(copy));
 assert.equal(copy.execution.host.postgres.sourceRevision,revision);
 assert.equal(copy.execution.host.postgres.savedRevision,null);
 const fresh=await run({mode:'fresh',seed_path:'empty.sql'},[file('empty.sql',seed)]);
 assert.equal(fresh.outcome,'passed');
 const failure=await prepare({...persistent,revision,seed_path:'broken.sql'},[file('broken.sql','truncate sample; select * from missing_table;')]).catch(e=>({error:e.message}));
 assert.match(JSON.stringify(failure),/import failed/);
 assert.equal((await list())[0].revision,revision);
 const updated=await prepare({...persistent,revision,seed_path:'update.sql'},[file('update.sql',check(7)+' insert into sample values (8);')]);
 assert.equal(updated.outcome,'database-prepared',JSON.stringify(updated));
 const next=updated.execution.host.postgres.savedRevision;
 assert.notEqual(next,revision);
 const stale=await run(clone).catch(e=>({error:e.message}));
 assert.match(JSON.stringify(stale),/stale PostgreSQL revision/);
 assert.equal((await run({...clone,revision:next,seed_path:'verify.sql'},[file('verify.sql',check(15))])).outcome,'passed');
 // Create a real custom-format archive entirely in a separate test container.
 // The SSH fixture runs on this event loop. Keep it serving keepalives during initdb.
 const {stdout:dump}=await require('node:util').promisify(require('node:child_process').execFile)('docker',['run','--rm','--network=none','--tmpfs','/tmp','--user','postgres','postgres:16-alpine','sh','-ec',
  'initdb -D /tmp/pg -A trust >/dev/null; pg_ctl -D /tmp/pg -l /tmp/pg.log -w start >/dev/null; psql -d postgres -c "create table sample(id int); insert into sample values(9)" >/dev/null; pg_dump -Fc postgres'],{encoding:'buffer',timeout:60000});
 const seeds=fs.readdirSync(home,{recursive:true}).filter(p=>path.basename(p)==='seed.sql'&&!p.startsWith('worker/'));
 assert.equal(seeds.length,1);
 fs.writeFileSync(path.join(home,path.dirname(seeds[0]),'base.dump'),dump);
 const loaded=await prepare({...persistent,name:'restored',seed_path:'base.dump',revision:'new'});
 assert.equal(loaded.outcome,'database-prepared',JSON.stringify(loaded));
 assert.equal((await run({mode:'template',name:'restored',seed_path:'archive.sql'},[file('archive.sql',check(9))])).outcome,'passed');
 const other=(await tool('workspace_create',{name:'isolatedpg'})).id;
 assert.deepEqual((await tool('test_targets',{probe:'lab-pg',workspace:other,profile:'node'})).probe.databases,[]);
 assert.equal((await list()).length,2);
 console.log('PostgreSQL SQL and custom dump preparation, fresh, persistent, clone isolation, rollback, stale revision and ownership passed');
}
async function main(){
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const port=server.address().port;
 execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(home,'identity')]);
 fs.writeFileSync(path.join(home,'known'),`[127.0.0.1]:${port} ssh-rsa ${host}\n`);
 const cfg=path.join(home,'config');
 fs.writeFileSync(cfg,`Host synthetic
  HostName 127.0.0.1
  Port ${port}
  IdentitiesOnly yes
  IdentityAgent none
  GlobalKnownHostsFile /dev/null
  UserKnownHostsFile "${home}/known"
  IdentityFile "${home}/identity"
`);
 const exe=name=>{
  const packaged=path.join(__dirname,'..',name);
  return fs.existsSync(packaged)?packaged:path.join(__dirname,'target',process.env.DT_BUILD_PROFILE||'debug',name);
 };
 const env={...process.env,DT_HOME:home,DT_WORKER_HOME:path.join(home,'worker'),DT_SSH_CONFIG:cfg,DT_PORT:'14888',DT_LOG:'quiet',DT_NO_DOCTOR:'1'};
 // Two slots, but only enough CPU budget for one build and its services.
 env.DT_WORKER_CPU_MILLIS='3000';
 delete env.DT_WORKER_TOKEN;
 delete env.DT_UI_TOKEN;
 execFileSync(exe('dt'),['init','synthetic'],{env,stdio:'pipe'});
 const pc=path.join(home,'pc-setup');
 const get=(file,key)=>fs.readFileSync(path.join(pc,file),'utf8').split(/\r?\n/).find(s=>s.startsWith(key+'=')).split('=')[1];
 const workerKey=get('.env.worker','DT_WORKER_TOKEN');
 token=get('.env.webui','DT_UI_TOKEN');
 assert(workerKey.length===64&&token.length===64&&token!==workerKey);
 require('./connect.cjs').pcSemantic(home);
 const config=JSON.parse(fs.readFileSync(path.join(home,'config.json')));
 assert(!config.execution.routes);
 config.tests.waitMs=110000;
 config.tests.timeoutMs=120000;
 const semantic=require('./semantic-smoke.cjs');
 semantic.configure(config,env.DT_WORKER_HOME);
 const leases=process.env.DT_TEST_NATIVE_LEASES==='1'?require('./lease-smoke.cjs'):null;
 if(leases)config.server.accessTokens[0].tools.push(...leases.names);
 const verifyHttps=useHttps?await privateFixture(config):null;
 const network=process.env.DT_TEST_NATIVE_NETWORK==='1'?require('./network-smoke.cjs'):null;
 if(network)network.configure(config,home);
 fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config));
 if(network)require('./connect.cjs').executorNetwork(home,'dev');
 model=await require('./model-smoke.cjs').provider(home);
 for(const name of ['dt-worker','dt']){
  if(name==='dt' && process.env.DT_TEST_NATIVE_DOCKER==='1'){
   // Reuse the isolated worker, SSH server and image set from this fixture.
   // paired-smoke starts and stops its own coordinators on the same ports.
   const pair=spawn(process.execPath,[path.join(__dirname,'paired-smoke.cjs')],{
    stdio:'inherit',env:{...env,DT_PAIR_ALIAS:'synthetic',DT_WORKER_TOKEN:workerKey,DT_PAIR_UI_TOKEN:token}
   });
   children.push(pair);
   const [code]=await once(pair,'exit');
   assert.equal(code,0,'Recovery over the test SSH connection failed');
  }
  if(single && name==='dt'){
    const app=path.join(home,'original home');
    fs.mkdirSync(path.join(app,'envs'),{recursive:true});
    const vars=fs.readFileSync(path.join(home,'.env'),'utf8').split(/\n/).filter(v=>v.startsWith('LLM_'));
    fs.writeFileSync(path.join(app,'.env'),[...vars,'DT_UI_TOKEN='+'b'.repeat(64)].join('\n'));
    fs.writeFileSync(path.join(app,'config.json'),JSON.stringify({envs:{dev:{},qa:{}},server:{accessTokens:[
      {id:'lab-ui',role:'admin',token:'${DT_UI_TOKEN}'},
      {id:'lab-model',role:'admin',token:'${DT_MODEL_TOKEN}'},
      {id:'old-ui',principal:'lab-ui',role:'admin',token:'a'.repeat(64)}
    ]}}));
    fs.writeFileSync(path.join(app,'envs','dev.env'),'EXAMPLE=one\nDT_MODEL_TOKEN='+'c'.repeat(64));
    issued='DT_WORKER_TOKEN='+workerKey+'\nDT_UI_TOKEN='+token+'\nDT_MODEL_TOKEN='+get('../.env','DT_MODEL_TOKEN')+'\n';
    // Redirect only the fixture's ssh client to its temporary key and port.
    const bin=path.join(home,'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin,'ssh'),'#!/bin/sh\nexec /usr/bin/ssh -F "$FIXTURE_CONFIG" "$@"\n',{mode:0o700});
    const opts={...env,LOCALAPPDATA:path.join(home,'state'),FIXTURE_CONFIG:cfg,PATH:bin+path.delimiter+env.PATH};
    children.push(spawn(process.execPath,[path.join(__dirname,'session.cjs'),'--start',exe('dt'),'source',app,'pc','test@synthetic','network'],{env:opts,stdio:'inherit'}));
    continue;
  }
  const proc=spawn(exe(name),[],{stdio:'inherit',env,cwd:name==='dt-worker'?pc:process.cwd()});
  children.push(proc);
 }
 for(let i=0;i<80;i++){
  try{const t=await tool('test_targets',{});assert(t.targets.some(t=>t.id==='lab-pg'&&t.available));break}
  catch(e){if(i===79)throw e;await delay(200)}
 }
 if(single){
   const t=await tool('test_targets',{});
   assert.equal(t.defaultTarget,'lab-executor');
   assert.deepEqual(t.access.environments,['dev','qa']);
   assert.equal(t.configuration.current,true);
   assert.equal(t.access.role,'user');
   for(const key of ['a','b','c']){
     const denied=await fetch('http://127.0.0.1:14000/mcp',{method:'POST',
       headers:{authorization:'Bearer '+key.repeat(64),'content-type':'application/json'},
       body:JSON.stringify({id:++n,jsonrpc:'2.0',method:'tools/list',params:{}})});
     await denied.text();
     assert([401,403].includes(denied.status),'A stale application identity reached MCP');
   }
   console.log('Old service credentials rejected at the MCP gateway');
   const record=fs.readFileSync(path.join(home,'state','dev-tool','connection.json'),'utf8');
   assert(!record.includes(workerKey) && !record.includes(token));
   assert(!fs.existsSync(path.join(home,'state','dev-tool','paired')));
   console.log('Single home and internal SSH credentials passed');
 }
 await model.check('http://127.0.0.1:14000',token);
 await semantic.check(tool);
 const info='http://127.0.0.1:14100/v1/info';
 assert.equal((await fetch(info)).status,401);
 const r=await fetch(info,{headers:{authorization:'Bearer '+workerKey}});
 assert.equal((await r.json()).protocol,'dt.worker/v1');
 const bad=net.connect(14200,'127.0.0.1');
 bad.write('0'.repeat(64));
 const close=once(bad,'close',{signal:AbortSignal.timeout(4000)});
 bad.resume();await close;
 if(leases){
  const cycle=async(name,wait=500)=>{
    const old=name==='dt-worker'?children[0]:children.at(-1);
    const exited=once(old,'exit');
    old.kill('SIGINT');await exited;
    await delay(wait);
    const proc=spawn(exe(name),[],{stdio:'inherit',env,cwd:name==='dt-worker'?pc:process.cwd()});
    // Preserve the coordinator position for the disconnected expiry check.
    if(name==='dt-worker')children[0]=proc;
    else children.push(proc);
    for(let i=0;i<100;i++){
      try{await tool('service_env_status',{version:2});return}
      catch(e){if(i===99)throw e;await delay(200)}
    }
  };
  await leases.exercise({tool,key:workerKey,restart:()=>cycle('dt-worker'),disconnect:wait=>cycle('dt',wait)});
 }
 let gradleWorkspace;
 if(process.env.DT_TEST_NATIVE_DOCKER==='1'){
  const {probe}=await tool('test_targets',{probe:'lab-pg',profile:'node'});
  assert.equal(probe.ready,true,JSON.stringify(probe));
  assert.deepEqual(probe.admission.requested,{slots:1,memoryMib:3584,cpuMillis:2500});
  assert.equal(probe.admission.total.slots,2);
  assert(probe.admission.total.cpuMillis<=3000);
  const {id:workspace}=await tool('workspace_create',{name:'dockercheck'});
  const data=await tool('test_run',{workspace,target:'lab-pg',files:[{path:'app.test.cjs',expected_revision:null,content:`
   const t=require('node:test'),a=require('node:assert/strict');
   t('pg',async()=>{a.equal(process.env.DT_WORKER_TOKEN,undefined);a.equal(require('node:fs').existsSync('/var/run/docker.sock'),false);
    const s=require('node:net').connect(5432,'postgres');await require('node:events').once(s,'connect');s.end()})`}]});
  assert.equal(data.outcome,'passed',JSON.stringify(data));
  assert.deepEqual(data.execution.host.admission.requested,probe.admission.requested);
  if(process.env.DT_TEST_NATIVE_DATABASES==="1")await databaseSmoke(workspace);
  const wave=await Promise.all(['one','two'].map(async name=>{
   const {id}=await tool('workspace_create',{name});
   return tool('test_run',{workspace:id,target:'lab-offline',files:[{path:'wait.test.cjs',expected_revision:null,
     content:"require('node:test')('held',()=>new Promise(r=>setTimeout(r,3000)))"}]});
  }));
  assert(wave.every(row=>row.outcome==='passed'),JSON.stringify(wave));
  const waits=wave.map(row=>row.execution.host.admission.queueMs);
  assert(Math.max(...waits)>1000,JSON.stringify(waits));
  const idle=(await tool('test_targets',{probe:'lab-offline',profile:'node'})).probe.admission;
  assert.equal(idle.queued,0);
  assert.deepEqual(idle.free,idle.total);
  console.log('Two Docker builds shared the CPU budget. Worker queue times in ms',waits);
  if(process.env.DT_JUNIT_JAR && process.env.DT_HAMCREST_JAR){
   const {id}=await tool('workspace_create',{name:'gradlecheck'});
   const stories=path.join(home,'work','_stories');
   const cwd=path.join(stories,fs.readdirSync(stories)[0],id);
   fs.copyFileSync(process.env.DT_JUNIT_JAR,path.join(cwd,'junit.jar'));
   fs.copyFileSync(process.env.DT_HAMCREST_JAR,path.join(cwd,'hamcrest.jar'));
   execFileSync('git',['add','-f','junit.jar','hamcrest.jar'],{cwd});
   let gradle=await tool('test_run',{workspace:id,target:'lab-pg',files:[
    {path:'settings.gradle',expected_revision:null,content:"rootProject.name='dt-pg'"},
    {path:'build.gradle',expected_revision:null,content:`plugins { id 'java' }
     dependencies { testImplementation files("junit.jar", "hamcrest.jar") }
     if (findProperty('nexusUrl')) {
       assert !findProperty('otherPassword')
       repositories {
         maven {
           url = uri(project.nexusUrl)
           allowInsecureProtocol = true
           credentials { username=System.getenv('NEXUS_USER'); password=project.nexusPassword }
           metadataSources { artifact() }
         }
       }
       configurations { fixture }
       dependencies { fixture 'lab:demo:1' }
       ${process.env.DT_POSTGRES_JAR?"dependencies { testRuntimeOnly 'lab:jdbc:1' }":""}
       assert configurations.fixture.singleFile.length() == file('junit.jar').length()
       println "Checking worker masking: " + project.nexusPassword
       test { systemProperty 'fixtureResolved','yes' }
     }
     test { useJUnit() }`},
    {path:'src/test/java/smoke/DependencyTest.java',expected_revision:null,content:`package smoke;
     public class DependencyTest {
       @org.junit.Test public void postgres() throws Exception {
         org.junit.Assert.assertNull(System.getenv("DT_WORKER_TOKEN"));
         try (java.net.Socket s=new java.net.Socket("postgres",5432)) {
           s.setSoTimeout(5000);
           // PostgreSQL SSLRequest. A real PostgreSQL server answers S or N.
           java.io.DataOutputStream out=new java.io.DataOutputStream(s.getOutputStream());
           out.writeInt(8); out.writeInt(80877103); out.flush();
           int response=s.getInputStream().read();
           org.junit.Assert.assertTrue(response=='S'||response=='N');
         }
       }
     }`}
   ]});
   for(let i=0;i<5 && gradle.state==='running';i++)
     gradle=await tool('test_run',{workspace:id,job:gradle.job});
   assert.equal(gradle.outcome,'passed',JSON.stringify(gradle));
   assert.equal(gradle.counts.passed,1);
   gradleWorkspace=id;
   console.log('Docker Gradle and PostgreSQL protocol check passed');
  }
 }
 if(network)await network.check(tool,gradleWorkspace);
 if(verifyHttps)await verifyHttps(gradleWorkspace);
 console.log('Three OpenSSH forwards passed');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
 for(const proc of children)proc.kill('SIGINT');
 for(const s of sessions)s.end();
 for(const l of forwards)l.close();
 server.close();
 privateService?.close();
 model?.close();
 await delay(500);
 fs.rmSync(home,{recursive:true,force:true});
});
