// Full tool results for the viewer (/view/<id>). The model gets a preview + link.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CACHE, readJson } = require('./util');

const DIR = path.join(CACHE, 'results');
const KEEP = 500;          // newest results kept on disk
const MAX_ROWS = 10000;    // rows stored per result

const publicUrl = () => require('./config').getServer().publicUrl;

// Prefix only scoped IDs; old unprefixed links remain the legacy default scope.
const scopePrefix=()=>{const s=require('./access').current().scopeKey;return s==='legacy'?'':'s'+s+'z';};
const inScope=file=>{const prefix=scopePrefix();return prefix?file.startsWith(prefix):!/^s[a-f0-9]{32}z/.test(file);};
const newId=()=>scopePrefix()+Date.now().toString(36)+crypto.randomBytes(9).toString('hex');
function install(id, text) {
  const lifecycle = require('./state-machine').create(require('./lifecycles').result);
  require('./catalog-references').retain(text,'result:'+id);
  lifecycle.to('serialized');
  try { require('./atomic-file').atomicFile(path.join(DIR, `${id}.json`), text); lifecycle.to('stored'); }
  catch (error) { lifecycle.to('failed');throw error; }
  maintain();
}

const RETAINED = path.join(DIR, '_retained');
const sizes = new Map();

// Result IDs are immutable. Reuse their byte counts across saves, but always read
// directory membership and pins afresh, including changes by other processes.
function resultSize(file) {
  if (!sizes.has(file)) {
    const stat = fs.lstatSync(path.join(DIR, file), { throwIfNoEntry: false });
    if (!stat?.isFile()) return 0;
    if (sizes.size >= 4096) sizes.delete(sizes.keys().next().value);
    sizes.set(file, stat.size);
  }
  return sizes.get(file);
}

function names(dir) {
  try { return fs.readdirSync(dir); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function disposable() {
  const pinned = new Set(names(RETAINED));
  return names(DIR).filter(file => file.endsWith('.json') && inScope(file) && !pinned.has(file)).sort();
}

// Serialize pinning and removal of the same ID across workers. A busy result
// can wait until the next sweep. Never delete on an uncertain retention check.
function withResultLock(file, fn) {
  const lock = path.join(DIR, file + '.lock');
  try { fs.mkdirSync(lock); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  try { return fn(); } finally { fs.rmdirSync(lock); }
}

function remove(file, expected) {
  return withResultLock(file, () => {
    if (fs.lstatSync(path.join(RETAINED, file), { throwIfNoEntry: false })) return false;
    if (expected) {
      const current = fs.lstatSync(path.join(DIR, file), { throwIfNoEntry: false });
      if (!current?.isFile() || current.mtimeMs !== expected.mtime || current.size !== expected.size) return false;
    }
    try { fs.unlinkSync(path.join(DIR, file)); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    sizes.delete(file);
    return true;
  });
}

// Keep the newest results within both limits. Stop reading sizes as soon
// as the remaining (older) files are all due for removal.
function prune() {
  const files = disposable();
  const maxMb = Number(process.env.DT_RESULTS_MAX_MB || require('./config').load().raw.results?.maxMb || 500);
  if (!Number.isFinite(maxMb) || maxMb < 0) throw Error('Invalid result size limit');
  let remaining = maxMb * 1048576;
  for (let i = files.length - 1; i >= 0; i--) {
    if (files.length - i <= KEEP && remaining >= 0) {
      remaining -= resultSize(files[i]);
      if (remaining >= 0) continue;
    }
    remove(files[i]);
  }
}

function storage() {
  try {
    const stat = fs.statfsSync(fs.existsSync(DIR) ? DIR : CACHE);
    const freeBytes = stat.bavail * stat.bsize;
    return { freeBytes, low: freeBytes < 10e9, critical: freeBytes < 2e9 };
  } catch { return null; }
}

let nextCheck = 0;
function maintain() {
  if (Date.now() >= nextCheck) {
    nextCheck = Date.now() + 60000;
    const disk = storage();
    if (disk?.low) require('./trace').note(`Low result storage (${(disk.freeBytes / 1e9).toFixed(1)} GB free). Review old results in Admin → Runtime → Result storage.`);
  }
  try { prune(); } catch (error) { require('./trace').note('Result cleanup failed (' + (error.code || 'unknown error') + ')'); }
}

// A preview is bound to the authenticated story, age and exact file set.
// No caller-supplied path or result ID participates in deletion.
async function cleanup(input) {
  const access = require('./access');
  access.requireAdmin();
  const days = input?.days;
  if (!Number.isInteger(days) || days < 1 || days > 3650)
    throw Object.assign(Error('Choose an age from 1 to 3650 whole days'), { statusCode: 400 });
  const cutoff = Date.now() - days * 86400000;
  const prefix = scopePrefix();
  const candidates = [];
  let bytes = 0;
  for (const file of disposable()) {
    if (!/^[a-z0-9]{7,10}[a-f0-9]{18}\.json$/.test(file.slice(prefix.length))) continue;
    let stat;
    try { stat = await fs.promises.lstat(path.join(DIR, file)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
    candidates.push({ file, size: stat.size, mtime: stat.mtimeMs });
    bytes += stat.size;
  }
  const revision = crypto.createHash('sha256').update(JSON.stringify([prefix, days, candidates])).digest('hex');
  if (input.confirm === undefined) return { count: candidates.length, bytes, revision };
  if (input.confirm !== revision)
    throw Object.assign(Error('Results changed. Preview the cleanup again.'), { statusCode: 409 });
  let removed = 0, removedBytes = 0, skipped = 0;
  for (const item of candidates) {
    // Let other calls make progress between removals, including on slow mounts.
    await new Promise(resolve => setImmediate(resolve));
    try {
      if (!remove(item.file, item)) { skipped++; continue; }
      removed++;
      removedBytes += item.size;
    } catch { skipped++; }
  }
  return { removed, removedBytes, skipped };
}

// Which page renders which kind (all read /api/result/<id>).
const PAGES = { map: 'map', 'map-preview':'map-preview', logs: 'logs', trace: 'logs', pr: 'pr' };

// kind: pg | es | kafka | health | logs | ... rows: array of objects. meta: query, env, target, timings.
function save(kind, rows, meta) {
  fs.mkdirSync(DIR, { recursive: true });
  // Unguessable: the id is the only key to the data for embeds (they load it cross-origin).
  const id = newId();
  install(id, JSON.stringify({
    ...meta, id, kind, owner:require('./access').owner(), at: new Date().toISOString(),
    total: rows.length, truncated: meta?.truncated || rows.length > MAX_ROWS || undefined, rows: rows.slice(0, MAX_ROWS),
  }));
  return `${publicUrl()}/${PAGES[kind] || 'view'}/${id}`;
}

// Data shown by a view (lib/views.js) -> /show/<id>. page: another page for it (files).
function saveView(view, data, meta = {}, { page = 'show' } = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const id = newId();
  const text = JSON.stringify({ ...meta, id, kind: 'view', owner:require('./access').owner(), view, at: new Date().toISOString(), data });
  if (text.length > 20e6) throw new Error(`too much data to show (${Math.round(text.length / 1e6)} MB; max 20)`);
  install(id, text);
  return `${publicUrl()}/${page}/${id}`;
}

// A normal JSON view with a small fixed header. Root paging can read byte
// ranges without parsing or re-serializing the entire retained response.
function saveTool(tool, text) {
  const bodyBytes=Buffer.byteLength(text);
  if(bodyBytes>20e6)throw new Error('Full tool response exceeds the 20 MB retention budget');
  fs.mkdirSync(DIR,{recursive:true});const id=newId();
  const header={id,kind:'view',view:'json',owner:require('./access').owner(),at:new Date().toISOString(),title:tool+' · full tool response',tool,toolResponse:true,bodyBytes};
  install(id,JSON.stringify(header).slice(0,-1)+',"data":'+text+'}');
  return `${publicUrl()}/show/${id}`;
}
function toolMeta(id) {
  if(typeof id!=='string'||!/^[a-z0-9]+$/.test(id))return null;
  const file=path.join(DIR,id+'.json');let fd;
  try{
    fd=fs.openSync(file,'r');const buffer=Buffer.alloc(8192),n=fs.readSync(fd,buffer,0,buffer.length,0),text=buffer.subarray(0,n).toString('utf8'),cut=text.indexOf(',"data":');
    if(cut<0)return null;const info=JSON.parse(text.slice(0,cut)+'}');
    if(!info.toolResponse||!Number.isSafeInteger(info.bodyBytes)||info.bodyBytes<0||info.bodyBytes>20e6||!require('./access').visible(info.owner))return null;
    const offset=Buffer.byteLength(text.slice(0,cut)+',"data":');if(fs.fstatSync(fd).size!==offset+info.bodyBytes+1)return null;
    return {file,offset,info};
  }catch{return null;}finally{if(fd!==undefined)fs.closeSync(fd);}
}

function raw(id) {
  if (!/^[a-z0-9]+$/.test(id)) return null;
  return readJson(path.join(DIR, `${id}.json`));
}

function load(id) { const value=raw(id);return value&&require('./access').visible(value.owner)?value:null;}
// Named aliases explicitly retain their immutable source, including earlier alias revisions.
function retain(id, reference) {
  if (typeof id !== 'string' || !/^[a-z0-9]+$/.test(id)) throw require('./access').deny();
  if (typeof reference !== 'string' || reference.length > 200) throw Error('Invalid result retention reference');
  const file = id + '.json';
  const retained = withResultLock(file, () => {
    if (!load(id)) throw require('./access').deny();
    require('./atomic-file').atomicFile(path.join(RETAINED, file), JSON.stringify({ id, reference }), { mode: 0o600 });
    return true;
  });
  if (!retained) throw Object.assign(Error('Result is busy. Retry retention.'), { statusCode: 409 });
  return { id, retained };
}
function list(limit = 50) {
  try {
    return fs.readdirSync(DIR).filter(f => f.endsWith('.json')&&inScope(f)).sort().reverse().slice(0, limit).map(f => {
      const r = readJson(path.join(DIR, f)) || {};
      return { id: r.id, kind: r.kind === 'view' ? `view:${r.view}` : r.kind, at: r.at, env: r.env, target: r.db || r.index || r.topic || r.store, query: String(r.query || r.title || '').slice(0, 160), total: r.total };
    });
  } catch { return []; }
}

// Token for live pages that aren't stored results (the dashboard): HMAC with a per-install secret.
let secret;
function sign(value) {
  if (!secret) {
    const f = path.join(CACHE, '.secret');
    try { secret = fs.readFileSync(f, 'utf8'); }
    catch { secret = crypto.randomBytes(32).toString('hex'); fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(f, secret, { mode: 0o600 }); }
  }
  return crypto.createHmac('sha256', secret).update(String(value)).digest('hex').slice(0, 32);
}
const verify = (value, token) => typeof token === 'string' && token.length === 32 && crypto.timingSafeEqual(Buffer.from(sign(value)), Buffer.from(token));


function referenceId(url) {
  if(typeof url!=='string')return null;
  try{
    const base=new URL(publicUrl(),'http://dt.local'),resolved=new URL(url,base);
    if(resolved.origin!==base.origin)return null;
    return /\/(?:play|show|view|logs|pr|files|map|map-preview)\/([a-z0-9]+)$/.exec(resolved.pathname)?.[1]||null;
  }catch{return null;}
}

module.exports = { cleanup, storage, referenceId, save, saveView, saveTool, toolMeta, load, raw, list, retain, publicUrl, sign, verify };
