// Exercise the real Kilo Code runtime with a deterministic local provider.
// Pass only a disposable dt fixture with a "test" file store.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const http=require('node:http')
const {plan}=require('./kilo.cjs')

async function verify(kilo,port,expected){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-kilo-'))
  const dir=path.join(home,'.config','kilo')
  let calls=0,received=false
  const server=http.createServer(async(req,res)=>{
    let body=''
    for await(const part of req)body+=part
    const input=JSON.parse(body)
    const tools=input.tools?.filter(t=>t.function.name.startsWith('devtool_'))||[]
    if(!tools.length){res.writeHead(400);res.end('Expected a devtool MCP tool');return}
    const name=tools[0].function.name
    if(calls++===0)console.log('Kilo discovered '+name)
    received=input.messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes(expected))
    const delta=received?{content:'Verified fixture.'}:{tool_calls:[{index:0,id:'call_fixture',type:'function',
      function:{name,arguments:JSON.stringify({name:'files_list',arguments:{store:'test'}})}}]}
    if(calls>2){res.writeHead(400);res.end('Missing fixture evidence');return}
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
    for(const [chunk,finish_reason] of [[{role:'assistant',...delta},null],[{},received?'stop':'tool_calls']]){
      res.write('data: '+JSON.stringify({id:'dt-test',model:'fixture',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),
        choices:[{index:0,delta:chunk,finish_reason}]})+'\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const config={enabled_providers:['localtest'],model:'localtest/fixture',permission:{'devtool_*':'allow'},
      provider:{localtest:{npm:'@ai-sdk/openai-compatible',name:'Local fixture',
        options:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'fixture'},
        models:{fixture:{name:'Fixture',tool_call:true,limit:{context:64000,output:4096}}}}}}
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'kilo.jsonc'),JSON.stringify(config,null,2))
    await (await plan(dir,port)).save()
    const env={PATH:process.env.PATH,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.dirname(dir),KILO_DISABLE_SHARE:'1',
      ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,TEMP:home}:{})}
    const proc=spawn(kilo,['run','--model','localtest/fixture','--format','json','Inspect the fixture using devtool.'],
      {env,cwd:home,stdio:['ignore','pipe','pipe'],timeout:60000})
    let log=''
    for(const out of [proc.stdout,proc.stderr])out.on('data',d=>{log=(log+d).slice(-1800)})
    const [exit]=await once(proc,'close')
    assert.ok(exit===0&&received,'Kilo did not return the fixture through MCP. '+log)
    console.log('Verified files_list through Kilo and dt with a local model fixture')
  }finally{server.close();fs.rmSync(home,{recursive:true,force:true})}
}
if(require.main===module){
  const [kilo,port,expected]=process.argv.slice(2)
  if(!kilo||!port||!expected)throw Error('Pass KILO_BINARY TEST_PORT EXPECTED_FILE')
  verify(kilo,Number(port),expected).catch(e=>{console.error(e);process.exitCode=1})
}
