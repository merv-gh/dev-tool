const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {sources,pack,builder,build} = require('./windows-build.cjs');

test('only Rust inputs enter the Docker tar stream',()=>{
  const files = sources(__dirname);
  for (const f of ['windows.Dockerfile','Cargo.lock','src/reporter.cjs','src/bin/dt-worker.rs','src/bin/dt.rs'])
    assert(files.has(f),f);
  for (const f of files.keys())
    assert(/^(?:Cargo\.(?:toml|lock)|windows\.Dockerfile|(?:webui|worker)\.env\.example|config\.example\.json|src\/(?:[\w/-]+\.rs|reporter\.cjs|worker-cache\.gradle))$/.test(f),f);
  const names = execFileSync('tar',['-tf','-'],{input:pack(files),encoding:'utf8'}).trim().split(/\r?\n/);
  assert.deepEqual(names,[...files.keys()]);
});

test('Docker uses an explicit host with no forwarding or a local daemon',()=>{
  const [cmd,args] = builder('pc','dev@pc.example');
  assert.equal(cmd,'ssh');
  assert.equal(args.at(-2),'dev@pc.example');
  for (const option of ['ClearAllForwardings=yes','ForwardAgent=no','StrictHostKeyChecking=yes'])
    assert(args.includes(option));
  assert.equal(args.at(-1),['docker',...builder('docker')[1]].join(' '));
  assert.deepEqual(builder('pc','-',__filename)[1].slice(-4,-1),['-F',__filename,'dt-lab']);
  for (const bad of ['-option@pc','a@x;exit','user@host -p 123','a@h\n']) assert.throws(()=>builder('pc',bad));
});

test('publish both executables atomically, reuse unchanged builds and reject corruption',t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'dt windows test '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const pe = Buffer.alloc(256);
  pe.write('MZ');
  pe.writeUInt32LE(128,60);
  pe.writeUInt32LE(0x4550,128);
  pe.writeUInt16LE(0x8664,132);
  pe.writeUInt16LE(0x20b,152);
  const input = new Map([['Cargo.lock',Buffer.from('first')]]);
  const compile = ()=>pack(new Map([['dt.exe',pe],['dt-worker.exe',pe]]));
  const first = build(root,input,compile);
  assert.equal(build(root,input,assert.fail),first);
  fs.appendFileSync(path.join(root,'target',first,'dt-worker.exe'),'corrupted');
  assert.throws(()=>build(root,input,assert.fail),/changed/);
  input.set('Cargo.lock',Buffer.from('updated'));
  assert.throws(()=>build(root,input,()=>pack(new Map([['dt.exe',pe],['dt-worker.exe',Buffer.alloc(256)]]))),/x64/);
  assert.deepEqual(fs.readdirSync(path.join(root,'target')),[first]);
  assert.notEqual(build(root,input,compile),first);
});
