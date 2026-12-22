// Code index of a fetched source tree (repos/<PROJECT>/<repo> or a workspace), in cache/code/<key>/:
//   files.json   every text file (path, size, lines), the ref it was built from
//   tri.bin      trigram index: for each 3-byte sequence (lowercased), the files that contain it
//   graph.json   symbols and dependencies (lib/codegraph.js): classes, methods, fields, calls, tables, topics
// grep() is a trigram grep (the codesearch / zoekt idea): the literal parts of the pattern pick the candidate
// files from tri.bin, only those are read and matched. It needs no ripgrep in the container and stays fast
// over all indexed repos at once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CACHE, readJson, writeJson, fileStamp } = require('./util');

const DIR = path.join(CACHE, 'code');
const SKIP_DIRS = new Set(['.git', 'target', 'build', 'node_modules', '.gradle', '.idea', 'out', '.mvn', 'dist', '.next', 'coverage', '__pycache__']);
const TEXT = /\.(java|kt|kts|groovy|scala|rs|c|cc|cpp|cxx|h|hh|hpp|hxx|cs|swift|rb|php|lua|ex|exs|zig|dart|ya?ml|properties|xml|sql|gradle|toml|json|md|txt|conf|[cm]?ts|[cm]?js|tsx|jsx|py|go|sh|html|css|proto|avsc|graphql|feature|csv|env|ftl|vm|mustache|j2|tf)$|(^|\/)(Dockerfile|Jenkinsfile|Makefile|mvnw|gradlew)$/i;
const MAX_FILE = 1 << 20;

function keyDir(key) {
  if(typeof key!=='string'||key.split('/').some(s=>!s||s==='.'||s==='..'||s.toLowerCase()==='_stories'||!/^[\w.@-]+$/.test(s)))throw Object.assign(new Error('Invalid code index key'),{code:'DT_ARGUMENT_INVALID'});
  if(/^work\//i.test(key)&&!key.startsWith('work/'))throw Object.assign(new Error('Workspace index keys use lowercase work/'),{code:'DT_ARGUMENT_INVALID'});
  return path.join(key.startsWith('work/')?require('./access').scopedDirectory(DIR):DIR,...key.split('/'));
}

function walk(root) {
  const out = [];
  let reusable = true;
  (function rec(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      // Passport extraction may follow file symlinks: do not reuse a graph whose inputs
      // could change outside this tree's manifest.
      if (e.isSymbolicLink()) reusable = false;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) rec(full); continue; }
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (!e.isFile() || !TEXT.test(rel)) continue;
      const st = fs.statSync(full);
      if (st.size <= MAX_FILE) out.push({ path: rel, size: st.size, stamp: `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` });
    }
  })(root);
  Object.defineProperty(out, 'reusable', { value: reusable });
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// ── trigrams ─────────────────────────────────────────────────────────────
const lower = (b) => (b >= 65 && b <= 90 ? b + 32 : b);

// Unique trigram keys of a buffer (lowercased ASCII; other bytes as they are)
function trigramsOf(buf, seen, fileId, add) {
  if (buf.length < 3) return;
  let a = lower(buf[0]), b = lower(buf[1]);
  for (let i = 2; i < buf.length; i++) {
    const c = lower(buf[i]);
    const k = (a << 16) | (b << 8) | c;
    if (seen.get(k) !== fileId) { seen.set(k, fileId); add(k); }
    a = b; b = c;
  }
}

function varint(out, n) { while (n > 127) { out.push((n & 127) | 128); n >>>= 7; } out.push(n); }

// tri.bin: "DTG1", n, keys[n], offsets[n+1] (u32 LE), then delta-varint file ids
function writeTrigrams(file, postings) {
  const keys = [...postings.keys()].sort((x, y) => x - y);
  const data = [];
  const offsets = new Uint32Array(keys.length + 1);
  keys.forEach((k, i) => {
    offsets[i] = data.length;
    let prev = -1;
    for (const id of postings.get(k)) { varint(data, id - prev); prev = id; }
  });
  offsets[keys.length] = data.length;
  const head = Buffer.alloc(8);
  head.write('DTG1', 0); head.writeUInt32LE(keys.length, 4);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(new Uint32Array(keys).buffer), Buffer.from(offsets.buffer), Buffer.from(data)]));
}

function readTrigrams(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 0, 4) !== 'DTG1') throw new Error(`${file}: not a trigram index`);
  const n = buf.readUInt32LE(4);
  const copy = (off, len) => new Uint32Array(buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + off + len * 4));
  return { keys: copy(8, n), offsets: copy(8 + n * 4, n + 1), data: buf.subarray(8 + n * 8 + 4) };
}

function posting(t, key) {
  let lo = 0, hi = t.keys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, k = t.keys[mid];
    if (k === key) {
      const out = [];
      let p = t.offsets[mid], prev = -1;
      const end = t.offsets[mid + 1];
      while (p < end) { let n = 0, shift = 0, b; do { b = t.data[p++]; n |= (b & 127) << shift; shift += 7; } while (b & 128); prev += n; out.push(prev); }
      return out;
    }
    if (k < key) lo = mid + 1; else hi = mid - 1;
  }
  return [];
}

// ── build / load ─────────────────────────────────────────────────────────
// key: "PROJECT/repo" or "work/<id>"; meta: { project, repo, ref, sha, workspace }; extracted: the
// passport extraction of the same tree, when the caller has it
function build(root, key, meta = {}, opts = {}) {
  const T = require('./trace');
  const c = T.current();
  // synchronous; timed as one step of the current call
  const t0 = Date.now();
  try { const r = buildIndex(root, key, meta, opts); if (c) c.steps.push({ name: 'code index', ms: Date.now() - t0, ok: true, depth: c.depth, detail: `${key}: ${r.files} files, ${r.classes} classes` }); if (Date.now() - t0 > 1000 && c) T.note(`code index of ${key}: ${r.files} files in ${T.secs(Date.now() - t0)}`); return r; }
  catch (e) { if (c) c.steps.push({ name: 'code index', ms: Date.now() - t0, ok: false, depth: c.depth, error: e.message }); throw e; }
}

function buildIndex(root, key, meta = {}, { extracted, force = false, _output, publishAlias=true } = {}) {
  if (!_output && !meta.workspace && !key.startsWith('work/') && /^[a-f0-9]{40}$/i.test(meta.sha || '')) {
    return buildVersion(root, key, meta, { extracted, force, publishAlias });
  }
  const started = Date.now();
  const files = walk(root);
  const dir = _output || keyDir(key);
  const input = crypto.createHash('sha256').update(JSON.stringify([3, path.resolve(root), meta, extracted ?? null])).digest('hex');
  const prev = !_output && !force && files.reusable ? load(key) : null;
  if (prev?.input === input && prev.list.length === files.length && files.every((f, i) => f.path === prev.list[i].path && f.stamp === prev.list[i].stamp)
      && fs.existsSync(path.join(dir, 'tri.bin')) && fs.existsSync(path.join(dir, 'graph.json'))) {
    const { list: _, dir: _dir, tri: _tri, graph: _graph, ...info } = prev;
    return { ...info, reused: true, ms: Date.now() - started };
  }
  const postings = new Map(), seen = new Map();
  const sourceHash = crypto.createHash('sha256');
  let bytes = 0;
  const texts = new Map();
  files.forEach((f, id) => {
    const buf = fs.readFileSync(path.join(root, f.path));
    sourceHash.update(f.path).update('\0').update(buf).update('\0');
    if (buf.includes(0)) { f.binary = true; return; }
    bytes += buf.length;
    let lines = 1; for (let i = 0; i < buf.length; i++) if (buf[i] === 10) lines++;
    f.lines = lines;
    trigramsOf(buf, seen, id, (k) => { const p = postings.get(k); if (p) p.push(id); else postings.set(k, [id]); });
    if (/\.(java|kt|groovy)$/.test(f.path)) texts.set(f.path, buf.toString('utf8'));
  });
  fs.mkdirSync(dir, { recursive: true });
  writeTrigrams(path.join(dir, 'tri.bin'), postings);
  const sourceDigest = sourceHash.digest('hex');
  const graph = require('./codegraph').build(root, texts, { ...meta, sourceDigest }, extracted);
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph)); // compact: it is the big one
  const info = { key, root, ...meta, input, sourceDigest, builtAt: new Date().toISOString(), files: files.length, bytes, trigrams: postings.size, classes: graph.classes.length, edges: graph.edges.length, ms: Date.now() - started };
  writeJson(path.join(dir, 'files.json'), { ...info, list: files });
  memo.delete(keyDir(key));
  return info;
}

// Commit indexes own their source files. A later checkout cannot invalidate old
// trigram postings, reads or graphs. Only the small latest alias is replaced.
const VERSION_FORMAT = 2;
function atomicJson(file, value) {
  require('./atomic-file').atomicFile(file, JSON.stringify(value));
}
function sourceDigest(root, files = walk(root)) {
  const hash = crypto.createHash('sha256');
  for (const f of files) hash.update(f.path).update('\0').update(fs.readFileSync(path.join(root, f.path))).update('\0');
  return hash.digest('hex');
}
function buildVersion(root, key, meta, { extracted, force, publishAlias }) {
  const lifecycle = require('./state-machine').create(require('./lifecycles').publication);
  const started = Date.now(), files = walk(root);
  const { ref, ...identity } = meta;
  // Elapsed extraction time is not part of the source revision.
  if(extracted?.stats)extracted={...extracted,stats:{...extracted.stats,ms:undefined}};
  const input = crypto.createHash('sha256').update(JSON.stringify([VERSION_FORMAT, path.resolve(root), identity, extracted ?? null])).digest('hex');
  const manifest = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
  // An interrupted cache cleanup may leave a latest alias without its
  // generation. Rebuild only from the verified source supplied to buildVersion.
  let previous;
  try { previous = load(key); } catch (e) { if (e.message !== 'Missing immutable code index') throw e; }
  const complete = i => i && fs.existsSync(i.root) && ['graph.json','tri.bin'].every(f=>fs.existsSync(path.join(i.dir,f)));
  const summary = (idx, reused) => {
    const { list, dir, tri, graph, ...info } = idx;
    return { ...info, key, ref, reused, ms: Date.now() - started };
  };
  if (!force && files.reusable && complete(previous) && previous.versionInput === input && previous?.manifest === manifest) { lifecycle.to('reused'); lifecycle.to('published'); return summary(previous, true); }
  const content = sourceDigest(root, files);
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([VERSION_FORMAT, identity, extracted ?? null, content])).digest('hex').slice(0, 24);
  const revisionKey = `${key}@${meta.sha.toLowerCase()}-${fingerprint}`, final = keyDir(revisionKey);
  const publish = () => {
    try {
    if(!publishAlias){lifecycle.to('published');return load(revisionKey);}
    atomicJson(path.join(keyDir(key), 'files.json'), { alias: revisionKey, versionInput: input, manifest, ref });
    memo.delete(keyDir(key));
    // Another CLI process can publish a different latest alias immediately;
    // this caller still gets the revision it actually built.
    const result = { ...load(revisionKey), key, immutable: false, versionInput: input, manifest, ref };
    lifecycle.to('published'); return result;
    } catch (error) { lifecycle.to('alias-failed'); throw error; }
  };
  const existing = load(revisionKey);
  if (complete(existing)) {
    if (!existing.immutable || existing.sourceDigest !== content) throw new Error('Invalid immutable code index');
    lifecycle.to('reused');
    return summary(publish(), true);
  }
  const staging = final + '.tmp-' + crypto.randomUUID();
  lifecycle.to('staging');
  try {
    const info = buildIndex(root, key, meta, { extracted, force: true, _output: staging });
    if (info.sourceDigest !== content) throw new Error('Source changed while indexing; retry after the checkout settles');
    const source = path.join(staging, 'source'), copied = crypto.createHash('sha256');
    for (const f of files) {
      const data = fs.readFileSync(path.join(root, f.path)), target = path.join(source, f.path);
      copied.update(f.path).update('\0').update(data).update('\0');
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data);
    }
    if (copied.digest('hex') !== content) throw new Error('Source changed while snapshotting; previous index retained');
    const raw = readJson(path.join(staging, 'files.json'));
    atomicJson(path.join(staging, 'files.json'), { ...raw, key: revisionKey, baseKey: key, revisionKey, immutable: true, root: path.join(final, 'source') });
    lifecycle.to('verified');
    // Restore only missing components of the identical content-addressed
    // snapshot. Each rename publishes a fully written file or directory.
    if(fs.existsSync(final)){
      if(existing && (!existing.immutable || existing.sourceDigest!==content))throw Error('Invalid immutable code index');
      for(const name of ['source','tri.bin','graph.json','files.json']){
        const dest=path.join(final,name);
        if(!fs.existsSync(dest)){
          try{fs.renameSync(path.join(staging,name),dest);}
          catch(e){if(!fs.existsSync(dest))throw e;}
        }
      }
    }
    else try { fs.renameSync(staging, final); }
    catch (error) {
      // Concurrent builders of the same commit may finish together. Reuse a
      // complete winner instead of overwriting it or exposing partial data.
      const winner = load(revisionKey);
      if (!winner?.immutable || winner.sourceDigest !== content) throw error;
    }
    lifecycle.to('committed');
    return summary(publish(), false);
  } catch (error) { if (!lifecycle.terminal) lifecycle.to('aborted'); throw error; }
  finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

const memo = new Map();
function load(key) {
  if(String(key).startsWith('work/')&&require('./access').current().scopeKey!=='legacy'){try{require('./workspace').checkId(String(key).slice(5).split('@')[0]);}catch{return null;}}
  const dir = keyDir(key);
  const file = path.join(dir, 'files.json');
  const filesStamp = fileStamp(file);
  if (!filesStamp) { memo.delete(keyDir(key)); return null; }
  const stamp = `${filesStamp}|${fileStamp(path.join(dir, 'graph.json'))}|${fileStamp(path.join(dir, 'tri.bin'))}`;
  const m = memo.get(keyDir(key));
  if (m && m.stamp === stamp) return m.value;
  const files = readJson(file);
  if (!files) { memo.delete(keyDir(key)); return null; }
  if (files.alias) {
    if (!files.alias.startsWith(key + '@') || !/@[a-f0-9]{40}-[a-f0-9]{24}$/.test(files.alias)) throw new Error('Invalid code index alias');
    const target = load(files.alias); if (!target) throw new Error('Missing immutable code index');
    const value = { ...target, key, immutable: false, versionInput: files.versionInput, manifest: files.manifest, ref: files.ref };
    Object.defineProperties(value, { trigrams_: { value: () => target.trigrams_() }, graph_: { value: () => target.graph_() }, impact_: { value: () => target.impact_() } });
    return value;
  }
  const v = { ...files, dir, tri: null, graph: null };
  Object.defineProperty(v, 'trigrams_', { value: () => v.tri || (v.tri = held(v, 'tri', path.join(dir, 'tri.bin'), readTrigrams)) });
  Object.defineProperty(v, 'graph_', { value: () => v.graph || (v.graph = held(v, 'graph', path.join(dir, 'graph.json'), f => readJson(f, { classes: [], edges: [] }))) });
  Object.defineProperty(v, 'impact_', { value: () => {
    const file = path.join(dir, 'graph.json');
    const configured = Number(process.env.DT_CODE_GRAPH_STREAM_BYTES ?? 8 * 1024 * 1024);
    const threshold = Number.isFinite(configured) && configured >= 0 ? configured : 8 * 1024 * 1024;
    return fs.statSync(file).size > threshold ? require('./codegraph-read').load(file) : v.graph_();
  } });
  memo.set(keyDir(key), { stamp, value: v });
  return v;
}

// Parsed graphs and trigram postings are kept up to DT_GRAPH_CACHE_MB (256) of their file sizes, the least
// recently used dropped first: with many big repos, holding all of them is what runs a server out of memory.
// A dropped one is read again when needed; a caller holding it keeps it alive until it is done.
const heldLru = new Map();
function held(v, field, file, read) {
  const value = read(file), budget = Number(process.env.DT_GRAPH_CACHE_MB || 256) * 1e6;
  let size = 0; try { size = fs.statSync(file).size; } catch {}
  const k = `${file}`; heldLru.delete(k); heldLru.set(k, { v, field, size });
  let total = 0; for (const x of heldLru.values()) total += x.size;
  for (const [key, x] of heldLru) { if (total <= budget || key === k) break; x.v[x.field] = null; heldLru.delete(key); total -= x.size; }
  return value;
}

// Every index: [{key, project, repo, ref, sha, builtAt, files, ...}]
function list({ versions = false } = {}) {
  const out = [];
  function rec(dir, depth, base = DIR) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some(e => e.name === 'files.json')) {
      const key = path.relative(base, dir).split(path.sep).join('/');
      const f = load(key);
      if (f && (versions || !f.immutable)) { const { list: _, dir: _dir, tri: _tri, graph: _graph, ...info } = f; out.push(info); }
      return;
    }
    if (depth < 3) for (const e of entries) if (e.isDirectory() && e.name.toLowerCase() !== '_stories' && !(base===DIR && depth===0 && e.name==='work' && require('./access').current().scopeKey!=='legacy') && !e.name.includes('.tmp-') && (versions || !/@[a-f0-9]{40}-[a-f0-9]{24}$/.test(e.name))) rec(path.join(dir, e.name), depth + 1, base);
  }
  rec(DIR,0);
  const scoped=require('./access').scopedDirectory(DIR);
  if(scoped!==DIR)rec(path.join(scoped,'work'),1,scoped);
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

// Serving metadata must not load every repository's filename array or graph.
// files.json writers put list last; stop at that key. A build still validates the
// complete index. Legacy/corrupt tails therefore cannot poison retained reads.
const metadataMemo = new Map(), HEADER_END = Symbol('code index header');
function metadata(key, seen=new Set()) {
  if(seen.has(key))throw new Error('Code index alias cycle');seen.add(key);
  if(key.startsWith('work/')&&require('./access').current().scopeKey!=='legacy'){try{require('./workspace').checkId(key.slice(5).split('@')[0]);}catch{return null;}}
  const dir=keyDir(key),file=path.join(dir,'files.json'),stamp=fileStamp(file);if(!stamp)return null;
  let hit=metadataMemo.get(file);
  if(hit?.stamp!==stamp){const reader=new(require('./pgstore').Reader)(file),header={};try{reader.object(name=>{if(name==='list')throw HEADER_END;header[name]=reader.value();});}catch(e){if(e!==HEADER_END)throw e;}finally{reader.close();}hit={stamp,header};metadataMemo.set(file,hit);if(metadataMemo.size>2048)metadataMemo.delete(metadataMemo.keys().next().value);}
  if(hit.header.alias){if(!hit.header.alias.startsWith(key+'@')||!/@[a-f0-9]{40}-[a-f0-9]{24}$/.test(hit.header.alias))throw new Error('Invalid code index alias');const target=metadata(hit.header.alias,seen);return target?{...target,key,immutable:false,ref:hit.header.ref}:null;}
  return {...hit.header,dir};
}
function inventory({versions=false}={}) {
  const rows=[];
  function visit(dir,depth,base=DIR){let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
    if(entries.some(e=>e.name==='files.json')){const key=path.relative(base,dir).split(path.sep).join('/'),info=metadata(key);if(info&&(versions||!info.immutable))rows.push(info);return;}
    if(depth<3)for(const e of entries)if(e.isDirectory()&&e.name.toLowerCase()!=='_stories'&&!(base===DIR&&depth===0&&e.name==='work'&&require('./access').current().scopeKey!=='legacy')&&!e.name.includes('.tmp-')&&(versions||!/@[a-f0-9]{40}-[a-f0-9]{24}$/.test(e.name)))visit(path.join(dir,e.name),depth+1,base);
  }
  visit(DIR,0);const scoped=require('./access').scopedDirectory(DIR);if(scoped!==DIR)visit(path.join(scoped,'work'),1,scoped);return rows.sort((a,b)=>a.key.localeCompare(b.key));
}
function selectMetadata(spec) {
  const pats=[].concat(spec || []).flatMap(v=>String(v).split(',')).map(s=>s.trim()).filter(Boolean);
  if(pats.length&&pats.every(p=>/^[^*?]+@[a-f0-9]{40}-[a-f0-9]{24}$/.test(p)))return [...new Set(pats)].filter(p=>metadata(p));
  const rows=inventory({versions:pats.some(p=>p.includes('@'))});if(!pats.length)return rows.filter(i=>!i.key.startsWith('work/')).map(i=>i.key);
  const regex=p=>new RegExp('^'+p.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')+'$','i');
  return rows.filter(i=>pats.some(p=>regex(p).test(i.key)||regex(p).test(i.repo || '')||i.workspace&&regex(p).test(i.workspace))).map(i=>i.key);
}
function withLibrariesMetadata(keys) {const set=new Set(keys),pending=[...keys];for(let i=0;i<pending.length;i++)for(const lib of metadata(pending[i])?.libs || [])if(lib.index&&!set.has(lib.index)&&metadata(lib.index)){set.add(lib.index);pending.push(lib.index);}return [...set].filter(k=>!set.has(metadata(k)?.revisionKey)||metadata(k)?.revisionKey===k);}
function release(key){const dir=keyDir(key),m=memo.get(dir);if(m){m.value.graph=null;m.value.tri=null;memo.delete(dir);}for(const[k,v]of heldLru)if(k.startsWith(dir+path.sep)){v.v[v.field]=null;heldLru.delete(k);}}

function remove(key) { fs.rmSync(keyDir(key), { recursive: true, force: true }); memo.delete(keyDir(key)); }

function revisions(key, sha) {
  const dir = keyDir(key), prefix = path.basename(dir) + '@' + String(sha || '').toLowerCase();
  let entries; try { entries = fs.readdirSync(path.dirname(dir), { withFileTypes: true }); } catch { return []; }
  return entries.filter(e => e.isDirectory() && e.name.startsWith(prefix) && /@[a-f0-9]{40}-[a-f0-9]{24}$/.test(e.name))
    .map(e => load([...key.split('/').slice(0, -1), e.name].join('/'))).filter(i => i?.immutable && i.baseKey === key);
}

// "SHOP/*", "order-service", "work/*" -> keys; empty = all repos (not workspaces, unless asked)
function select(spec) {
  const pats = [].concat(spec || []).flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean);
  if (pats.length && pats.every(p => /^[^*?]+@[a-f0-9]{40}-[a-f0-9]{24}$/.test(p))) return [...new Set(pats)].filter(p => load(p));
  const all = list({ versions: pats.some(p => p.includes('@')) });
  if (!pats.length) return all.filter(i => !i.key.startsWith('work/')).map(i => i.key);
  const re = (p) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
  return all.filter(i => pats.some(p => re(p).test(i.key) || re(p).test(i.repo || '') || (i.workspace && re(p).test(i.workspace)))).map(i => i.key);
}

function withLibraries(keys) {
  const selected = new Set(keys), pending = [...keys];
  for (let i = 0; i < pending.length; i++) {
    for (const lib of load(pending[i])?.libs || []) {
      if (lib.index && !selected.has(lib.index) && load(lib.index)) { selected.add(lib.index); pending.push(lib.index); }
    }
  }
  // A latest alias and its pinned revision are the same graph, not two owners.
  return [...selected].filter(key => !selected.has(load(key)?.revisionKey) || load(key)?.revisionKey === key);
}

// ── query planning: literal pieces a match must contain ───────────────────
// Returns an OR of ANDs: [[piece, piece], [piece]] (any alternative; all pieces of it), or null = no filter.
function required(pattern, regex) {
  if (!regex) return pattern.length >= 3 ? [[pattern]] : null;
  const alts = splitAlternatives(pattern).flatMap(expandGroups);
  const out = [];
  for (const alt of alts) {
    const pieces = literalRuns(alt).filter(p => p.length >= 3);
    if (!pieces.length) return null; // one alternative has no literal: every file is a candidate
    out.push(pieces);
  }
  return out;
}

function splitAlternatives(p) {
  const out = []; let depth = 0, cls = false, cur = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') { cur += c + (p[i + 1] || ''); i++; continue; }
    if (cls) { if (c === ']') cls = false; cur += c; continue; }
    if (c === '[') cls = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

// "(ledger|coupon)Op1" -> ["ledgerOp1", "couponOp1"]: a group of plain alternatives (not optional) is
// spelled out, so the literal around it still filters (at most 16 spellings)
function expandGroups(p) {
  const m = p.match(/\(((?:\?:)?)((?:[\w-]+\|)+[\w-]+)\)(?![?*{])/);
  if (!m) return [p];
  const out = m[2].split('|').map(a => p.slice(0, m.index) + a + p.slice(m.index + m[0].length));
  return out.length > 16 ? [p] : out.flatMap(expandGroups).slice(0, 16);
}

// Literal runs of one alternative; groups, classes, wildcards and optional chars end a run.
function literalRuns(p) {
  const runs = []; let cur = '';
  const end = () => { if (cur) runs.push(cur); cur = ''; };
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    const next = p[i + 1];
    const optional = next === '*' || next === '?' || (next === '{' && /^\{0/.test(p.slice(i + 1)));
    if (c === '\\') {
      const e = p[i + 1]; i++;
      if (/[wWdDsSbBnrtfvux0-9pPk]/.test(e)) { end(); continue; }
      if (p[i + 1] === '*' || p[i + 1] === '?') { end(); continue; }
      cur += e; continue;
    }
    if (c === '[') { end(); while (i < p.length && p[i] !== ']') { if (p[i] === '\\') i++; i++; } continue; }
    if (c === '(') { // a group: skip it (it may hold alternatives)
      end(); let d = 0;
      for (; i < p.length; i++) { if (p[i] === '\\') { i++; continue; } if (p[i] === '(') d++; if (p[i] === ')' && --d === 0) break; }
      continue;
    }
    if ('.^$|)'.includes(c)) { end(); continue; }
    if ('*+?'.includes(c)) { end(); continue; }
    if (c === '{') { end(); while (i < p.length && p[i] !== '}') i++; continue; }
    if (optional) { end(); continue; }
    cur += c;
  }
  end();
  return runs;
}

// ignoreCase: non-ASCII letters have case variants of other bytes (Ä/ä), so trigrams with them are skipped
function candidates(idx, plan, ignoreCase = true) {
  const all = idx.list;
  if (!plan) return all.map((_, i) => i).filter(i => !all[i].binary);
  const t = idx.trigrams_();
  const set = new Set();
  for (const pieces of plan) {
    let cur = null;
    for (const piece of pieces) {
      const b = Buffer.from(piece, 'utf8');
      for (let i = 0; i + 2 < b.length; i++) {
        if (ignoreCase && (b[i] > 127 || b[i + 1] > 127 || b[i + 2] > 127)) continue;
        const ids = posting(t, (lower(b[i]) << 16) | (lower(b[i + 1]) << 8) | lower(b[i + 2]));
        cur = cur ? intersect(cur, ids) : ids;
        if (!cur.length) break;
      }
      if (cur && !cur.length) break;
    }
    if (cur === null) return all.map((_, i) => i).filter(i => !all[i].binary); // no usable trigram: every file
    for (const id of cur) set.add(id);
  }
  return [...set].sort((a, b) => a - b);
}

function intersect(a, b) {
  const out = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { out.push(a[i]); i++; j++; } else if (a[i] < b[j]) i++; else j++; }
  return out;
}

// Translate input tokens once: replacing '*' again after generating regex syntax
// corrupts recursive '**' paths. Group alternatives under the same path anchors.
function globRe(glob) {
  const patterns = String(glob).split(',').map(x => x.trim()).filter(Boolean).map(pattern => {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '*' && pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') { out += '(?:.*/)?'; i++; }
        else out += '.*';
      } else if (c === '*') out += '[^/]*';
      else if (c === '?') out += '[^/]';
      else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return out;
  });
  return new RegExp('(?:^|/)(?:' + (patterns.join('|') || '(?!)') + ')$');
}

// grep over indexes. pattern: text (regex=false) or a JS regex. glob: path filter ("*.java", "src/main/**").
function grep(keys, pattern, { regex = false, ignoreCase = true, glob, context = 0, limit = 200, perFile = 20, tests = true } = {}) {
  if (!pattern) throw new Error('pattern is empty');
  const flags = ignoreCase ? 'i' : '';
  const re = regex ? new RegExp(pattern, flags) : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  const reFile = new RegExp(re.source, flags + 'm'); // ^ and $ at line ends when testing a whole file
  const plan = required(pattern, regex);
  const pathRe = glob ? globRe(glob) : null;
  const hits = [];
  let scanned = 0, candidateCount = 0, filesWithHits = 0, truncated = false;
  const started = Date.now();
  outer:
  for (const key of keys) {
    const idx = load(key);
    if (!idx) continue;
    const ids = candidates(idx, plan, ignoreCase);
    candidateCount += ids.length;
    for (const id of ids) {
      const f = idx.list[id];
      if (f.binary || (pathRe && !pathRe.test(f.path)) || (!tests && /(^|\/)src\/(test|it)\//.test(f.path))) continue;
      let text;
      try { text = fs.readFileSync(path.join(idx.root, f.path), 'utf8'); } catch { continue; }
      scanned++;
      if (!reFile.test(text)) continue;
      const lines = text.split('\n');
      let n = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        const h = { repo: key, path: f.path, line: i + 1, text: lines[i].trim().slice(0, 300) };
        if (context) h.context = lines.slice(Math.max(0, i - context), i + context + 1).join('\n');
        hits.push(h);
        n++;
        if (hits.length >= limit) { truncated = true; filesWithHits++; break outer; }
        if (n >= perFile) {truncated=true;break;}
      }
      if (n) filesWithHits++;
      // a pattern spanning lines: the file matches, no single line does
      if (!n && regex && /\\n|\[\\s/.test(pattern)) { hits.push({ repo: key, path: f.path, line: 0, text: '(match spans lines)' }); filesWithHits++; }
    }
  }
  return { hits, files: filesWithHits, candidates: candidateCount, scanned, truncated, ms: Date.now() - started, plan: plan ? plan.map(p => p.join(' & ')).join(' | ') : 'all files' };
}

// A file of an index with line numbers (from..to)
function read(key, rel, { from = 1, to, expected_source_digest } = {}) {
  const idx = load(key);
  if (!idx) throw new Error(`no index ${key}`);
  const changed=()=>Object.assign(new Error('Indexed source changed since this evidence was retained; select the matching revision or rebuild the investigation.'),{code:'DT_SOURCE_CHANGED',statusCode:409});
  if(expected_source_digest&&expected_source_digest!==idx.sourceDigest)throw changed();
  const full = key.startsWith('work/') ? require('./workspace').resolvePath(require('./workspace').checkId(key.slice(5).split('@')[0]),rel).full : path.resolve(idx.root, rel);
  if (!full.startsWith(path.resolve(idx.root) + path.sep)) throw new Error('path outside the repo');
  let current=idx.root;for(const part of ['',...path.relative(idx.root,full).split(path.sep)]){current=path.join(current,part);if(fs.lstatSync(current).isSymbolicLink())throw new Error('Code paths cannot contain symlinks');}
  if(expected_source_digest&&!idx.immutable&&!idx.revisionKey){const recorded=idx.list.find(f=>f.path===rel);if(!recorded||recorded.stamp!==fileStamp(full))throw changed();}
  const lines = fs.readFileSync(full, 'utf8').split('\n');
  const end = Math.min(lines.length, to || from + 299);
  return { repo: key, path: rel, from, to: end, lines: lines.length, text: lines.slice(from - 1, end).map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join('\n') };
}

module.exports = { build, sourceDigest, load, list, select, revisions, withLibraries, metadata, inventory, selectMetadata, withLibrariesMetadata, release, remove, grep, read, walk, required, keyDir, DIR, SKIP_DIRS, TEXT, MAX_FILE, globRe };
