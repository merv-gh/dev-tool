// Target manifests are operator configuration, never model-provided shell or credentials.
const personal=()=>require('node:worker_threads').getEnvironmentData('dt.personal')===true;
const crypto = require('crypto');
const os = require('os');
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
const digest = value => crypto.createHash('sha256').update(stable(value)).digest('hex');
const modes = ['fresh','persistent','template'];
function postgresPolicy(manifest) {
  const allowed = manifest.postgresModes === undefined ? modes : manifest.postgresModes;
  if (!Array.isArray(allowed) || !allowed.includes('fresh') || allowed.some(m=>!modes.includes(m)))
    throw Error('postgresModes must include fresh and may include persistent and template');
  return {modes:allowed,default:'fresh',scope:'user, workspace and target',maxSnapshotMiB:32};
}
function postgresChoice(choice,policy) {
  if (choice===undefined) return;
  if (!policy || !choice || !policy.modes.includes(choice.mode))
    throw Error('Select an allowed postgres mode on a reviewed Docker PostgreSQL target such as lab-pg');
  const {mode,seed_path,name,revision,ttl_ms,prepare_only}=choice;
  if (Object.keys(choice).some(k=>!['mode','seed_path','name','revision','ttl_ms','prepare_only'].includes(k)))
    throw Error('Unknown postgres option');
  if (mode==='fresh' ? name!==undefined : typeof name!=='string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(name))
    throw Error('persistent and template require a simple name, fresh never uses one');
  if (seed_path!==undefined && (typeof seed_path!=='string' || !/\.(?:sql|dump)$/.test(seed_path) ||
      /[\\:]/.test(seed_path) || seed_path.split('/').some(s=>['','.','..'].includes(s))))
    throw Error('seed_path must be a relative workspace .sql or .dump file');
  if (revision!==undefined && (mode==='fresh' || typeof revision!=='string' ||
      !(mode==='persistent' && revision==='new') && !/^[a-f0-9]{64}$/.test(revision)))
    throw Error('Use revision=new for create-only or pin an existing PostgreSQL revision');
  if (ttl_ms!==undefined && (mode!=='persistent' || !Number.isInteger(ttl_ms) || ttl_ms<60000 || ttl_ms>604800000))
    throw Error('Persistent database ttl_ms must be 60000..604800000');
  if (prepare_only!==undefined && (typeof prepare_only!=='boolean' || prepare_only && (mode!=='persistent' || !seed_path)))
    throw Error('prepare_only requires persistent and seed_path');
}
function resolve(id = 'local', { env, fixturePath, fixtureRuntime, db, postgres, inspection = false } = {}) {
  if(personal())return require('./personal').target(id,{env,fixturePath,fixtureRuntime,db,postgres});
  const cfg = require('./config').getTests();
  const configured = cfg.targets || {};
  const manifest = configured[id] || (id === 'local' ? { reviewed: true, kind: 'local', dependencies: [], effects: 'workspace-and-scratch', runnerUrl: cfg.runnerUrl } : null);
  if (!manifest) throw new Error(`unknown test target ${id}; test_targets lists reviewed execution targets`);
  if (manifest.reviewed !== true) throw new Error(`test target ${id} is not reviewed`);
  if (!['local', 'captured-dev', 'live-dev'].includes(manifest.kind)) throw new Error(`invalid test target kind ${manifest.kind}`);
  const worker = manifest.worker;
  if (!worker && process.env.DT_NATIVE_URL && (webui() || require('./access').current().role !== 'admin'))
    throw require('./access').deny('This account cannot run workspace code on the laptop. Omit target in test_run to use the paired PC native worker, or see test_targets.');
  if (Object.hasOwn(manifest,'worker')) {
    require('./native-runner').validate(manifest);
    if (fixturePath || fixtureRuntime || db) throw Error('The PC cannot mount a laptop database or fixture. Omit db, ddl_path, fixture_path and fixture_runtime. For an isolated PC database use postgres with mode=fresh and optional seed_path on a supported target.');
    if (!inspection) require('./native-runner').configured();
  } else if (manifest.routes !== undefined) throw Error('Only a native worker target accepts routes');
  if (!inspection && manifest.kind === 'captured-dev' && !fixturePath && !fixtureRuntime) throw new Error(`test target ${id} requires fixture_path or fixture_runtime with captured source provenance`);
  if (manifest.kind === 'live-dev') {
    if (manifest.allowLive !== true || (!manifest.runnerUrl && !worker) || !manifest.environment || !manifest.deployment?.revision || !manifest.dependencies?.length || !manifest.effects) throw new Error(`live-dev target ${id} requires allowLive, runnerUrl, environment, deployment.revision, dependencies and effects`);
    if (fixturePath || fixtureRuntime || db) throw new Error('live-dev target cannot replace its declared dependencies with a scratch fixture or DDL database');
    if (env && env !== manifest.environment) throw new Error(`catalog environment ${env} conflicts with target environment ${manifest.environment}`);
  }
  for (const dep of manifest.dependencies || []) if (!dep.id || !dep.kind || !dep.environment || !['read-only', 'sandbox-write'].includes(dep.access)) throw new Error(`test target ${id} has an incomplete dependency declaration`);
  const runnerUrl = manifest.runnerUrl || null;
  if (runnerUrl && !/^https?:\/\//.test(runnerUrl)) throw new Error('target runnerUrl must be HTTP(S)');
  if (runnerUrl) { const endpoint = new URL(runnerUrl); if (endpoint.username || endpoint.password) throw new Error('target runnerUrl must not contain embedded credentials; use runnerToken'); }
  if (fixtureRuntime && (manifest.kind === 'live-dev' || runnerUrl)) throw new Error('fixture_runtime requires a local or captured-dev target executing on this host');
  let policy = worker && manifest.postgres===true && manifest.kind==='local' && require('./config').load().raw.execution.workers[worker].transport==='openssh' ? postgresPolicy(manifest) : null;
  // A paired user needs both grants to opt into a database alongside a
  // laptop route. Ordinary network builds incur no database work.
  if (webui() && ['lab-executor','lab-vpn'].includes(id) && worker==='lab' &&
      manifest.kind==='live-dev' && manifest.routes?.length===1 &&
      require('./config').load().raw.execution.routes[manifest.routes[0]].network===true) {
    const pg=configured['lab-pg'];
    if(pg?.worker==='lab' && pg.postgres===true && pg.kind==='local' && pg.reviewed===true &&
        !pg.resolveDependencies && pg.principals?.includes('lab-ui')){
      const scratch=resolve('lab-pg',{inspection:true}).metadata.postgres;
      if(scratch) policy={...scratch,default:'none',optional:true,scope:'user, workspace, target and environment'};
    }
  }
  postgresChoice(postgres,policy);
  const metadata = {
    ...(policy && {postgres:policy}),
    ...(worker && {network: !manifest.routes?.length ? 'offline' :
      require('./config').load().raw.execution.routes[manifest.routes[0]].executorRouting ? 'executor DNS and TCP' : 'pinned VPN',
      dependencyDownloads:manifest.resolveDependencies===true}),
    id, kind: manifest.kind, manifestSha256: digest(manifest), environment: manifest.environment || null,
    sourceEnvironment: env || null, deployment: manifest.deployment ? Object.fromEntries(['service','revision','version','imageDigest'].filter(k=>manifest.deployment[k]!==undefined).map(k=>[k,manifest.deployment[k]])) : null,
    host: worker ? { placement:'remote', worker } : runnerUrl ? { placement: 'remote', origin: new URL(runnerUrl).origin } : { placement: 'local', hostname: os.hostname() },
    dependencies: (manifest.dependencies || []).map(({ id, kind, environment, access }) => ({ id, kind, environment, access })),
    effects: manifest.effects || 'workspace-and-scratch',
    isolation: worker ? (require('./config').load().raw.execution.workers[worker].transport === 'trusted-local' ? 'trusted local process, no sandbox' : 'worker Docker container') : 'build process with cleaned environment; host filesystem and network are not sandboxed by this profile',
    attestation: { deploymentVerified: false, runtimeReadsVerified: false },
    provenance: manifest.kind === 'live-dev' ? 'configured live deployment and dependencies; execution is not a deployment attestation' : fixturePath ? 'captured fixture replay on isolated dependencies' : db ? 'scratch database from catalog or saved DDL' : 'project local dependencies; env alone does not select a live deployment',
  };
  return { metadata, ...(worker ? {worker} : {}), env: { ...(manifest.env || {}) }, runnerUrl, runnerToken: manifest.runnerToken || cfg.runnerToken, requireRunner: !!(runnerUrl || worker), forceLocal: !runnerUrl && !worker };
}
// The launcher chooses the default at pairing time. Never derive permission
// to run live tests from a target name, list order or a catalog environment.
function webui() {
  if(personal())return false;
  const who=require('./access').current();
  return !!process.env.DT_NATIVE_URL && who.principalId==='lab-ui';
}
// Java classpath preparation executes project code on the laptop.
function canCompile(cfg = require('./config').getTests()) {
  if(personal()){
    const plan=require('./placement').resolve(require('./personal').settings());
    return cfg.compileCheck && plan.runOn==='local' && plan.networkVia==='direct';
  }
  return cfg.compileCheck && (!process.env.DT_NATIVE_URL ||
    (!webui() && require('./access').current().role === 'admin'));
}
function defaultTarget() {
  if(personal())return require('./placement').build(require('./personal').settings()).id;
  if (!webui()) return 'local';
  const cfg=require('./config').load().raw.tests;
  return cfg?.webuiTarget ?? 'lab-offline';
}
function isWorker(id = defaultTarget()) {
  if(personal())return !!resolve(id).worker;
  return !!require('./config').load().raw.tests?.targets?.[id]?.worker;
}
// Describe the caller's effective build permissions. The registry and account
// are independent filters. Neither one grants the other.
function buildAccess() {
  const A=require('./access'), who=A.current(), C=require('./config');
  const enabled=require('./tools').enabled(C.getTools());
  function status(name) {
    try { A.checkTool(name); } catch { return 'not granted to this account'; }
    return enabled({name,group:'code'}) ? 'enabled' : 'disabled in home tool settings';
  }
  const names=['workspace_create','workspace_open','workspace_resume','workspace_write','workspace_terminal','test_run','test_targets'];
  return {account:who.principalId,role:who.role,environments:C.envNames(),
    tools:Object.fromEntries(names.map(name=>[name,status(name)]))};
}
function terminalTests() {
  return personal() || webui();
}
function selection() {
  if(personal()){
    const cfg=require('./personal').settings(), placement=require('./placement');
    const chosen=placement.resolve(cfg);
    try{return {...chosen,defaultTarget:placement.build(cfg).id};}
    catch(error){return {...chosen,defaultTarget:null,reason:error.message};}
  }
  const id=defaultTarget();
  const target=require('./config').load().raw.tests?.targets?.[id];
  const info={defaultTarget:id,access:buildAccess(),
    usage:'Call test_run with workspace only for all tests. A target selects where tests run and which network and services they can use. Omit it for the default.'};
  if (!webui()) return info;
  return {...info, ...(!target?.routes?.length && {
    networkSetup:'Offline. For Nexus restart the laptop with executor.ps1 connect -Builder pc -ExecutorNetwork.'
  })};
}
function list() {
  if(personal())return require('./personal').plans().map(p=>({...p,availability:'configured'}));
  const cfg = require('./config').getTests();
  const ids = webui()
    ? [...new Set([defaultTarget(), ...Object.keys(cfg.targets || {}).filter(id => cfg.targets[id]?.worker)])]
    : ['local', ...Object.keys(cfg.targets || {}).filter(id => id !== 'local')];
  return ids.map(id => {
    try { const metadata = resolve(id, { inspection: true }).metadata; return { ...metadata, available: true, availability: 'manifest-valid; runner/dependency reachability checked on execution', ...(metadata.kind === 'captured-dev' ? { requiredOneOf: ['fixture_path', 'fixture_runtime'] } : {}) }; } catch (e) { return { id, kind: cfg.targets?.[id]?.kind, available: false, reason: e.message }; }
  });
}
function jobKey(args) {
  const clean = { ...args }; delete clean.job; delete clean.all;
  const cfg = require('./config').getTests();
  let workspace;
  try { const m = require('./workspace').checkId(args.workspace); workspace = { sha: m.sha, path: m.path, contents: require('./testrun').fingerprint(m.path, { includeTests: true }) }; } catch {}
  return `tests:${args.workspace}:${digest({ args: clean, cfg, workspace })}`;
}
module.exports = { personal, terminalTests, canCompile, webui, isWorker, buildAccess, defaultTarget, selection, postgresPolicy, postgresChoice, resolve, list, stable, digest, jobKey };
