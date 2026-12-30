// Private bridge between an authorized test_run and the native coordinator.
// Never forward a shell command, inherited build environment or local credentials.
const crypto = require('node:crypto');
const A = require('./access');
const E = require('./execution');

function validate(target) {
  const { worker, routes = [], environment, kind, principals } = target;
  if (!/^[\w-]{1,64}$/.test(worker) || typeof worker !== 'string' || target.runnerUrl || target.runnerToken)
    throw Error('A native target needs exactly one worker and no legacy runner credentials');
  const config = require('./config').load().raw.execution;
  if (!Object.hasOwn(config?.workers || {}, worker)) throw Error('Unknown native worker');
  if (environment) A.checkEnv(environment);
  if (!Array.isArray(principals) || !principals.includes(A.current().principalId))
    throw A.deny('Native target requires an explicit principal grant');
  if (!Array.isArray(routes) || routes.length > 8 || new Set(routes).size !== routes.length)
    throw Error('Invalid native route list');
  if (target.gradleBuildCache !== undefined && (typeof target.gradleBuildCache !== 'boolean' || (target.gradleBuildCache && kind!=='local')))
    throw Error('Gradle build cache requires a local target');
  if (target.resolveDependencies && !routes.length) throw Error('Dependency downloads require reviewed routes');
  if (kind === 'local' && !routes.length && !Object.keys(target.env || {}).length) return;
  if (kind !== 'live-dev' || !routes.length || target.effects !== 'read-only' || target.postgres ||
      config.workers[worker].transport !== 'openssh') throw Error('Only reviewed live-dev laptop routes are supported');
  for (const id of routes) {
    const route = config.routes?.[id];
    if (route?.network === true && (routes.length!==1 || Object.keys(target.env || {}).length))
      throw Error('A laptop network requires a single reviewed route with no injected bindings');
    if (typeof id !== 'string' || !route || route.worker !== worker || route.environment !== environment ||
        !target.dependencies?.some(d => d.id === route.dependency && d.environment === environment && d.kind === (route.network===true?'vpn-network':'https') && d.access === 'read-only'))
      throw Error('Route must match a reviewed HTTPS or VPN network dependency on this worker');
  }
  for (const [k,v] of Object.entries(target.env || {})) {
    if (!/^[A-Z_]+_URL$/.test(k) || typeof v !== 'string' || !v.startsWith('https://'))
      throw Error('Native targets accept only HTTPS URL bindings');
  }
}

function configured() {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.DT_NATIVE_URL || '') || !process.env.DT_NATIVE_TOKEN)
    throw Error('Native coordinator unavailable. Start with executor up. No local fallback.');
}

const restartMessage = 'The paired configuration or credentials changed. Stop the laptop executor and restart it with executor.ps1 connect on Windows or ./executor up with the paired home on macOS. No PC restart is needed.';
async function configuration() {
  try {
    const {current}=await request('/configuration','GET',undefined,2500);
    if (typeof current==='boolean') return current ? {current} : {current,reason:restartMessage};
  } catch {}
  return {current:null,reason:'Cannot verify laptop settings. Use test_targets with probe set to the default target.'};
}

async function request(route, method, data, timeout = 35000, worker = data?.worker) {
  if(require('node:worker_threads').getEnvironmentData('dt.personal')) {
    const workers=Object.keys(require('./personal').settings().workers||{});
    if(!worker) {
      // Only local journal queries fan out. Never retry a submission on another peer.
      if(route==='/configuration')worker=workers[0];
      else if(route.startsWith('/job/') || route.startsWith('/executions/')) {
        const pages=await Promise.all(workers.map(id=>request(route,method,data,timeout,id)));
        if(route.startsWith('/job/'))return pages.find(Boolean)||null;
        return {items:pages.flatMap(p=>p.items),retired:pages.flatMap(p=>p.retired)};
      }
    }
    if(!workers.includes(worker))throw Error('Choose a configured worker');
    route='/peer/'+worker+route;
  }
  configured();
  const response = await fetch(process.env.DT_NATIVE_URL + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { authorization: 'Bearer ' + process.env.DT_NATIVE_TOKEN, 'content-type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  if (!response.ok) {
    const reason=(await response.text()).slice(0,512);
    if (/changed config/.test(reason)) throw Error(restartMessage);
    throw Error('Native executor: '+reason);
  }
  return response.json();
}

function scope(workspace, target) {
  return crypto.createHash('sha256').update(JSON.stringify([A.current().scopeKey, workspace, target])).digest('hex');
}

function jobOwner() {
  const {scopeKey,webui} = A.current();
  return crypto.createHash('sha256').update(JSON.stringify([scopeKey,webui?.user||null])).digest('hex');
}

function schedulingLane() {
  const {principalId,webui} = A.current();
  return {principal:crypto.createHash('sha256').update(JSON.stringify([principalId,webui?.user||null])).digest('hex'),story:jobOwner()};
}

const jobId = /^[a-zA-Z0-9]{8,64}$/;
const sameUser = item => (item.owner?.webui?.user||null) === (A.current().webui?.user||null);

// Grants are evaluated at read/cancel time, even for an offline receipt.
// Cache checks only within a single page in the current request context.
function authorize(binding, {workspace,local}={}, cache) {
  A.checkTool('test_run');
  if (workspace !== undefined && binding.workspace !== workspace) throw Error('test job belongs to a different workspace');
  if (local && !local.key.startsWith('tests:'+binding.workspace+':')) throw A.deny();
  if (!cache?.workspaces.has(binding.workspace)) {
    require('./workspace').checkId(binding.workspace,{recordUse:false});
    cache?.workspaces.add(binding.workspace);
  }
  const t = cache?.targets.get(binding.target) || require('./test-targets').resolve(binding.target);
  cache?.targets.set(binding.target,t);
  const key = scope(binding.workspace,binding.target);
  if (binding.scope !== key || t.worker !== binding.worker) throw A.deny();
  return t;
}

// Look up only the binding first. Recheck today's resource grants before
// fetching a retained report or asking the worker to stop an attempt.
async function job(id, {cancel=false, workspace, local}={}) {
  if (!process.env.DT_NATIVE_URL || typeof id !== 'string' || !jobId.test(id)) return null;
  if (local && !sameUser(local)) throw A.deny();
  if (local && !local.key?.startsWith('tests:')) return null;
  const route = '/job/'+jobOwner()+'/'+id;
  const binding = await request(route,'GET');
  if (!binding) return null;
  const t = authorize(binding,{workspace,local});
  const key = binding.scope;
  const v = await request(route+'/'+key,cancel?'DELETE':'GET',undefined,undefined,binding.worker);
  if (v.remote.run !== binding.run || v.id !== id) throw A.deny();
  if (t.metadata.manifestSha256 !== binding.targetRevision) v.remote.targetChanged = true;
  const iso = seconds => new Date(seconds*1000).toISOString();
  v.startedAt = local?.startedAt || iso(v.started);
  if (!['running','cancelling'].includes(v.state)) v.endedAt = iso(v.updated);
  v.log = local?.log || v.remote.events.map(e=>iso(e.at)+' '+e.state);
  if (local?.key) v.key = local.key;
  if (v.state === 'done' && local?.state === 'done' && local.result?.execution?.host?.run === binding.run &&
      local.result.execution.host.manifest === v.remote.manifest && local.result.outcome === v.result.outcome &&
      ['passed','failed','errors','skipped'].every(k=>local.result.counts?.[k] === v.result.counts[k])) {
    v.result = local.result;
  }
  const privacy = require('./execution-privacy');
  return privacy.clean(v,s=>privacy.mask(s,Object.values(t.env)));
}

async function controlJob(id, {cancel=false,reason}={}) {
  const J = require('./jobs');
  const local = J.get(id);
  return await job(id,{local,cancel}) || (cancel ? J.cancel(id,reason) : local);
}

function executionContext(id) {
  const record=E.get('job:'+id);
  if (!record) return {};
  const {parentId,revision,registryRevision,traceId,spanId,processId,startedAt}=record;
  return {parentId,revision,registryRevision,traceId,spanId,processId,startedMs:Date.parse(startedAt)};
}

function executionView(record, binding, target, local) {
  const {startedMs,endedMs,...item}=record;
  if (item.remote.run!==binding.run || item.id!=='job:'+item.job ||
      item.workspace!==binding.workspace || item.target!==binding.target) throw A.deny();
  if (target.metadata.manifestSha256!==binding.targetRevision) item.remote.targetChanged=true;
  const {principalId, storyId, scopeKey, multiUser, webui}=A.current();
  item.owner={principalId,storyId,scopeKey,multiUser,...(webui && {webui:{chat:webui.chat,user:webui.user}})};
  item.title=item.tool='tests in '+item.workspace;
  item.parentId ??= local?.parentId ?? null;
  item.startedAt=new Date(startedMs).toISOString();
  if (endedMs!==undefined) item.endedAt=new Date(endedMs).toISOString();
  item.ms=Math.max(0,(endedMs??Date.now())-startedMs);
  return item;
}

async function execution(id, {cancel=false,reason}={}) {
  const fallback=()=>cancel ? E.cancel(id,reason) : E.get(id);
  if (!process.env.DT_NATIVE_URL) return fallback();
  const local=E.get(id);
  if (local && !sameUser(local)) throw A.deny();
  const key=typeof id==='string' && id.startsWith('job:') && id.slice(4);
  if (!key || !jobId.test(key)) return fallback();
  const route='/'+jobOwner()+'/'+key;
  const binding=await request('/job'+route,'GET');
  if (!binding) return fallback();
  const t=authorize(binding);
  const record=await request('/execution'+route+'/'+binding.scope,cancel?'DELETE':'GET',undefined,undefined,binding.worker);
  if (record.id!==id) throw A.deny();
  const result=executionView(record,binding,t,local);
  if (cancel) result.stopped=0; // No local process was killed. Worker state confirms cleanup.
  return result;
}

// Fetch lifecycle metadata in bulk, without reading any report or asking a
// worker to reconnect. A stale local row must never bypass a revoked grant.
async function recent({limit=100,jobLimit=0}={}) {
  const J=require('./jobs');
  if (!process.env.DT_NATIVE_URL) return {
    executions:limit ? E.list({limit}) : [], jobs:jobLimit ? J.list(jobLimit) : []
  };
  limit=Math.max(0,Math.min(500,limit));
  const executions=new Map((limit ? E.list({limit:500}) : []).filter(sameUser).map(e=>[e.id,e]));
  const jobs=new Map((jobLimit ? J.list(100) : []).filter(sameUser).map(j=>[j.id,j]));
  const ids=new Set([...jobs.keys(), ...[...executions.keys()].filter(id=>id.startsWith('job:')).map(id=>id.slice(4))]);
  const page=await request('/executions/'+jobOwner(),'POST',{
    limit:Math.max(limit,jobLimit,1),jobs:[...ids].filter(id=>jobId.test(id))
  });
  for (const id of page.retired) {
    executions.delete('job:'+id);
    jobs.delete(id);
  }
  const cache={workspaces:new Set(),targets:new Map()};
  for (const {binding,execution:record} of page.items) {
    const local=executions.get(record.id);
    const prior=jobs.get(record.job);
    executions.delete(record.id);
    jobs.delete(record.job);
    let target;
    try { target=authorize(binding,{local:prior},cache); }
    catch { continue; } // Deleted workspace, retired target or revoked permission.
    const v=executionView(record,binding,target,local);
    if (limit) executions.set(v.id,v);
    if (jobLimit) {
      const {id,job,source,kind,tool,children,resources,...meta}=v;
      jobs.set(job,{...meta,id:job,executionId:id,log:[],key:prior?.key,
        cleanup:{state:v.state,children,resources,incomplete:Number(v.remote.cleanupPending)}});
    }
  }
  const newest=(rows,n)=>[...rows.values()].sort((a,b)=>String(b.startedAt||'').localeCompare(String(a.startedAt||''))).slice(0,n);
  return {executions:newest(executions,limit),jobs:newest(jobs,jobLimit)};
}

// The bridge derives ownership from the authenticated user. A chat may
// resume only by selecting an explicit, owned run or saved definition.
function serviceTargets() {
  const targets=require('./test-targets');
  const pg=targets.resolve('lab-pg'),offline=targets.resolve('lab-offline');
  if (pg.worker!=='lab' || offline.worker!=='lab' || !pg.metadata.postgres || offline.metadata.postgres ||
      pg.metadata.kind!=='local' || offline.metadata.kind!=='local') throw Error('Use reviewed lab-pg and lab-offline Docker targets');
}
function serviceRequest(action) {
  serviceTargets();
  return request('/environment','POST',{owner:schedulingLane().principal,action});
}
function environment(name,a) {
  const {id,definition,expected_revision,idempotency_key,expected_generation}=a;
  if (a.version===1 || a.warm || a.worker || a.service || a.reveal_secrets || a.write_path || a.read_path || a.job)
    throw Error('Unsupported option for a native dependency environment');
  const selected=()=>({op:id?.startsWith('native-def-')?'definition':'status',id});
  switch (name) {
    case 'service_env_plan':
      if (id && definition) throw Error('Select one definition or id');
      return serviceRequest(id?selected():definition?{op:'plan',definition}:{op:'catalog'});
    case 'service_env_save':
      if (id!==undefined && id!=='native-def-'+definition.name) throw Error('Native definition id must match its name');
      return serviceRequest({op:'save',definition,expected_revision});
    case 'service_env_start':
      return serviceRequest({op:'start',definition,idempotency_key});
    case 'service_env_status':
      return serviceRequest(id?selected():{op:'list'});
    case 'service_env_logs':
      return serviceRequest({op:'logs',id,lines:a.lines});
    case 'service_env_bindings':
      return serviceRequest({op:'bindings',id});
    case 'service_env_control':
      if (!Number.isSafeInteger(expected_generation)) throw Error('Provide expected_generation from service_env_status');
      return serviceRequest({op:'control',id,expected_generation,action:a.action,ttl_ms:a.ttl_ms});
    case 'service_env_request':
      if (a.kind!=='observe' || !a.object || !Number.isSafeInteger(expected_generation) ||
          Object.keys(a).some(k=>!['id','kind','object','expected_generation','limit','timeout_ms','all'].includes(k)))
        throw Error('Use kind=observe with object and expected_generation for a native lease');
      return serviceRequest({op:'observe',id,expected_generation,object:a.object});
    default: throw Error('Unsupported native environment action');
  }
}
async function checkLease(a) {
  const ref=a.service_lease;
  if (a.target!=='lab-offline' || a.remote_run || a.remote_history || a.job || a.postgres || a.fixture_bindings ||
      a.fixture_template || a.fixture_runtime || a.fixture_path || a.db || a.ddl_path)
    throw Error('Use service_lease on lab-offline without another database, fixture or live target');
  const {service_lease:bound}=await require('./tools').call('service_env_bindings',{id:ref.id});
  if (!bound || bound.id!==ref.id || bound.generation!==ref.generation || bound.binding!==ref.binding)
    throw Error('Stale or incorrect service_lease, read service_env_bindings again');
}

function reportInfo(status) {
  const admission={...(status.lease && {serviceLease:status.lease}),...(status.admission && {admission:status.admission}),...(status.postgres && {postgres:status.postgres})};
  if (!status.artifact || status.cleanup_pending) return admission;
  const {sha256,bytes,parts}=status.artifact;
  return {...admission,reportBundle:{sha256,bytes,parts:parts.length,source:status.cached?'coordinator':'worker'},
    ...(Number.isInteger(status.gradle_compile_hits)&&{gradleCompileHits:status.gradle_compile_hits})};
}

async function run({id, nativeJob, serviceLease, postgres, root, target, tool, module, selectors, timeoutMs, log}) {
  const run = crypto.randomBytes(32).toString('hex');
  const key = scope(id,target.metadata.id);
  const route = '/run/' + key + '/' + run;
  const signal = E.signal();
  const cancel = () => request(route,'DELETE',undefined,undefined,target.worker).catch(() => log('Remote cancellation pending: '+run));
  const deadline = Date.now() + Math.min(timeoutMs,3600000) + 60000;
  log('Native run '+run);
  E.check();
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    const repository=require('./buildenv').remoteGradle(target.metadata.id,tool);
    const receipt = await request('/build','POST',{
      ...(repository && {repository}), ...(serviceLease && {lease:serviceLease}),
      run, scope:key, root, target:target.metadata.id, worker:target.worker, tool, module, selectors,
      timeout_ms:timeoutMs, bindings:target.env, ...(postgres && {database:postgres}),
      ...(process.env.DT_NATIVE_ADMISSION==='1' && {lane:schedulingLane()}),
      ...(nativeJob && {job:{context:executionContext(nativeJob),owner:jobOwner(),job:nativeJob,workspace:id,targetRevision:target.metadata.manifestSha256,profile:tool}}),
    },Math.max(60000,Math.min(timeoutMs,3600000)));
    log('Uploaded '+receipt.uploaded+' of '+receipt.files+' source blobs');
    if (receipt.acknowledged === false) log('Waiting for confirmation of the original dispatch '+run);
    let last;
    for (;;) {
      E.check();
      if (Date.now() > deadline) throw Error('Worker outcome unknown, inspect '+run);
      let status;
      try { status = await request(route+'?profile='+tool,'GET',undefined,undefined,target.worker); }
      catch (error) {
        log('Waiting for worker reconnect: '+error.message);
        await require('./limit').sleep(2000, signal);
        continue;
      }
      const msg = status.state+' '+status.message+' '+status.output.trim().split('\n').at(-1).slice(-180);
      if (last !== msg) { log(msg); last = msg; }
      if (!['running','queued'].includes(status.state)) {
        if (status.state === 'cancelled') throw E.abortError('Worker '+run+' cancelled');
        if (status.state !== 'finished' && status.state !== 'timeout') throw Error('Worker '+run+' '+status.state+': '+status.message);
        if (!Array.isArray(status.cases)) throw Error('Native coordinator did not supply verified test cases');
        const runner = {placement:'remote',worker:target.worker,run,generation:receipt.generation,manifest:receipt.manifest,sourceRevision:receipt.revision,uploaded:receipt.uploaded,files:receipt.files,...reportInfo(status)};
        return {runner,code:status.code ?? -1,ms:status.elapsed_ms,killed:status.state==='timeout',out:status.output,
          cases:status.cases};
      }
      await require('./limit').sleep(500,signal);
    }
  } catch (e) {
    if (signal?.aborted) await cancel();
    e.message += ' (native run '+run+')';
    throw e;
  } finally { signal?.removeEventListener('abort',cancel); }
}

// Reconnect after coordinator restart without executing or publishing a new test verdict.
async function inspect({workspace,target,remote_run,remote_cancel,remote_after=0}) {
  require('./workspace').checkId(workspace);
  const t = require('./test-targets').resolve(target);
  if (!t.worker || !/^[a-f0-9]{64}$/.test(remote_run)) throw Error('A worker target and valid remote run are required');
  if (!Number.isSafeInteger(remote_after) || remote_after < 0) throw Error('Invalid remote event cursor');
  const route = '/run/'+scope(workspace,target)+'/'+remote_run;
  const s = await request(remote_cancel ? route : route+'?after='+remote_after,remote_cancel?'DELETE':'GET',undefined,undefined,t.worker);
  const events = s.events || [];
  const privacy = require('./execution-privacy');
  return privacy.clean({workspace,target,remote_run,state:s.state,code:s.code,ms:s.elapsed_ms,
    message:s.message,cleanupPending:s.cleanup_pending,tail:s.output.slice(-4000),reports:s.reports,...reportInfo(s),
    ...(!remote_cancel && {events,nextAfter:events.at(-1)?.seq ?? remote_after})}, v=>privacy.mask(v,Object.values(t.env)));
}

async function probe(id,tool='gradle',workspace) {
  const target=require('./test-targets').resolve(id);
  if (!target.worker || !['node','gradle','maven'].includes(tool))
    throw Error('Probe requires a native worker target and node, gradle or maven');
  let database_owner;
  if (workspace!==undefined) {
    A.checkTool('test_run');
    require('./workspace').checkId(workspace);
    if (!target.metadata.postgres) throw Error('List saved databases with a PostgreSQL target');
    database_owner=crypto.createHash('sha256').update('postgres-v1/'+scope(workspace,id)+'/'+schedulingLane().principal).digest('hex');
  }
  const result=await request('/probe','POST',{target:id,worker:target.worker,tool,bindings:target.env,database_owner},40000);
  if (result.gradleRepositorySupported!==undefined) {
    const details={};
    const repo=require('./buildenv').remoteGradle(id,tool,details);
    result.gradleRepository={...details,properties:Object.keys(repo?.properties||{}),variables:Object.keys(repo?.env||{})};
    if (repo && !result.gradleRepositorySupported) result.ready=false;
  }
  return result;
}

async function history({workspace,target}) {
  require('./workspace').checkId(workspace);
  const t = require('./test-targets').resolve(target);
  if (!t.worker) throw Error('Remote history requires a worker target');
  const result = await request('/history/'+scope(workspace,target),'GET',undefined,undefined,t.worker);
  return {workspace,target,...result};
}

const dial=(worker,host,port)=>request('/dial','POST',{host,port},15000,worker);
module.exports={dial,configuration,environment,checkLease,run,job,controlJob,execution,recent,configured,validate,inspect,probe,history};
