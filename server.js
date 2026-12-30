// MCP + small HTTP API over lib/. Open WebUI is the UI; this only serves tools.
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const httpMod = require('http');
const fs = require('fs');
const { envNames, getEnv, getPersonal, getServer } = require('./lib/config');
const { CACHE, readJson } = require('./lib/util');
const catalog = require('./lib/catalog');
const tools = require('./lib/tools');
const results = require('./lib/results');

const VERSION = require('./package.json').version;
const mcpRequests=new Map();

function send(res, status, body, extra = {}) {
  if(status===429)extra={'retry-after':String(body?.retryAfter||body?.result?.retryAfter||1),...extra};
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const readJsonBody = (req, form = false) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0, failed = false;
  req.on('data', c => { if (failed) return; size += c.length; if (size > require('./lib/config').getTools().maxInputBytes) { failed = true; chunks.length = 0; reject(Object.assign(new Error('Request body exceeds configured input budget'), { code: 'DT_ARGUMENT_INVALID', statusCode: 413 })); } else chunks.push(c); }).on('error', reject).on('end', () => {
    if (failed) return;
    try { resolve(chunks.length ? (form?Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))):JSON.parse(Buffer.concat(chunks))) : {}); } catch (e) { reject(e); }
  });
});
const errorPayload = e => require('./lib/redact').clean({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.code === 'DT_API_NETWORK' && e.exchange ? {exchange:e.exchange} : {}), ...(e.issues ? { issues: e.issues } : {}), ...(e.candidates?{candidates:e.candidates}:{}), ...(e.retryAfter?{retryAfter:e.retryAfter}:{}) });

// Tools reach the infrastructure with your credentials. Allowed: this machine; a request with
// DT_API_KEY (Authorization: Bearer, or the dt_key cookie set by /admin?key=...); or anyone on the
// network when DT_TRUST_NETWORK=1 (compose publishes the port on 127.0.0.1 only).
const cookie = (req, name) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)) || [])[1];
function sameSecret(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function trusted(req) {return !!require('./lib/access').identity(req);}

function status() {
  const p = getPersonal();
  return {
    version: VERSION, host: os.hostname(),
    personal: { found: p.found, bitbucket: !!p.bitbucket.token, confluence: !!p.confluence.token },
    envs: envNames().map(env => {
      const e = getEnv(env);
      const synced = (f) => readJson(path.join(CACHE, env, f))?.syncedAt || null;
      const lines = catalog.count(env);
      return {
        env, envFileFound: e.envFileFound, pgConfigured: Object.values(e.pg).filter(Boolean).length,
        synced: { pg: synced('pg/_index.json'), es: synced('es/_index.json'), kafka: synced('kafka/_index.json'), consul: synced('consul.json') },
        catalogLines: lines,
      };
    }),
  };
}

// ── MCP (Streamable HTTP, JSON responses) ─────────────────────────────
async function mcpHandle(msg, session, requestSignal, profile = 'all', personal) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const scope=require('./lib/access').current().scopeKey,key=JSON.stringify([scope,session||'',msg.id]);
  switch (msg.method) {
    case 'notifications/cancelled': {const target=mcpRequests.get(JSON.stringify([scope,session||'',msg.params?.requestId]));target?.abort('MCP request cancelled');return null;}
    case 'initialize':
      return reply({
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false }, ...(personal && {experimental:{'dev-tool/ide':{version:1}}}) },
        serverInfo: { name: 'dt', version: VERSION },
        instructions: personal ? personal.schema.description : require('./lib/webui').prompt(profile),
      });
    case 'ping': return reply({});
    // Desktop VS Code is a client of the trusted laptop listener. Keep editor
    // documents and rendered HTML out of the model's tool list and chat limits.
    case 'dev-tool/ide': {
      if (!personal) return {jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not found'}};
      if (msg.id == null) return null;
      try {
        return reply({value:await require('./lib/ide').request(msg.params,requestSignal)});
      } catch (error) {
        return {jsonrpc:'2.0',id:msg.id,error:{code:-32000,message:errorPayload(error).error}};
      }
    }
    case 'tools/list': return reply({ tools: personal ? [personal.schema] : await tools.schemas({profile}) });
    case 'tools/call': {
      if(mcpRequests.has(key))return {jsonrpc:'2.0',id:msg.id,error:{code:-32600,message:'Request id is already active in this session'}};
      const lifecycle=require('./lib/state-machine').create(require('./lib/lifecycles').mcp),controller=new AbortController(),abort=controller.abort.bind(controller);controller.abort=why=>{if(lifecycle.terminal)return;lifecycle.to('cancelling');abort(why);};const onAbort=()=>controller.abort(requestSignal.reason);if(requestSignal?.aborted)onAbort();else requestSignal?.addEventListener('abort',onAbort,{once:true});mcpRequests.set(key,controller);
      try {
        const operation = personal ? personal.operation(msg.params) : msg.params;
        const invoke=()=>tools.call(operation.name, operation.arguments || {}, {source:'mcp', session,signal:controller.signal});
        const value=operation.networkVia && personal ? await require('./lib/peer-socket').via(operation.networkVia,invoke) : await invoke();
        const delivered = require('./lib/chat-pressure').response(operation.name, value,{session,usage:msg.params?._meta?.['dev-tool/context'],all:msg.params.arguments?.all===true || msg.params.arguments?.arguments?.all===true});
        const result = delivered.value;
        lifecycle.to('replied');
        return reply({ content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],_meta:{'dev-tool/context':delivered.meta} });
      } catch (e) {
        lifecycle.to('replied');
        return reply({ content: [{ type: 'text', text: `Error: ${errorPayload(e).error}` }], structuredContent: errorPayload(e), isError: true });
      } finally {lifecycle.to('closed');mcpRequests.delete(key);requestSignal?.removeEventListener('abort',onAbort);}
    }
    default:
      if (msg.id === undefined) return null; // notifications/initialized etc.
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

async function mcp(req, res, url, personal) {
  const profile=url.searchParams.get('profile') || 'all';
  try{require('./lib/tool-profiles').select([],profile);}catch(error){return send(res,400,{error:error.message});}
  const body = await readJsonBody(req);
  const batch = Array.isArray(body);
  const replies = (await Promise.all((batch ? body : [body]).map(msg => mcpHandle(msg, req.headers['x-openwebui-chat-id'] || req.headers['x-chat-id'] || req.headers['mcp-session-id'],req.dtSignal,profile,personal)))).filter(Boolean);
  if (!replies.length) return send(res, 202, '');
  send(res, 200, batch ? replies : replies[0], { 'mcp-session-id': req.headers['mcp-session-id'] || crypto.randomUUID() });
}

const pageHtml = file => fs.readFileSync(path.join(__dirname,'web',file),'utf8').replace(/<head>/i,'<head><script src="/static/tool-client.js"></script>');
const page = (file) => (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(pageHtml(file));
};
const viewPage = page('view.html');

// ── OpenAPI tool server (Open WebUI) ──────────────────────────────────
// Open WebUI embeds a tool result as an iframe when the response carries
// `Content-Disposition: inline` + `Location`, and gives the model the second element of a
// two-element JSON array body. So table results show up as the live viewer inside the chat.
async function openapi(profile = require('./lib/config').getTools().profile, deferred = false) {
  const paths = {};
  // Native WebUI search can only index operations in its OpenAPI document.
  // Keep the normal profile API slim, and never expand custom profiles.
  let schemas = await tools.schemas({ profile });
  if (deferred && ['qwen','production'].includes(profile) && !Object.hasOwn(require('./lib/config').getTools().profiles || {}, profile)) {
    const loaded = new Set(schemas.map(t => t.name));
    const extra = (await tools.schemas({profile:'all'})).filter(t => !loaded.has(t.name));
    schemas = schemas.concat(extra.map(require('./lib/model-tools').compact));
  }
  for (const t of schemas) {
    paths[`/oapi/${t.name}`] = {
      post: {
        operationId: t.name,
        summary: t.description.split('. ')[0],
        description: t.description,
        requestBody: { required: true, content: { 'application/json': { schema: t.inputSchema } } },
        responses: { 200: { description: 'Tool result' } },
      },
    };
  }
  return { openapi: '3.1.0', info: { title: `dt (${profile})`, version: VERSION, description: require('./lib/tool-profiles').instructions(profile) || 'Microservice investigation and isolated testing tools. Profile selects discovery, not permissions.' }, 'x-dt-profile': profile, paths };
}

async function oapi(req, res, url) {
  const name = url.pathname.split('/').pop();
  let result;
  // Open WebUI says which chat a call comes from when ENABLE_FORWARD_USER_INFO_HEADERS is on
  const session = req.headers['x-openwebui-chat-id'] || req.headers['x-chat-id'] || null;
  let pressure;
  try { const args=await readJsonBody(req);const delivered = require('./lib/chat-pressure').response(name, await tools.call(name, args, { source: 'openapi', session, signal:req.dtSignal }),{session,usage:req.headers['x-dt-context-usage'],all:args.all===true || args.arguments?.all===true});result=delivered.value;pressure=delivered.meta; }
  catch (e) { return send(res, e.statusCode || 400, errorPayload(e)); }
  const target = result && typeof result === 'object' && (result.view || result.dashboard);
  const embed = typeof target === 'string' ? target + (target.includes('?') ? '&' : '?') + 'embed=1' : null;
  const headers={'x-dt-context':JSON.stringify(pressure)};
  if (embed) return send(res, 200, ['embed', result], { ...headers,'content-disposition': 'inline', location: embed });
  send(res, 200, result,headers);
}

const admin = require('./lib/admin');
const tokenOk = (url, value) => results.verify(value, url.searchParams.get('t'));
async function pageAccess(){if(!(await tools.schemas()).some(t=>t.name==='ui_page'))throw Object.assign(Error('Pages are unavailable for this credential'),{code:'DT_ACCESS_DENIED',statusCode:403});}

// [method, path or prefix*, trusted only, handler]
// Pages are plain HTML; their data comes from trusted endpoints, or from ones keyed by an unguessable
// result id / signed token (embeds in Open WebUI load them from a sandboxed, cross-origin iframe).
const routes = [
  ['GET','/model/v1/models',true,(req,res)=>require('./lib/model-gateway').handle(req,res,'models')],
  ['POST','/model/v1/chat/completions',true,async(req,res)=>require('./lib/model-gateway').handle(req,res,'chat/completions',await readJsonBody(req))],
  ['GET','/investigations',true,page('investigations.html')],
  ['GET','/api/grafana/investigation',true,(req,res,url)=>{res.setHeader('cache-control','no-store');send(res,200,require('./lib/investigation-publication').data(Object.fromEntries(url.searchParams)));}],
  ['GET','/i/*',true,(req,res,url)=>{res.writeHead(302,{location:require('./lib/investigation-publication').redirect(url.pathname.split('/').pop()),'cache-control':'no-store'});res.end();}],
  ['GET','/api/grafana/notebook',true,async(req,res,url)=>{res.setHeader('cache-control','no-store');send(res,200,await require('./lib/pg-notebooks').data(Object.fromEntries(url.searchParams)));}],
  ['GET','/n/*',true,(req,res,url)=>{res.writeHead(302,{location:require('./lib/pg-notebooks').redirect(url.pathname.split('/').pop(),url.searchParams),'cache-control':'no-store'});res.end();}],
  ['GET','/notebooks',true,(req,res,url)=>{if(url.searchParams.get('grafana')==='1'){res.writeHead(302,{location:require('./lib/pg-notebooks').redirect(url.searchParams.get('id'),url.searchParams),'cache-control':'no-store'});res.end();}else page('notebooks.html')(req,res,url);}],
  ['GET','/api/grafana/data/*',true,async(req,res,url)=>{const args=Object.fromEntries(url.searchParams);res.setHeader('cache-control','no-store');send(res,200,await require('./lib/grafana').data(url.pathname.split('/').pop(),args));}],
  ['GET', '/api/capabilities', true, async (req,res,url) => send(res,200,await require('./lib/capability-map').graph({env:url.searchParams.get('env')||undefined}))],
  ['GET', '/ui-trace', true, page('ui-trace.html')],
  ['GET', '/handbook', true, page('handbook.html')],
  ['GET', '/api/handbook', true, async (req,res) => send(res,200,await require('./lib/handbook').catalog())],
  ['GET', '/api/handbook/context', true, async (req,res,url) => send(res,200,await require('./lib/handbook').selfContext({env:url.searchParams.get('env')||undefined}))],
  ['GET', '/api/handbook/sample', true, (req,res,url) => { const view=require('./lib/views').get(url.searchParams.get('view'));if(view.sample===undefined)return send(res,404,{error:'This view has no sample'});send(res,200,{view:view.name,data:view.sample}); }],
  ['GET', '/handbook-images/*', false, (req,res,url) => { const file=require('./lib/handbook').imageFile(url.pathname.slice('/handbook-images/'.length));if(!file)return send(res,404,{error:'Unknown handbook image'});res.writeHead(200,{'content-type':'image/png','cache-control':'public, max-age=3600','x-content-type-options':'nosniff'});res.end(fs.readFileSync(file)); }],
  ['GET', '/self-reflection', true, page('self-reflection.html')],
  ['GET', '/api-client', true, page('api-client.html')],
  ['GET', '/mapping-debugger', true, page('mapping-debugger.html')],
  ['GET', '/editor', true, page('editor.html')],
  ['GET', '/studio', true, page('studio.html')],
  ['GET', '/tasks', true, page('tasks.html')],
  ['GET','/api/ui-events',true,async(req,res,url)=>{const B=require('./lib/ui-events'),channel=url.searchParams.get('channel');await B.access(channel);return B.sse(req,res,{channel,after:url.searchParams.get('after')||undefined});}],
  ['GET','/pages',false,(req,res,url)=>{
    if(!trusted(req)){const next='/pages'+url.search,escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));res.writeHead(401,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'"});return res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to Pages</title><link rel="stylesheet" href="/static/ui.css"><main class="wrap"><h1>Sign in to Pages</h1><p>Shared definitions run with your own access. Your token stays out of the URL.</p><form action="/api/session" method="post"><input type="hidden" name="next" value="'+escape(next)+'"><label for="token">Access token</label> <input id="token" name="token" type="password" required autocomplete="current-password"> <button>Sign in</button></form></main></html>');}
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'; connect-src 'self'; img-src data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"});res.end(pageHtml('pages.html'));
  }],
  ['GET','/api/pages/catalog',true,async(req,res)=>{await pageAccess();send(res,200,await require('./lib/ui-pages').catalog());}],
  ['POST','/api/pages/detail',true,async(req,res)=>{await pageAccess();send(res,200,await require('./lib/ui-pages').detail(await readJsonBody(req)));}],
  ['GET','/api/pages/job',true,async(req,res,url)=>{await pageAccess();send(res,200,await require('./lib/ui-pages').run({job:url.searchParams.get('job')}));}],
  ['GET', '/', false, (req, res) => send(res, 200, { name: 'dt', mcp: '/mcp', openapi: '/openapi.json', tools: '/api/tools', status: '/api/status', admin: '/admin', results: '/view', prompt: '/api/prompt' })],
  ['GET', '/ready', false, async (req,res)=>{
    const status = await req.dtReadiness();
    send(res,status.ok?200:503,status);
  }],
  ['GET', '/health', false, (req, res) => send(res, 200, { ok: true, version: VERSION })],
  ['GET', '/api/status', false, (req, res) => send(res, 200, { trusted: trusted(req), ...status() })],
  ['GET', '/api/prompt', false, (req, res, url) => { res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' }); res.end(require('./lib/webui').prompt(url.searchParams.get('profile') || undefined)); }],
  ['GET', '/api/find', true, async (req, res, url) => send(res, 200, await require('./lib/isolate').exec('catalog','find',[url.searchParams.get('env') || envNames()[0], url.searchParams.get('q') || '', { limit: Number(url.searchParams.get('limit')) || 300 }]))],
  ['GET', '/api/tools', false, async (req, res, url) => send(res, 200, await tools.schemas({ profile: url.searchParams.get('profile') || 'all' }))],
  ['POST', '/api/tool/*', true, async (req, res, url) => {
    try { send(res, 200, { result: await tools.call(url.pathname.split('/').pop(), await readJsonBody(req), { source: 'api', session: req.headers['x-openwebui-chat-id'] || req.headers['x-chat-id'], signal:req.dtSignal }) }); }
    catch (e) { send(res, e.statusCode || 400, errorPayload(e)); }
  }],
  ['GET', '/openapi.json', false, async (req, res, url) => send(res, 200, await openapi(url.searchParams.get('profile') || undefined, url.searchParams.get('deferred') === '1'))],
  ['GET', '/openapi/*', false, async (req, res, url) => { const name = url.pathname.slice('/openapi/'.length); if (!/^[a-z][\w-]*\.json$/.test(name)) return send(res, 404, { error: 'Unknown profile URL' }); send(res, 200, await openapi(name.slice(0, -5), url.searchParams.get('deferred') === '1')); }],
  ['GET', '/contracts/*', false, (req, res, url) => { const full = require('./lib/contracts').resolve(url.pathname.slice('/contracts/'.length)); if (!full) return send(res, 404, { error: 'Unknown contract' }); send(res, 200, fs.readFileSync(full, 'utf8')); }],
  ['POST', '/oapi/*', true, oapi],

  // admin: watch, edit and refresh the index
  ['POST','/api/session',false,async(req,res)=>{
    const form=String(req.headers['content-type']||'').startsWith('application/x-www-form-urlencoded'),body=await readJsonBody(req,form),token=(String(req.headers.authorization||'').match(/^Bearer\s+(.+)$/i)||[])[1]||body.token;
    if(typeof token!=='string'||token.length>8192)return send(res,401,{error:'A valid token is required'});
    const identity=require('./lib/access').identity({...req,headers:{...req.headers,authorization:'Bearer '+token}});if(!identity)return send(res,401,{error:'Invalid or expired token'});
    const cookie=`dt_key=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${getServer().securityProfile==='team'?'; Secure':''}`;
    let next='/admin';if(typeof body.next==='string'&&body.next.length<5000){const target=new URL(body.next,'http://local');if(target.origin==='http://local'&&['/workbench','/pages','/editor','/studio'].includes(target.pathname))next=target.pathname+target.search;}res.writeHead(303,{location:next,'set-cookie':cookie,'cache-control':'no-store','referrer-policy':'no-referrer'});res.end();
  }],
  ['GET', '/admin', false, (req, res, url) => {
    const key = getServer().securityProfile==='team'?null:url.searchParams.get('key');
    if (key && require('./lib/access').identity({...req,headers:{...req.headers,authorization:'Bearer '+key}})) {
      res.writeHead(302, { location: '/admin', 'set-cookie': `dt_key=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${getServer().securityProfile==='team'?'; Secure':''}` });
      return res.end();
    }
    if (!trusted(req)) { res.writeHead(401, {'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'"});return res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to dev-tool</title><link rel="stylesheet" href="/static/ui.css"><main class="wrap"><h1>Sign in to dev-tool</h1><p>Use your access token. It stays out of the URL.</p><form action="/api/session" method="post"><label for="token">Access token</label> <input id="token" name="token" type="password" required autocomplete="current-password"> <button type="submit">Sign in</button></form></main></html>'); }
    page('admin.html')(req, res);
  }],
  ['GET', '/api/admin/overview', true, async (req, res, url) => send(res, 200, await require('./lib/service-overview').inventory(url.searchParams.get('env')))],
  ['GET', '/api/admin/status', true, async (req, res) => send(res, 200, await admin.status())],
  ['GET','/workbench',false,(req,res,url)=>{
    if(!trusted(req)){const next='/workbench'+url.search;res.writeHead(401,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'"});return res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to Workbench</title><link rel="stylesheet" href="/static/ui.css"><main class="wrap"><h1>Sign in to Workbench</h1><p>Open this page directly if your chat blocks authenticated embeds. Use your access token; it stays out of the URL.</p><form action="/api/session" method="post"><input type="hidden" name="next" value="'+next.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))+'"><label for="token">Access token</label> <input id="token" name="token" type="password" required autocomplete="current-password"> <button type="submit">Sign in</button></form></main></html>');}page(url.searchParams.get('radial')==='1'?'radial.html':'admin.html')(req,res);
  }],
  ['POST','/api/admin/workbench/tree',true,async(req,res)=>send(res,200,await require('./lib/workbench-explorer').tree(await readJsonBody(req)))],
  ['POST','/api/admin/workbench/detail',true,async(req,res)=>send(res,200,await require('./lib/workbench-explorer').detail(await readJsonBody(req)))],
  ['POST','/api/admin/workbench/search',true,async(req,res)=>send(res,200,await require('./lib/workbench-explorer').search(await readJsonBody(req)))],
  ['GET', '/api/admin/workbench', true, async (req, res, url) => send(res, 200, await require('./lib/workbench').bootstrap({ env: url.searchParams.get('env') || undefined }))],
  ['POST', '/api/admin/workbench/choices', true, async (req, res) => send(res, 200, await require('./lib/workbench').choices(await readJsonBody(req)))],
  ['POST', '/api/admin/workbench/run', true, async (req, res) => send(res, 202, await require('./lib/workbench').start(await readJsonBody(req)))],
  ['GET', '/api/admin/workbench/run/*', true, (req, res, url) => send(res, 200, require('./lib/workbench').state(url.pathname.split('/').pop()))],
  ['GET', '/api/admin/workbench/evidence/*', true, (req, res, url) => send(res, 200, require('./lib/workbench').evidence(url.pathname.split('/').pop()))],
  ['POST', '/api/admin/workbench/assist', true, async (req, res) => { const body = await readJsonBody(req); send(res, 200, await require('./lib/execution').run({ kind: 'tool', tool: 'workbench_help', source: 'workbench', signal: req.dtSignal }, () => require('./lib/workbench').assist(body))); }],
  ['POST', '/api/admin/job/*/cancel', true, async (req, res, url) => {
    try { send(res, 200, await require('./lib/native-runner').controlJob(url.pathname.split('/').slice(-2)[0], {cancel:true,reason:'cancelled from /admin'})); } catch (e) { send(res, 404, { error: e.message }); }
  }],
  ['POST', '/api/admin/tools/reload', true, async (req, res) => send(res, 200, await tools.reload(await readJsonBody(req)))],
  ['POST', '/api/admin/refresh', true, async (req, res) => {
    try { const job = require('./lib/indexer').refresh(await readJsonBody(req)); send(res, 202, { id: job.id, key: job.key, state: job.state }); }
    catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/admin/jobs', true, async (req, res) => send(res, 200, (await require('./lib/native-runner').recent({limit:0,jobLimit:50})).jobs)],
  ['GET', '/api/admin/job/*', true, async (req, res, url) => { const j = await require('./lib/native-runner').controlJob(url.pathname.split('/').pop()); j ? send(res, 200, j) : send(res, 404, { error: 'no such job' }); }],
  ['GET', '/api/admin/object', true, (req, res, url) => send(res, 200, admin.object(url.searchParams.get('env') || envNames()[0], url.searchParams.get('name') || ''))],
  ['GET', '/api/admin/config', true, (req, res) => send(res, 200, admin.readConfig())],
  ['POST', '/api/admin/config', true, async (req, res) => {
    try { send(res, 200, await admin.writeConfig(...((b)=>[b.text,b.expected_revision])(await readJsonBody(req)))); } catch (e) { send(res, e.statusCode||400, errorPayload(e)); }
  }],
  ['GET', '/api/admin/notes', true, (req, res) => send(res, 200, require('./lib/notes').all())],
  ['POST', '/api/admin/notes', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, admin.setNote(b.name, b.note)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/repos', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, admin.setRepo(b.service, b.repo)); } catch (e) { send(res, 400, { error: e.message }); }
  }],

  // saved scripts and API routes
  ['GET', '/api/admin/scripts', true, (req, res) => send(res, 200, require('./lib/scripts').list())],
  ['GET', '/api/admin/script', true, (req, res, url) => {
    try { send(res, 200, require('./lib/scripts').get(url.searchParams.get('id'))); } catch (e) { send(res, 404, { error: e.message }); }
  }],
  ['POST', '/api/admin/script', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, require('./lib/scripts').save(b.id, b.script)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/script/run', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, await require('./lib/scripts').run(b.id, b.params || {})); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/script/delete', true, async (req, res) => {
    try { send(res, 200, require('./lib/scripts').remove((await readJsonBody(req)).id)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/scripts/folder', true, async (req, res) => {
    try { send(res, 200, require('./lib/scripts').mkdir((await readJsonBody(req)).path)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/scripts/folder/delete', true, async (req, res) => {
    try { send(res, 200, require('./lib/scripts').removeFolder((await readJsonBody(req)).path)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/scripts/move', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, require('./lib/scripts').move(b.from, b.to)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/scripts/copy', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, require('./lib/scripts').copy(b.from, b.to)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/admin/collection', true, (req, res, url) => {
    try { send(res, 200, require('./lib/scripts').getCollection(url.searchParams.get('path'))); } catch (e) { send(res, 404, { error: e.message }); }
  }],
  ['POST', '/api/admin/collection', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, require('./lib/scripts').setCollection(b.path, b)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/admin/calls', true, async (req, res, url) => send(res, 200, (await require('./lib/calls').historyPage({ q: url.searchParams.get('q') || '', source: url.searchParams.get('source') || '', limit: 300 })).records)],
  ['GET', '/api/admin/patterns', true, (req, res) => send(res, 200, require('./lib/calls').patterns({ limit: 30 }))],
  ['GET', '/api/admin/views', true, (req, res) => send(res, 200, require('./lib/views').list())],
  ['GET', '/api/admin/view', true, (req, res, url) => { try { send(res, 200, require('./lib/views').get(url.searchParams.get('name'))); } catch (e) { send(res, 404, { error: e.message }); } }],
  ['POST', '/api/admin/view', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, require('./lib/views').save(b.name, b)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/view/delete', true, async (req, res) => {
    try { send(res, 200, require('./lib/views').remove((await readJsonBody(req)).name)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['POST', '/api/admin/view/preview', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, { html: require('./lib/views').render(b.name || 'preview', b.sample, { title: b.title || `${b.name || 'view'} (sample data)` }, { html: b.html, metaCsp: true, embed: true }) }); }
    catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/admin/sites', true, (req, res) => send(res, 200, admin.sites())],
  ['POST', '/api/admin/sites', true, async (req, res) => {
    try { const b = await readJsonBody(req); send(res, 200, await admin.saveSite(b.was || '', b.site === undefined ? null : b.site)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/admin/routes', true, (req, res, url) => send(res, 200, {
    routes: require('./lib/routes').list({ q: url.searchParams.get('q') || '', service: url.searchParams.get('service') || '' }),
    sites: require('./lib/config').getBrowser().sites.map(({ secrets, ...s }) => ({ ...s, secrets: secrets.length })),
  })],

  ['GET', '/dash', false, page('dash.html')],
  ['GET', '/showcase/*', false, page('showcase.html')],
  ['GET', '/api/dash', false, async (req, res, url) => {
    const env = url.searchParams.get('env') || envNames()[0];
    const ok = tokenOk(url, `dash:${env}`);
    if (!ok && !trusted(req)) return send(res, 403, { error: 'needs a dashboard link from the overview tool' });
    send(res, 200, await require('./lib/dashboard').overview(env), {});
  }],
  ['GET', '/static/*', false, (req, res, url) => {
    const name = url.pathname.slice('/static/'.length);
    const type = { '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf' }[path.extname(name)];
    if (!type || !/^(?:views\/|vendor\/(?:ecs-canvas|codemirror|workbench)\/)?[\w.-]+$/.test(name) || !fs.existsSync(path.join(__dirname, 'web', name))) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' });
    res.end(fs.readFileSync(path.join(__dirname, 'web', name)));
  }],
  ['GET', '/logs/*', false, page('logs.html')],
  ['GET', '/map-preview/*', false, (req,res,url)=>{const r=results.load(url.pathname.split('/').pop());if(!r||r.kind!=='map-preview'||!/^image\/(png|jpeg|webp)$/.test(r.image?.mimeType)||!/^[A-Za-z0-9+/]+={0,2}$/.test(r.image?.data))return send(res,404,{error:'Screenshot not found'});const title=String(r.title||'Screenshot').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"});res.end(`<html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:12px;font:13px system-ui;background:#fafafa;color:#222}img{max-width:100%;height:auto}h1{font-size:15px}</style><h1>${title}</h1><p>Captured ${r.capturedAt}</p><img alt="${title}" src="data:${r.image.mimeType};base64,${r.image.data}"><script>const report=()=>{if(parent!==window)parent.postMessage({type:"iframe:height",height:Math.ceil(document.body.getBoundingClientRect().height)+24},"*")};new ResizeObserver(report).observe(document.body);addEventListener("load",report);for(const ms of [500,1500,3000])setTimeout(report,ms);</script></html>`);}],
  ['GET', '/map/*', false, page('map.html')],
  ['GET', '/architecture/*', false, page('architecture.html')],
  ['GET', '/api/architecture/*', false, (req,res,url) => require('./lib/architecture-http').handle(req,res,url)],
  ['GET', '/api/map/*', false, async (req,res,url) => {
    try {
      const parts=url.pathname.split('/').filter(Boolean), id=parts[2], action=parts[3]||'graph', result=results.load(id);
      if(!result||result.kind!=='map') return send(res,404,{error:'Map result not found'});
      const M=require('./lib/service-map'), a={...result.map}; delete a.refresh;
      if(action==='graph') {
        if(url.searchParams.has('focus')) a.focus=url.searchParams.get('focus')||undefined;
        if(url.searchParams.has('candidates'))a.include_candidates=url.searchParams.get('candidates')==='1';
        if(url.searchParams.has('libraries'))a.include_libraries=url.searchParams.get('libraries')==='1';
        const bytes=await M.snapshot(a);res.writeHead(200,{'content-type':'application/vnd.dt.map','cache-control':'no-store','x-content-type-options':'nosniff','x-dt-map-focus':encodeURIComponent(a.focus||(a.layer?'feature:'+a.layer:'')),'x-dt-map-libraries':a.include_libraries?'1':'0','x-dt-map-candidates':a.include_candidates?'1':'0'});res.end(bytes);
      } else if(action==='full'){const g=await M.graph(a.env);res.writeHead(200,{'content-type':'application/vnd.dt.map','content-disposition':'attachment; filename="microservices.dtm"'});res.end(g.bytes);}
      else if(action==='node')send(res,200,await M.inspect({env:a.env,id:url.searchParams.get('id')}));
      else if(action==='neighbors')send(res,200,await M.neighbors({env:a.env,id:url.searchParams.get('id'),limit:30,include_candidates:url.searchParams.get('candidates')==='1',include_libraries:url.searchParams.get('libraries')==='1'}));
      else if(action==='search')send(res,200,await M.search({env:a.env,query:url.searchParams.get('q')||'',include_libraries:url.searchParams.get('libraries')==='1',limit:30}));
      else send(res,404,{error:'Unknown map action'});
    }catch(e){send(res,400,errorPayload(e));}
  }],
  ['GET', '/pr/*', false, page('pr.html')],
  ['GET', '/passport/*', false, page('passport.html')],
  ['GET', '/api/passport/*', false, (req, res, url) => {
    const service = decodeURIComponent(url.pathname.split('/').pop());
    const ok = tokenOk(url, `passport:${service}`);
    if (!ok && !trusted(req)) return send(res, 403, { error: 'needs a passport link from the passport tool' });
    const p = require('./lib/passport').load(service,{env:url.searchParams.get('env')||undefined});
    p ? send(res, 200, { ...p, bitbucketUrl: require('./lib/config').getPersonal().bitbucket.url }, {}) : send(res, 404, { error: `No passport for ${service}` }, {});
  }],
  ['GET', '/view', true, viewPage],
  ['GET', '/view/*', false, viewPage],
  // views: sandboxed pages with their data inside; ?view=<name> shows the same data another way
  ['GET','/play/*',false,(req,res,url)=>{const id=url.pathname.split('/').pop();require('./lib/notebook-player').snapshot(id);res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors *"});res.end(pageHtml('notebook-player.html'));}],
  ['GET','/api/notebook-player/*',false,(req,res,url)=>send(res,200,require('./lib/notebook-player').data(url.pathname.split('/').pop()))],
  ['POST','/api/notebook-replay/*',true,async(req,res,url)=>{const restoreStory=!require('./lib/access').current().storyBound&&!req.headers['x-dt-story']&&!req.headers['x-openwebui-chat-id']&&!req.headers['x-chat-id'];send(res,200,await require('./lib/notebook-player').replay(url.pathname.split('/').pop(),await readJsonBody(req),{restoreStory}));}],
  ['GET', '/show/*', false, (req, res, url) => {
    const key=url.pathname.split('/').pop(),named=require('./lib/named-views');let r=results.load(key);
    if(!results.raw(key)&&named.slug(key))try{r=named.resolve(key,{scope:url.searchParams.get('scope')||'shared',revision:url.searchParams.get('revision')||undefined,capability:url.searchParams.get('key')||undefined,authenticated:trusted(req)});}catch(e){if(e.code!=='DT_NOT_FOUND')return send(res,e.statusCode||400,{error:e.message});}
    if (!r) return send(res, 404, { error: 'No such result (results are kept for the latest 500 runs)' });
    const data = r.kind === 'view' ? r.data : r.rows;
    const view = url.searchParams.get('view') || (r.kind === 'view' ? r.view : 'table');
    let html, policy;
    try { const V=require('./lib/views'),definition=V.get(view);policy=V.policy(definition);html = V.render(view, data, { title: r.namedView?.name || r.title || r.query || '', at: r.at, id: r.id, client:r.client, story:r.owner?.storyId }, { embed: url.searchParams.has('embed'),definition }); }
    catch (e) { return send(res, 404, { error: e.message }); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy, 'referrer-policy':'no-referrer', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(html);
  }],
  // a workspace patch as a file (the unguessable result id is the key, like /show)
  ['GET', '/patch/*', false, (req, res, url) => {
    const r = results.load(url.pathname.split('/').pop().replace(/\.patch$/, ''));
    if (!r || r.kind !== 'view' || r.view !== 'patch') return send(res, 404, { error: 'No such patch' });
    res.writeHead(200, { 'content-type': 'text/x-diff; charset=utf-8', 'content-disposition': `attachment; filename="${String(r.data.id || 'dt').replace(/[^\w.-]/g, '_')}.patch"`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(r.data.patch || '');
  }],
  // the file browser: a stored listing of one store directory; previews only inside it
  ['GET', '/files/*', false, page('files.html')],
  ['GET', '/api/files/*', false, async (req, res, url) => {
    const r = results.load(url.pathname.split('/').pop());
    if (!r || r.kind !== 'view' || r.view !== 'files') return send(res, 404, { error: 'No such file listing' });
    const p = url.searchParams.get('path');
    if (p === null) return send(res, 200, r);
    const F = require('./lib/files');
    let rel;
    try { rel = F.rel(p); } catch (e) { return send(res, 400, { error: e.message }); }
    if (!r.data.entries.some(e => !e.dir && e.path === rel)) return send(res, 403, { error: 'not a file of this listing' });
    try { send(res, 200, await F.preview(r.data.store, rel)); } catch (e) { send(res, 400, { error: e.message }); }
  }],
  ['GET', '/api/results', true, (req, res) => send(res, 200, results.list())],
  ['GET', '/api/result/*', false, (req, res, url) => {
    const r = results.load(url.pathname.split('/').pop());
    r ? send(res, 200, r) : send(res, 404, { error: 'No such result' });
  }],
  ['POST', '/mcp', true, mcp],
  ['GET', '/mcp', true, (req, res) => send(res, 405, { error: 'no SSE stream; POST JSON-RPC' }, { allow: 'POST' })],
  ['DELETE', '/mcp', true, (req, res) => send(res, 200, {})],
];

// Opt-in local IPC. No IDE methods are exposed over TCP or forwarded to WebUI.
function attachIde(server) {
  const socket = process.env.DT_IDE_SOCKET;
  if (!socket) return;
  const ide = require('./lib/ide');
  ide.localOnly();
  if (!path.isAbsolute(socket) || Buffer.byteLength(socket)>100)
    throw Error('DT_IDE_SOCKET must be a short absolute Unix socket path');
  const dir = path.dirname(socket);
  fs.mkdirSync(dir,{mode:0o700,recursive:true});
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid!==process.getuid() || (stat.mode & 0o077))
    throw Error('Use a private directory (mode 0700) for DT_IDE_SOCKET');
  const ipc = httpMod.createServer(async(req,res)=>{
    if(req.url!=='/ide' || req.method!=='POST' || req.headers.origin) return send(res,403,{error:'IDE request required'});
    const controller = new AbortController();
    res.once('close',()=>{if(!res.writableEnded)controller.abort();});
    try {
      const value = await ide.request(await readJsonBody(req),controller.signal);
      send(res,200,{value});
    } catch(e) { if(!res.destroyed)send(res,e.statusCode||400,errorPayload(e)); }
  });
  let closed=false;
  server.once('close',()=>{closed=true;ipc.close();});
  const listen=()=>{if(!closed)ipc.listen(socket,()=>fs.chmodSync(socket,0o600));};
  if(!fs.existsSync(socket))return listen();
  const prior=fs.lstatSync(socket);
  if(!prior.isSocket())throw Error('DT_IDE_SOCKET path is occupied');
  const probe=require('node:net').connect(socket);
  probe.once('connect',()=>{probe.destroy();throw Error('Another dev-tool is using DT_IDE_SOCKET');});
  probe.once('error',e=>{
    if(e.code!=='ECONNREFUSED' || fs.lstatSync(socket).ino!==prior.ino)throw e;
    fs.unlinkSync(socket);
    listen();
  });
}

function start({ port = 4000, host = '127.0.0.1' } = {}) {
  require('./lib/operational-metrics').start();
  const availability = require('./lib/tool-availability');
  const server = httpMod.createServer((req,res)=>{
    req.dtReadiness=monitor.readiness;
    monitor.observe(req,res);
    handleRequest(req,res).catch(error=>{
      availability.log('request_failed',{code:availability.code(error)});
      if (res.headersSent || res.destroyed) return res.destroy();
      send(res,500,{error:'Request failed'});
    });
  });
  const monitor = availability.monitor(server);
  async function handleRequest(req,res) {
    const controller=new AbortController();req.dtSignal=controller.signal;
    const disconnected=()=>{if(!res.writableEnded)controller.abort('HTTP client disconnected');};
    req.once('aborted',disconnected);res.once('close',disconnected);
    let url;
    try { url = new URL(req.url, 'http://x'); }
    catch { return send(res,400,{error:'Invalid request URL'}); }
    const A=require('./lib/access');
    let identity;try{if(require('./lib/cors').handle(req,res))return;require('./lib/security').enforce(req);identity=A.identity(req);}catch(e){return send(res,e.statusCode||403,errorPayload(e));}
    const supplied=!!req.headers.authorization||!!cookie(req,'dt_key');
    if(!identity&&getServer().securityProfile==='team'&&url.pathname==='/api/status')return send(res,403,{error:'Authentication is required'});
    if(!identity&&(getServer().accessTokens.length||getServer().securityProfile==='team')&&(['/api/tools','/openapi.json'].includes(url.pathname)||url.pathname.startsWith('/openapi/')))return send(res,403,{error:'Authentication is required'});
    const protectedRuntime=url.pathname.startsWith('/api/admin/runtime')||url.pathname.startsWith('/api/admin/execution/')||url.pathname.startsWith('/api/admin/metadata');
    let route = routes.find(([m, p]) => m === req.method && (p.includes('*/')
      ? new RegExp('^' + p.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$').test(url.pathname)
      : p.endsWith('*') ? url.pathname.startsWith(p.slice(0, -1)) : url.pathname === p));
    if(protectedRuntime)route=[req.method,url.pathname,true,null];
    try {
      if (!route) return send(res, 404, { error: 'not found' });
      if(req.method!=='GET'&&url.pathname!=='/api/admin/config'&&url.pathname!=='/api/session'&&require('./lib/config').generation().lastError)return send(res,503,{error:'Configuration is invalid; repair it in Admin before starting new work',code:'DT_CONFIG_INVALID'});
      if (route[2] && !identity) return send(res, 403, { error: 'Authentication is required' });
      if(supplied&&!identity&&!['/admin','/api/session'].includes(url.pathname))return send(res,403,{error:'Invalid access token'});
      let scope=identity||A.LEGACY;
      if(identity&&!identity.storyBound&&!req.headers['x-dt-story']&&!req.headers['x-openwebui-chat-id']&&!req.headers['x-chat-id']&&url.pathname.startsWith('/show/')&&url.searchParams.get('scope')==='private'&&url.searchParams.get('story'))scope={...identity,storyId:url.searchParams.get('story')};
      // Keyed immutable result links remain read-only capabilities for sandboxed embeds.
      // Explicit story headers are enforced; same-principal browser embeds restore their saved story.
      {const key=url.pathname.match(/\/(?:architecture|map|map-preview|show|patch|logs|view|result|files)\/([a-z0-9]+)(?:\.patch)?(?:\/|$)/)?.[1];if(key){const value=results.raw(key);if(value?.owner&&(!identity||(!req.headers['x-dt-story']&&!req.headers['x-openwebui-chat-id']&&!req.headers['x-chat-id']&&!identity.storyBound&&identity.principalId===value.owner.principalId)))scope={...value.owner,role:'user'};}}
      const workRequest=url.pathname==='/mcp'||url.pathname.startsWith('/api/tool/')||url.pathname==='/api/admin/refresh'||url.pathname==='/model/v1/chat/completions';
      await A.run(scope,()=>require('./lib/telemetry').withCarrier(workRequest?{traceparent:req.headers.traceparent}:null,async()=>{
        const observation=workRequest?require('./lib/telemetry').begin('http.server',{'dt.kind':'http','http.request.method':req.method,'http.route':route[1]},{kind:1}):null;
        const handle=async()=>{
        try {
        const globalWrite=req.method!=='GET'&&['/api/admin/tools/reload','/api/admin/refresh','/api/admin/notes','/api/admin/repos','/api/admin/sites'].includes(url.pathname);
        if(url.pathname==='/api/admin/config'||globalWrite)A.requireAdmin();
        if(protectedRuntime){if(!await require('./lib/runtime-admin').handle(req,res,url,send,readJsonBody))send(res,404,{error:'Unknown runtime endpoint'});return;}
        await route[3](req,res,url);
        } catch(error){observation?.end(error,{'http.response.status_code':error.statusCode||500});throw error;}
        finally{observation?.end(null,{'http.response.status_code':res.statusCode});}
        };
        return observation?observation.run(handle):handle();
      }));
    } catch (e) {
      if (!res.headersSent) send(res, e.statusCode || (['DT_NOT_FOUND','NOT_FOUND'].includes(e.code)?404:['STATE_CONFLICT','STALE_REVISION'].includes(e.code)?409:e.code === 'DT_PROFILE_UNKNOWN' || e.code === 'DT_ARGUMENT_INVALID' ? 400 : 500), errorPayload(e)); else res.end();
    }
  }
  require('./lib/tool-socket').attach(server,{errorPayload});
  server.once('close',()=>{require('./lib/automation-flow').close().catch(()=>{});require('./lib/operational-metrics').stop().catch(()=>{});});
  // the browser container starts after dt is healthy and reads these secrets once
  try { require('./lib/browser').writeSecrets(); } catch (e) { console.error(`browser secrets: ${e.message}`); }
  monitor.readiness();
  require('./lib/task-harness').startSupervisor().catch(e => console.error(`task harness: ${e.message}`));
  server.once('close', () => { require('./lib/task-harness').close().catch(() => {}); });
  // what fetching and tests need, once at start: problems go to the log (dt doctor for the full list)
  if (!process.env.DT_NO_DOCTOR && !process.env.NODE_TEST_CONTEXT) setTimeout(() => require('./lib/doctor').check().then(d => {
    const bad = d.checks.filter(c => c.status !== 'ok');
    console.error(`doctor: ${d.counts.ok} ok, ${d.counts.warn} warnings, ${d.counts.fail} failing`);
    for (const c of bad) console.error(`doctor: ${c.status.toUpperCase()} ${c.check}: ${c.detail}${c.fix ? ` (fix: ${c.fix})` : ''}`);
  }).catch(e => console.error(`doctor: ${e.message}`)), 2000).unref();
  // workspaces nobody used for tests.workspaceDays
  const sweep = async () => {
    try {
      const removed = await require('./lib/workspace').sweep();
      if (removed.length) console.error('Unused workspaces removed: '+removed.length);
    } catch (error) { availability.log('workspace_sweep_failed',{code:availability.code(error)}); }
  };
  const initialSweep = setTimeout(sweep,5000).unref();
  const periodicSweep = setInterval(sweep,6*3600e3).unref();
  server.once('close',()=>{clearTimeout(initialSweep);clearInterval(periodicSweep);});
  const serviceEnvironmentSweep = setInterval(() => require('./lib/service-environments').maintenance().catch(error => console.error('service environments: ' + error.message)), 30000);
  serviceEnvironmentSweep.unref();
  server.once('close', () => { clearInterval(serviceEnvironmentSweep); require('./lib/service-env-worker').runtime().close(); });
  attachIde(server);
  server.listen(port, host, () => console.error(`dt serve: http://${host}:${port}  (mcp: /mcp, admin: /admin)`));
  return server;
}

// The personal listener deliberately has no admin pages, cookies or story routing.
function personal(port) {
  const api=require('./lib/personal'), config=require('./lib/config');
  api.activate();
  const server=httpMod.createServer(async(req,res)=>{
    try {
      if (!['127.0.0.1','localhost','dt-gateway'].includes(req.headers.host?.split(':')[0]) || req.headers.origin)
        return send(res,403,{error:'Use a local MCP client'});
      const url=new URL(req.url,'http://localhost');
      if(url.pathname!=='/mcp')return send(res,404,{error:'Unknown endpoint'});
      if(req.method!=='POST')return send(res,405,{}, {allow:'POST'});
      const controller=new AbortController();
      req.dtSignal=controller.signal;
      res.once('close',()=>{if(!res.writableEnded)controller.abort();});
      const snapshot=config.load();
      api.settings();
      await config.pin(snapshot,()=>mcp(req,res,url,api));
    } catch(error) {
      if(!res.headersSent)send(res,error.statusCode||400,errorPayload(error));
    }
  });
  attachIde(server);
  return server.listen(port,'127.0.0.1',()=>{
    console.error('dt MCP http://127.0.0.1:'+port+'/mcp');
    api.ready().catch(error=>{console.error(error.message);process.exit(1);});
  });
}
module.exports = { start, trusted, personal };
