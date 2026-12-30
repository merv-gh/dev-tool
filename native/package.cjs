// Bundle the already built executables with the existing, source-matched runtime.
// No DT_HOME or user configuration is ever included.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const [bin, out] = process.argv.slice(2);
assert(bin && out, 'node native/package.cjs BIN_DIRECTORY NEW_DIRECTORY');
const windows = fs.existsSync(path.join(bin, 'dt.exe'));
fs.mkdirSync(out);
function copy(source, destination=source) {
  assert(fs.lstatSync(source).isFile(), 'Expected a regular release file');
  const dest=path.join(out,destination);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
}
for(const command of ['dt','dt-worker']){
  const name=command+(windows?'.exe':'');
  copy(path.join(bin,name),name);
}
// A developer may have run a server directly in dist/. Never bundle local
// configuration, runtime caches or symlinks alongside the tracked assets.
const assets=execFileSync('git',['ls-files','-z','--','dist/'],{encoding:'utf8'}).split('\0').filter(Boolean);
assert(assets.includes('dist/dt.js'), 'Build packages from a Git checkout');
for (const file of assets) {
  assert(!/(^|\/)(?:\.env[^/]*|config\.json|envs\.json|cache|work|\.dt-worker|pc-setup)(?:\/|$)/i.test(file));
  assert.equal(path.relative(fs.realpathSync('.'),fs.realpathSync(file)),path.normalize(file), 'Release assets cannot be symlinks');
  copy(file);
}
for (const item of ['executor','executor.ps1','LICENSE','.dockerignore','dev/JoernSession.scala','dev/semantic.Dockerfile','dev/compile-joern.js','native/compose.semantic.yml','native/connect.cjs','native/session.cjs','lib/home-env.js','native/model-setup.cjs','native/model-provider.sh','native/provision-worker.sh','native/compose.pc.yml','native/compose.images.yml','native/network.Dockerfile','native/config.example.json','native/src/worker-cache.gradle',
  'native/laptop.env.example','native/worker.env.example','native/webui.env.example','native/smoke.cjs','native/paired-smoke.cjs','native/webui-smoke.py',
  'docs/native-executor.md','docs/research/native-executor-review.md','docs/rust-executor.md','docs/research/rust-executor-parity.csv']) copy(item);
fs.writeFileSync(path.join(out,'README.txt'),[
 'dt native executor preview',
 'Requires Node.js 22.5+ (24 recommended), Git and OpenSSH.',
 'Read docs/native-executor.md for pairing instructions.',
 windows?'For an existing pairing run .\\executor.ps1 from this folder.':'Run ./executor connect to reconnect.',
 windows?'First connection uses .\\executor.ps1 -SourceHome FOLDER -Pc USER@HOST.':'First connection uses ./executor connect FOLDER USER@HOST.',
 'Run '+(windows?'node native/smoke.cjs':'./executor smoke')+' for a temporary local test.',
 'This is a preview package without trusted publisher signing.',
 ''
].join('\n'));
