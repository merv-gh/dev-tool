// Optional observation boundary for OpenAI-compatible clients. One upstream
// request, unchanged payload, streaming backpressure, no retries or tool replay.
const {once}=require('node:events'),C=require('./config'),O=require('./observations');
const invalid=message=>Object.assign(Error(message),{statusCode:400,code:'DT_ARGUMENT_INVALID'});
function laptopProvider(provider){
 if(provider?.useLaptopModels!==true)throw Object.assign(Error('Configure a paired model provider on the laptop'),{statusCode:503});
 const s=C.load();
 let lookup=s.lookup();
 if(provider.environment){
  const file=Object.hasOwn(s.raw.envs||{},provider.environment) && s.raw.envs[provider.environment].envFile;
  if(!file && !s.envVars?.[provider.environment])throw invalid('Provider environment has no envFile');
  const local=s.envVars?.[provider.environment] ?? C.parseEnvFile(require('node:path').join(C.HOME,file));
  // Do not mix a key from the global home with a different environment URL.
  if(!local.LLM_BASE_URL)throw invalid('The selected environment needs LLM_BASE_URL');
  lookup=k=>local[k];
 }
 return {baseUrl:lookup('LLM_BASE_URL'),key:lookup('LLM_API_KEY')};
}
function upstream(req){
 const llm=C.getPersonal().llm,access=require('./access');
 const paired=access.current().modelOnly===true;
 const provider=paired && llm.pairedProvider;
 if(!paired && req.headers['x-dt-paired-provider'])throw access.deny('Use the dedicated paired provider credential');
 if(!paired){
  if(llm.gatewayEnabled!==true&&process.env.DT_MODEL_GATEWAY!=='1')throw Object.assign(Error('Model observation gateway is disabled; enable llm.gatewayEnabled explicitly'),{statusCode:403,code:'DT_MODEL_GATEWAY_DISABLED'});
  access.checkTool('context_hint');
 }
 const {baseUrl,key}=paired?laptopProvider(provider):llm;
 if(!baseUrl)throw Object.assign(Error(paired?'Set LLM_BASE_URL on the laptop':'Configure llm.baseUrl for the model observation gateway'),{statusCode:503,code:'DT_MODEL_UNCONFIGURED'});
 let u;
 try{u=new URL(baseUrl);}catch{throw invalid('Invalid model upstream API base');}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||/\/model\/v1\/?$/.test(u.pathname))
  throw invalid('Use an upstream HTTP(S) API base without credentials/query; do not point llm.baseUrl at the observation gateway');
 const models=paired ? provider.models
   : Array.isArray(llm.gatewayModels)?llm.gatewayModels:[llm.model];
 if((!paired||models!==undefined)&&(!Array.isArray(models)||!models.length||models.length>100||models.some(m=>typeof m!=='string'||!m||m.length>200)))
  throw invalid('Configure llm.model or an explicit gatewayModels allowlist');
 return {base:u.href.replace(/\/$/,''),key,models,timeout:Math.max(1000,Math.min(1800000,Number(llm.requestTimeoutMs)||300000))};
}

// The paired provider can advertise its model IDs. Never accept a destination
// from the request or send the WebUI bearer and identity headers upstream.
let discovery;
async function discover(cfg,req){
 const revision=C.load().revision;
 if(discovery?.revision===revision && discovery.base===cfg.base && discovery.until>Date.now())return discovery.ids;
 const deadline=AbortSignal.timeout(12000);
 const signal=req.dtSignal?AbortSignal.any([req.dtSignal,deadline]):deadline;
 let response;
 try {
  response=await fetch(cfg.base+'/models',{redirect:'error',signal,headers:cfg.key?{authorization:'Bearer '+cfg.key}:{}});
  if(!response.ok)throw Error('upstream status');
  const chunks=[];let size=0;
  for await(const chunk of response.body){
   size+=chunk.length;
   if(size>4*1024*1024)throw Error('oversize');
   chunks.push(chunk);
  }
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const ids=[...new Set(value.data.map(row=>row?.id).filter(id=>typeof id==='string' && id && id.length<=200))];
  if(ids.length>2000)throw Error('too many models');
  discovery={revision,base:cfg.base,until:Date.now()+60000,ids};
  return ids;
 }catch(error){
  await response?.body?.cancel().catch(()=>{});
  const code=error.cause?.code;
  const detail=response?.ok?'expected a bounded OpenAI data list':response?'HTTP '+response.status:
    deadline.aborted?'timeout':/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|ERR_TLS_CERT_ALTNAME_INVALID)$/.test(code)?code:'check laptop VPN and certificate trust';
  throw Object.assign(Error('Model discovery failed on the laptop ('+detail+')'),{statusCode:502,code:'DT_MODEL_DISCOVERY'});
 }
}
function metadataParser(type,started){let buffer='',bytes=0,json=[],overflow=false,decoder=new TextDecoder(),facts={},done=false;
 const inspect=value=>{Object.assign(facts,O.usage(value));if(value?.error)facts.error=true;if(facts.firstTokenMs===undefined&&value?.choices?.some(c=>c.delta?.content||c.delta?.reasoning_content||c.delta?.tool_calls?.length)){facts.firstTokenMs=Date.now()-started;}};
 return {push(chunk){bytes+=chunk.length;if(type.includes('text/event-stream')){buffer+=decoder.decode(chunk,{stream:true});let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at).replace(/\r$/,'');buffer=buffer.slice(at+1);if(overflow){if(!line)overflow=false;continue;}if(line.startsWith('data:')){const text=line.slice(5).trim();if(text==='[DONE]'){done=true;continue;}if(text.length<=65536)try{inspect(JSON.parse(text));}catch{}}}if(buffer.length>65536){buffer='';overflow=true;}}
 else if(bytes<=2*1048576)json.push(chunk);else json=[];
 },finish(){if(!type.includes('text/event-stream')&&bytes<=2*1048576)try{inspect(JSON.parse(Buffer.concat(json).toString()));}catch{}return {...facts,responseBytes:bytes,...(type.includes('text/event-stream')&&!done?{error:true,errorCode:'STREAM_INCOMPLETE'}:{})};}};
}
async function proxy(req,res,route,body,span){
 const cfg=upstream(req),method=req.method;let payload;
 if(!cfg.models)cfg.models=await discover(cfg,req);
 if(route==='models'){res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({object:'list',data:cfg.models.map(id=>({id,object:'model',owned_by:'configured-upstream'}))}));return;}
 if(route==='chat/completions'){
  if(!body||Array.isArray(body)||typeof body.model!=='string'||!Array.isArray(body.messages)||body.messages.length>10000||typeof body.stream!=='undefined'&&typeof body.stream!=='boolean')throw invalid('Provide model, messages and an optional boolean stream');
  if(!cfg.models.includes(body.model))throw Object.assign(Error('Model is not in the configured gateway allowlist'),{statusCode:403,code:'DT_MODEL_NOT_ALLOWED'});
  payload=JSON.stringify(body);
 }
 const controller=new AbortController(),timeout=AbortSignal.timeout(cfg.timeout),signal=req.dtSignal?AbortSignal.any([req.dtSignal,controller.signal,timeout]):AbortSignal.any([controller.signal,timeout]);
 const attributed=!!(req.headers['x-openwebui-chat-id']||req.headers['x-chat-id']||req.headers['x-dt-story']||require('./access').current().storyBound);
 const purpose=attributed?'chat':'chat.unattributed',observation=route==='chat/completions'?O.start({kind:'model',name:'chat.completions',source:'model-gateway',purpose,model:body.model,endpoint:new URL(cfg.base).origin,requestBytes:Buffer.byteLength(payload),attributed}):null;
 let facts={},reader,complete=false;
 try{
  const response=await fetch(cfg.base+'/'+route,{method,headers:{...(cfg.key?{authorization:'Bearer '+cfg.key}:{}),...(payload?{'content-type':'application/json'}:{})},...(payload?{body:payload}:{}),signal,redirect:'error'});
  facts={httpStatus:response.status,headersMs:Date.now()-(observation?.row.startedAt||Date.now())};
  const headers={'content-type':response.headers.get('content-type')||'application/json','cache-control':'no-store'};for(const key of ['retry-after','retry-after-ms','x-request-id'])if(response.headers.has(key))headers[key]=response.headers.get(key);
  res.writeHead(response.status,headers);res.flushHeaders();
  const parser=metadataParser(headers['content-type'],observation?.row.startedAt||Date.now());reader=response.body?.getReader();
  if(reader)for(;;){const {done,value}=await reader.read();if(done)break;parser.push(value);if(!res.write(value))await once(res,'drain',{signal});}
  const observed=parser.finish();facts={...facts,...observed,error:!response.ok||observed.error,errorCode:!response.ok?'HTTP_'+response.status:observed.errorCode||(observed.error?'UPSTREAM_ERROR':undefined)};complete=true;res.end();observation?.end(null,facts);span?.end(facts.error?Object.assign(Error('Upstream response failed'),{code:facts.errorCode}):null,{'http.response.status_code':response.status,'dt.model.purpose':purpose,'gen_ai.usage.input_tokens':facts.inputTokens,'gen_ai.usage.output_tokens':facts.outputTokens});
 }catch(error){const cancelled=req.dtSignal?.aborted;observation?.end(cancelled?Object.assign(Error('Client disconnected'),{code:'DT_CANCELLED'}):error,{...facts,errorCode:timeout.aborted?'TIMEOUT':undefined});
  span?.end(cancelled?Object.assign(Error('Client disconnected'),{code:'DT_CANCELLED'}):error,{'http.response.status_code':facts.httpStatus});if(!res.headersSent)throw Object.assign(Error(timeout.aborted?'Model request timed out':'Model upstream request failed'),{statusCode:timeout.aborted?504:502,code:timeout.aborted?'DT_MODEL_TIMEOUT':'DT_MODEL_NETWORK'});
  res.destroy();
 }finally{if(!complete){controller.abort();try{await reader?.cancel();}catch{}}}
}
async function handle(req,res,route,body){const span=route==='chat/completions'?require('./telemetry').begin('model.gateway',{'dt.kind':'model','gen_ai.operation.name':'chat','gen_ai.request.model':body?.model}):null;const run=()=>proxy(req,res,route,body,span);try{return await(span?span.run(run):run());}catch(error){span?.end(error);throw error;}finally{span?.end();}}
module.exports={handle,metadataParser};
