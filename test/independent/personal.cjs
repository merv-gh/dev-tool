// Run against a built dt. Only synthetic homes, loopback and local test projects.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const binary=path.resolve(process.env.DT_BINARY || 'native/target/debug/dt'+(process.platform==='win32'?'.exe':''));
async function fixture(t,extra={},env={}) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt personal '));
  const file=path.join(home,'config.json');
  const write=(name,data)=>{
    const f=path.join(home,name);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,typeof data==='string'?data:JSON.stringify(data));
  };
  write('config.json',{envs:{dev:{}},tools:{enable:['all']},tests:{compileCheck:false,waitMs:15000},...extra});
  write('cache/dev/catalog.txt','pg billing shop.parcel ~2: id int\n');
  write('cache/work/orders.json',{id:'orders',path:path.join(home,'work/orders'),sha:'fixture',project:'T',repo:'orders',createdAt:new Date().toISOString()});
  write('work/orders/test/a.test.cjs',"require('node:test')('fixture',()=>{})");
  const server=require('node:net').createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  let child,log='',id=0;
  const url='http://127.0.0.1:'+port;
  async function rpc(method,params) {
    const r=await fetch(url+'/mcp',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params}),signal:AbortSignal.timeout(30000)});
    const body=await r.json();
    if(!r.ok||body.error)throw Error(JSON.stringify(body));
    return body.result;
  }
  async function call(name,args={},placement={}) {
    const result=await rpc('tools/call',{name:'dt',arguments:{name,arguments:args,...placement}});
    const text=result.content[0].text;
    if(result.isError)throw Error(text);
    try{return JSON.parse(text);}catch{return text;}
  }
  async function stop(){
    if(child && child.exitCode===null && !child.signalCode){
      const ended=once(child,'exit');
      child.kill('SIGINT');
      await ended;
    }
  }
  t.after(async()=>{await stop();fs.rmSync(home,{recursive:true,force:true});});
  async function start(){
    const clean={PATH:process.env.PATH,HOME:home,DT_PORT:String(port),DT_LOG:'quiet',...env};
    if(process.platform==='win32')Object.assign(clean,{SystemRoot:process.env.SystemRoot,TEMP:os.tmpdir()});
    child=spawn(binary,['--config',file],{cwd:home,env:clean,stdio:['ignore','ignore','pipe']});
    child.stderr.on('data',d=>{log+=d;});
    for(let i=0;i<100 && child.exitCode===null;i++){
      try {await rpc('ping');return;}catch{await delay(60);}
    }
    throw Error('Startup failed '+log);
  }
  return {url,home,start,stop,call,rpc,write};
}
test('local MCP, registry, cache, real build and restart',async t=>{
  const f=await fixture(t);
  await f.start();
  assert.deepEqual((await f.rpc('tools/list')).tools.map(x=>x.name),['dt']);
  assert.equal((await fetch(f.url+'/admin')).status,404);
  assert.equal((await f.rpc('tools/call',{name:'find',arguments:{}})).isError,true);
  assert.match(JSON.stringify(await f.call('tool_search',{query:'find'})),/find/);
  assert.match(JSON.stringify(await f.call('tool_describe',{name:'find'})),/find/);
  assert.match(JSON.stringify(await f.call('find',{q:'parcel'})),/shop.parcel/);
  await assert.rejects(f.call('find',{}, {runOn:'pc'}),/overrides/);
  await assert.rejects(f.call('test_run',{workspace:'orders'},{runOn:'missing'}),/Unknown runOn/);
  const run=await f.call('test_run',{workspace:'orders'});
  assert.equal(run.outcome,'passed',JSON.stringify(run));
  assert.equal(run.execution.host.placement,'local');
  await f.stop();await f.start();
  assert.match(JSON.stringify(await f.call('result_read',{id:run.view.split('/').at(-1),all:true})),/passed/);
});
test('refuse protected profile',async t=>{
  const f=await fixture(t,{server:{securityProfile:'team'}});
  await assert.rejects(f.start(),/unprotected local/);
});
