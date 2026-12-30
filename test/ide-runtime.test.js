const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {prepare}=require('../extensions/vscode/package-runtime.cjs');
const {install,assets,platform}=require('../extensions/vscode/runtime.cjs');

async function fixture(t){
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt install '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const pkg=path.join(root,'package.json');
  fs.writeFileSync(pkg,'{}');
  for(const name of Object.values(assets))fs.writeFileSync(path.join(root,name),name);
  await prepare(root,'--release',root,'v1.2.3');
  const manifest=JSON.parse(fs.readFileSync(pkg)).devToolRuntime;
  assert.equal(Object.keys(manifest.assets).length,4);
  return {manifest,storage:root,extension:root,signal:new AbortController().signal};
}
const asset=assets[platform];
test('tagged VSIX downloads and verifies only the host binary, then uses its offline cache',{skip:!asset},async t=>{
  const options=await fixture(t);
  const remote=t.mock.method(global,'fetch',async url=>{
    assert.equal(url,'https://github.com/merv-gh/dev-tool/releases/download/v1.2.3/'+asset);
    return new Response(asset);
  });
  const exe=await install(options);
  assert.equal(fs.readFileSync(exe,'utf8'),asset);
  if(process.platform!=='win32')assert.equal(fs.statSync(exe).mode&0o777,0o700);
  assert.equal(await install(options),exe);
  assert.equal(remote.mock.callCount(),1);
  fs.writeFileSync(exe,'tampered');
  assert.equal(await install(options),exe);
  assert.equal(remote.mock.callCount(),2);
  assert.equal(fs.readFileSync(exe,'utf8'),asset);
});
test('failed or corrupt downloads never leave an executable or a partial file',{skip:!asset},async t=>{
  const options=await fixture(t);
  const dir=path.join(options.storage,'bin',options.manifest.assets[asset].sha256);
  const remote=t.mock.method(global,'fetch',async()=>new Response('x'.repeat(asset.length)));
  await assert.rejects(install(options),/checksum/);
  remote.mock.mockImplementation(async()=>new Response(asset+'x'));
  await assert.rejects(install(options),/expected size/);
  remote.mock.mockImplementation(async()=>new Response('missing',{status:404}));
  await assert.rejects(install(options),/404/);
  assert.deepEqual(fs.readdirSync(dir),[]);
  options.manifest.tag='../bad';
  await assert.rejects(install(options),/metadata/);
  delete options.manifest.assets[asset];
  await assert.rejects(install(options),/no dt/);
  assert.equal(remote.mock.callCount(),3);
});
test('offline VSIX verifies the packaged binary without contacting GitHub',{skip:!asset},async t=>{
  const options=await fixture(t);
  options.manifest.offline=true;
  const dir=path.join(options.extension,'runtime');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,asset),asset);
  t.mock.method(global,'fetch',()=>assert.fail('unexpected download'));
  assert.equal(fs.readFileSync(await install(options),'utf8'),asset);
});
test('Windows offline packaging embeds the selected x64 executable even on a different build host',async t=>{
  const {storage}=await fixture(t);
  const asset=assets['win32-x64'];
  await prepare(storage,'--offline','win32-x64',path.join(storage,asset));
  const pkg=JSON.parse(fs.readFileSync(path.join(storage,'package.json')));
  assert.equal(pkg.devToolRuntime.offline,true);
  assert.deepEqual(Object.keys(pkg.devToolRuntime.assets),[asset]);
  assert.equal(fs.readFileSync(path.join(storage,'runtime',asset),'utf8'),asset);
  await assert.rejects(prepare(storage,'--offline','win32-arm64',path.join(storage,asset)),/PLATFORM/);
});
