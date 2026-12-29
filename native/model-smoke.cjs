// Exercise the WebUI wire format against a synthetic provider on the laptop.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {setup}=require('./model-setup.cjs');

async function provider(home) {
 const key=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
 let release;
 const resumed=new Promise(resolve=>{release=resolve});
 let completions=0;
 const server=http.createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer '+key);
  for(const name of ['x-openwebui-user-id','x-openwebui-chat-id','x-dt-story','cookie'])assert.equal(req.headers[name],undefined);
  if(req.url==='/internal/v1/models'&&req.method==='GET'){
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({data:[{id:'lab/model-1',hidden:'private-field'}]}));
   return;
  }
  assert.equal(req.url,'/internal/v1/chat/completions');
  let body=''; for await(const part of req)body+=part;
  const data=JSON.parse(body);
  assert.equal(data.model,'lab/model-1');
  assert.equal(data.messages[0].content,'hello');
  completions++;
  if(!data.stream){
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'hi'}}]}));
   return;
  }
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  await resumed;
  res.end('data: [DONE]\n\n');
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port+'/internal/v1';
 fs.appendFileSync(path.join(home,'.env'),'\nLLM_BASE_URL='+url+'\nLLM_API_KEY='+key+'\n');
 setup(home,null,()=>token);
 return {
  close(){release();server.closeAllConnections();server.close()},
  async check(root,ui){
   const send=(route,body,access=token)=>fetch(root+route,{method:body?'POST':'GET',headers:{
    authorization:'Bearer '+access,'content-type':'application/json','x-openwebui-user-id':'private',
    'x-openwebui-chat-id':'evidence','cookie':'session=local'
   },...(body&&{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
   const models='/model/v1/models',chat='/model/v1/chat/completions';
   const list=await send(models);
   assert.equal(list.status,200,await (list.ok?'':list.text()));
   const entries=await list.json();
   assert.deepEqual(entries.data.map(x=>x.id),['lab/model-1']);
   assert(!JSON.stringify(entries).includes('private-field'));
   assert.equal((await send('/mcp',{method:'tools/list'})).status,403);
   assert.equal((await send(models,null,ui)).status,403);
   assert.equal((await send(models+'?url=other')).status,403);
   assert.equal((await send('/model/v1/embeddings',{})).status,403);
   const payload={model:'lab/model-1',messages:[{role:'user',content:'hello'}]};
   assert.equal((await send(chat,{...payload,model:'other'})).status,403);
   const result=await send(chat,payload);
   assert.equal((await result.json()).choices[0].message.content,'hi');
   const stream=await send(chat,{...payload,stream:true});
   const reader=stream.body.getReader();
   const first=await reader.read();
   assert.match(Buffer.from(first.value).toString(),/content/);
   release();
   let end='';
   for(;;){const {done,value}=await reader.read();if(done)break;end+=Buffer.from(value)}
   assert.match(end,/\[DONE\]/);
   assert.equal(completions,2);
   console.log('OpenAI discovery, scoped credentials, JSON and incremental SSE passed');
  }
 };
}
module.exports={provider};
