// Everything that fills the index, as one place the CLI, the catalog_sync tool and the admin page call.
//   pg | es | kafka | consul   live sync of one source (optionally only some dbs / name parts)
//   passports                  rebuild service passports (all cached ones, or `only` services)
//   bitbucket                  index every Bitbucket repo: root build files, first-level folders, modules (for libraries)
//   index                      rebuild catalog.txt + the Postgres usage index from the cache (no network)
//   all                        pg, es, kafka, consul, then index
// Per-source outcome (when, how long, counts, error) goes to cache/<env>/_sources.json for the admin page.
const path = require('path');
const { envNames, getEnv } = require('./config');
const { CACHE, readJson, writeJson } = require('./util');
const limit = require('./limit');
const jobs = require('./jobs');

const LIVE = ['pg', 'es', 'kafka', 'consul'];
const WHAT = [...LIVE, 'passports', 'bitbucket', 'confluence', 'index', 'all'];
const sourcesFile = (env) => path.join(CACHE, env, '_sources.json');

function record(env, key, value) {
  const s = readJson(sourcesFile(env), {});
  s[key] = { at: new Date().toISOString(), ...value };
  writeJson(sourcesFile(env), s);
}

function configured(env, kind) {
  const e = getEnv(env);
  return {
    pg: Object.values(e.pg).some(Boolean), es: e.es.hosts.length > 0, kafka: !!e.kafkaUi, consul: !!e.consul,
  }[kind];
}

// static requires, so the bundle (dist/dt.js) includes them
const SOURCES = { pg: () => require('./pg'), es: () => require('./es'), kafka: () => require('./kafka'), consul: () => require('./consul') };

async function syncSource(env, kind, only, log) {
  return limit.network(`${kind}:${env}`,async()=>{
  const started = Date.now();
  try {
    const r = await SOURCES[kind]().sync(env, { only, log });
    if (kind === 'pg') for (const d of r) record(env, `pg:${d.db}`, d.error ? { ok: false, error: d.error } : { ok: true, ...d });
    else record(env, kind, { ok: true, ms: Date.now() - started, ...(typeof r === 'object' && !Array.isArray(r) ? r : { count: Array.isArray(r) ? r.length : undefined }) });
    return r;
  } catch (e) {
    record(env, only && kind === 'pg' ? `pg:${only.join(',')}` : kind, { ok: false, ms: Date.now() - started, error: e.message });
    throw e;
  }
  });
}

async function rebuildPassports(only, log) {
  const pp = require('./passport');
  const names = only && only.length ? only : pp.list().map(p => p.service);
  const out = {};
  for (const service of names) {
    const prev = pp.loadDetected(service);
    // same target as last time: the deployed commit of its env, or its branch/tag (a fixed sha would not change)
    const opts = prev?.env ? { env: prev.env } : prev && !/^[0-9a-f]{7,40}$/.test(prev.repo.ref || '') && prev.repo.ref !== 'HEAD' ? { ref: prev.repo.ref } : {};
    log(`passport ${service}: building${opts.env ? ` (deployed in ${opts.env})` : opts.ref ? ` (${opts.ref})` : ''}`);
    try {
      const p = await pp.build(service, { ...opts, rebuildCatalog: false,log });
      out[service] = { sha: p.repo.sha, changed: p.changes ? !p.changes.none : null };
      log(`passport ${service}: ${p.repo.sha.slice(0, 10)}${p.changes && !p.changes.none ? ', changed' : ''}`);
    } catch (e) { out[service] = { error: e.message }; log(`passport ${service}: ERROR ${e.message}`); }
  }
  return out;
}

// The usage index and the catalog of an env, built in the worker (lib/isolate.js): on big catalogs this takes
// minutes and a lot of memory, which must not stop dt from answering meanwhile or take it down.
async function rebuildIndex(env, log) {
  const { lines, edges } = await require('./isolate').exec('indexer', 'buildIndexes', [env]);
  log(`index ${env}: ${lines} catalog lines, ${edges} usage edges`);
  record(env, 'index', { ok: true, lines, edges });
  return { catalogLines: lines, usageEdges: edges };
}
// The documentation index and graph (in the worker too); only their counts come back.
async function buildDocs(env, { index = true } = {}) {
  if (!require('./docs-cache').list().length) return {};
  const docsIndex = index ? await require('./docs-search').build() : undefined, graph = require('./knowledge').build(env);
  return { ...(docsIndex ? { docsIndex } : {}), docsGraph: { nodes: graph.nodes.length, relations: graph.relations.length, gaps: graph.gaps.length } };
}
function buildIndexes(env) {
  return { lines: require('./catalog').build(env), edges: require('./pgindex').load(env).edges.length };
}

// A global refresh has one producer but a private job handle per requester.
// Cancelling one handle only detaches it; the final cancellation stops the producer.
const refreshes=new Map();
function joinRefresh(key,log,run){
 const A=require('./access'),E=require('./execution'),C=require('./config'),snapshot=C.snapshot(),sharedKey=key+':'+snapshot.revision;
 let entry=refreshes.get(sharedKey);
 if(!entry){
  if(refreshes.size>=128)throw Object.assign(Error('Refresh queue is full'),{code:'DT_QUEUE_FULL',statusCode:429,retryAfter:30});
  entry={listeners:new Set(),waiters:0};refreshes.set(sharedKey,entry);
  const owner={principalId:'system',storyId:'catalog:'+require('node:crypto').createHash('sha256').update(sharedKey).digest('hex').slice(0,24),role:'admin',multiUser:true};entry.owner=owner;
  entry.execution=A.run(owner,()=>C.pin(snapshot,()=>E.start({kind:'job',tool:'catalog_refresh',title:'Shared catalog refresh',detached:true},()=>require('./operational-metrics').measure('refresh',()=>run(line=>{for(const listener of entry.listeners)listener(line);})))));
  entry.promise=entry.execution.promise.finally(()=>{if(refreshes.get(sharedKey)===entry)refreshes.delete(sharedKey);});
 }
 entry.waiters++;entry.listeners.add(log);let detached=false;
 const detach=cancel=>{if(detached)return;detached=true;entry.waiters--;entry.listeners.delete(log);if(cancel&&entry.waiters===0)A.run(entry.owner,()=>E.cancel(entry.execution.id,'All refresh requesters cancelled'));};
 const release=E.resource(()=>detach(true));
 const signal=E.signal();let abort;const cancellation=new Promise((resolve,reject)=>{abort=()=>reject(E.abortError(signal.reason));if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});
 return Promise.race([entry.promise,cancellation]).finally(()=>{signal?.removeEventListener('abort',abort);release();detach(false);});
}

// Runs as a job (shown on the admin page); resolves with the result.
function refresh({ env, what = 'all', only, spaces, full = false } = {}) {
  env = env || envNames()[0];
  if (!WHAT.includes(what)) throw new Error(`what must be one of ${WHAT.join(', ')}`);
  getEnv(env); // unknown env -> error now, not inside the job
  only = typeof only === 'string' ? only.split(',').map(s => s.trim()).filter(Boolean) : only;
  const global = what === 'passports' || what === 'bitbucket' || what === 'confluence';
  const title = `${what}${only?.length ? ` (${only.join(', ')})` : ''} ${global ? '' : env}`.trim();
  const key = what === 'confluence' ? `${what}:${(only || []).join(',')}:${spaces || ''}:${full}` : global ? `${what}:${(only || []).join(',')}` : `${env}:${what}:${(only || []).join(',')}`;
  return jobs.start(key, title, log => joinRefresh(key,log,async(log)=>{
    const lifecycle = require('./state-machine').create(require('./lifecycles').refresh);
    const rebuild = (...args) => { if (lifecycle.is('sources')) lifecycle.to('indexing'); return rebuildIndex(...args); };
    try {
    const out = {};
    if (what === 'confluence') {
      out.confluence = await require('./docs-cache').sync({ spaces: spaces || only, full, log });
      out.graph = (await require('./isolate').exec('indexer', 'buildDocs', [env, { index: false }])).docsGraph;
      for (const e of envNames()) out[e] = await rebuild(e, log);
      lifecycle.to('ready');return out;
    }
    if (what === 'bitbucket') {
      out.bitbucket = await require('./bbindex').build({ log, only, force: !!only });
      for (const e of envNames()) out[e] = await rebuild(e, log);
      lifecycle.to('ready');return out;
    }
    if (what === 'passports') {
      out.passports = await rebuildPassports(only, log);
      for (const e of envNames()) out[e] = await rebuild(e, log);
      lifecycle.to('ready');return out;
    }
    const kinds = what === 'all' ? LIVE.filter(k => configured(env, k)) : LIVE.includes(what) ? [what] : [];
    for (const k of kinds) {
      log(`${k} ${env}: syncing${only?.length ? ` ${only.join(', ')}` : ''}`);
      try { out[k] = await syncSource(env, k, only, (l) => log(l)); }
      catch (e) { out[k] = { error: e.message }; log(`${k} ${env}: ERROR ${e.message}`); }
    }
    if (what === 'index') Object.assign(out, await require('./isolate').exec('indexer', 'buildDocs', [env]));
    Object.assign(out, await rebuild(env, log));
    lifecycle.to('ready');return out;
    } catch (error) { if (!lifecycle.terminal) lifecycle.to('failed');throw error; }
  }));
}

// Admin overview of one env: what is configured, synced when, how big, last error.
function status(env) {
  const e = getEnv(env);
  const src = readJson(sourcesFile(env), {});
  const pg = require('./pg');
  const configuredDbs = Object.entries(e.pg);
  const dbs = configuredDbs.map(([db, url]) => {
    const cat = url ? pg.loadDb(env, db) : null;
    const s = src[`pg:${db}`] || {};
    return {
      db, configured: !!url, host: url ? safeHost(url) : null,
      syncedAt: cat?.syncedAt || null, tables: cat?.tables.length ?? null, functions: cat?.functions?.length ?? null,
      triggers: cat?.triggers?.length ?? null, ms: cat?.ms ?? s.ms ?? null, error: s.ok === false ? s.error : null,
    };
  });
  const idx = (kind) => readJson(path.join(CACHE, env, kind, '_index.json'));
  const one = (kind, count) => ({ configured: configured(env, kind), syncedAt: count.syncedAt || src[kind]?.at || null, count: count.n, error: src[kind]?.ok === false ? src[kind].error : null, ms: src[kind]?.ms ?? null });
  const esI = idx('es'), kI = idx('kafka'), consul = readJson(path.join(CACHE, env, 'consul.json'));
  const usage = require('./pgindex').load(env);
  const lines = require('./catalog').count(env);
  return {
    env, envFile: e.envFile, envFileFound: e.envFileFound,
    pg: dbs,
    clickhouse: Object.entries(e.clickhouse).map(([db,target]) => ({db, configured:!!target})),
    es: one('es', { syncedAt: esI?.syncedAt, n: esI?.indices ? Object.keys(esI.indices).length : null }),
    kafka: one('kafka', { syncedAt: kI?.syncedAt, n: kI?.topics ? (Array.isArray(kI.topics) ? kI.topics.length : Object.keys(kI.topics).length) : null }),
    consul: one('consul', { syncedAt: consul?.syncedAt, n: consul?.services ? Object.keys(consul.services).length : null }),
    confluence: require('./docs-cache').status(),
    logs: { configured: e.logs.hosts.length > 0, index: e.logs.index },
    index: { builtAt: usage.builtAt || null, catalogLines: lines, catalogCountKnown: lines !== null, usageEdges: usage.edges.length },
  };
}

const safeHost = (url) => { try { const u = new URL(url); return `${u.hostname}:${u.port || 5432}${u.pathname}`; } catch { return '?'; } };

module.exports = { refresh, status, WHAT, buildIndexes, buildDocs };
