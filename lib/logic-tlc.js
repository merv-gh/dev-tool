const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
function diagnostics(){const c=require('./config').load().raw.formal||{},jar=c.tlcJar||process.env.DT_TLC_JAR,sha=c.tlcSha256||process.env.DT_TLC_SHA256;if(!jar||!sha)return {available:false,reason:'Configure formal.tlcJar and formal.tlcSha256 (or DT_TLC_JAR/DT_TLC_SHA256). Built-in finite graph exploration and TLA+ export need no Java.'};if(!/^[a-f0-9]{64}$/.test(sha)||!fs.existsSync(jar))return {available:false,reason:'TLC jar or SHA256 is invalid'};const stat=fs.statSync(jar);if(!stat.isFile()||stat.size>32*1024*1024||crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex')!==sha)return {available:false,reason:'TLC jar does not match the configured SHA256'};return {available:true,jar,sha,java:c.java||'java'};}
async function run(model,{mode='check',coverage=true,seed=1,steps=100,traces=10,timeoutMs=30000}={}){
 const M=require('./logic-model'),sample=M.explore(model,{mode,coverage,seed,steps,traces});
 const checked=await execute('LogicModel',sample.export,{mode,coverage,seed,steps,traces,timeoutMs});
 return {...sample,...checked,coverage:coverage?{...sample.coverage,meaning:'Finite graph traversal overlay; TLC action coverage is separate in checker.output. Simulation overlays use this tool seed, not the TLC random generator.'}:null};
}
function checkCoverage(check){
 return execute('FeatureCoverage',require('./feature-coverage').specification(check),{mode:'check',timeoutMs:30000});
}
// Only the two internal generators can supply specification text.
async function execute(name,exp,{mode,coverage,seed,steps,traces,timeoutMs}){
 const cfg=diagnostics();if(!cfg.available)throw Object.assign(Error(cfg.reason),{code:'DT_TLC_UNAVAILABLE',statusCode:503});if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>120000)throw Object.assign(Error('TLC timeout must be 1000..120000 ms'),{code:'DT_ARGUMENT_INVALID',statusCode:400});
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-tlc-'));fs.writeFileSync(path.join(dir,name+'.tla'),exp.module);fs.writeFileSync(path.join(dir,name+'.cfg'),exp.config);
 try{
  // SANY extracts standard modules such as Naturals.tla to java.io.tmpdir.
  // Concurrent checks must not delete each other's extracted modules.
  const args=['-Xmx256m','-XX:+UseParallelGC','-Djava.io.tmpdir='+path.resolve(dir),'-cp',path.resolve(cfg.jar),'tlc2.TLC','-workers','1','-config',name+'.cfg','-metadir',path.join(dir,'states'),'-cleanup'];if(coverage)args.push('-coverage','1');if(mode==='simulate')args.push('-simulate','num='+traces,'-depth',String(steps),'-seed',String(seed));args.push(name);
  const result=await new Promise((resolve,reject)=>{const child=require('node:child_process').spawn(cfg.java,args,{cwd:dir,env:require('./utf8').environment({PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME}),stdio:['ignore','pipe','pipe']});require('./trace').child(child);let output='',bytes=0,clipped=false,timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeoutMs);const collect=chunk=>{bytes+=chunk.length;if(bytes>1024*1024){clipped=true;child.kill('SIGKILL');return;}output+=chunk.toString('utf8');};child.stdout.on('data',collect);child.stderr.on('data',collect);child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,output,clipped,timedOut});});});require('./execution').check();
  const ok=result.code===0&&!result.clipped&&!result.timedOut;
  return {engine:'TLC',status:ok?(mode==='check'?'checked':'sampled'):/Invariant .* is violated|Deadlock reached/.test(result.output)?'violated':'incomplete',complete:ok&&mode==='check',checker:{sha256:cfg.sha,exitCode:result.code,signal:result.signal,timeout:result.timedOut,truncated:result.clipped,output:require('./redact').clean(result.output)}};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={diagnostics,run,checkCoverage};
