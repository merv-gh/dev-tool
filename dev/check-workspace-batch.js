// Local Ollama smoke test. Two fixture files in one scratch checkout. Only workspace_read/write execute.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-batch-smoke-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_NO_DOCTOR:'1',DT_LOG:'quiet',DT_RATE_PER_SEC:'0'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tools:{workerHeapMb:0},scripts:{starters:false},tests:{compileCheck:false}}));
const T=require('../lib/tools'),W=require('../lib/workspace'),M=require('../lib/model-tools');
async function main(){
  const model=process.argv.slice(2).find(arg=>!arg.startsWith('--'))||'qwen3.5:2b';
  const {id:workspace}=await W.create({name:'batch-demo'});
  const paths=['alpha.txt','beta.txt'];
  for(const file of paths)W.write(workspace,file,{content:file+'\nstatus=old\n'});
  await T.call('workspace_resume',{workspace});
  const full=process.argv.includes('--production');
  const schemas=await T.schemas({profile:'production'});
  const tools=M.wire(full ? schemas : schemas.filter(t=>['workspace_read','workspace_write'].includes(t.name)));
  const messages=[{role:'user',content:'In selected workspace '+workspace+' change status=old to status=new in alpha.txt and beta.txt. Preserve the other lines. Read both files together and save both together in a single write.'}];
  const calls=[];
  for(let turn=0;turn<6;turn++){
    const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(180000),
      body:JSON.stringify({model,tools,messages,stream:false,think:false,options:{num_ctx:full?16384:8192,num_predict:600,temperature:0}})});
    assert.ok(response.ok,response.statusText);
    const {message}=await response.json();
    messages.push(message);
    if(!message.tool_calls?.length)break;
    for(const {function:fn} of message.tool_calls){
      const a=fn.arguments;
      assert.ok(['workspace_read','workspace_write'].includes(fn.name)&&a.workspace===workspace);
      assert.ok(!a.path||paths.includes(a.path));
      const names=(fn.name==='workspace_read'?a.paths:a.files?.map(f=>f.path))||[a.path];
      assert.ok(names.every(file=>paths.includes(file)));
      calls.push({tool:fn.name,files:names.length});
      let result;
      try{result=await T.call(fn.name,a,{source:'openapi'});}
      catch(e){result={error:e.message};calls.at(-1).error=e.message;}
      console.log(JSON.stringify({...calls.at(-1),...(fn.name==='workspace_write'?{explicitRevision:a.expected_revision!==undefined}:{} )}));
      messages.push({role:'tool',tool_name:fn.name,content:JSON.stringify(result)});
    }
    if(paths.every(file=>W.read(workspace,file,{lineNumbers:false}).text===file+'\nstatus=new\n'))break;
  }
  for(const file of paths)assert.equal(W.read(workspace,file,{lineNumbers:false}).text,file+'\nstatus=new\n');
  assert.deepEqual(calls,[{tool:'workspace_read',files:2},{tool:'workspace_write',files:2}]);
  console.log(JSON.stringify({model,availableTools:tools.length,passed:true}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
  fs.rmSync(home,{recursive:true,force:true});
});
