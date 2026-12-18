// Isolated local demo. No existing dt home, service or database is used.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {createInterface}=require('node:readline');
const {setTimeout:delay}=require('node:timers/promises');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-sql-'));
const root=path.resolve(__dirname,'../..');
const {PG_BIN='',JOERN_CLI,JDBC_JAR,MCP_CLI}=process.env;
const secret=()=>randomBytes(24).toString('hex');
const cleanup=[];
let closing=false;
async function close(){
  if(closing)return;
  closing=true;
  for(const stop of cleanup.reverse())try{await stop();}catch(e){console.error(e.message);}
  fs.rmSync(home,{recursive:true,force:true,maxRetries:3});
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>close().finally(()=>process.exit()));
const command=(name,args,opts={})=>execFileSync(name,args,{encoding:'utf8',...opts}).trim();
function child(name,args,extra={},log=false){
  const proc=spawn(name,args,{cwd:home,env:{PATH:process.env.PATH,HOME:os.homedir(),LC_ALL:'C',...extra},stdio:['ignore','pipe',log?'pipe':'inherit']});
  const done=once(proc,'exit');
  cleanup.push(async()=>{
    if(proc.exitCode!==null||proc.signalCode)return;
    proc.kill('SIGTERM');
    const timer=setTimeout(()=>proc.kill('SIGKILL'),5000);
    try{await done;}finally{clearTimeout(timer);}
  });
  return proc;
}
async function port(){
  const s=net.createServer().listen(0,'127.0.0.1');
  await once(s,'listening');const p=s.address().port;s.close();return p;
}
async function ready(proc,fn){
  for(let i=0;i<200;i++){
    if(proc.exitCode!==null||proc.signalCode)throw Error('Demo child exited before becoming ready');
    try{if(await fn())return;}catch{}
    await delay(100);
  }
  throw Error('Timed out waiting for demo child');
}

async function database(records){
  const p=await port(),password=secret(),desk=secret();
  const data=path.join(home,'data'),pwfile=path.join(home,'pw');
  fs.writeFileSync(pwfile,password+'\n',{mode:0o600});
  command(path.join(PG_BIN,'initdb'),['-D',data,'-U','bootstrap','--pwfile='+pwfile,'--auth=scram-sha-256','--no-locale','-E','UTF8']);
  fs.unlinkSync(pwfile);
  const pg=child(path.join(PG_BIN,'postgres'),['-D',data,'-p',String(p),'-h','127.0.0.1','-k','','-c','log_line_prefix=%p ','-c','log_min_duration_statement=0'],{},true);
  createInterface({input:pg.stderr}).on('line',line=>{
    records.accept(line);
    if(/^\d+ (FATAL|PANIC|ERROR):/.test(line))console.error(line);
  });
  const sql=require('postgres')('postgres://bootstrap:'+password+'@127.0.0.1:'+p+'/postgres',{max:1,connect_timeout:1});
  try{
    await ready(pg,async()=>await sql`select 1`);
    await sql.unsafe(`
      CREATE SCHEMA sales;
      CREATE TABLE sales.orders(id integer PRIMARY KEY, status text NOT NULL, carrier text NOT NULL, destination text NOT NULL);
      INSERT INTO sales.orders VALUES (42,'In transit','Northern Freight','Helsinki'),(73,'Delivered','Coastal Express','Lisbon');
      CREATE ROLE desk LOGIN PASSWORD '${desk}';
      GRANT USAGE ON SCHEMA sales TO desk;
      GRANT SELECT ON sales.orders TO desk;
      ALTER ROLE desk SET default_transaction_read_only = on;
    `);
  }finally{await sql.end();}
  return {url:'postgres://desk:'+desk+'@127.0.0.1:'+p+'/postgres',env:{DESK_PASSWORD:desk,JDBC_URL:'jdbc:postgresql://127.0.0.1:'+p+'/postgres'}};
}
async function main(){
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_STATE_BACKEND:'legacy',DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_RATE_PER_SEC:'0'});
  console.log('Preparing PostgreSQL and Java in '+home);
  const records=require('./evidence').recorder();
  const db=await database(records);
  const src=path.join(home,'service');
  fs.cpSync(path.join(__dirname,'service'),src,{recursive:true});
  const git=(...args)=>command('git',['-c','core.hooksPath=/dev/null',...args],{cwd:src});
  git('init','-q','-b','main');git('add','Orders.java','order.html');
  git('-c','user.name=Demo','-c','user.email=demo@localhost','commit','-qm','Dispatch service','--no-gpg-sign');
  const sha=git('rev-parse','HEAD');
  const lines=fs.readFileSync(path.join(src,'Orders.java'),'utf8').split('\n');
  const line=needle=>{
    const i=lines.findIndex(l=>l.includes(needle));if(i<0)throw Error('Missing Java source site '+needle);return i+1;
  };
  command('javac',['-g','-d',home,path.join(src,'Orders.java')]);
  const java=child('java',['-cp',home+path.delimiter+JDBC_JAR,'Orders',path.join(src,'order.html')],db.env);
  const [origin]=await Promise.race([once(createInterface({input:java.stdout}),'line'),once(java,'exit').then(()=>{throw Error('Java startup failed');})]);
  const mcpPort=await port();
  const mcp=child(process.execPath,[MCP_CLI,'--host','127.0.0.1','--port',String(mcpPort),'--isolated','--headless','--executable-path',require('playwright').chromium.executablePath(),'--viewport-size','1366,900','--output-dir',path.join(home,'shots'),'--image-responses','allow']);
  mcp.stdout.resume();
  const endpoint='http://localhost:'+mcpPort+'/mcp';
  await ready(mcp,async()=>{const r=await fetch(endpoint,{method:'HEAD'});return !!r.status;});
  const token=secret(),semanticPort=await port(),dtPort=await port();
  const url='http://127.0.0.1:'+dtPort;
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({
    envs:{demo:{postgres:{orders:db.url}}},server:{publicUrl:url},scripts:{starters:false},
    browser:{mcp:endpoint,sites:{desk:{url:origin+'/orders/42'}}},
    semantic:{url:'http://127.0.0.1:'+semanticPort,token}
  }),{mode:0o600});
  console.log('Compiling the dt Joern scripts…');
  const scripts=path.join(root,'vendor/file-projections/joern');
  const hash=require('node:crypto').createHash('sha256').update(JOERN_CLI);
  for(const name of ['dev/compile-joern.js','dev/JoernSession.scala',...fs.readdirSync(scripts).filter(n=>n.endsWith('.sc')).map(n=>path.join(scripts,n))])
    hash.update(fs.readFileSync(path.resolve(root,name)));
  const classes=path.join(root,'work/browser-sql',hash.digest('hex'));
  if(!fs.existsSync(path.join(classes,'scripts.json')))require('../../dev/compile-joern').compile(JOERN_CLI,scripts,classes);
  const worker=require('../../lib/semantic-worker').createWorker({token,classes,data:path.join(home,'cpg'),joern:path.join(JOERN_CLI,'joern'),java:path.join(JOERN_CLI,'javasrc2cpg'),image:'local-joern-4.0.564',parseMemoryMb:2400,queryMemoryMb:1800,queryConcurrency:1});
  worker.server.listen(semanticPort,'127.0.0.1');await once(worker.server,'listening');
  cleanup.push(()=>worker.close());
  cleanup.push(async()=>{
    await require('../../lib/pg').closeAll();
    await require('../../lib/isolate').stop();
    await require('../../lib/observations').close();
    await require('../../lib/state-store').close();
  });
  const [pg]=await require('../../lib/pg').sync('demo');
  if(pg.error)throw Error(pg.error);
  require('../../lib/pgindex').build('demo');
  const repo={project:'DEMO',repo:'orders',ref:'main',sha};
  const index=require('../../lib/codeindex').build(src,'DEMO/orders',repo);
  // JDK HttpServer uses an explicit route, outside the Spring mapping extractor.
  const endpointInfo={method:'GET',path:'/api/orders/{id}',handler:'Orders.lookup',file:'Orders.java',line:line('static String lookup(')};
  require('../../lib/util').writeJson(path.join(home,'passports/orders/passport.json'),{
    service:'orders',env:'demo',repo,codeIndex:index.revisionKey,builtAt:new Date().toISOString(),
    summary:{endpoints:1,tables:{},calls:[]},effective:{endpoints:[endpointInfo],tables:[],calls:[],dbCalls:[]}
  });
  const T=require('../../lib/tools');
  console.log('Indexing Orders.java with Joern at '+sha);
  let result=await T.call('semantic_index',{revisionKey:index.revisionKey,language:'java',waitMs:30000,format:'full'});
  while(result.state==='running')result=await T.call('semantic_index',{job:result.job,waitMs:30000,format:'full'});
  const analysis=result.analyses?.[0]?.id;
  if(!analysis)throw Error(result.error||JSON.stringify(result).slice(0,1000));
  require('../../lib/ui-trace').installSqlObserver(records.observer({origin,sha,line:line('statement.executeQuery()')}));
  const server=require('../../server').start({port:dtPort,host:'127.0.0.1'});
  await once(server,'listening');
  cleanup.push(()=>new Promise(r=>server.close(r)));
  const {session,inspector}=await T.call('api_browser_open',{site:'desk'});
  cleanup.push(()=>T.call('api_browser_close',{session}));
  await T.call('api_browser_action',{session,action:'wait_for',args:{text:'In transit'}});
  const capture=await T.call('api_browser_inspect',{session,save:true,details:true});
  const hit=capture.fields.find(f=>f.text==='In transit')?.matches[0];
  if(!hit)throw Error('Missing browser response match: '+JSON.stringify([capture.network,capture.fields]));
  let trace=await T.call('api_browser_trace',{url:capture.url,saved:capture.screenshot.id,exchange:hit.exchange,pointer:hit.pointer});
  while(trace.state==='running')trace=await T.call('ui_trace',{job:trace.job,waitMs:5000});
  if(!trace.executedSql)throw Error('No executed SQL: '+JSON.stringify(trace));
  if(process.argv.includes('--verify')){
    const rebuilt=await T.call('ui_trace',{id:trace.id,previous:trace.view.split('/').pop(),waitMs:30000});
    require('node:assert/strict').deepEqual(rebuilt.executedSql,trace.executedSql);
  }
  console.log(JSON.stringify({inspector,saved:capture.screenshot.inspector,app:origin+'/orders/42',graph:trace.workbench+'&node='+encodeURIComponent(trace.executedSql.node),analysis,executedSql:trace.executedSql},null,2));
  if(process.argv.includes('--verify')){
    await require('./verify').verify(inspector,path.join(root,'work/browser-sql/screens'));
    await close();
    return;
  }
  console.log('Open '+inspector+' and click In transit → Trace to database. Press Ctrl+C to stop.');
}
main().catch(async error=>{console.error(error);await close();process.exitCode=1;});
