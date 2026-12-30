const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {seed} = require('./fixtures.cjs');
const contracts = require('./contracts.cjs');

async function available(port=0) {
  const listener=net.createServer().listen(port,'127.0.0.1');
  await once(listener,'listening');
  const selected=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return selected;
}

async function exercise(mode,root,bin,home) {
  const worker=mode==='worker', old=mode==='node';
  const fixture=seed(home,worker);
  if (worker) for (const p of [4001,4101,4201]) await available(p);
  const port=await available();
  const url='http://127.0.0.1:'+(worker?4001:port)+'/mcp';
  const env = {
    PATH:process.env.PATH,HOME:home,TMPDIR:home,DT_HOME:home,DT_CACHE_DIR:fixture.cache,
    DT_PORT:String(port),DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_WORK_DIR:path.join(home,'work'),
    GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'example@example.invalid',
    GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'example@example.invalid'
  };
  fs.symlinkSync(path.join(root,'dist'),path.join(home,'dist'),'dir');
  if (process.env.MEASURE) {
    env.NODE_V8_COVERAGE=path.join(home,'v8');
    env.NODE_OPTIONS='--require '+JSON.stringify(path.join(__dirname,'flush.cjs'));
    env.LLVM_PROFILE_FILE=path.join(home,process.platform==='darwin'?'%p-%c.profraw':'%p.profraw');
  }
  let interrupted=false;
  let proc,exited,logs='',seq=0,schemas;
  const call=async(name,args,{account='lab-ui',story='desk'}={})=>{
    if(interrupted) throw Error('Interrupted');
    const token=fixture.tokens[account];
    const r=await fetch(url,{method:'POST',signal:AbortSignal.timeout(60000),
      headers:{'content-type':'application/json','x-dt-story':story,...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify({jsonrpc:'2.0',id:++seq,method:name?'tools/call':'tools/list',params:name?{name,arguments:args}:{}})});
    const text=await r.text();
    const reject=message=>{throw Object.assign(Error(message),{rejection:true})};
    if (!r.ok) {
      if(r.status>=500) throw Error('HTTP '+r.status);
      reject('HTTP '+r.status+' '+text.slice(0,200));
    }
    const {result,error}=JSON.parse(text);
    if(error || result?.isError) reject(error?.message||result.content[0].text);
    if(!name) return result.tools;
    return JSON.parse(result.content[0].text);
  };
  const cases={};
  const touched=new Set();
  const invoke=(name,...args)=>{if(name)touched.add(name);return call(name,...args)};

  const check=async(label,expected,fn)=>{
    if(interrupted) throw Error('Interrupted');
    if(Object.hasOwn(cases,label)) throw Error('Repeated check: '+label);
    let actual;
    try { actual=await fn(); }
    catch (e) { actual={error:e.message.slice(0,260)}; }
    cases[label]=isDeepStrictEqual(actual,expected)?'pass':{expected,actual};
    if (cases[label]!=='pass') console.error(mode,label,JSON.stringify(cases[label]).slice(0,450));
  };
  function interrupt() {
    interrupted=true;
    if(proc?.pid && proc.exitCode===null && !proc.signalCode) proc.kill('SIGINT');
  }
  async function start() {
    if(interrupted) throw Error('Interrupted');
    proc=spawn(old?process.execPath:path.join(bin,'dt'),old?['dist/dt.js','serve','--port',String(port)]:['up'],
      {env,cwd:home,stdio:['ignore','ignore','pipe'],detached:true});
    proc.stderr.on('data',chunk=>{logs=(logs+chunk).slice(-2000)});
    exited=once(proc,'close');
    if(!proc.pid) await exited;
    for(let i=0;;i++) {
      if (interrupted || proc.exitCode!==null || proc.signalCode) throw Error('Server exited: '+logs);
      try { await call('test_targets',{});break; }
      catch(e) { if(i>=100) throw Error(e.message+' '+logs); }
      await delay(100);
    }
  }
  async function stop() {
    try {
      if(!interrupted && process.env.MEASURE && proc.exitCode===null && !proc.signalCode) {
        fs.writeFileSync(path.join(home,'flush'),'');
        for(let i=0;!fs.existsSync(path.join(home,'flushed')) || fs.readdirSync(home).some(f=>f.startsWith('flush-'));i++){
          if(i>150) throw Error('V8 coverage was not flushed');
          await delay(50);
        }
      }
    } finally {
      if(proc.pid && proc.exitCode===null && !proc.signalCode) proc.kill('SIGINT');
      const timer=setTimeout(()=>{if(proc.pid)try{process.kill(-proc.pid,'SIGKILL')}catch{}},5000);
      await exited;
      clearTimeout(timer);
      for(const file of ['flush','flushed']) fs.rmSync(path.join(home,file),{force:true});
    }
  }
  async function restart() {
    await stop();
    await delay(350);
    await start();
  }
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  try {
    await start();
    const tools=await call(null);
    schemas=Object.fromEntries(tools.map(t=>[t.name,{
      digest:createHash('sha256').update(JSON.stringify(t.inputSchema)).digest('hex'),
      keys:Object.keys(t.inputSchema.properties||{})
    }]));
    await contracts({call:invoke,worker,fixture,check,restart});
  } finally {
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',interrupt);
    if(proc) await stop();
  }
  if(interrupted) throw Error('Interrupted');
  if (/LLVM Profile Error/.test(logs)) throw Error(logs);
  const total=Object.keys(cases).length, passed=Object.values(cases).filter(v=>v==='pass').length;
  console.error(mode,passed+'/'+total);
  const coverage=process.env.MEASURE?require('./coverage.cjs')({home,root,bin,old,worker}):undefined;
  return {total,passed,cases,coverage,schemas,registered:Object.keys(schemas).length,called:[...touched].sort()};
}

async function main() {
  const [base,candidate,bin]=process.argv.slice(2).map(p=>path.resolve(p));
  if(!bin) throw Error('Usage: node run.cjs BASE_ROOT NATIVE_ROOT BINARY_DIRECTORY');
  const revision=cwd=>fs.existsSync(path.join(cwd,'revision'))?fs.readFileSync(path.join(cwd,'revision'),'utf8').trim():execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
  const output={base:revision(base),candidate:revision(candidate),nodeVersion:process.version,platform:process.platform};
  const structure=require('./structure.cjs');
  output.structure={base:structure(base,true),candidate:structure(candidate,false)};
  if(process.env.MEASURE)output.rustVersion=execFileSync('rustc',['--version'],{encoding:'utf8'}).trim();
  for (const mode of ['node','laptop','worker']) {
    const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-compare-'));
    try {
      output[mode]=await exercise(mode,mode==='node'?base:candidate,bin,home);
      if(output[mode].passed!==output[mode].total) process.exitCode=1;
    } finally { fs.rmSync(home,{recursive:true,force:true,maxRetries:3}); }
  }
  for(const mode of ['laptop','worker']){
    const first=output.node.schemas, second=output[mode].schemas;
    output[mode].schemaDiff={
      added:Object.keys(second).filter(k=>!first[k]),
      removed:Object.keys(first).filter(k=>!second[k]),
      changed:Object.keys(first).filter(k=>second[k] && second[k].digest!==first[k].digest),
      testRunAdded:second.test_run.keys.filter(k=>!first.test_run.keys.includes(k)),
      testRunRemoved:first.test_run.keys.filter(k=>!second.test_run.keys.includes(k))
    };
  }
  for(const mode of ['node','laptop','worker']) delete output[mode].schemas;
  output.differences=Object.keys(output.node.cases).filter(k=>
    !isDeepStrictEqual(output.node.cases[k],output.laptop.cases[k]) ||
    !isDeepStrictEqual(output.node.cases[k],output.worker.cases[k]));
  console.log(JSON.stringify(output,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=2});
