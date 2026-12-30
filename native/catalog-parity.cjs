// Exercise the real authenticated MCP path against a separate Node oracle.
// Generated data only. SQLite access to the catalog in the compatibility
// child is disabled so accidentally bypassing Rust cannot make this test pass.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-reads-'));
const cache=path.join(home,'other cache');
Object.assign(process.env,{DT_HOME:home,DT_CACHE_DIR:cache,DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_PORT:'14888'});
for(const key of ['DT_RUST_CATALOG_TOKEN','DT_RUST_CATALOG_URL','DT_SECURITY_PROFILE','DT_CONFIG_DIR'])delete process.env[key];
const token=randomBytes(32).toString('hex');
const local=process.argv.includes('--local');
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({
  envs:{dev:{},old:{},private:{}},tools:{enable:['all']},
  browser:{sites:{shop:{url:'https://shop.example/',description:'Refund details'}}},
  server:{securityProfile:'team',accessTokens:[{id:'owner',role:'user',token,envs:['dev','old']}]},
  execution:local?undefined:{workers:{lab:{transport:'trusted-local'}}}
}));
const S=require('../lib/catalog-store');
const tools=require('../lib/tools');
const edge={db:'orders',target:'sales.orders',user:'order-service',userKind:'service',role:'write'};
function publish(lines,signature,edges){
 const w=S.writer('dev',signature,'usage-'+signature);
 try{
  for(const e of edges)w.edge(e);
  w.finishEdges();
  for(const line of lines)w.line(line);
  return w.commit();
 }catch(e){w.abort();throw e}
}
let child,seq=0,passed=0;
async function call(name,args,headers={'x-dt-story':'compare'}){
 const resp=await fetch('http://127.0.0.1:'+(local?'14888':'4001')+'/mcp',{method:'POST',
  headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},
  body:JSON.stringify({id:++seq,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(30000)});
 const body=await resp.json();
 if(!body.result||body.result.isError)throw Error(body.result?.content?.[0]?.text || JSON.stringify(body));
 const value=JSON.parse(body.result.content[0].text);
 // MCP adds presentation hints and wraps array results into an object.
 if(value?.modelContext){
   delete value.modelContext;
   if(name==='find')return value.result;
 }
 return value;
}
async function compare(name,args){
 const expected=await tools.call(name,args);
 const actual=await call(name,args);
 assert.deepEqual(actual,JSON.parse(JSON.stringify(expected)),name+' '+JSON.stringify(args));
 passed++;
 return actual;
}
async function main(){
 const lines=['pg orders sales.first ~1: id int | used by: svc refund(read)',
  'pg orders sales.refund ~2: имя text','kafka refund.created 2: id','pg orders sales.other ~1: id int',
  'api shop GET /refund [code] shop.example','site shop https://old.example/ # refund'];
 const first=publish(lines,'one',[edge,{...edge,user:'report-service',role:'read'}]);
 fs.writeFileSync(path.join(cache,'dev','catalog.txt'),lines.join('\n')+'\n');
 fs.mkdirSync(path.join(cache,'old'));
 fs.writeFileSync(path.join(cache,'old','catalog.txt'),lines.join('\n'));
 fs.writeFileSync(path.join(cache,'routes.json'),JSON.stringify({routes:{one:{host:'shop',method:'GET',path:'/refund',count:3,statuses:{200:3}}}}));
 const preload=path.join(home,'oracle-guard.cjs');
 fs.writeFileSync(preload,`const sqlite=require('node:sqlite');
   const fs=require('node:fs'),path=require('node:path');
   for(const name of ['openSync','readFileSync']){
     const original=fs[name];
     fs[name]=function(file,...args){
       if(typeof file==='string' && path.dirname(file)===path.join(process.env.DT_CACHE_DIR,'results') && file.endsWith('.json'))throw Error('retained read in JS');
       return original.call(this,file,...args);
     };
   }
   sqlite.DatabaseSync=class extends sqlite.DatabaseSync {
    constructor(file,...options){
     if(require('node:path').basename(String(file))==='catalog.sqlite')throw Error('catalog read in JS');
     super(file,...options);
    }
   };`);
 const bin=path.resolve(__dirname,'target',process.env.DT_BUILD_PROFILE || 'debug',process.platform==='win32'?'dt.exe':'dt');
 child=spawn(bin,['up'],{stdio:'inherit',env:{...process.env,NODE_OPTIONS:'--require "'+preload.split(path.sep).join('/')+'"'}});
 for(let i=0;i<80;i++){
  try{await call('test_targets',{});break}
  catch(e){if(i===79||child.exitCode!==null)throw e;await delay(200)}
 }
 for(const env of ['dev','old']){
  for(const q of ['refund','pg: id','PG: ИмЯ','kafka: refund','api: refund','site: refund','no_such_order','pg: kafka: id']){
   await compare('find',{env,q,limit:4});
   await compare('catalog_search',{env,q,limit:2});
  }
  await compare('catalog_usage',{env,object:'orders:sales.orders'});
  await compare('catalog_usage',{env,object:'order-service',direction:'uses'});
 }
 const page=await compare('catalog_search',{env:'dev',q:'refund',limit:1});
 assert(page.nextCursor);
 const usage=await compare('catalog_usage',{env:'dev',object:'orders',limit:1});
 assert(usage.nextCursor);
 const second=publish(['pg orders sales.refund ~4: id int','kafka refund.done 2: id'],'two',[]);
 assert.notEqual(first.generation,second.generation);
 await compare('catalog_search',{env:'dev',q:'refund',limit:1,cursor:page.nextCursor});
 await compare('catalog_usage',{env:'dev',object:'orders',limit:1,cursor:usage.nextCursor});
 await compare('catalog_search',{env:'dev',generation:first.generation});
 await compare('catalog_search',{env:'dev'});
 await compare('catalog_usage',{env:'dev',object:'sales.orders'});
 await assert.rejects(call('catalog_search',{env:'dev',q:'another',cursor:page.nextCursor}),/Cursor/);
 await assert.rejects(call('catalog_search',{env:'dev',generation:'removed'}),/unavailable/);
 await assert.rejects(call('catalog_search',{env:'old',generation:first.generation}),/no retained/);
 await assert.rejects(call('find',{env:'private',q:'hidden'}),/principal|denied|available|allowed value|enum/i);
 fs.rmSync(path.join(cache,'routes.json'));
 await compare('find',{env:'dev',q:'refund'});
 await Promise.all(Array.from({length:8},(_,i)=>compare('catalog_search',{env:'dev',q:i%2?'refund':'id'})));
 await require('./results-parity.cjs')(call,cache);
 console.log('Native catalog parity passed for '+passed+' comparisons and four denied requests');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
 if(child && child.exitCode===null){const closed=once(child,'close');child.kill('SIGINT');await closed}
 await require('../lib/observations').close();
 await require('../lib/telemetry').shutdown();
 await require('../lib/isolate').stop();
 // The oracle persists call history on a worker thread. Drain its last
 // projection write before removing the temporary catalog.
 await require('../lib/state-store').close();
 // On Windows a terminated Job can still have outstanding file handles.
 // Use async removal so read-only attributes and transient locks are retried.
 await fs.promises.rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:100});
});
