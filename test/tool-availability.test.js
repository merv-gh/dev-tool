const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {once} = require('node:events');
const {spawn,execFileSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');

test('WebUI retries a missing dt schema without changing grants or other servers',()=>{
  execFileSync('python3',['-B','test/helpers/discovery-check.py'],{stdio:'pipe'});
});

test('CLI survives malformed URLs and slow plugins, reports recovery and drains on SIGTERM', {timeout:30000}, async t=>{
  const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-availability-'));
  let response, requests=0;
  const plugin=http.createServer((req,res)=>{requests++;response=res;});
  plugin.listen(0,'127.0.0.1');
  await once(plugin,'listening');
  t.after(()=>{plugin.closeAllConnections();plugin.close();fs.rmSync(home,{recursive:true,force:true});});
  const file=path.join(home,'config.json');
  const config=JSON.stringify({envs:{dev:{}},tools:{plugins:[`http://127.0.0.1:${plugin.address().port}/slow.js`]}});
  fs.writeFileSync(file,config);
  const slot=http.createServer().listen(0,'127.0.0.1');
  await once(slot,'listening');
  const port=slot.address().port, base='http://127.0.0.1:'+port;
  await new Promise(resolve=>slot.close(resolve));
  const child=spawn(process.execPath,['cli.js','serve','--port',String(port)],{
    env:{PATH:process.env.PATH,HOME:home,DT_HOME:home,DT_NO_DOCTOR:'1',DT_LOG:'quiet'}
  });
  const closed=once(child,'close');
  t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
  let stderr='';
  child.stderr.on('data',data=>{stderr+=data;});
  async function until(fn){
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)assert.fail(stderr);
      if(await fn())return;
      await delay(100);
    }
    assert.fail('Timed out '+stderr);
  }
  await until(()=>!!response);
  assert.equal((await fetch(base+'/ready',{signal:AbortSignal.timeout(7000)})).status,200);
  const bad=await new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port,path:'//[bad'},resolve).on('error',reject));
  bad.resume();
  assert.equal(bad.statusCode,400);
  assert.equal((await fetch(base+'/openapi/invalid?token=private-value')).status,404);
  const schema=async()=>Object.keys((await (await fetch(base+'/openapi.json?deferred=1')).json()).paths);
  assert.ok((await schema()).some(p=>p.endsWith('/workspace_patch')));
  response.end("module.exports=[{name:'late_plugin',description:'slow',run:()=>1}]");
  await until(async()=> (await schema()).some(p=>p.endsWith('/late_plugin')));
  assert.equal(requests,1);
  fs.writeFileSync(file,'{');
  await until(async()=> (await (await fetch(base+'/ready')).json()).reason==='invalid_config');
  assert.equal((await fetch(base+'/health')).status,200);
  fs.writeFileSync(file,config);
  await until(async()=> (await fetch(base+'/ready')).ok);
  child.kill('SIGTERM');
  assert.deepEqual(await closed,[0,null],stderr);
  const log=fs.readFileSync(path.join(home,'cache/logs/dt.log'),'utf8');
  assert.ok(!log.includes('private-value'));
  const events=log.trim().split('\n').map(line=>JSON.parse(line)).filter(e=>e.kind==='tool-server').map(e=>e.event);
  for(const name of ['listening','plugin_download_pending','ready','discovery_failed','discovery_restored','unavailable','shutdown_requested','listener_closed','exit'])
    assert.ok(events.includes(name),name+' missing from '+events);
});
