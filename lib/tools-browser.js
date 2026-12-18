const inspector=()=>require('./browser-inspector');

async function trace({exchange,pointer,url,env,saved:shot}) {
  const T=require('./tools');
  const page=inspector().direct(url);
  if(!page)throw Error('Use a page URL without credentials');
  require('./access').checkEnv(env);
  if(shot){
    const inspection=await T.call('api_browser_inspect',{saved:shot,limit:400},{source:'browser-trace'});
    if(inspection.url!==page||!inspection.fields.some(f=>f.matches.some(m=>m.exchange===exchange&&m.pointer===pointer)))throw Error('Field is absent from this capture');
  }
  const e=await T.call('api_exchange_get',{exchange},{source:'browser-trace'});
  let value=e.response.body.value;
  if(e.response.body.kind!=='json'||(pointer && (!pointer.startsWith('/')||/~(?![01])/.test(pointer))))throw Error('Select a JSON response pointer');
  for(const part of pointer.split('/').slice(1)){
    const key=part.replaceAll('~1','/').replaceAll('~0','~');
    if(!value||typeof value!=='object'||!Object.hasOwn(value,key))throw Error('Response pointer unavailable');
    value=value[key];
  }
  if(value==null||typeof value==='object'||value==='[redacted]')throw Error('Choose a visible scalar response field');
  const id='field-'+require('node:crypto').randomBytes(10).toString('hex');
  const definition={
    title:((e.source.mock?'Mock · ':'')+e.request.method+' '+(pointer||'JSON root')+' · '+(e.route.path||'API')).slice(0,160),
    description:`Candidate response field ${pointer} from exchange ${exchange}. ${e.source.mock?'Synthetic response. ':''}Value matching and static handler paths do not prove execution or a database column. Replay starts at the page URL without login or mocks.`,
    recipe:{url:page,steps:[]}
  };
  const saved=await T.call('ui_trace_save',{id,expected_revision:null,definition},{source:'browser-trace'});
  const result=await T.call('ui_trace',{id,revision:saved.revision,exchange_ids:[exchange],response_pointer:pointer,env,...(shot?{browser_capture:shot}:{}),waitMs:1000},{source:'browser-trace'});
  return {...result,id,exchange,pointer,...(result.state==='running'?{next:'Poll ui_trace with job'}:{})};
}

module.exports=({str,int,env})=>{
  const session=str('api_browser_open session');
  const image={type:'boolean',description:'Include PNG base64 for display. Omit for compact evidence.'};
  return [
    {name:'api_browser_inspect',description:'Find the service behind a visible UI field. On an open session collect visible values, CSS rectangles, matching sanitized JSON pointers, exchange IDs and candidate handlers. Drains traffic. details=true includes the direct URL map and request log. save=true writes a private PNG and inspection for later use. Screenshots and visible values may contain personal data. Pass saved instead of session to reopen offline.',
      codeHint:'Open with tools.api_browser_open({url}). Join fields[].matches[].exchange to network[].id for handlers. Return inspector link. Use api_browser_trace or api_browser_mock.',
      input:{session,saved:str('Saved screenshot id'),q:str('Visible text or response pointer substring'),offset:{...int('First field',0),minimum:0},limit:{...int('Visible fields',20),minimum:1,maximum:400},details:{type:'boolean'},save:{type:'boolean'},image},run:a=>inspector().inspect(a)},
    {name:'api_browser_screenshot',description:'Save a real PNG from this isolated browser to a generated private file. Returns file, id and viewer link. Up to 3 MiB, newest 50 per story. Use api_browser_inspect(save=true) to also retain field evidence.',
      input:{session,fullPage:{type:'boolean'},image},required:['session'],run:a=>inspector().screenshot(a)},
    {name:'api_browser_mock',description:'Replace all session interception rules for future fetch/XHR. Exact URL including query, method defaults GET. Supply json for a synthetic response (no upstream request), or block:true to abort. Edit a captured api_exchange_get response.body.value to preview changes. [] clears. Unmatched traffic stays live. Verify hits with api_browser_inspect.',
      input:{session,rules:{type:'array',maxItems:20,items:{type:'object',additionalProperties:false,properties:{method:{type:'string',enum:['GET','POST','PUT','PATCH','DELETE']},url:str('Absolute HTTP(S) URL'),json:{description:'Replacement JSON response'},status:int('HTTP status',200),block:{type:'boolean'}},required:['url']}}},required:['session','rules'],run:a=>inspector().mock(a)},
    {name:'api_browser_trace',description:'Trace one api_browser_inspect match into retained Joern service paths and Postgres evidence. Pass match.exchange, match.pointer and inspected page url. Saves an editable UI trace recipe with this starting URL. No browser replay, SQL execution or parsing. Poll ui_trace({job}) if running. Matching is a hypothesis.',
      input:{exchange:str('Exchange id'),saved:str('Optional saved inspection containing this match. Attach its screenshot to the graph.'),pointer:{...str('JSON pointer such as /orders/0/total'),maxLength:512},url:str('Inspected page URL, without credentials'),env},required:['exchange','url'],run:a=>trace({pointer:'',...a})},
  ].map(t=>({...t,group:'browser',origin:'built-in',strictInput:true,logArgs:['session','saved','exchange']}));
};
