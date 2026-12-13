// Loaded in actual node:test children (and their workers), never in production.
const fs=require('node:fs'),path=require('node:path'),{threadId}=require('node:worker_threads');
const root=path.resolve(__dirname,'..'), file=path.relative(root,process.argv[1]||'').split(path.sep).join('/');
// Isolated test fixtures can clear DT_* after preload. Keep the runner's output path.
const coverageDir=process.env.DT_COVERAGE_DIR;
if(coverageDir && /^test\/.+\.test\.js$/.test(file) && !['test/state-machine.test.js','test/coverage.test.js'].includes(file)) {
 const counts=new Map();
 require('../lib/state-machine').observe(event=>{
  if(!['transition','rejected'].includes(event.kind))return;
  const key=JSON.stringify([event.machine,event.from,event.to,event.kind]);counts.set(key,(counts.get(key)||0)+1);
 });
 process.once('exit',()=>{
  const rows=[...counts].map(([key,hits])=>{const [machine,from,to,kind]=JSON.parse(key);return{machine,from,to,kind,hits};});
  fs.mkdirSync(coverageDir,{recursive:true});
  fs.writeFileSync(path.join(coverageDir,process.pid+'-'+threadId+'.json'),JSON.stringify({file,rows}));
 });
}
