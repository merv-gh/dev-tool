// Disposable Linux VM only. The services are in a network namespace that
// exists on the laptop side, outside the test container's network.
const assert=require('node:assert/strict');

function configure(config,home) {
  const fs=require('node:fs'),path=require('node:path');
  config.envs.dev.envFile='dev.env';
  fs.writeFileSync(path.join(home,'dev.env'),'NEXUS_USER=fixture-reader\nSAMPLE_SECRET=fixture-only-secret\n');
  fs.writeFileSync(path.join(home,'gradle.properties'),'nexusUrl=http://dt-mirror.test:15443\nnexusPassword=${SAMPLE_SECRET}\notherPassword=never-sent\n');
  config.execution.routes??={};
  config.execution.routes.private={worker:'lab',environment:'dev',dependency:'private',
    network:true,vpnInterface:'dt-net',allowedAddresses:['192.0.2.66/31'],ttlSeconds:180};
  config.tests.targets.private={worker:'lab',principals:['lab-ui'],reviewed:true,
    kind:'live-dev',allowLive:true,environment:'dev',effects:'read-only',deployment:{revision:'test'},
    dependencies:[{id:'private',environment:'dev',kind:'vpn-network',access:'read-only'}],
    routes:['private'],resolveDependencies:true,gradleRepository:true};
}
async function check(tool,gradleWorkspace){
  const targets=await tool('test_targets',{});
  assert.equal(targets.defaultTarget,'lab-executor');
  assert.equal(targets.targets[0].id,'lab-executor');
  assert.equal(targets.targets[0].network,'executor DNS and TCP');
  assert(!targets.targets.some(t=>t.id==='local'));
  assert.equal(targets.targets[0].postgres.default,'none');
  assert.equal(targets.targets[0].postgres.optional,true);
  assert(!targets.targets.find(t=>t.id==='private').postgres);
  const {probe}=await tool('test_targets',{probe:'private',profile:'node'});
  assert.equal(probe.ready,true,JSON.stringify(probe));
  const {id:workspace}=await tool('workspace_create',{name:'laptopnet'});
  const data=await tool('test_run',{workspace,target:'private',files:[{path:'app.test.cjs',expected_revision:null,content:`
    const t=require('node:test'),a=require('node:assert/strict');
    const net=require('node:net'),dns=require('node:dns').promises;
    const fetchOne=(host,port)=>new Promise((resolve,reject)=>{
      const s=net.connect(port,host,()=>s.write('hello'));
      s.setTimeout(8000,()=>s.destroy(Error('timeout')));
      s.on('error',reject);let bytes='';
      s.on('data',b=>bytes+=b).on('end',()=>resolve(bytes));
    });
    t('laptop DNS and private TCP',async()=>{
      a.equal(process.env.DT_WORKER_TOKEN,undefined);
      a.equal(require('node:fs').existsSync('/relay/route.sock'),false);
      a.deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
      a.deepEqual(await dns.resolve4('dt-app.test'),['192.0.2.66']);
      a.equal(await fetchOne('dt-app.test',15441),'192.0.2.66:15441');
      a.equal(await fetchOne('dt-mirror.test',15442),'192.0.2.67:15442');
      a.equal(await fetchOne('192.0.2.67',15441),'192.0.2.67:15441');
      await a.rejects(dns.resolve4('dt-unrelated.test'));
      a.equal(await fetchOne('192.0.2.68',15441).catch(()=>''),'');
    });`}]});
  assert.equal(data.outcome,'passed',JSON.stringify(data));
  const job=await tool('job_get',{job:data.job});
  const route=job.remote.routeUsage[0];
  assert.equal(route.connections,3);
  assert.equal(route.firstDenial,'network_request_denied');
  console.log('Private network passed for two DNS names, two ports, direct IP and denied DNS/IP');
  const auto=await tool('test_run',{workspace,tests:['default.test.cjs'],files:[{
    path:'default.test.cjs',expected_revision:null,content:`
    const t=require('node:test'),a=require('node:assert/strict');
    t('executor routing without an interface or CIDRs',async()=>{
      a.deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
      a.deepEqual(await require('node:dns').promises.resolve4('dt-unrelated.test'),['192.0.2.68']);
      const reply=await new Promise((resolve,reject)=>{
        const s=require('node:net').connect(15441,'dt-unrelated.test',()=>s.write('hello'));
        let result='';
        s.setTimeout(8000,()=>s.destroy(Error('timeout')));
        s.on('error',reject).on('data',chunk=>result+=chunk).on('end',()=>resolve(result));
      });
      a.equal(reply,'192.0.2.68:15441');
      a.equal(process.env.DATABASE_URL,undefined);
      const socket=require('node:net').connect(15444,'dt-unrelated.test',()=>socket.write('artifact'));
      socket.setTimeout(15000,()=>socket.destroy(Error('timeout')));
      let bytes=0;
      for await (const part of socket) bytes+=part.length;
      a.equal(bytes,65*1024*1024);
    });`
  }]});
  assert.equal(auto.outcome,'passed',JSON.stringify(auto));
  console.log('Default executor route and 65 MiB download passed outside the pinned VPN ranges with no PC egress');
  if(gradleWorkspace){
    const check=await tool('test_targets',{probe:'lab-executor',profile:'gradle'});
    assert.equal(check.probe.gradleRepositorySupported,true);
    assert.deepEqual(check.probe.gradleRepository.properties.sort(),['nexusPassword','nexusUrl','nexusUser','nexusUsername']);
    assert.ok(check.probe.gradleRepository.variables.includes('NEXUS_USER'));
    assert(!JSON.stringify(check).includes('fixture-only-secret'));
    const combined=await tool('test_targets',{probe:'lab-executor',profile:'gradle',workspace:gradleWorkspace});
    assert.equal(combined.probe.networkPostgres,true);
    assert.deepEqual(combined.probe.databases,[]);
    assert.deepEqual(combined.probe.admission.requested,{slots:1,memoryMib:3680,cpuMillis:2750});
    const postgres={mode:'persistent',name:'network-reference',revision:'new',seed_path:'network.sql'};
    let gradle=await tool('test_run',{workspace:gradleWorkspace,postgres,tests:['smoke.PrivateNetworkTest'],files:[{
      path:'network.sql',expected_revision:null,content:'create table observed(id int); insert into observed values (41);'
    },{
      path:'src/test/java/smoke/PrivateNetworkTest.java',expected_revision:null,content:`package smoke;
        public class PrivateNetworkTest {
          @org.junit.Test public void throughLaptop() throws Exception {
            org.junit.Assert.assertEquals("fixture-reader",System.getenv("NEXUS_USER"));
            org.junit.Assert.assertEquals("yes",System.getProperty("fixtureResolved"));
            String url=System.getenv("SPRING_DATASOURCE_URL");
            org.junit.Assert.assertEquals("jdbc:postgresql://127.0.0.1:5432/dt",url);
            org.junit.Assert.assertFalse(new java.io.File("/pg").exists());
            ${process.env.DT_POSTGRES_JAR?`
            try(var c=java.sql.DriverManager.getConnection(url,"dt","dt");var stmt=c.createStatement()){
              stmt.executeUpdate("update observed set id=id+1");
              try(var result=stmt.executeQuery("select id,inet_client_addr() is null from observed")){
                org.junit.Assert.assertTrue(result.next());
                org.junit.Assert.assertEquals(42,result.getInt(1));
                org.junit.Assert.assertTrue(result.getBoolean(2));
              }
            }`:`try(var pg=new java.net.Socket("127.0.0.1",5432)){pg.setSoTimeout(2000);}`}
            try(var s=new java.net.Socket("dt-mirror.test",15442)){
              s.setSoTimeout(5000);
              s.getOutputStream().write(1);
              var reply=new String(s.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
              org.junit.Assert.assertEquals("192.0.2.67:15442",reply);
            }
          }
        }`
    }]});
    for(let i=0;i<5 && gradle.state==='running';i++)
      gradle=await tool('test_run',{workspace:gradleWorkspace,job:gradle.job});
    assert(!JSON.stringify(gradle).includes('fixture-only-secret'));
    assert.equal(gradle.outcome,'passed',JSON.stringify(gradle));
    assert.equal(gradle.counts.passed,1);
    const revision=gradle.execution.host.postgres.savedRevision;
    assert.match(revision,/^[a-f0-9]{64}$/);
    const list=async target=>(await tool('test_targets',{workspace:gradleWorkspace,probe:target})).probe.databases;
    assert.equal((await list('lab-executor'))[0].revision,revision);
    assert.deepEqual(await list('lab-pg'),[]);
    const checkSeed='do $$ begin if (select sum(id) from observed) is distinct from '+(process.env.DT_POSTGRES_JAR?42:41)+" then raise exception 'missing JDBC write'; end if; end $$; delete from observed;";
    const copy=await tool('test_run',{workspace:gradleWorkspace,tests:['clone.test.cjs'],postgres:{
      mode:'template',name:postgres.name,revision,seed_path:'clone.sql'},files:[
        {path:'clone.sql',expected_revision:null,content:checkSeed},
        {path:'clone.test.cjs',expected_revision:null,content:`require('node:test')('clone',async()=>{
          const a=require('node:assert/strict');
          a.equal(process.env.DATABASE_URL,'postgres://dt:dt@127.0.0.1:5432/dt');
          a.deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
          const s=require('node:net').connect(5432,'127.0.0.1');await require('node:events').once(s,'connect');s.end();
        })`}
      ]});
    assert.equal(copy.outcome,'passed',JSON.stringify(copy));
    assert.equal((await list('lab-executor'))[0].revision,revision);
    console.log('Authenticated private Maven download, laptop TCP, isolated PostgreSQL and immutable template passed');
  }
}
module.exports={configure,check};
