// Disposable Linux VM only. The services are in a network namespace that
// exists on the laptop side, outside the test container's network.
const assert=require('node:assert/strict');

function configure(config) {
  config.execution.routes??={};
  config.execution.routes.private={worker:'lab',environment:'dev',dependency:'private',
    network:true,vpnInterface:'dt-net',allowedAddresses:['192.0.2.66/31'],ttlSeconds:180};
  config.tests.targets.private={worker:'lab',principals:['lab-ui'],reviewed:true,
    kind:'live-dev',allowLive:true,environment:'dev',effects:'read-only',deployment:{revision:'test'},
    dependencies:[{id:'private',environment:'dev',kind:'vpn-network',access:'read-only'}],
    routes:['private'],resolveDependencies:true};
}
async function check(tool,gradleWorkspace){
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
  if(gradleWorkspace){
    let gradle=await tool('test_run',{workspace:gradleWorkspace,target:'private',tests:['smoke.PrivateNetworkTest'],files:[{
      path:'src/test/java/smoke/PrivateNetworkTest.java',expected_revision:null,content:`package smoke;
        public class PrivateNetworkTest {
          @org.junit.Test public void throughLaptop() throws Exception {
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
    assert.equal(gradle.outcome,'passed',JSON.stringify(gradle));
    assert.equal(gradle.counts.passed,1);
    console.log('Gradle JVM reached a private hostname through the laptop network');
  }
}
module.exports={configure,check};
