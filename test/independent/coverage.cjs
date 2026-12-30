const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {fileURLToPath} = require('node:url');
const assert = require('node:assert/strict');

function count(hit,total) {
  return {hit,total,percent:Math.round(hit/total*1000)/10};
}

// V8 offsets and JS string indices are both UTF-16. Attribute function entries
// to the module banners inserted by esbuild. No vendor functions in the totals.
function javascript(home,root) {
  const dir=path.join(home,'v8');
  const bundle=path.join(root,'dist','dt.js');
  const real=fs.realpathSync(bundle);
  const functions=new Map();
  for (const file of fs.readdirSync(dir).filter(name=>name.endsWith('.json'))) {
    const scripts=JSON.parse(fs.readFileSync(path.join(dir,file))).result;
    const script=scripts.find(x=>x.url.startsWith('file:') && fileURLToPath(x.url)===real);
    if(!script) continue;
    for (const fn of script.functions) {
      const r=fn.ranges[0], key=r.startOffset+'-'+r.endOffset;
      if (!functions.has(key) || r.count>0) functions.set(key,r);
    }
  }
  assert(functions.size,'No packaged server coverage');
  const source=fs.readFileSync(bundle,'utf8');
  const banners=[...source.matchAll(/^\/\/ (\S+\.(?:js|json|cjs|mjs))$/gm)];
  const groups={};
  let index=0;
  for (const {startOffset,count} of [...functions.values()].sort((a,b)=>a.startOffset-b.startOffset)) {
    while (banners[index+1]?.index<=startOffset) index++;
    const name=banners[index][1];
    if(!/^(?:lib\/.*|cli|server)\.js$/.test(name) || startOffset<banners[0].index) continue;
    const group=groups[name]??={hit:0,total:0};
    group.total++;
    if (count>0) group.hit++;
  }
  const modules=Object.entries(groups);
  const sum=entries=>count(entries.reduce((n,[,v])=>n+v.hit,0),entries.reduce((n,[,v])=>n+v.total,0));
  assert(groups['lib/catalog-store.js'].hit,'No catalog reader thread coverage');
  assert(modules.length>100,'Unexpected module markers');
  return {functions:sum(modules),selected:Object.fromEntries(modules.filter(([name])=>
    /^lib\/(access|config|test-targets|native-runner|native-catalog|testrun|catalog-store|catalog|results|tools|chat-context|workspace|jobs)\.js$/.test(name))
    .map(([name,v])=>[name,count(v.hit,v.total)]))};
}

function rust(home,root,bin,worker) {
  const files=fs.readdirSync(home).filter(f=>f.endsWith('.profraw')).map(f=>path.join(home,f));
  assert(files.length,'No raw LLVM profiles');
  if (worker && process.platform==='darwin') assert(files.length>=2,'Missing worker profile');
  const sys=execFileSync('rustc',['--print','sysroot'],{encoding:'utf8'}).trim();
  const host=/^host: (.+)$/m.exec(execFileSync('rustc',['-vV'],{encoding:'utf8'}))[1];
  const llvm=path.join(sys,'lib','rustlib',host,'bin');
  const profile=path.join(home,'merged.profdata');
  execFileSync(path.join(llvm,'llvm-profdata'),['merge','-sparse',...files,'-o',profile]);
  const objects=[path.join(bin,'dt')];
  if(worker && process.platform==='darwin') objects.push('-object',path.join(bin,'dt-worker'));
  const raw=execFileSync(path.join(llvm,'llvm-cov'),['export','-summary-only',...objects,
    '-instr-profile='+profile,'-ignore-filename-regex=/.cargo/|/rustc/|/target/'],{cwd:path.join(root,'native')});
  const rows=JSON.parse(raw).data[0].files.filter(f=>f.filename.includes('/native/src/'));
  assert(rows.length>10,'No native source coverage');
  const sum=key=>count(rows.reduce((n,r)=>n+r.summary[key].covered,0),rows.reduce((n,r)=>n+r.summary[key].count,0));
  const lines=Object.fromEntries(rows.map(({filename,summary:s})=>[filename.split('/native/src/')[1],count(s.lines.covered,s.lines.count)]));
  assert(lines['catalog/index.rs'].hit && lines['catalog/results/operations.rs'].hit,'Native reader was not exercised');
  if(objects.length>1) assert(lines['worker.rs'].hit,'Worker was not measured');
  return {binaries:objects.filter(o=>o!=='-object').map(o=>path.basename(o)),functions:sum('functions'),lines:sum('lines'),files:lines};
}
module.exports=({home,root,bin,old,worker})=>({
  javascript:javascript(home,root),...(!old && {rust:rust(home,root,bin,worker)})
});
