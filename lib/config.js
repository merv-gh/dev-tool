// Configuration: one home folder (DT_HOME, default: this repo) with
//   config.json   structure: environments, integrations, tools, browser sites, server. Values may be
//                 ${VAR} / ${VAR:-default} references (defaults can nest: ${A:-${B}}).
//   .env          the values: passwords, tokens, URLs with credentials, plus docker compose settings.
//   notes.json, plugins/, scripts/, and data: cache/, repos/, passports/
// See config.example.json and .env.example.
//
// The older layout still works when there is no config.json: envs.json (optional) + .env.<env> per
// environment + .env.personal + .env.browser. `dt migrate-config` turns it into config.json + .env.
//
// Each env is resolved independently (nothing is written to process.env), so one process can talk
// to several environments at once.

const fs = require('fs');
const path = require('path');
const {AsyncLocalStorage}=require('async_hooks');
const configContext=new AsyncLocalStorage();let lastGood=null,lastError=null,activeRevision=null;

// ROOT: the code (repo root; or dist/ when running the bundle dist/dt.js). HOME defaults to the repo root.
const BUNDLED = path.basename(__dirname) !== 'lib';
const ROOT = BUNDLED ? __dirname : path.join(__dirname, '..');
// A native connection passes generated grants once through a private pipe.
// Keep earlier checkouts and job data where their absolute paths were saved.
const session = process[Symbol.for('dt.native.session')];
delete process[Symbol.for('dt.native.session')];
const CONFIG_DIR = path.resolve(process.env.DT_HOME || process.env.DT_CONFIG_DIR || (BUNDLED ? path.join(ROOT, '..') : ROOT));
const workers = require('node:worker_threads');
if (session) {
  workers.setEnvironmentData('dt.native.data',session.data);
  // Workers need the same application settings and grants, never the keys.
  workers.setEnvironmentData('dt.native.config',session.config);
}
const connection=workers.getEnvironmentData('dt.native.config');
const HOME = workers.getEnvironmentData('dt.native.data') || CONFIG_DIR;
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const SECRETS_FILE = path.join(CONFIG_DIR, '.env');
const LINK = path.join(CONFIG_DIR, 'source-home');
const ENVS_FILE = path.join(CONFIG_DIR, 'envs.json'); // legacy
const NOT_ENVS = new Set(['personal', 'browser', 'example']);
const PATHS = {
  cache: path.resolve(process.env.DT_CACHE_DIR || path.join(HOME, 'cache')),
  repos: path.resolve(process.env.DT_REPOS_DIR || path.join(HOME, 'repos')),
  passports: path.resolve(process.env.DT_PASSPORTS_DIR || path.join(HOME, 'passports')),
  plugins: path.resolve(process.env.DT_PLUGINS_DIR || path.join(CONFIG_DIR, 'plugins')),
  scripts: path.resolve(process.env.DT_SCRIPTS_DIR || path.join(CONFIG_DIR, 'scripts')),
  views: path.resolve(process.env.DT_VIEWS_DIR || path.join(CONFIG_DIR, 'views')),
  work: path.resolve(process.env.DT_WORK_DIR || path.join(HOME, 'work')),
  // build helpers the runner needs too (dt's JUnit launcher); a volume shared with it in compose
  build: path.resolve(process.env.DT_BUILD_DIR || path.join(process.env.DT_CACHE_DIR || path.join(HOME, 'cache'), 'build')),
};

const LOG_FIELDS = { time: '@timestamp', message: 'message', service: 'service.name', level: 'log.level', trace: 'trace.id' };

function parseEnvFile(file) {
  const vars = {};
  if (!fs.existsSync(file)) return vars;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    vars[m[1]] = v;
  }
  return vars;
}

// "${A}", "${A:-x}", "${A:-${B:-y}}", "prefix-${A}"; unset with no default -> "" (a lone reference -> null)
function interpolate(value, vars) {
  if (Array.isArray(value)) return value.map(v => interpolate(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars)]));
  if (typeof value !== 'string' || !value.includes('${')) return value;
  const lone = /^\$\{[^}]*\}$/.test(value) || /^\$\{\w+:-\$\{.*\}\}$/.test(value);
  let out = '', i = 0;
  while (i < value.length) {
    const start = value.indexOf('${', i);
    if (start < 0) { out += value.slice(i); break; }
    out += value.slice(i, start);
    // find the matching "}"
    let depth = 0, end = start;
    for (let j = start; j < value.length; j++) {
      if (value.startsWith('${', j)) { depth++; j++; } else if (value[j] === '}' && --depth === 0) { end = j; break; }
    }
    if (depth !== 0) { out += value.slice(start); break; }
    const inner = value.slice(start + 2, end);
    const m = inner.match(/^(\w+)(?::-([\s\S]*))?$/);
    if (m) {
      const v = vars(m[1]);
      out += v !== undefined && v !== '' ? v : m[2] !== undefined ? interpolate(m[2], vars) ?? '' : '';
    } else out += value.slice(start, end + 1);
    i = end + 1;
  }
  return lone && out === '' ? null : out;
}

let state = null;
const lifecycle = require('./state-machine').create(require('./lifecycles').config);

function secretsVars() {
  // the single .env, plus the legacy personal/browser files when present
  return { ...parseEnvFile(path.join(CONFIG_DIR, '.env.browser')), ...parseEnvFile(path.join(CONFIG_DIR, '.env.personal')), ...parseEnvFile(SECRETS_FILE) };
}

// Files that make up the config; when any of them changes on disk, everything is re-read
// (checked at most once a second), so edits to config.json or .env apply without a restart.
let checkedAt = 0, sig = null;
function signature(active=state) {
  const files = [CONFIG_FILE, SECRETS_FILE, ENVS_FILE, path.join(CONFIG_DIR, '.env.personal'), path.join(CONFIG_DIR, '.env.browser')];
  if (active?.linkedRoot && !connection) {
    const root=active.linkedRoot;
    files.push(LINK,...['config.json','.env','.env.personal','.env.browser'].map(f=>path.join(root,f)));
  }
  // Track explicit and conventional filenames, including files added after startup.
  if(active?.format==='config.json'){
    const root=active.linkedRoot || CONFIG_DIR;
    for(const [name,def] of Object.entries(active.raw.envs||{})){
      if(!/^[\w-]+$/.test(name))continue;
      const selected=def?.envFiles ?? (def?.envFile ? [def.envFile] : require('./home-env').candidates(name));
      if(Array.isArray(selected))for(const file of selected)
        if(typeof file==='string' && !file.split(/[\\/]/).includes('..'))files.push(path.join(root,file));
    }
  }
  try { for (const f of fs.readdirSync(CONFIG_DIR)) if (/^\.env\.[\w-]+$/.test(f)) files.push(path.join(CONFIG_DIR, f)); } catch {}
  return files.map(f => { try { const s=fs.statSync(f);return `${f}:${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; } catch { return ''; } }).join('|');
}
function checkFresh() {
  const now = Date.now();
  if (now - checkedAt < 1000) return;
  checkedAt = now;
  const s = signature();
  if (sig !== null && s !== sig) { lifecycle.to('stale'); state = null; for (const k of Object.keys(envCache)) delete envCache[k]; }
  sig = s;
}

function load() {
  if(configContext.getStore())return configContext.getStore();
  checkFresh();
  if (state) return state;
  lifecycle.to('validating');
  try {
    const secrets = connection ? {} : secretsVars();
    const lookup = (extra = {}) => k => extra[k] ?? secrets[k] ?? process.env[k];
    let candidate;
    if (connection || fs.existsSync(CONFIG_FILE)) {
      let raw = connection || JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/,''));
      let linkedRoot,envVars;
      if (connection || (raw?.execution?.workers?.lab && fs.existsSync(LINK))) {
        linkedRoot=connection ? CONFIG_DIR : fs.realpathSync(fs.readFileSync(LINK,'utf8').trim());
        const source=require('./home-env').linked(linkedRoot,raw,parseEnvFile,{session:!!connection,interpolate});
        for(const k of Object.keys(secrets))if(!source.credentials.includes(k))delete secrets[k];
        Object.assign(secrets,source.secrets);
        raw=source.raw;
        envVars=source.envVars;
      } else if (workers.getEnvironmentData('dt.operatorCommand') && raw?.server?.accessTokens!==undefined) {
        // A terminal build or index refresh has no SSH session. Old service
        // account placeholders need no values to run these local commands.
        raw.server.accessTokens=require('./home-env').applicationTokens(raw.server.accessTokens,value=>interpolate(value,lookup()));
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Config must be an object');
      if (raw.envs !== undefined && (!raw.envs || typeof raw.envs !== 'object' || Array.isArray(raw.envs))) throw new Error('envs must be an object');
      validateCandidate(raw, lookup());
      candidate = { format: 'config.json', raw, secrets, lookup, linkedRoot, envVars };
    } else candidate = { format: 'legacy', raw: legacyRaw(), secrets, lookup };
    candidate.envCache = {};
    sig=signature(candidate);
    candidate.revision = require('crypto').createHash('sha256').update(sig).digest('hex').slice(0, 24);
    lifecycle.to('ready'); state = lastGood = candidate; lastError = null; activeRevision = candidate.revision;
    return state;
  } catch (error) {
    lifecycle.to('rejected');
    lastError = { at: new Date().toISOString(), message: 'Invalid configuration: ' + (error instanceof SyntaxError ? 'invalid JSON' : error.message) };
    if (lastGood) { state = lastGood; return state; }
    throw new Error(lastError.message);
  }
}
function pin(snapshot,fn){return configContext.run(snapshot,fn);}
function live(fn){return configContext.run(null,fn);}
function snapshot(){const s=load();for(const env of envNames())getEnv(env);return s;}
function serializeSnapshot(value=load()){return {format:value.format,raw:value.raw,secrets:value.secrets,revision:value.revision,envCache:value.envCache,linkedRoot:value.linkedRoot,envVars:value.envVars};}
function restoreSnapshot(value){const secrets=value.secrets||{};return {...value,lookup:(extra={})=>k=>extra[k]??secrets[k]??process.env[k],envCache:value.envCache||{}};}
function generation(){try{load();}catch{}return {revision:activeRevision,state:lifecycle.state,lastError};}

// Forget everything read so far (after config.json, envs.json or an env file changed).
function reload() { lifecycle.to('stale'); state = null; checkedAt = 0; sig = null; for (const k of Object.keys(envCache)) delete envCache[k]; }

// ── legacy layout -> the same shape as config.json (references, not values) ──
function legacyRaw() {
  let envs = null;
  if (fs.existsSync(ENVS_FILE)) envs = JSON.parse(fs.readFileSync(ENVS_FILE, 'utf8'));
  else {
    envs = {};
    let files = [];
    try { files = fs.readdirSync(HOME); } catch {}
    for (const f of files) {
      const m = f.match(/^\.env\.([\w-]+)$/);
      if (m && !NOT_ENVS.has(m[1])) envs[m[1]] = {};
    }
    if (!Object.keys(envs).length) envs.dev = {};
  }
  const ref = (name, def) => (name ? `\${${name}${def ? `:-${def}` : ''}}` : def ?? null);
  const out = { envs: {} };
  for (const [name, def] of Object.entries(envs)) {
    const es = { hostsVar: 'ELASTICSEARCH_HOSTS', userVar: 'ELASTICSEARCH_USER', passVar: 'ELASTICSEARCH_PASS', hosts: [], ...(def.es || {}) };
    const ep = (k, v) => { const e = { var: v, url: null, ...(def[k] || {}) }; return ref(e.var, e.url); };
    const L = { hostsVar: 'LOGS_ES_HOSTS', userVar: 'LOGS_ES_USER', passVar: 'LOGS_ES_PASS', index: 'logs-*', indexVar: 'LOGS_INDEX', kibanaVar: 'LOGS_KIBANA_URL', kibana: null, ...(def.logs || {}) };
    const fields = {};
    for (const [k, d] of Object.entries({ ...LOG_FIELDS, ...(L.fields || {}) })) fields[k] = ref(`LOGS_FIELD_${k.toUpperCase()}`, d);
    const hostsRef = ref(es.hostsVar, es.hosts.join(','));
    let postgres = 'auto';
    if (def.pg && typeof def.pg === 'object') {
      postgres = {};
      // ["A", "B"] = first one that is set
      for (const [db, keys] of Object.entries(def.pg)) postgres[db] = [].concat(keys).reduceRight((acc, k) => `\${${k}${acc ? `:-${acc}` : ''}}`, '');
    }
    out.envs[name] = {
      envFile: def.envFile || `.env.${name}`,
      postgres, defaultDb: def.defaultDb,
      elasticsearch: { hosts: hostsRef, user: ref(es.userVar), password: ref(es.passVar) },
      kafkaUi: ep('kafkaUi', 'KAFKA_UI_URL'), schemaRegistry: ep('schemaRegistry', 'SCHEMA_REGISTRY_URL'), consul: ep('consul', 'CONSUL_URL'),
      logs: {
        hosts: ref(L.hostsVar), user: ref(L.userVar), password: ref(L.passVar),
        index: ref(L.indexVar, L.index), fields, kibana: ref(L.kibanaVar, L.kibana || ''),
      },
    };
  }
  out.bitbucket = { url: '${BITBUCKET_URL}', token: '${BITBUCKET_HTTP_TOKEN}' };
  out.jira = { url: '${JIRA_URL}', token: '${JIRA_TOKEN}', user: '${JIRA_USER}' };
  out.confluence = { url: '${CONFLUENCE_URL}', user: '${CONFLUENCE_USERNAME}', token: '${CONFLUENCE_API_TOKEN}' };
  out.passports = { internalGroups: '${INTERNAL_GROUPS}' };
  out.graph = { url: '${GRAPH_URL}' };
  out.tools = { enable: ['all'], disable: [], plugins: [], custom: [] };
  // .env.browser: <NAME>_URL plus <NAME>_* secrets
  const b = parseEnvFile(path.join(CONFIG_DIR, '.env.browser'));
  out.browser = { sites: {} };
  for (const k of Object.keys(b).filter(k => k.endsWith('_URL'))) {
    const n = k.slice(0, -4);
    out.browser.sites[n.toLowerCase()] = { url: `\${${k}}`, secrets: Object.keys(b).filter(s => s.startsWith(n + '_') && s !== k) };
  }
  return out;
}

const envCache = {};
const list = (s) => (Array.isArray(s) ? s : String(s || '').split(',')).map(x => String(x).trim()).filter(Boolean);
const dbNameOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.slice(1)) || 'postgres'; } catch { return 'postgres'; } };
const trimUrl = (u) => (u ? String(u).replace(/\/$/, '') : null) || null;

function getEnv(name) {
  name = name || envNames()[0];
  require('./access').checkEnv(name);
  checkFresh();
  const s = load();const cache=s.envCache||(s.envCache={});
  if(cache[name])return cache[name];
  const def = (s.raw.envs || {})[name];
  if (!def) throw new Error(`Unknown env "${name}". Known: ${envNames().join(', ')}`);
  const envFile = def.envFile || null;
  const discover = !envFile && s.format === 'config.json' && /^[\w-]+$/.test(name);
  const fileVars = s.envVars?.[name] ?? (def.envFiles || discover
    ? require('./home-env').readSelected(CONFIG_DIR,name,def,parseEnvFile)
    : envFile ? parseEnvFile(path.join(CONFIG_DIR, envFile)) : {});
  const d = interpolate(def, s.lookup(fileVars));

  const pg = {};
  if (d.postgres && typeof d.postgres === 'object') for (const [db, url] of Object.entries(d.postgres)) pg[db] = url || null;
  else if (d.postgres === 'auto' || d.postgres === undefined) {
    for (const [k, url] of Object.entries(fileVars)) {
      const m = k.match(/^DATABASE_URL(?:_(\w+))?$/);
      if (m && url) pg[m[1] ? m[1].toLowerCase() : dbNameOf(url)] = url;
    }
  }
  const clickhouse = Object.fromEntries(Object.entries(d.clickhouse || {}).map(([db, entry]) => {
    const target = typeof entry === 'string' ? { url: entry } : entry;
    return [db, target?.url ? target : null];
  }));
  const es = d.elasticsearch || {};
  const L = d.logs || {};
  const esHosts = list(es.hosts);
  const ownLogs = list(L.hosts);
  return (cache[name] = {
    name,
    envFile: envFile || path.basename(CONFIG_FILE),
    envFileFound: s.envVars ? true : envFile ? fs.existsSync(path.join(CONFIG_DIR, envFile)) : s.format === 'config.json',
    pg,
    clickhouse,
    defaultClickhouseDb: d.defaultClickhouseDb || Object.keys(clickhouse).find(k => clickhouse[k]) || null,
    defaultDb: d.defaultDb || Object.keys(pg).find(k => pg[k]) || null,
    es: { hosts: esHosts, user: es.user || undefined, pass: es.password || undefined },
    kafkaUi: trimUrl(d.kafkaUi),
    schemaRegistry: trimUrl(d.schemaRegistry),
    consul: trimUrl(d.consul),
    // ELK: its own cluster if logs.hosts is set, else the data ES cluster and login
    logs: {
      hosts: ownLogs.length ? ownLogs : esHosts,
      user: ownLogs.length ? L.user || undefined : es.user || undefined,
      pass: ownLogs.length ? L.password || undefined : es.password || undefined,
      index: L.index || 'logs-*',
      fields: { ...LOG_FIELDS, ...Object.fromEntries(Object.entries(L.fields || {}).filter(([, v]) => v)) },
      kibana: trimUrl(L.kibana),
    },
  });
}

const envNames = () => Object.keys(load().raw.envs || {}).filter(name => require('./access').allowsEnv(name));
const resolved = (key) => { const s = load(); return interpolate(s.raw[key] || {}, s.lookup()); };

// Bitbucket, Confluence, passports, code graph: shared by all envs.
function getPersonal() {
  const s = load();
  const bb = resolved('bitbucket'), jira = resolved('jira'), cf = resolved('confluence'), pp = resolved('passports'), g = resolved('graph'), llm = resolved('llm');
  const v = s.lookup();
  return {
    found: s.format === 'config.json' ? fs.existsSync(SECRETS_FILE) : fs.existsSync(path.join(CONFIG_DIR, '.env.personal')),
    bitbucket: { url: trimUrl(bb.url), token: bb.token || undefined },
    jira: { url: trimUrl(jira.url || v('JIRA_URL')), token: jira.token || v('JIRA_TOKEN'), user: jira.user || v('JIRA_USER'), type: jira.type },
    confluence: { ...cf, url: trimUrl(cf.url) || '', user: cf.user || undefined, token: cf.token || undefined },
    llm: { ...llm, baseUrl: trimUrl(llm.baseUrl || v('LLM_BASE_URL')) || '', key: llm.key || v('LLM_API_KEY'), model: llm.model || v('LLM_MODEL'), contextWindow: llm.contextWindow ?? v('LLM_CONTEXT_WINDOW'), compactAt: llm.compactAt ?? v('LLM_COMPACT_AT'), contextReserve: llm.contextReserve ?? v('LLM_CONTEXT_RESERVE'), compaction: llm.compaction ?? v('ENABLE_CONTEXT_COMPACTION'),compactionMode:llm.compactionMode??v('LLM_COMPACTION_MODE'),compactionModel:llm.compactionModel??v('LLM_COMPACTION_MODEL') },
    // Maven/Gradle group prefixes of your own libraries, for passports
    internalGroups: list(pp.internalGroups),
    // artifactId (glob) or groupId:artifactId (glob) -> "PROJECT/repo", for libraries that are modules of a bigger repo
    libraryRepos: pp.libraryRepos && typeof pp.libraryRepos === 'object' ? pp.libraryRepos : {},
    // requests per second while indexing every Bitbucket repo (catalog_sync what=bitbucket)
    indexRatePerSec: Number(pp.indexRatePerSec) || 8,
    libraryVersionTimeoutMs: Math.max(10,Math.min(30000,Number(pp.libraryVersionTimeoutMs)||10000)),
    libraryVersionMaxBranches: Math.max(1,Math.min(20,Number(pp.libraryVersionMaxBranches)||8)),
    libraryVersionMaxRequests: Math.max(1,Math.min(80,Number(pp.libraryVersionMaxRequests)||32)),
    sourceTimeoutMs: Math.max(100,Math.min(900000,Number(pp.sourceTimeoutMs)||180000)),
    libraryResolutionTimeoutMs: Math.max(100,Math.min(180000,Number(pp.libraryResolutionTimeoutMs)||60000)),
    libraryGraphTimeoutMs: Math.max(100,Math.min(600000,Number(pp.libraryGraphTimeoutMs)||120000)),
    libraryFetchTimeoutMs: Math.max(100,Math.min(120000,Number(pp.libraryFetchTimeoutMs)||60000)),
    graphUrl: trimUrl(g.url),
  };
}

// tools: { enable: [groups|names], disable: [...], plugins: [path | https URL | github:owner/repo/path@ref | {url, sha256}], custom: [declarative tools] }
function getTools() {
  const t = resolved('tools');
  // Compose injects these two policy overrides. The native launcher uses a
  // private home, never export the rest of its secrets into child processes.
  const overrides = process.env.DT_NATIVE_URL || load().linkedRoot ? load().secrets : {};
  const spec = process.env.DT_TOOLS ?? overrides.DT_TOOLS; // env override: "all,-confluence"
  const parts = spec ? list(spec) : null;
  return {
    enable: parts ? parts.filter(p => !p.startsWith('-')) : list(t.enable && t.enable.length ? t.enable : ['all']),
    disable: parts ? parts.filter(p => p.startsWith('-')).map(p => p.slice(1)) : list(t.disable),
    plugins: [].concat(t.plugins || []),
    custom: [].concat(t.custom || []),
    profile: (process.env.DT_TOOL_PROFILE ?? overrides.DT_TOOL_PROFILE) || t.profile || 'qwen', // the tools a chat model gets (lib/tool-profiles.js)
    profiles: t.profiles && typeof t.profiles === 'object' ? t.profiles : {},
    discoveryRanker: t.discoveryRanker === 'bm25' ? 'bm25' : 'legacy',
    backends: t.backends && typeof t.backends === 'object' ? t.backends : {},
    catalogReadConcurrency: Number.isInteger(t.catalogReadConcurrency)&&t.catalogReadConcurrency>0&&t.catalogReadConcurrency<=8?t.catalogReadConcurrency:4,
    catalogReaderHeapMb: Number.isInteger(t.catalogReaderHeapMb)&&t.catalogReaderHeapMb>=32&&t.catalogReaderHeapMb<=256?t.catalogReaderHeapMb:64,
    workerConcurrency: Number.isInteger(t.workerConcurrency)&&t.workerConcurrency>0&&t.workerConcurrency<=8?t.workerConcurrency:1,
    workerMemoryMb: Number.isInteger(t.workerMemoryMb)&&t.workerMemoryMb>0?t.workerMemoryMb:undefined,
    codeConcurrency: Number.isInteger(t.codeConcurrency)&&t.codeConcurrency>0&&t.codeConcurrency<=8?t.codeConcurrency:2,
    buildConcurrency: Number.isInteger(t.buildConcurrency)&&t.buildConcurrency>0&&t.buildConcurrency<=8?t.buildConcurrency:2,
    maxQueued: Number.isInteger(t.maxQueued)&&t.maxQueued>0?t.maxQueued:100,
    workerHeapMb: Number.isInteger(t.workerHeapMb) && t.workerHeapMb >= 0 ? t.workerHeapMb : undefined, // lib/isolate.js
    maxInputBytes: Number.isInteger(t.maxInputBytes) && t.maxInputBytes > 0 && t.maxInputBytes <= 50 * 1024 * 1024 ? t.maxInputBytes : 2 * 1024 * 1024,
    modelResultBytes: t.modelResultBytes===0?0:Number.isInteger(t.modelResultBytes) && t.modelResultBytes >= 4096 && t.modelResultBytes <= 65536 ? t.modelResultBytes : 12288,
  };
}

// browser.sites: { name: { url, secrets: [VAR names in .env], links: { name: "/path/<id>" | { path, description } } } }.
// Secret values only go to the browser container. Links are the site map the model gets: short direct
// URLs (relative to the site URL, or absolute), with <param> placeholders.
// browser.mcp: the Playwright MCP endpoint dt itself uses for saved scripts and route discovery.
function siteLinks(base, links = {}) {
  return Object.entries(links).map(([name, l]) => {
    const x = typeof l === 'string' ? { path: l } : { ...l };
    let url = x.url || x.path || '';
    if (!/^https?:\/\//.test(url) && base) {
      const origin = (base.match(/^https?:\/\/[^/]+/) || [''])[0];
      url = url.startsWith('/') ? origin + url : base.replace(/\/[^/]*$/, '/') + url;
    }
    return { link: name, url, params: [...new Set([...url.matchAll(/<(\w+)>/g)].map(m => m[1]))], ...(x.description ? { description: x.description } : {}) };
  });
}

function getBrowser() {
  const s = load();
  const b = s.raw.browser || {};
  const sites = b.sites || {};
  const v = s.lookup();
  return {
    sites: Object.entries(sites).map(([site, x]) => {
      const url = interpolate(x.url, v);
      return { site, url, secrets: [].concat(x.secrets || []), ...(x.description ? { description: x.description } : {}), links: siteLinks(url, interpolate(x.links || {}, v)) };
    }),
    mcp: process.env.DT_BROWSER_MCP || interpolate(b.mcp, v) || null,
    secretValues: () => Object.fromEntries(Object.values(sites).flatMap(x => [].concat(x.secrets || [])).map(k => [k, v(k)]).filter(([, val]) => val !== undefined)),
  };
}

// "site.link" (or "site/link") with params -> full URL; every <param> must be given.
function siteUrl(ref, params = {}) {
  const [site, link] = String(ref).split(/[./]/, 2);
  const s = getBrowser().sites.find(x => x.site === site);
  if (!s) throw new Error(`no browser site "${site}" (browser.sites in config.json)`);
  if (!link) return s.url;
  const l = s.links.find(x => x.link === link);
  if (!l) throw new Error(`site ${site} has no link "${link}"; links: ${s.links.map(x => x.link).join(', ') || 'none'}`);
  const missing = l.params.filter(p => params[p] === undefined || params[p] === '');
  if (missing.length) throw new Error(`${site}.${link} needs ${missing.join(', ')} (${l.url})`);
  return l.url.replace(/<(\w+)>/g, (m, k) => encodeURIComponent(params[k]));
}

// scripts: { js: true | false, jsTimeoutMs, codeTimeoutMs (the code tool),
//   starters: false (do not copy the ready-made collections, e.g. checks, from lib/starter-scripts) }
function getScripts() {
  const c = resolved('scripts');
  return { js: c.js !== false, starters: c.starters !== false, jsTimeoutMs: Number(c.jsTimeoutMs) || 5000, codeTimeoutMs: Number(c.codeTimeoutMs) || 60000 };
}

// files: { <store>: { type: "local", path } | { type: "sftp", host, port, user, password | privateKey, passphrase, root }, write?: true }
function getFiles() {
  const c = resolved('files');
  return Object.fromEntries(Object.entries(c).map(([name, x]) => [name, { name, ...x, type: x.type || (x.host ? 'sftp' : 'local'), write: x.write === true }]));
}

// timeouts: { pgQueryMs (pg_query and tools, default 60 s), pgIndexMs (catalog sync, default 2 min),
//            catalogSyncWaitMs (how long the catalog_sync tool waits before saying "still running") }
function getTimeouts() {
  const c = resolved('timeouts'), e = process.env;
  const n = (env, cfg, def) => Number(e[env] || cfg || def);
  return {
    clickhouseQueryMs: n('DT_CLICKHOUSE_QUERY_TIMEOUT_MS', c.clickhouseQueryMs, 60000),
    pgQueryMs: n('DT_PG_QUERY_TIMEOUT_MS', c.pgQueryMs, 60000),
    pgIndexMs: n('DT_PG_INDEX_TIMEOUT_MS', c.pgIndexMs, 120000),
    catalogSyncWaitMs: n('DT_CATALOG_SYNC_WAIT_MS', c.catalogSyncWaitMs, 50000),
  };
}

// tests: running generated tests in workspaces. javaHome/maven/gradle default to JAVA_HOME and PATH (in compose:
// the jdk profile's /opt/jdk). pgUrl: a scratch Postgres where each run gets its own database (the testdb profile).
function getTests(vars) {
  const c = vars ? interpolate(load().raw.tests || {},load().lookup(vars)) : resolved('tests'), e = process.env;
  const os = require('os');
  const m2 = path.join(os.homedir(), '.m2', 'repository');
  const at = (p) => (p ? path.resolve(CONFIG_DIR, p) : null);
  const there = (...ps) => ps.map(at).find(p => p && fs.existsSync(p)) || null;
  return {
    javaHome: there(c.javaHome, e.DT_JAVA_HOME, e.JAVA_HOME) || ((c.runnerUrl ?? e.DT_RUNNER_URL) ? null : require('./java-env').discover()),
    maven: there(c.maven, e.DT_MAVEN, e.MAVEN_HOME && path.join(e.MAVEN_HOME,'bin','mvn')),
    gradle: there(c.gradle, e.DT_GRADLE),
    mavenRepo: at(c.mavenRepo || e.DT_MAVEN_REPO) || (fs.existsSync(m2) ? m2 : path.join(PATHS.cache, 'm2')),
    // a settings.xml for the company repository: tests.mavenSettings, or maven-settings.xml in the config folder
    mavenSettings: at(c.mavenSettings || e.DT_MAVEN_SETTINGS) || (fs.existsSync(path.join(CONFIG_DIR, 'maven-settings.xml')) ? path.join(CONFIG_DIR, 'maven-settings.xml') : null),
    gradleProperties: [].concat(c.gradleProperties || []),
    env: c.env && typeof c.env === 'object' ? c.env : {},
    // environment variables of dt passed to builds besides PATH, HOME, locale, proxies and JAVA_HOME
    passEnv: [].concat(c.passEnv || []),
    workspaceDays: Number(e.DT_WORKSPACE_DAYS || (c.workspaceDays ?? 7)),
    gradleBuildCache: c.gradleBuildCache !== false,
    gradleHome: at(c.gradleUserHome || e.DT_GRADLE_USER_HOME),
    offline: String(e.DT_TESTS_OFFLINE || c.offline || '') === 'true' || c.offline === true,
    timeoutMs: Number(e.DT_TESTS_TIMEOUT_MS || c.timeoutMs || 900000),
    waitMs: Number(e.DT_TESTS_WAIT_MS || c.waitMs || 50000),
    scenarioConcurrency: Number(c.scenarioConcurrency ?? 2),
    node: there(c.node) || process.execPath,
    targets: c.targets || {},
    coverage: c.coverage || {},
    differentialProfiles: c.differentialProfiles || {},
    // compile checks after each write (workspace_write, test_run files): on unless false; how long a write waits for the first classpath
    // Java preparation runs project code outside the native target boundary.
    compileCheck: c.compileCheck !== false && e.DT_COMPILE_CHECK !== '0' &&
      (!e.DT_NATIVE_URL || (require('./access').current().role === 'admin' && !require('./test-targets').webui())),
    compileFix: c.compileFix !== false && e.DT_COMPILE_FIX !== '0',
    compileWaitMs: Number(e.DT_COMPILE_WAIT_MS || c.compileWaitMs || 45000),
    pgUrl: c.pgUrl || e.DT_TEST_DB_URL || null,
    javaToolOptions: c.javaToolOptions !== undefined ? c.javaToolOptions : '-Dnet.bytebuddy.experimental=true',
    javaToolOptionsGradle: c.javaToolOptionsGradle === true,
    // the runner container that runs builds (compose: http://runner:4100); empty: builds run in dt itself
    runnerUrl: (c.runnerUrl !== undefined ? c.runnerUrl : e.DT_RUNNER_URL) || null,
    runnerToken: c.runnerToken || e.DT_RUNNER_TOKEN || null,
    args: [].concat(c.args || []),
  };
}

// server: { publicUrl, apiKey, trustNetwork, ratePerSec }; environment variables win (compose sets them)
function accessTokens(value) {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>1000)throw new Error('server.accessTokens must be a bounded list');
  const ids=new Set(),tokens=new Set(),ident=/^[a-zA-Z0-9][\w.:-]{0,159}$/;
  return value.map(v=>{
    if(!v||!ident.test(v.id||'')||typeof v.token!=='string'||v.token.length<16||v.token.includes('${')||!['admin','user'].includes(v.role||'user')||(v.story!==undefined&&!ident.test(v.story))||(v.principal!==undefined&&!ident.test(v.principal))||ids.has(v.id)||tokens.has(v.token))throw new Error('Each access token needs a unique id, resolved token (at least 16 characters), and role admin/user');
    for(const k of ['envs','tools'])if(v[k]!==undefined&&(!Array.isArray(v[k])||v[k].length>1000||v[k].some(x=>typeof x!=='string'||!(k==='envs'?/^[\w-]+$/:/^[a-z][a-z0-9_]*\*?$/).test(x))))throw Error('Token '+k+' must be a bounded allowlist');
    if(v.expiresAt!==undefined&&(typeof v.expiresAt!=='string'||!Number.isFinite(Date.parse(v.expiresAt))))throw Error('Token expiresAt must be an ISO date');
    if(v.modelOnly!==undefined && (typeof v.modelOnly!=='boolean'||(v.modelOnly&&v.role==='admin')))throw Error('Use a non-admin modelOnly credential');
    ids.add(v.id);tokens.add(v.token);
    return {...Object.fromEntries(['principal','story','expiresAt','envs','tools','modelOnly'].filter(k=>v[k]!==undefined).map(k=>[k,v[k]])),id:v.id,token:v.token,role:v.role||'user',revoked:v.revoked===true};
  });
}
// Validate the whole candidate before publishing it as the active generation.
function validateCandidate(raw, lookup = load().lookup()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Config must be an object');
  if (raw.envs !== undefined && (!raw.envs || typeof raw.envs !== 'object' || Array.isArray(raw.envs))) throw new Error('envs must be an object');
  for (const [name, def] of Object.entries(raw.envs || {})) {
    if (!/^[\w-]+$/.test(name) || !def || typeof def !== 'object' || Array.isArray(def)) throw new Error('Invalid environment definition');
    if (def.clickhouse !== undefined) {
      if (!def.clickhouse || typeof def.clickhouse !== 'object' || Array.isArray(def.clickhouse)) throw Error('clickhouse must be a database mapping');
      for (const [db, entry] of Object.entries(def.clickhouse)) {
        if (!db || !(typeof entry === 'string' || (entry && typeof entry.url === 'string' &&
            Object.keys(entry).every(key => ['url','database','user','password'].includes(key) && typeof entry[key] === 'string'))))
          throw Error('Each ClickHouse database needs a URL or {url, database?, user?, password?}');
      }
    }
    if (def.postgres !== undefined && def.postgres !== 'auto' && (!def.postgres || typeof def.postgres !== 'object' || Array.isArray(def.postgres))) throw new Error('postgres must be auto or a database mapping');
  }
  accessTokens(interpolate(raw.server?.accessTokens, lookup));
  require('./security').settings(interpolate(raw.server || {},lookup));
  for(const [key,b]of Object.entries(raw.server?.networkBudgets||{})){if(!/^[a-z][\w:-]*\*?$/.test(key)||!b||typeof b!=='object'||(b.ratePerSec!==undefined&&(!Number.isFinite(b.ratePerSec)||b.ratePerSec<0))||['concurrency','maxQueued','maxWaitMs'].some(k=>b[k]!==undefined&&(!Number.isInteger(b[k])||b[k]<1||b[k]>120000)))throw Error('Invalid server.networkBudgets entry');}
  return raw;
}
function getServer() {
  const c = resolved('server');
  const e = process.env;
  const tokens = accessTokens(session ? [...require('./home-env').applicationTokens(c.accessTokens),
    ...session.config.server.accessTokens.map(t=>({...t,token:t.id==='lab-ui'?session.ui:session.model}))]
    : c.accessTokens);
  // One generated credential is shared by the entire WebUI instance. Editing
  // its role must never give every chat permission to administer the laptop.
  if (e.DT_NATIVE_URL && load().raw.execution?.workers?.lab) {
    const shared = tokens.find(t=>t.id==='lab-ui');
    if (shared) shared.role='user';
  }
  return {
    ...(() => { const s=require('./security').settings(c); return {securityProfile:s.profile,allowedOrigins:s.allowedOrigins,trustedProxies:s.trustedProxies}; })(),
    networkBudgets: c.networkBudgets || {},
    publicUrl: trimUrl(e.DT_PUBLIC_URL || c.publicUrl) || `http://127.0.0.1:${e.DT_PUBLISHED_PORT || e.PORT || 4000}`,
    apiKey: e.DT_API_KEY || c.apiKey || null,
    trustNetwork: e.DT_TRUST_NETWORK !== undefined ? e.DT_TRUST_NETWORK === '1' : !!c.trustNetwork,
    accessTokens: tokens,
    ratePerSec: Number(e.DT_RATE_PER_SEC !== undefined && e.DT_RATE_PER_SEC !== '' ? e.DT_RATE_PER_SEC : c.ratePerSec ?? 4),
  };
}

// An endpoint of an env, or a clear error saying what to set.
function endpoint(name, kind) {
  const e = getEnv(name);
  if (!e[kind]) throw new Error(`${kind} not configured for ${e.name}: set envs.${e.name}.${kind} in ${path.basename(CONFIG_FILE)}`);
  return e[kind];
}

// push: workspace_push commits a workspace's changes and pushes them to a branch. Off unless push.enabled.
// Never to the repo's default branch, main, master or release/* (whatever the config says; push.protect
// adds patterns), and never forced. push.author: "Name <email>" of the commits (else git's own identity).
const NEVER_PUSH = ['main', 'master', 'release/*'];
function getSemantic() {
  const c = resolved('semantic');
  return { ...c, url: process.env.DT_SEMANTIC_URL || c.url || null, token: process.env.DT_SEMANTIC_TOKEN || c.token || null,
    timeoutMs: Number(c.timeoutMs || 30 * 60000), waitMs: Number(c.waitMs ?? 1000) };
}
function getPush() {
  const c = resolved('push');
  return {
    enabled: c.enabled === true || c.enabled === 'true',
    protect: [...new Set([...NEVER_PUSH, ...list(c.protect || [])])],
    author: c.author || null,
  };
}

function getGrafana(){
 const g=resolved('grafana');return {...g,url:process.env.DT_GRAFANA_URL||g.url||'',publicUrl:process.env.DT_GRAFANA_PUBLIC_URL||g.publicUrl||'',token:process.env.DT_GRAFANA_TOKEN||g.token||'',user:process.env.DT_GRAFANA_USER||g.user||'admin',password:process.env.DT_GRAFANA_PASSWORD||g.password||'',orgId:g.orgId||1,gcx:process.env.DT_GCX||g.gcx||'gcx',timeoutMs:Math.min(120000,Math.max(1000,g.timeoutMs||30000)),embed:process.env.DT_GRAFANA_EMBED?process.env.DT_GRAFANA_EMBED==='true':g.embed===true};
}

module.exports = {
  ROOT, HOME, CONFIG_DIR, CONFIG_FILE, SECRETS_FILE, ENVS_FILE, PATHS, NEVER_PUSH,
  getGrafana, envNames, getEnv, getPersonal, getTools, getBrowser, siteUrl, getScripts, getFiles, getTimeouts, getTests, getPush, getSemantic, getServer, endpoint, reload, load, pin, live, snapshot, generation, serializeSnapshot, restoreSnapshot, validateCandidate,
  parseEnvFile, interpolate,
};
