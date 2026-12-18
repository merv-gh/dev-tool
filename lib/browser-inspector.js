const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const A = require('./access');
const P = require('./browser-page');
const C = require('./api-client');

function link(params) {
  return require('./results').publicUrl()+'/browser?'+new URLSearchParams({...params,story:A.current().storyId});
}
async function adapter(s,fn,data) {
  if (!s.codeTool) throw Error('This action needs Playwright MCP browser_run_code or browser_run_code_unsafe. Network capture and screenshots work separately.');
  // MCP diagnostics may echo the generated code, including runtime input.
  try { return C.toolJson(await s.browser.call(s.codeTool,{code:P.code(fn,data)})); }
  catch { throw Error('Playwright page operation failed. Refresh the inspector or check the configured browser capabilities.'); }
}
function input(s, action, args, describe) {
  const num={type:'integer',minimum:0,maximum:32768};
  const properties = {point:{x:num,y:num},insert:{text:{type:'string',maxLength:4000}},scroll:{delta:{type:'integer',minimum:-5000,maximum:5000}}}[action];
  const inputSchema={type:'object',properties,required:Object.keys(properties),additionalProperties:false};
  if(describe)return {action,available:!!s.codeTool,inputSchema};
  require('./schema').assert(args,inputSchema);
  return adapter(s,P.interact,{...args,action});
}

// Keep ordinary deep links, including hash routes. Never offer credential-bearing
// links as navigation targets, or turn a redacted URL into an executable link.
function direct(value) {
  try {
    const u=new URL(value);
    if(u.href.length>2048 || !/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    const sensitive=/token|pass|secret|key|session|auth|code|credential|cookie|email|phone|signature|ssn/i;
    if([...u.searchParams.keys()].some(k=>sensitive.test(k)))return null;
    if(u.hash && (!/^#(?:!?\/|[\w.-]+$)/.test(u.hash)||sensitive.test(decodeURIComponent(u.hash))))return null;
    return u.href;
  }catch{return null;}
}

async function mock({session,rules}) {
  const s=await C.sessionGet(session);
  if(!Array.isArray(rules)||rules.length>20||Buffer.byteLength(JSON.stringify(rules))>131072)throw Error('Use up to 20 rules and 128 KiB total');
  const seen=new Set();
  const values=rules.map(r=>{
    const url=direct(r.url),method=r.method||'GET',status=r.status??200;
    if(!url||url.includes('#')||url.includes('{{')||url.includes('%7B%7B')||!['GET','POST','PUT','PATCH','DELETE'].includes(method))throw Error('Specify an exact HTTP(S) URL without fragments or credentials and a supported method');
    if(seen.has(method+' '+url))throw Error('Duplicate mock URL and method');
    seen.add(method+' '+url);
    if(!Number.isInteger(status)||status<200||status>599||[204,205,304].includes(status))throw Error('Use an HTTP status that permits a JSON body');
    if(Boolean(r.block)===Object.hasOwn(r,'json'))throw Error('Supply either json or block:true');
    return {method,url,status,json:r.json,block:!!r.block,hits:0};
  });
  const result=await adapter(s,P.intercept,values);
  s.rules=values.map(({method,url,status,block})=>({method,url,status,block}));
  return {...result,rules:s.rules,next:'Rules affect future fetch/XHR only. Navigate or trigger the action, then api_browser_inspect to check hits. Unmatched traffic is live.'};
}

const norm=value=>String(value).trim().replace(/\s+/g,' ').toLowerCase();
function match(fields, exchanges, gaps) {
  // Index scalars once. Repeated values keep alternative source pointers.
  const index=new Map();
  let budget=25000;
  function walk(value,pointer,exchange,depth) {
    if(--budget<0 || depth>25 || pointer.length>512){budget=-1;return;}
    if(value && typeof value==='object'){
      for(const [k,v] of Object.entries(value)){
        walk(v,pointer+'/'+k.replaceAll('~','~0').replaceAll('/','~1'),exchange,depth+1);
        if(budget<0)break;
      }
    } else if(value!=null && value!=='' && String(value).length<=240 && !/\[redacted\]|\{\{/.test(value)){
      const key=norm(value);
      if(!key)return;
      if(!index.has(key))index.set(key,[]);
      const hits=index.get(key);
      if(hits.length<9)hits.push({exchange,pointer});
    }
  }
  for(const e of exchanges.slice().reverse()){
    if(e.response.body.kind==='json')walk(e.response.body.value,'',e.id,0);
    if(budget<0){gaps.push({kind:'field-index-limit'});break;}
  }
  return fields.map(({text,rect},i)=>{
    const key=norm(text),matches=[];
    const append=(key,via)=>{
      for(const hit of index.get(key)||[]){
        if(matches.length>=9)break;
        if(!matches.some(m=>m.exchange===hit.exchange&&m.pointer===hit.pointer))matches.push({...hit,via});
      }
    };
    append(key,'exact');
    if(!matches.length){
      for(const token of key.match(/[\p{L}\p{N}_]+(?:[.,-][\p{L}\p{N}_]+)*/gu)||[]){
        if(token.length>=2)append(token,'token');
        if(/^\d[\d,]*(?:\.\d+)?$/.test(token))append(String(Number(token.replaceAll(',',''))),'number');
      }
    }
    return {id:i+1,text,rect,matches:matches.slice(0,8),...(matches.length>8?{more:true}:{})};
  });
}

function summarize(e) {
  return {id:e.id,method:e.request.method,url:e.request.url.slice(0,2048),status:e.response.status,
    mock:!!e.source.mock,body:e.response.body.kind,route:e.route.status,
    handlers:e.route.candidates.slice(0,8).map(({service,handler,where})=>({service,handler,where})),
    gaps:e.gaps.map(g=>g.kind).slice(0,5)};
}

function directory(){
  const cache=require('./util').CACHE;
  const dir=A.scopedDirectory(path.join(cache,'browser-shots'));
  for(let d=dir;d!==cache;d=path.dirname(d)){
    if(fs.lstatSync(d,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Unsafe screenshot directory');
  }
  return dir;
}
function store(image,model) {
  if(image?.mimeType!=='image/png'||typeof image.data!=='string'||image.data.length>4*1024*1024)throw Error('A PNG screenshot is required');
  const id=Date.now().toString(36)+'-'+crypto.randomBytes(10).toString('hex');
  const dir=directory(),file=path.join(dir,id+'.png');
  const data=Buffer.from(image.data,'base64');
  if(data.length<24||data.toString('hex',0,8)!=='89504e470d0a1a0a')throw Error('Invalid PNG screenshot');
  const write=(file,bytes)=>require('./atomic-file').atomicFile(file,bytes,{mode:0o600});
  write(file,data);
  if(model)write(path.join(dir,id+'.json'),JSON.stringify(model));
  for(const old of fs.readdirSync(dir).filter(n=>/^[a-z0-9]+-[a-f0-9]{20}\.png$/.test(n)).sort().slice(0,-50)){
    for(const name of [old,old.replace('.png','.json')])fs.rmSync(path.join(dir,name),{force:true});
  }
  return {id,file,bytes:data.length,inspector:link({saved:id})};
}
function load(id,image) {
  if(typeof id!=='string'||!/^[a-z0-9]{1,16}-[a-f0-9]{20}$/.test(id))throw Error('Invalid saved screenshot id');
  const base=path.join(directory(),id);
  if(!fs.lstatSync(base+'.png',{throwIfNoEntry:false})?.isFile())throw Error('Screenshot unavailable or expired');
  if(fs.lstatSync(base+'.json',{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Unsafe screenshot metadata');
  const model=require('./util').readJson(base+'.json')||{fields:[],network:[],pages:[],gaps:[],rules:[]};
  return {...model,inspector:link({saved:id}),saved:id,...(image?{image:{mimeType:'image/png',data:fs.readFileSync(base+'.png','base64')}}:{})};
}
async function shot(session,fullPage=false) {
  const r=await C.browserAction({session,action:'take_screenshot',args:{type:'png',fullPage}});
  const image=r.imageData?.[0];
  if(!image)throw Error('No bounded screenshot returned. Enable image responses or try the viewport (3 MiB limit).');
  return image;
}
async function screenshot({session,fullPage,image}) {
  const png=await shot(session,fullPage);
  return {...store(png),...(image?{image:png}:{})};
}

async function live({session,image,save}) {
  const s=await C.sessionGet(session);
  const dom=await adapter(s,P.observe);
  if(s.documentId && s.documentId!==dom.documentId)s.history=[];
  s.documentId=dom.documentId;
  const png=image||save?await shot(session):null;
  const {gaps}=await C.browserCapture({session,source:'Browser inspector'});
  const exchanges=[];
  for(const id of s.history){
    try{exchanges.push(C.get(id));}catch{gaps.push({kind:'exchange-expired',id});}
  }
  const url=direct(dom.url);
  if(!url)gaps.push({kind:'page-url-withheld'});
  if(dom.truncated)gaps.push({kind:'dom-limit'});
  if(dom.frames)gaps.push({kind:'embedded-frames-omitted',count:dom.frames});
  const fields=match(dom.fields,exchanges,gaps);
  const network=exchanges.map(summarize);
  if(url){
    const links=[...new Set(dom.links.map(direct).filter(Boolean))];
    const services=[...new Set(network.flatMap(e=>e.handlers.map(h=>h.service)))];
    s.pages.delete(url);
    s.pages.set(url,{url,links,services});
    if(s.pages.size>30)s.pages.delete(s.pages.keys().next().value);
  }
  const hits=s.rules.length?(await adapter(s,P.counts)).hits:[];
  const rules=s.rules.map((r,i)=>({...r,hits:hits[i]??null}));
  const model={url,width:dom.width,height:dom.height,at:new Date().toISOString(),fields,network,pages:[...s.pages.values()],rules,gaps};
  return {...model,session,inspector:link({session}),...(save?{screenshot:store(png,model)}:{}),...(image?{image:png}:{})};
}
async function inspect(args) {
  if(!!args.session===!!args.saved || (args.saved&&args.save))throw Error('Pass session for a live page or saved for an existing screenshot');
  const model=args.saved?load(args.saved,args.image):await live(args);
  const {q='',offset=0,limit=20}=args;
  const rows=model.fields.filter(f=>norm(f.text).includes(norm(q))||f.matches.some(m=>norm(m.pointer).includes(norm(q))));
  const fields=rows.slice(offset,offset+limit);
  const ids=new Set(fields.flatMap(f=>f.matches.map(m=>m.exchange)));
  const network=args.details?model.network:model.network.filter(e=>ids.has(e.id));
  const pages=args.details?model.pages:model.pages.map(p=>({url:p.url,services:p.services,links:p.links.length}));
  return {...model,fields,total:rows.length,...(offset+limit<rows.length?{nextOffset:offset+limit}:{}),
    network,requests:model.network.length,pages,
    next:'Candidate matches only. Join matches[].exchange to network[].id for handlers. api_browser_trace({exchange,pointer,url}) follows retained Joern and DB evidence. details=true includes direct links and all requests.'};
}

module.exports={link,input,mock,inspect,screenshot,direct,match,store,load};
