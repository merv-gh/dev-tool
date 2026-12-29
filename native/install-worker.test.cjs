const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
test('fresh install pairs automatically, updates restart the service and preserve credentials',{skip:process.platform==='win32'},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-setup-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=name=>path.join(dir,name);
  fs.mkdirSync(file('native'));
  for(const name of ['executor','native/provision-worker.sh','native/worker.env.example','native/webui.env.example','native/network.Dockerfile'])
    fs.copyFileSync(name,file(name));
  const stub=(name,body)=>fs.writeFileSync(file(name),'#!/bin/sh\nset -eu\n'+body+'\n',{mode:0o700});
  stub('dt-worker','exit 1');
  stub('uname','echo Linux');
  stub('systemctl','echo "$@" >> service.log');
  stub('docker','echo "$@" >> docker.log');
  stub('curl',`grep -qE '^Authorization: Bearer [0-9a-f]{64}$' || exit 1
echo '{"laptopNetwork":true}'`);
  const run=()=>spawnSync('sh',['executor','install-worker'],{cwd:dir,env:{HOME:dir,PATH:dir+':'+process.env.PATH},encoding:'utf8'});
  const read=f=>fs.readFileSync(file(f),'utf8');
  function keys(){
    return (read('.env.worker')+read('.env.webui')).match(/[0-9a-f]{64}/g);
  }
  const first=run();
  assert.equal(first.status,0,first.stderr);
  const credentials=keys();
  assert.equal(new Set(credentials).size,3);
  assert(!credentials.some(k=>(first.stdout+first.stderr+read('service.log')+read('docker.log')).includes(k)));
  assert.match(read('docker.log'),/compose .* pull/);
  assert.match(read('.config/systemd/user/dt-worker.service'),/executor worker --service/);
  assert.equal(fs.statSync(file('.env.worker')).mode&0o777,0o600);
  assert.equal(fs.statSync(file('.env.webui')).mode&0o777,0o600);
  assert.equal(run().status,0);
  assert.equal(read('service.log').match(/restart dt-worker/g).length,2);
  assert.deepEqual(keys(),credentials);
  fs.unlinkSync(file('.env.worker'));
  assert.notEqual(run().status,0);
  assert(!fs.existsSync(file('.env.worker')));
});
