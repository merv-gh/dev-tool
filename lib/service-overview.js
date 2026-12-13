// Cheap inventory first. The client asks service_boundaries for revision-pinned sites
// progressively, so one unavailable CPG need not block the rest of the catalog.
const path = require('node:path');
const C = require('./config');
const { readJson } = require('./util');

function health(entry, syncedAt) {
  const instances = entry?.instances || [];
  const passing = instances.filter(i => i.status === 'passing').length;
  const status = !entry ? 'Unknown' : entry.stale || entry.error ? 'Stale' :
    !instances.length ? 'No instances' : passing === instances.length ? 'Passing' :
    passing ? 'Degraded' : 'Unhealthy';
  return { status, passing, total: instances.length, observedAt: entry?.observedAt || (entry && syncedAt) };
}

async function inventory(env) {
  const names = C.envNames();
  env ||= names[0];
  if (!env || !names.includes(env)) throw require('./access').deny('Environment unavailable');
  const allowed = new Set((await require('./tools').schemas()).map(t => t.name));
  const rows = [], byRepo = new Map(), services = new Set();
  const consul = allowed.has('health') ? readJson(path.join(C.PATHS.cache, env, 'consul.json')) : null;
  const workspaces = new Map();
  if (allowed.has('workspace_list')) for (const w of require('./workspace').list()) {
    if (!w.exists) continue;
    if (!workspaces.has(w.repo)) workspaces.set(w.repo, []);
    workspaces.get(w.repo).push(w);
  }
  function add(row) {
    if (row.service) services.add(row.service);
    if (row.repo) {
      if (!byRepo.has(row.repo)) byRepo.set(row.repo, []);
      byRepo.get(row.repo).push(row);
    }
    rows.push(row);
  }
  if (allowed.has('passports')) for (const p of require('./passport').list()) {
    if (p.env && p.env !== env) continue;
    add({service:p.service, repo:p.repo, ref:p.ref, sha:p.sha, passport:true, changed:p.changed});
  }
  if (allowed.has('code_index')) for (const i of require('./codeindex').inventory()) {
    if (i.key.startsWith('work/')) continue;
    const repo = i.project && i.repo ? i.project+'/'+i.repo : i.key;
    if (!byRepo.has(repo)) add({repo, service:i.service, ref:i.ref, sha:i.sha});
    for (const row of byRepo.get(repo)) {
      row.index = i.key;
      row.indexSha = i.sha;
    }
  }
  if (allowed.has('bitbucket_repos')) for (const r of require('./bbindex').load().repos) {
    const repo = r.project+'/'+r.repo;
    if (!byRepo.has(repo)) add({repo, indexError:!!r.error});
  }
  for (const service of Object.keys(consul?.services || {})) if (!services.has(service)) add({service});
  for (const row of rows) {
    row.health = health(row.service && consul?.services?.[row.service], consul?.syncedAt);
    row.workspaces = workspaces.get(row.repo) || [];
    row.name = row.service || row.repo;
  }
  rows.sort((a,b) => Number(!!b.service)-Number(!!a.service) || a.name.localeCompare(b.name));
  const actions = ['service_boundaries','workspace_open','test_run','workspace_coverage'].filter(t=>allowed.has(t));
  return { env, rows, actions };
}
module.exports = { inventory, health };
