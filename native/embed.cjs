// Bundle only the current platform runtime and tracked distribution. Never package DT_HOME.
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
process.chdir(root);
const assets=execFileSync('git',['ls-files','-z','--','dist/'],{encoding:'utf8'}).split('\0').filter(Boolean);
assert(assets.includes('dist/dt.js'));
const windows=process.platform==='win32';
const source=fs.realpathSync(process.execPath);
const license=[path.dirname(source),path.dirname(path.dirname(source))].map(dir=>path.join(dir,'LICENSE')).find(fs.existsSync);
assert(license && fs.readFileSync(license,'utf8').includes('Node.js'),'Build with an official Node distribution including LICENSE');
const items=[['node'+(windows?'.exe':''),source],['NODE-LICENSE',license],['LICENSE',path.resolve('LICENSE')]];
for(const name of assets){
  assert(!/(^|\/)(?:\.env[^/]*|config\.json|envs\.json|cache|work|\.dt-worker|pc-setup)(?:\/|$)/i.test(name));
  assert.equal(path.relative(fs.realpathSync('.'),fs.realpathSync(name)),path.normalize(name));
  items.push([name,path.resolve(name)]);
}
const manifest=path.resolve('native/target/runtime-assets.rs');
fs.mkdirSync(path.dirname(manifest),{recursive:true});
if(process.env.DT_WORKER_RELEASE){
  const dir=path.resolve(process.env.DT_WORKER_RELEASE);
  const archive='dt-worker-linux-x64.tar.gz', installer='install_worker.sh';
  for(const name of [installer,archive])assert(fs.lstatSync(path.join(dir,name)).isFile());
  const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(dir,archive))).digest('hex');
  assert(fs.readFileSync(path.join(dir,installer),'utf8').includes("sha='"+digest+"'"),'Worker archive and installer must match');
  const bundle=path.join(path.dirname(manifest),'worker.tar');
  // GNU tar on Git for Windows treats drive letters in archive paths as remote hosts.
  const fd=fs.openSync(bundle,'w');
  try{
    execFileSync('tar',[...(process.platform==='darwin'?['--no-xattrs']:[]),'-cf','-',installer,archive],
      {cwd:dir,stdio:['ignore',fd,'inherit'],env:{...process.env,COPYFILE_DISABLE:'1'}});
  }finally{fs.closeSync(fd);}
  items.push(['worker.tar',bundle]);
}
fs.writeFileSync(manifest,'&[\n'+items.map(([dest,src])=>'('+JSON.stringify(dest)+',include_bytes!('+JSON.stringify(src)+')),').join('\n')+'\n]\n');
execFileSync('cargo',['build','--manifest-path','native/Cargo.toml','--locked','--features','embedded','--bin','dt',
  ...(process.argv.includes('--debug')?[]:['--release'])],{stdio:'inherit',env:{...process.env,DT_EMBED_MANIFEST:manifest}});
