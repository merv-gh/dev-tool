const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {spawnSync,execFileSync}=require('node:child_process')
const binary=path.resolve(process.env.DT_BINARY||'native/target/release/dt')

function fixture(t){
  const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'deploy worker '))
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}))
  const config=path.join(home,'config.json')
  const original=JSON.stringify({envs:{z:{},a:{}},execution:{runOn:'local'},private:'local-only'})
  fs.writeFileSync(config,original)
  fs.writeFileSync(path.join(home,'.env'),'TOKEN=local-only')
  const read=()=>fs.readFileSync(config,'utf8')
  function run(args,extra={}){
    return spawnSync(binary,['deploy-worker',...args],{cwd:home,encoding:'utf8',timeout:15000,
      env:{...process.env,PATH:home+path.delimiter+process.env.PATH,DT_HOME:home,DT_SSH_CONFIG:path.join(home,'ssh_config'),...extra}})
  }
  return {home,config,read,run,original}
}
test('deployment rejects invalid SSH and placement values before connecting',t=>{
  const {read,original,run}=fixture(t)
  for(const args of [['-V'],['bad;host'],['user@@host'],['@foo'],['host','--name','local'],['host','--name','a--b']]){
    const r=run(args)
    assert.equal(r.status,1)
    assert.match(r.stderr,/invalid (hostAlias|worker name|SSH)/i)
    assert.equal(read(),original)
  }
})
test('only register after SSH success and send release files only',{skip:process.platform==='win32'},t=>{
  const {home,config,read,original,run}=fixture(t)
  fs.writeFileSync(path.join(home,'ssh'),`#!/bin/sh
printf '%s\\n' "$@" > flags
cat > payload
if [ "$MODE" = edit ]; then echo '{}' > config.json; fi
if [ "$MODE" = fail ]; then exit 35; fi
`,{mode:0o700})
  const dest='me@build-pc'
  assert.match(run([dest],{MODE:'fail'}).stderr,/installation failed/)
  assert.equal(read(),original)
  assert.match(run([dest],{MODE:'edit'}).stderr,/config changed/)
  assert.equal(read(),'{}\n')
  fs.writeFileSync(config,original)
  const r=run([dest,'--config',config])
  assert.equal(r.status,0,r.stderr)
  assert.equal(JSON.parse(r.stdout).restartRequired,true)
  const after=read()
  assert.deepEqual(Object.keys(JSON.parse(after).envs),['z','a'])
  assert.deepEqual(JSON.parse(after).execution,{runOn:'local',workers:{pc:{ssh:dest}}})
  const payload=path.join(home,'payload')
  assert.deepEqual(execFileSync('tar',['-tf',payload],{encoding:'utf8'}).trim().split('\n'),['install_worker.sh','dt-worker-linux-x64.tar.gz'])
  assert.ok(!fs.readFileSync(payload).includes('local-only'))
  const flags=path.join(home,'flags')
  const ssh=fs.readFileSync(flags,'utf8')
  for(const arg of ['StrictHostKeyChecking=yes','BatchMode=yes','ForwardAgent=no','-l\nme','--\nbuild-pc\n','DT_WORKER_ARCHIVE='])
    assert.ok(ssh.includes(arg),arg)
  assert.equal(JSON.parse(run([dest,'--config',home]).stdout).configChanged,false)
  fs.unlinkSync(flags)
  assert.match(run([dest,'--name','other']).stderr,/already registered/)
  assert.match(run(['different']).stderr,/already in use/)
  assert.ok(!fs.existsSync(flags))
  assert.equal(read(),after)
})
