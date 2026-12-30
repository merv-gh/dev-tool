const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
test('pinned worker install, reinstall, WebUI, integrity failure and health rollback',{skip:process.platform==='win32'},t=>{
  const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-setup-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const bin=path.join(home,'bin'), out=path.join(home,'out'), worker=path.join(home,'worker');
  fs.mkdirSync(bin);
  const mock=(name,body)=>fs.writeFileSync(path.join(bin,name),'#!/bin/sh\nset -eu\n'+body+'\n',{mode:0o700});
  mock('uname','case "$1" in -s) echo Linux;; -m) echo x86_64;; esac');
  mock('systemctl','echo "$*" >> "$HOME/systemctl"');
  mock('docker','echo "$*" >> "$HOME/docker"; if [ "$1" = build ]; then cat >/dev/null; fi');
  mock('wget','cp "$HOME/out/dt-worker-linux-x64.tar.gz" "$2"');
  mock('curl',`cat >/dev/null; if [ ! -f "$HOME/unhealthy" ]; then echo '{"laptopNetwork":true}'; fi`);
  mock('sleep',':');
  mock('flock',':');
  if(process.platform==='darwin'){
    mock('sha256sum','exec /usr/bin/shasum -a 256 "$@"');
    mock('mv','if [ "$1" = -Tf ]; then shift; exec /bin/mv -fh "$@"; else exec /bin/mv "$@"; fi');
  }
  function release(tag){
    fs.writeFileSync(worker,tag);
    execFileSync(process.execPath,[path.join(__dirname,'worker-release.cjs'),tag,worker,out]);
  }
  function install(args=[],ok=true){
    const r=spawnSync('/bin/sh',['-s','--',...args],{env:{HOME:home,PATH:bin+':/usr/bin:/bin:/usr/local/bin'},
      input:fs.readFileSync(path.join(out,'install_worker.sh')),encoding:'utf8',timeout:15000});
    assert.equal(r.status,ok?0:1,r.stderr);
  }
  const read=name=>fs.readFileSync(path.join(home,'.local/share/dev-tool',name),'utf8');
  release('v1');install();
  assert.equal(read('current/dt-worker'),'v1');
  const key=read('worker.key');
  assert.match(key,/^[a-f0-9]{64}\n$/);
  assert.throws(()=>read('.env.webui'));
  install(['--webui']);
  assert.match(fs.readFileSync(path.join(home,'docker'),'utf8'),/compose -p dt-personal .*up -d/);
  const ui=read('.env.webui');
  install(['--webui']);
  assert.equal(read('.env.webui'),ui);
  assert.equal(read('worker.key'),key);
  release('v2');
  fs.appendFileSync(path.join(out,'dt-worker-linux-x64.tar.gz'),'invalid');
  install([],false);assert.equal(read('current/dt-worker'),'v1');
  release('v2');
  fs.writeFileSync(path.join(home,'unhealthy'),'');
  install([],false);assert.equal(read('current/dt-worker'),'v1');
  fs.unlinkSync(path.join(home,'unhealthy'));
  install();assert.equal(read('current/dt-worker'),'v2');
});
