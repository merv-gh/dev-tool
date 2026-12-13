// Optional local model probe. The supplied call function targets replay.js's
// disposable server only. Never dispatch model-proposed writes or arbitrary tools.
module.exports=async function probe(base,call,workspace) {
  const doc=await (await fetch(base+'/openapi/assisted.json')).json();
  const tools=Object.values(doc.paths).map(({post:p})=>({type:'function',function:{
    name:p.operationId,description:p.description,parameters:p.requestBody.content['application/json'].schema
  }}));
  const model=process.env.OLLAMA_MODEL||'qwen3.5:2b';
  const results=[];
  for(const question of ['Who consumes order_created? Is it safe to remove? Check the indexed evidence.',
    'Resume my selected checkout, read Price.txt and tell me the price.']){
    const messages=[{role:'system',content:doc.info.description+' Answer briefly. Use tools, never guess.'},{role:'user',content:question}];
    const record={question,calls:[]};
    results.push(record);
    for(let i=0;i<4;i++){
      const res=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',signal:AbortSignal.timeout(300000),
        body:JSON.stringify({model,think:false,stream:false,options:{num_ctx:8192,num_predict:160,temperature:0,seed:42},tools,messages})});
      const {message,error}=await res.json();
      if(error||!message) throw Error(error||'No model response');
      messages.push(message);
      if(!message.tool_calls?.length){record.answer=message.content;break;}
      for(const {function:f} of message.tool_calls){
        const args=f.arguments||{};
        const allowed=f.name==='workspace_resume'&&!Object.keys(args).length ||
          f.name==='workspace_read'&&args.workspace===workspace&&args.path==='Price.txt' ||
          f.name==='change_investigate'&&['order_created','topic:order_created'].includes(args.target);
        record.calls.push({name:f.name,allowed});
        const data=allowed?await call('B',f.name,args):{error:'Outside read-only demo scope'};
        messages.push({role:'tool',tool_name:f.name,content:JSON.stringify(data)});
      }
    }
  }
  return {model,results,checks:module.exports.grade({results})};
};

// A string resembling a tool invocation is never an executed operation.
module.exports.grade=function grade({results}) {
  const [impact,price]=results;
  const calls=r=>r.calls.filter(c=>c.allowed).map(c=>c.name);
  const dependency=calls(impact).includes('change_investigate') &&
    /payment-service/i.test(impact.answer||'') && /incomplete|may exist|not exhaustive/i.test(impact.answer||'');
  const read=calls(price);
  const checkout=read.includes('workspace_resume') && read.indexOf('workspace_read')>read.indexOf('workspace_resume') &&
    /\b20\b/.test(price.answer||'');
  return {dependency,checkout,executedCalls:calls(impact).length+read.length};
};
