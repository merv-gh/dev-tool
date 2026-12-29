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
      config.workers[worker].transport !== 'openssh') throw Error('Only reviewed live-dev HTTPS routes are supported');
  for (const id of routes) {
    const route = config.routes?.[id];
    if (typeof id !== 'string' || !route || route.worker !== worker || route.environment !== environment ||
        !target.dependencies?.some(d => d.id === route.dependency && d.environment === environment && d.kind === 'https' && d.access === 'read-only'))
      throw Error('Route must match a reviewed HTTPS dependency on this worker');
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

async function request(route, method, data, timeout = 35000) {
  configured();
  const response = await fetch(process.env.DT_NATIVE_URL + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { authorization: 'Bearer ' + process.env.DT_NATIVE_TOKEN, 'content-type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  if (!response.ok) throw Error('Native executor: ' + (await response.text()).slice(0, 512));
  return response.json();
}

function scope(workspace, target) {
  return crypto.createHash('sha256').update(JSON.stringify([A.current().scopeKey, workspace, target])).digest('hex');
}

function jobOwner() {
  const {scopeKey,webui} = A.current();
  return crypto.createHash('sha256').update(JSON.stringify([scopeKey,webui?.user||null])).digest('hex');
}

// Look up only the binding first. Recheck today's resource grants before
// fetching a retained report or asking the worker to stop an attempt.
async function job(id, {cancel=false, workspace, local}={}) {
  if (!process.env.DT_NATIVE_URL || typeof id !== 'string' || !/^[a-zA-Z0-9]{8,64}$/.test(id)) return null;
  if (local && !local.key?.startsWith('tests:')) return null;
  if (local && (local.owner?.webui?.user||null) !== (A.current().webui?.user||null)) throw A.deny();
  const route = '/job/'+jobOwner()+'/'+id;
  const binding = await request(route,'GET');
  if (!binding) return null;
  A.checkTool('test_run');
  if (workspace !== undefined && binding.workspace !== workspace) throw Error('test job belongs to a different workspace');
  if (local && !local.key.startsWith('tests:'+binding.workspace+':')) throw A.deny();
  require('./workspace').checkId(binding.workspace,{recordUse:false});
  const t = require('./test-targets').resolve(binding.target);
  const key = scope(binding.workspace,binding.target);
  if (binding.scope !== key || t.worker !== binding.worker) throw A.deny();
  const v = await request(route+'/'+key,cancel?'DELETE':'GET');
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

function reportInfo(status) {
  if (!status.artifact || status.cleanup_pending) return {};
  const {sha256,bytes,parts}=status.artifact;
  return {reportBundle:{sha256,bytes,parts:parts.length,source:status.cached?'coordinator':'worker'},
    ...(Number.isInteger(status.gradle_compile_hits)&&{gradleCompileHits:status.gradle_compile_hits})};
}

async function run({id, nativeJob, root, target, tool, module, selectors, timeoutMs, log}) {
  const run = crypto.randomBytes(32).toString('hex');
  const key = scope(id,target.metadata.id);
  const route = '/run/' + key + '/' + run;
  const signal = E.signal();
  const cancel = () => request(route,'DELETE').catch(() => log('Remote cancellation pending: '+run));
  const deadline = Date.now() + Math.min(timeoutMs,3600000) + 60000;
  log('Native run '+run);
  E.check();
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    const receipt = await request('/build','POST',{
      run, scope:key, root, target:target.metadata.id, worker:target.worker, tool, module, selectors,
      timeout_ms:timeoutMs, bindings:target.env,
      ...(nativeJob && {job:{owner:jobOwner(),job:nativeJob,workspace:id,targetRevision:target.metadata.manifestSha256,profile:tool}}),
    },Math.max(60000,Math.min(timeoutMs,3600000)));
    log('Uploaded '+receipt.uploaded+' of '+receipt.files+' source blobs');
    if (receipt.acknowledged === false) log('Waiting for confirmation of the original dispatch '+run);
    let last;
    for (;;) {
      E.check();
      if (Date.now() > deadline) throw Error('Worker outcome unknown, inspect '+run);
      let status;
      try { status = await request(route+'?profile='+tool,'GET'); }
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
  const s = await request(remote_cancel ? route : route+'?after='+remote_after,remote_cancel?'DELETE':'GET');
  const events = s.events || [];
  const privacy = require('./execution-privacy');
  return privacy.clean({workspace,target,remote_run,state:s.state,code:s.code,ms:s.elapsed_ms,
    message:s.message,cleanupPending:s.cleanup_pending,tail:s.output.slice(-4000),reports:s.reports,...reportInfo(s),
    ...(!remote_cancel && {events,nextAfter:events.at(-1)?.seq ?? remote_after})}, v=>privacy.mask(v,Object.values(t.env)));
}

async function probe(id,tool='gradle') {
  const target=require('./test-targets').resolve(id);
  if (!target.worker || !['node','gradle','maven'].includes(tool))
    throw Error('Probe requires a native worker target and node, gradle or maven');
  return request('/probe','POST',{target:id,worker:target.worker,tool,bindings:target.env},40000);
}

async function history({workspace,target}) {
  require('./workspace').checkId(workspace);
  const t = require('./test-targets').resolve(target);
  if (!t.worker) throw Error('Remote history requires a worker target');
  const result = await request('/history/'+scope(workspace,target),'GET');
  return {workspace,target,...result};
}

module.exports={run,job,configured,validate,inspect,probe,history};
