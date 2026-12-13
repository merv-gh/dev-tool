// Rebuild the live fixture as three separate indexes. Optional Ollama mode
// dispatches ONLY change_investigate against these disposable indexes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-spring-demo-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_RATE_PER_SEC:'0',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false}}));
const CI=require('../../lib/codeindex');
const server=require('../../server').start({port:0});
async function run(){
 await require('node:events').once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;
 for(const [repo,pkg,libs] of [['LIB/common','shared',[]],['LIB/audit-starter','starter',[]],['SHOP/orders','shop',[{index:'LIB/common'},{index:'LIB/audit-starter'}]]]){
   const dir=path.join(home,repo),src='src/main/java/'+pkg;
   fs.cpSync(path.join(__dirname,'../../test/fixtures/spring-effects',src),path.join(dir,src),{recursive:true});
   CI.build(dir,repo,{repo:repo.split('/')[1],sha:'demo-'+pkg,libs});
 }
 async function trace(args){
   const r=await fetch(base+'/oapi/change_investigate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args)});
   const val=await r.json();assert.ok(r.ok,JSON.stringify(val));
   return val[0]==='embed'?val[1]:val;
 }
 const r=await trace({target:'Orders#place',repos:'SHOP/orders'});
 assert.deepEqual(r.effects.map(e=>e.kind).sort(),['http','kafka','table']);
 const out={summary:r.summary,effects:r.effects,gaps:r.gaps};
 if(process.argv.includes('--ollama')){
   const doc=await (await fetch(base+'/openapi/assisted.json')).json();
   const tools=Object.values(doc.paths).map(({post:p})=>({type:'function',function:{name:p.operationId,description:p.description,parameters:p.requestBody.content['application/json'].schema}}));
   const model=process.env.OLLAMA_MODEL||'qwen3.5:2b';
   const question='Before editing Orders#place in SHOP/orders, which external effects could happen through shared code? Give the destinations and explain what is conditional. Use the indexed evidence only.';
   const messages=[{role:'system',content:doc.info.description},{role:'user',content:question}];
   out.probe={model,question,calls:[]};
   for(let i=0;i<3;i++){
     const reply=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',signal:AbortSignal.timeout(300000),
       body:JSON.stringify({model,think:false,stream:false,options:{num_ctx:8192,num_predict:240,temperature:0,seed:42},tools,messages})});
     const {message,error}=await reply.json();
     if(!message)throw Error(error||'No model response');
     messages.push(message);
     if(!message.tool_calls?.length){out.probe.answer=message.content;break;}
     for(const {function:f} of message.tool_calls){
       const allowed=f.name==='change_investigate' && typeof f.arguments?.target==='string' && !f.arguments.workspace;
       let data={error:'For a repository set repos to PROJECT/repo and omit workspace. Supply target as Class#method.'};
       if(allowed) {
         try {data=await trace(f.arguments);}
         catch {data={error:'Invalid arguments. Supply target as Class#method and repos as PROJECT/repo.'};}
       }
       const attempt={name:f.name,allowed,args:f.arguments,state:data.state};
       out.probe.calls.push(attempt);
       console.error(JSON.stringify(attempt));
       messages.push({role:'tool',tool_name:f.name,content:JSON.stringify(data)});
     }
   }
 }
 console.log(JSON.stringify(out,null,2));
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
 await new Promise(resolve=>server.close(resolve));
 await require('../../lib/isolate').stop();
 await require('../../lib/state-store').close();
 await require('../../lib/observations').close();
 fs.rmSync(home,{recursive:true,force:true});
});
