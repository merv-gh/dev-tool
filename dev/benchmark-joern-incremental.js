// Exercise the real isolated HTTP worker, bypassing the client result cache.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {values}=require('node:util').parseArgs({options:{
  library:{type:'boolean',default:false},classes:{type:'string',default:'1000'},out:{type:'string'},runs:{type:'string',default:'3'}
}});
const size=Number(values.classes),runs=Number(values.runs);
assert.ok(Number.isInteger(size)&&size>=0&&size<=2500&&Number.isInteger(runs)&&runs>=1&&runs<=10);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-joern-incremental-'));
process.env.DT_HOME=home;
const cli=path.resolve(process.env.JOERN_HOME), classes=path.join(home,'classes');
const worker=require('../lib/semantic-worker'),P=require('../lib/semantic-protocol');
const owner=require('../lib/access').owner(), token=crypto.randomUUID();
const headers={authorization:'Bearer '+token,'x-dt-owner':Buffer.from(JSON.stringify(owner)).toString('base64url')};
const cfg={data:home,classes,token,java:path.join(cli,'javasrc2cpg'),joern:path.join(cli,'joern'),parseMemoryMb:6144,queryMemoryMb:2048,totalMemoryMb:10240};
const files=new Map();
for(const repo of ['SHOP/orders-service','LIB/commons']){
  const dir=path.join(__dirname,'../test/fixtures/bitbucket',repo);
  for(const name of fs.readdirSync(dir,{recursive:true}).sort())if(/(\.java|pom\.xml)$/.test(name))
    files.set(repo+'/'+name,fs.readFileSync(path.join(dir,name),'utf8'));
}
const modules=['SHOP/orders-service','LIB/commons/acme-web-starter','LIB/commons/audit','LIB/commons/kafka'];
const src=(i,name)=>modules[i]+'/src/main/java/perf/'+name+'.java';
for(let i=0;i<size;i++){
  const next=i+1<size?'Stage'+(i+1)+'.send(v)':'v';
  files.set(src(i%4,'Stage'+i),`package perf; public class Stage${i} {
    public static int send(int v){ if(v<0) return 0; return ${next}; }
  }`);
}
function edit(n){
  if(values.library) files.set(src(1,'Ledger'),`package perf;
public class Ledger {
  public static int persist(int id) {
    if (id <= ${n}) throw new IllegalArgumentException();
    return Storage.write(id);
  }
}`);
  files.set(src(0,'Orders'),`package perf;
public class Orders {
  public int onOrder(int id) {
    if (id <= ${values.library?0:n}) throw new IllegalArgumentException();
    return Ledger.persist(id);
  }
}`);
}
files.set(src(1,'Ledger'),'package perf; public class Ledger { public static int persist(int id){ return Storage.write(id); } }');
files.set(src(2,'Storage'),'package perf; public class Storage { public static int write(int id){ return id; } }');
const key='a'.repeat(64),id=()=>key+'-'+crypto.randomBytes(16).toString('hex');
let server,url;
async function api(route,body){
  const res=await fetch(url+route,{headers,...(body?{method:'POST',body}:{})});
  const data=await res.text();
  assert.ok(res.ok,data.slice(-1000));
  return data;
}
async function job(route,body,jobId){
  const start=performance.now();
  await api(route,body);
  for(;;){
    const current=JSON.parse(await api('/v1/jobs/'+jobId));
    if(current.state==='ready')return {job:current,wallMs:Math.round(performance.now()-start)};
    if(['failed','cancelled','interrupted'].includes(current.state))throw Error(current.error);
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}
async function records(job,kind){
  const lines=await api('/v1/jobs/'+job.id+'/'+kind);
  const rows=lines.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.at(-1).type,'summary');
  assert.ok(!rows.some(r=>r.truncated));
  return rows;
}
async function index(full=false){
  const jobId=id(),hash=crypto.createHash('sha256');
  const entries=[...files].sort(([a],[b])=>a.localeCompare(b)).map(([file,text])=>{
    hash.update(file).update('\0').update(text).update('\0');
    return {type:'file',path:file,content:Buffer.from(text).toString('base64')};
  });
  const body=[{type:'request',protocol:P.VERSION,key,id:jobId,language:'java',sourceDigest:hash.digest('hex'),full},...entries,{type:'end'}].map(x=>JSON.stringify(x)).join('\n')+'\n';
  const {job:built,wallMs}=await job('/v1/jobs',body,jobId);
  const projection=await records(built,'projection');
  const stats={wallMs,...built.timings,jvm:built.jvm,...built.incremental,records:projection.length};
  console.error(JSON.stringify(stats));
  return {id:jobId,projection,stats};
}
async function query(build,mode,limit){
  const one=(type,name)=>build.projection.find(r=>r.type===type&&r.name===name&&r.file?.includes('/perf/'));
  const method=one('symbol','onOrder');
  const request=mode==='dataflow'
    ? {operation:'slice',mode,fromNodeIds:[method.parameters.find(p=>p.name==='id').id],toNodeIds:[one('call','write').arguments.find(a=>a.index===1).id]}
    : {operation:'paths',mode,fromNodeIds:[values.library?one('symbol','persist').id:method.id],toNodeIds:[one('call',values.library?'write':'persist').id]};
  const jobId=id(),{job:q,wallMs}=await job('/v1/queries',JSON.stringify({id:jobId,analysisId:build.id,request}),jobId);
  const rows=await records(q,'result');
  if(mode==='dataflow')assert.ok(rows.some(p=>p.kind==='data-flow'&&p.nodes.some(n=>n.file.includes('/Ledger.java'))));
  else assert.ok(rows.some(p=>p.conditions?.some(c=>c.expression.includes('id <= '+limit)&&c.polarity==='false')));
  return {rows,stats:{mode,wallMs,jvm:q.jvm,...q.timings}};
}
async function start(reuse){
  const workerInstance=worker.createWorker({...cfg,reuse});
  server=workerInstance;
  await new Promise(resolve=>server.server.listen(0,'127.0.0.1',resolve));
  url='http://127.0.0.1:'+server.server.address().port;
}
async function main(){
  const java=execFileSync('java',['--version'],{encoding:'utf8'}).split('\n')[0];
  assert.match(java,/\b21\./);
  require('./compile-joern').compile(cli,worker.scriptDirectory(),classes);
  const report={java,os:os.platform(),cpu:os.cpus()[0].model,joern:'4.0.564',modules,
    editModule:modules[values.library?1:0],generated:size,javaFiles:[...files.keys()].filter(k=>k.endsWith('.java')).length+1,runs,edits:[]};
  const reference=[];
  await start(false);
  for(let n=1;n<=runs;n++){
    edit(n);
    const build=await index();
    const flow=await query(build,'dataflow',n),guard=await query(build,'controlflow',n);
    reference.push({build,flow,guard});
  }
  await server.close();
  await start(true);
  edit(0);
  const initial=await index();
  report.cold=initial.stats;
  assert.equal(report.cold.reused,0);
  for(let n=1;n<=runs;n++){
    edit(n);
    const build=await index(),baseline=reference[n-1];
    assert.equal(build.stats.rebuilt,1);
    assert.equal(build.stats.reused,report.javaFiles-1);
    const flow=await query(build,'dataflow',n),guard=await query(build,'controlflow',n);
    compare(build.projection,baseline.build.projection);
    compare(flow.rows,baseline.flow.rows);
    compare(guard.rows,baseline.guard.rows);
    report.edits.push({full:baseline.build.stats,incremental:build.stats,
      freshQueries:[baseline.flow.stats,baseline.guard.stats],sessionQueries:[flow.stats,guard.stats]});
  }
  await query(initial,'controlflow',0);
  files.set(src(2,'Storage'),files.get(src(2,'Storage')).replace('public class','public final class'));
  report.signatureChange=(await index()).stats;
  assert.equal(report.signatureChange.reused,0);
  report.equivalent=true;
  const text=JSON.stringify(report,null,2)+'\n';
  if(values.out)fs.writeFileSync(values.out,text);
  process.stdout.write(text);
}
function compare(a,b){
  const sorted=rows=>rows.map(r=>JSON.stringify(r)).sort();
  const left=sorted(a),right=sorted(b);
  assert.equal(left.length,right.length);
  left.forEach((v,i)=>assert.equal(v,right[i]));
}
main().finally(async()=>{
  if(server)await server.close();
  fs.rmSync(home,{recursive:true,force:true});
}).catch(e=>{console.error(e);process.exitCode=1;});
