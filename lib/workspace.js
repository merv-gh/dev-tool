// Workspaces: a writable checkout of a repo at a branch, tag or commit (work/<id>), where generated
// tests and fixes are written and run. The result is a patch against the fetched commit (git apply);
// with push.enabled, push() commits it to a branch that is not protected. Each workspace has its own
// code index (cache/code/work/<id>).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PATHS } = require('./config');
const { CACHE, readJson, writeJson } = require('./util');
const G = require('./git');

const WORK = PATHS.work;
const META = path.join(CACHE, 'work');
const scopeMeta = () => require('./access').scopedDirectory(META);
const metaFile = (id) => path.join(scopeMeta(), `${id}.json`);
let opening;
const leases = new Map();
const BUILD_OUTPUT = ['target/', 'build/', '.gradle/', 'out/', '*.class', '.idea/', 'bin/', '.dt/'];

// A new local repository uses the same editor/index/test APIs as a checkout.
// No remote is inferred from its name and no external publication occurs.
async function create({ name, description = '', branch = 'codex/work' } = {}) {
  G.validateRepo('LOCAL', name);
  if (typeof description !== 'string' || description.length > 8000 || typeof branch !== 'string' || !branch.startsWith('codex/') || branch.length > 150) throw new Error('Use a description up to 8000 characters and a codex/ branch');
  const id = `${name}-local-${crypto.randomBytes(8).toString('hex')}`;
  const dir = path.join(require('./access').scopedDirectory(WORK), id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    await G.git(['check-ref-format', '--branch', branch], dir);
    await G.git(['init', '-q', '-b', branch], dir);
    fs.appendFileSync(path.join(dir,'.git','info','exclude'), '\n# dt local workspace\n/.dt/\n');
    await G.git(['commit', '--allow-empty', '-qm', 'Initialize local project'], dir, ['-c', 'user.name=dt', '-c', 'user.email=dt@localhost', '-c', 'core.hooksPath=/dev/null']);
    const sha = await G.git(['rev-parse', 'HEAD'], dir), at = new Date().toISOString();
    writeJson(metaFile(id), { id, owner: require('./access').owner(), chatCheckout: !!require('./access').current().webui, project: 'LOCAL', repo: name, ref: branch, sha, local: true, description, path: dir, createdAt: at, usedAt: at, libs: [] });
    reindex(id);
    return { id, project: 'LOCAL', repo: name, branch, sha, local: true, path: path.relative(require('./config').HOME, dir), published: false };
  } catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error; }
}

function sameChatUser(m){
  const actor=require('./access').current();
  return !actor.webui || !m?.owner?.webui || actor.webui.user===m.owner.webui.user;
}

function checkId(id, { recordUse = true } = {}) {
  if (!/^[\w.-]+$/.test(id || '')) throw new Error(`bad workspace id "${id}"`);
  const m = readJson(metaFile(id));
  if (require('./access').current().webui && (!m||!sameChatUser(m)))
    throw require('./durable-private-store').invalid('Checkout unavailable. Call workspace_resume({}) for accessible IDs. For a private project pass project and workspace.','DT_NOT_FOUND',404);
  if (!m) throw new Error(`no workspace "${id}" (workspace_list shows them)`);
  require('./access').assertOwner(m.owner);
  if(recordUse){m.usedAt=new Date().toISOString();writeJson(metaFile(id),m);}
  return m;
}

// service (resolved like passports) or project + repo; ref: branch, tag or sha (default branch if empty);
// env: the commit deployed there. url: another remote (tests use file:// repos).
// Library code: the build takes the libraries' jars from the company repository, so no library repo is
// fetched to run tests. Flows through library code use the indexes the service's passport built for its
// libraries; libraries=true fetches and indexes them now (git: the git module for that, tests pass one).
async function open({ service, project, repo, ref, env, url, libraries = false, git, fresh = false, resumeChat = false, log=()=>{} } = {}) {
  const T = require('./trace');
  if (service && !(project && repo)) {
    const pp = require('./passport');
    const r = await T.step('resolve repo', () => pp.resolveRepo(service, project && repo ? `${project}/${repo}` : undefined), service);
    project = r.project; repo = r.repo;
    if (env && !ref) ref = await T.step('deployed commit', async () => (await pp.deployedSha(env, service)).sha, env);
  }
  if (!project || !repo) throw new Error('give service, or project and repo');
  G.validateRepo(project,repo);
  if(ref!==undefined&&ref!==null&&(typeof ref!=='string'||ref.length>512||/^-|[\x00-\x20]/.test(ref)))throw Object.assign(new Error('Invalid Git ref'),{code:'DT_ARGUMENT_INVALID'});
  const key=JSON.stringify([require('./access').current().scopeKey,project.toUpperCase(),repo,ref||null,url||null]);
  const create=async()=>{
    // The authenticated task owns the checkout; transport sessions can reconnect.
    const session = T.current()?.session;
    if (!fresh) {
      const mine = list().map(w => readJson(metaFile(w.id))).find(w => w && w.project === project.toUpperCase() && w.repo === repo && (w.ref || null) === (ref || null) && (w.remote || null) === (url || null) && fs.existsSync(w.path));
      if (mine) {
        T.note(`reusing workspace ${mine.id} retained in this task (fresh=true for a separate checkout)`);
        touch(mine.id);
        const index = W().index(mine.id);
        return { ...mine, reused: true, path: path.relative(require('./config').HOME, mine.path), files: index.files, classes: index.classes, build: buildFiles(mine.path) };
      }
      if(resumeChat && require('./access').current().webui){
        const matches=chatRecords().filter(({meta:m})=>!m.local && m.project===project.toUpperCase() &&
          m.repo===repo && (m.ref||null)===(ref||null) && (m.remote||null)===(url||null));
        if(matches.length>1)throw require('./durable-private-store').invalid('Multiple existing checkouts. Select one with workspace_resume or use fresh=true.','DT_WORKSPACE_CONFLICT',409);
        if(matches.length===1){
          const {scope,meta}=matches[0];
          return require('./access').run(scope,()=>{
            const m=checkId(meta.id),index=W().index(m.id);
            return {id:m.id,project:m.project,repo:m.repo,ref:m.ref,sha:m.sha,service:m.service,
              reused:true,otherChat:true,files:index.files,classes:index.classes,build:buildFiles(m.path),
              next:'Select this checkout with workspace_resume before writing or testing.'};
          });
        }
      }
    }
    const slug = String(ref || 'default').replace(/[^\w.-]+/g, '-').slice(0, 40);
    const id = `${repo}-${slug}-${crypto.randomBytes(8).toString('hex')}`;
    const dir = path.join(require('./access').scopedDirectory(WORK), id);
    fs.mkdirSync(dir, { recursive: true });
    // the commit may be here already: the passport's checkout, other workspaces of the repo
    const sources = [G.repoDir(project, repo), ...list().map(w => readJson(metaFile(w.id))).filter(w => w && w.project === project.toUpperCase() && w.repo === repo && fs.existsSync(w.path)).map(w => w.path)];
    let info;
    try { info = await G.fetchReusing(project, repo, ref, { dir, url, gitKey: `work/${id}`, sources }); }
    catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
    // build output never goes into the patch
    try {
      const gitDir = await G.git(['rev-parse', '--absolute-git-dir'], dir);
      fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
      fs.appendFileSync(path.join(gitDir, 'info', 'exclude'), `\n# dt workspace\n${BUILD_OUTPUT.join('\n')}\n`);
    } catch {}
    const meta = { id, owner: require('./access').owner(), chatCheckout: !!require('./access').current().webui, project: info.project, repo, ref: ref || null, ...(url ? { remote: url } : {}), sha: info.sha, commitDate: info.commitDate, service: service || null, env: env || null, path: dir, createdAt: new Date().toISOString(), usedAt: new Date().toISOString(), session: session || null, fallback: info.fallback || undefined, reusedFrom: info.reusedFrom ? path.relative(require('./config').HOME, info.reusedFrom) : undefined };
    meta.libs = [];
    if (!libraries) {
      const pp = require('./passport');
      const p = (service && pp.load(service)) || pp.list().map(x => pp.load(x.service)).find(x => x && x.repo.project === meta.project && x.repo.repo === repo);
      const CI = require('./codeindex');
      if (p) meta.libs = (p.libraries || []).filter(l => l.index && CI.load(l.index)).map(l => ({ groupId:l.groupId,sha:l.sha,exactVersion:l.exactVersion,internal:l.internal,artifactId: l.artifactId, version: l.version || null, repo: l.repo || null, module: l.module || null, ref: l.ref || null, index: l.index, found: `the passport of ${p.service} (built ${String(p.builtAt).slice(0, 10)})` }));
      if (meta.libs.length) T.note(`library code: ${meta.libs.map(l => l.artifactId).join(', ')} from the passport of ${p.service}; nothing fetched`);
    } else {
      const ex = require('./passport/extract').extract(dir, { internalGroups: require('./config').getPersonal().internalGroups });
      const libs = await T.step('libraries', () => require('./passport').fetchLibraries(ex.dependencies.internal, git || G,{log}), ex.dependencies.internal.map(d => d.artifactId).join(', ') || 'none');
      for (const l of libs) if (l.error) T.note(`library ${l.artifactId}: ${l.error.slice(0, 200)}`);
      meta.libs = libs.map(l => ({ groupId:l.groupId,sha:l.sha,exactVersion:l.exactVersion,internal:l.internal,artifactId: l.artifactId, version: l.version || null, repo: l.repo || null, module: l.module || null, ref: l.ref || null, index: l.index || null, found: l.found, candidates:l.candidates, stage:l.stage, error: l.error }));
    }
    writeJson(metaFile(id), meta);
    const index = reindex(id);
    return { ...meta, path: path.relative(require('./config').HOME, dir), files: index.files, classes: index.classes, build: buildFiles(dir) };
  };
  if(fresh)return create();
  const queue=preparations(),joined=queue.items.has(key),result=await queue.run(key,create);require('./execution').check();
  return joined?{...result,reused:true}:result;
}

function reindex(id, libraries) {
  const m = checkId(id);
  if (libraries) m.libs = libraries;
  const r = require('./codeindex').build(m.path, `work/${id}`, { project: m.project, repo: m.repo, ref: m.ref, sha: m.sha, workspace: id, libs: (m.libs || []).map(({index, artifactId, version, exactVersion})=>({index, artifactId, version, exactVersion})) });
  m.indexedAt = r.builtAt; m.dirty = false;
  writeJson(metaFile(id), m);
  return r;
}

// The index, rebuilt first when files were written since
function index(id) {
  const m = checkId(id);
  const cached = require('./codeindex').load(`work/${id}`);
  if (m.dirty || !cached || (m.libs?.length && !cached.libs)) reindex(id);
  return require('./codeindex').load(`work/${id}`);
}

// The code indexes a workspace's flows span: its own and its libraries'
function keys(id) {
  const m = checkId(id);
  index(id);
  return [`work/${id}`, ...(m.libs || []).map(l => l.index).filter(Boolean)];
}

const W = () => module.exports;

// last use: workspaces unused for tests.workspaceDays are removed
function touch(id, { dirty = false } = {}) {
  const m = readJson(metaFile(id));
  if (m) { m.usedAt = new Date().toISOString(); if (dirty) m.dirty = true; writeJson(metaFile(id), m); }
}

function records(dir) {
  let files;
  try { files=fs.readdirSync(dir).filter(f=>f.endsWith('.json')&&!/\.(fast|runs|results-[\w]+)\.json$/.test(f)); }
  catch(e){if(e.code==='ENOENT')return [];throw e;}
  return files.map(f=>readJson(path.join(dir,f))).filter(m=>m?.id&&m.createdAt&&m.path);
}
function summary(m){
  return {id:m.id,repo:m.project+'/'+m.repo,ref:m.ref,sha:m.sha?.slice(0,12),service:m.service,
    createdAt:m.createdAt,usedAt:m.usedAt||m.createdAt,exists:fs.existsSync(m.path)};
}
function list(){
  return records(scopeMeta()).filter(m=>sameChatUser(m)&&require('./access').visible(m.owner))
    .sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(summary);
}

// Discover the original checkout, never copy a worktree or revive the creator's grants.
// Only the Open WebUI transport participates. Other stories, projects and bound tasks
// retain their own namespace. Older personal installs did not record the user header.
function chatRecords(id){
  const A=require('./access'),actor=A.current();
  if(!actor.webui || actor.storyBound || id!==undefined&&!/^[\w.-]+$/.test(id))return [];
  const base=path.join(META,'_stories'),found=[];
  if(!fs.existsSync(base))return found;
  for(const entry of fs.readdirSync(base,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.name===actor.scopeKey||!/^([a-f0-9]{32})$/.test(entry.name))continue;
    const dir=path.join(base,entry.name);
    for(const m of id?[readJson(path.join(dir,id+'.json'))]:records(dir)){
      const o=m?.owner;
      if(!o || !m.path || o.principalId!==actor.principalId || o.multiUser!==actor.multiUser ||
          o.storyBound || o.scopeKey!==entry.name || m.env&&!A.allowsEnv(m.env))continue;
      if(m.chatCheckout===true){
        if(o.webui?.chat!==o.storyId||o.webui.user!==actor.webui.user)continue;
      }else if(m.chatCheckout!==undefined || actor.multiUser ||
          !(m.session===o.storyId || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(o.storyId)))continue;
      const scope=A.normalize({...actor,storyId:o.storyId,webui:undefined});
      if(scope.scopeKey!==entry.name || (id&&m.id!==id) || !fs.existsSync(m.path))continue;
      found.push({scope,meta:m});
    }
  }
  return found;
}
function chatList(){
  const local=list();
  if(!require('./access').current().webui)return local;
  return local.concat(chatRecords().map(({meta})=>({...summary(meta),otherChat:true})))
    .sort((a,b)=>b.usedAt.localeCompare(a.usedAt));
}
function chatOwner(id){
  if(!id||!require('./access').current().webui||!/^[-\w.]+$/.test(id)||fs.existsSync(metaFile(id)))return;
  const matches=chatRecords(id);
  if(matches.length>1)throw new Error('Ambiguous checkout id');
  return matches[0]?.scope;
}

function resolvePath(m, rel, { allowRoot = false } = {}) {
  const r = String(rel || '').replace(/^\/+/, '');
  const full = path.resolve(m.path, r);
  if (!(allowRoot && full === path.resolve(m.path)) && !full.startsWith(path.resolve(m.path) + path.sep)) throw new Error(`path outside the workspace: ${rel}`);
  if (/(^|[\\/])\.git([\\/]|$)/i.test(r)) throw new Error('the .git folder is off limits');
  let current = m.path;
  for (const part of ['', ...path.relative(m.path,full).split(path.sep)]) {
    current = path.join(current,part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Workspace paths cannot contain symbolic links (symlinks)'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return { full, rel: path.relative(m.path, full).split(path.sep).join('/') };
}

function read(id, rel, { from = 1, to, lineNumbers = true } = {}) {
  const m = checkId(id);
  const { full, rel: r } = resolvePath(m, rel, {allowRoot:true});
  if (!fs.existsSync(full)) {
    let parent=path.dirname(full);while(!fs.existsSync(parent)&&parent!==m.path)parent=path.dirname(parent);
    const folder=path.relative(m.path,parent).split(path.sep).join('/')||'.';
    const entries=fs.readdirSync(parent,{withFileTypes:true}).filter(e=>e.name!=='.git').slice(0,12).map(e=>(folder==='.'?'':folder+'/')+e.name+(e.isDirectory()?'/':''));
    throw Object.assign(new Error(`no file ${r} in ${id}. Do not repeat this path. Read workspace_read with path="${folder}"; available entries: ${entries.join(', ')||'(empty)'}`),{code:'DT_WORKSPACE_FILE_MISSING'});
  }
  if (fs.statSync(full).isDirectory()) return { id, path: r, entries: fs.readdirSync(full, { withFileTypes: true }).filter(e=>e.name!=='.git').map(e => e.name + (e.isDirectory() ? '/' : '')).sort() };
  const data = fs.readFileSync(full), revision = crypto.createHash('sha256').update(data).digest('hex');
  // Keep the original separators between returned lines, including mixed files.
  const parts = data.toString('utf8').split(/(\r\n|[\r\n\u2028\u2029])/);
  const lines = (parts.length + 1) / 2, end = Math.min(lines, to || from + 399);
  const range = parts.slice(2 * (from - 1), 2 * end - 1);
  if (lineNumbers) {
    for (let i = 0; i < range.length; i += 2) range[i] = String(from + i/2).padStart(5) + '  ' + range[i];
  }
  return { id, path: r, revision, from, to: end, lines, ...(!lineNumbers ? {line_numbers:false} : {}), text: range.join('') };
}

// content: the whole file; or edits: [{ find, replace }] applied in order, each find must match once
function prepareWrite(id, rel, { content, edits, expected_revision } = {}, snapshot) {
  if (!snapshot) require('./task-harness').assertWorkspaceWrite(id);
  const m = snapshot ? snapshot.meta : checkId(id);
  const { full, rel: r } = snapshot || resolvePath(m, rel);
  if(!edits?.length&&/\.java$/i.test(r)&&typeof content==='string'&&/^\s*\d+ {2,}\S/.test(content)&&content.split('\n').filter(line=>/^\s*\d+ {2}/.test(line)).length>=3)throw Object.assign(new Error('Java content contains display line-number prefixes. The source was preserved. Use edits with exact find/replace, or workspace_read with line_numbers:false and write plain source.'),{code:'DT_WORKSPACE_NUMBERED_CONTENT'});
  let text;
  const adjustedEdits = [];
  const existed = snapshot ? snapshot.before !== null : fs.existsSync(full);
  if (expected_revision !== undefined) {
    const current = snapshot ? snapshot.revision : existed ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : null;
    if (current !== expected_revision) throw require('./durable-private-store').invalid(
      'Workspace file changed; reload and reconcile this draft before saving with expected_revision', 'DT_WORKSPACE_CONFLICT',409);
  }
  if (edits && edits.length) {
    if (!existed) throw new Error(`no file ${r} to edit (give content to create it)`);
    text = snapshot ? snapshot.before.toString('utf8') : fs.readFileSync(full, 'utf8');
    for (const [i, e] of edits.entries()) {
      const result = require('./workspace-edits').applyEdit(text,e,i,r);
      text = result.text;
      if (result.mode !== 'exact') adjustedEdits.push({edit:i+1,line:result.line,matchedBy:result.mode});
    }
  } else if (typeof content === 'string') text = content;
  else throw new Error('give content, or edits');
  return {id,m,full,r,text,existed,adjustedEdits};
}
// The coordinator owns all writes. Keep synchronous editor calls synchronous
// and allow a compiler running inside the same lease to apply its own fixes.
const writerContext = new (require('node:async_hooks').AsyncLocalStorage)();
const writers = new Map();
function exclusive(id,fn) {
  const key = require('./access').current().scopeKey + ':' + id;
  const owner = writers.get(key);
  if (owner && owner === writerContext.getStore()) return fn();
  if (owner) throw Object.assign(new Error('Checkout busy with another save or test run. Wait and reload before editing.'),{code:'DT_WORKSPACE_CONFLICT',statusCode:409});
  const ticket = Symbol(key);
  writers.set(key,ticket);
  const release = () => writers.delete(key);
  try {
    const value = writerContext.run(ticket,fn);
    if (value?.then) return Promise.resolve(value).finally(release);
    release();
    return value;
  } catch (error) { release(); throw error; }
}
function write(id,rel,options){ return exclusive(id,()=>install(prepareWrite(id,rel,options))); }
function writeBatch(id,files,expected){return exclusive(id,()=>installBatch(id,files,expected));}
function installBatch(id,files,expected){
  if (!files.length) return [];
  require('./task-harness').assertWorkspaceWrite(id);
  const m = checkId(id);
  const snapshots = files.map(file => {
    const {full,rel} = resolvePath(m,file.path);
    const stat = fs.existsSync(full) ? fs.statSync(full) : null;
    if (stat && !stat.isFile()) throw new Error('Expected a regular file at '+rel);
    const before = stat ? fs.readFileSync(full) : null;
    const revision = before === null ? null : crypto.createHash('sha256').update(before).digest('hex');
    return {meta:m,rel,full,before,revision,mode:stat && (stat.mode & 0o777)};
  });
  const names=snapshots.map(f=>f.full);
  if(names.some((n,i)=>names.some((other,j)=>i!==j&&(other===n||other.startsWith(n+path.sep)))))
    throw new Error('Duplicate or overlapping workspace paths');
  if (expected != null && require('./workspace-batch').revision(id,snapshots.map(f=>({path:f.rel,revision:f.revision}))) !== expected)
    throw require('./durable-private-store').invalid('Batch changed or paths differ. Read the same paths again and reconcile before saving. No files written.', 'DT_WORKSPACE_CONFLICT',409);
  const prepared = files.map((file,i)=>{
    try { return prepareWrite(id,file.path,file,snapshots[i]); }
    catch (error) { error.message='files['+i+'] '+file.path+': '+error.message; throw error; }
  });
  // Invalidate once before the first rename. Roll back earlier renames if a
  // subsequent file cannot be installed. This is not a crash transaction.
  touch(id,{dirty:true});
  const written=[];
  try {
    for(const file of prepared) written.push(install(file,true));
    return written;
  } catch (error) {
    const failed=[];
    for(const old of snapshots.slice(0,written.length).reverse()) {
      try {
        if (old.before === null) fs.unlinkSync(old.full);
        else require('./atomic-file').atomicFile(old.full,old.before,{mode:old.mode});
      } catch { failed.push(old.rel); }
    }
    error.message = 'Failed saving '+prepared[written.length].r+': '+error.message+
      (failed.length ? '. Rollback incomplete. Check workspace_patch for '+failed.join(', ') : '. No file changes retained.');
    throw error;
  }
}
function install({id,m,full,r,text,existed,adjustedEdits},batch=false){
  require('./atomic-file').atomicFile(full,text,{mode:existed?fs.statSync(full).mode & 0o777:undefined});
  if (!batch) {
    m.dirty = true;
    m.usedAt = new Date().toISOString();
    writeJson(metaFile(id), m);
  }
  return { id, path: r, created: !existed, ...(adjustedEdits.length ? {adjustedEdits} : {}), revision:crypto.createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text), lines: text.split(/\r\n|[\r\n\u2028\u2029]/).length };
}

function remove(id,rel,options){ return exclusive(id,()=>removeFile(id,rel,options)); }
function removeFile(id,rel,{expected_revision}={}){
  require('./task-harness').assertWorkspaceWrite(id);
  if(!/^[a-f0-9]{64}$/.test(expected_revision||''))throw Object.assign(new Error('expected_revision from workspace_read or workspace_write is required'),{code:'DT_ARGUMENT_INVALID'});
  if(typeof rel!=='string'||path.isAbsolute(rel)||path.win32.isAbsolute(rel))throw new Error('Choose a relative workspace file path');
  const m=checkId(id),{full,rel:r}=resolvePath(m,rel);
  if(!fs.lstatSync(full).isFile())throw new Error('Delete one regular workspace file at a time');
  const data=fs.readFileSync(full),revision=crypto.createHash('sha256').update(data).digest('hex');
  if(revision!==expected_revision)throw Object.assign(new Error('Workspace file changed; read it again before deleting'),{code:'DT_WORKSPACE_CONFLICT',statusCode:409});
  require('./execution').check();fs.unlinkSync(full);touch(id,{dirty:true});
  return {id,path:r,deleted:true,revision,bytes:data.length};
}

// Unified diff of everything changed and added since the fetched commit; also kept as work meta <id>.patch
async function patch(id) {
  const m = checkId(id);
  // One glob covers root and nested runtime folders. A literal root .dt exclusion makes
  // git add fail on ignored .dt directories, even though it was meant to exclude them.
  const not = [':(exclude,glob)**/.dt/**'];
  await G.git(['add', '-A', '-N', '--', '.', ...not], m.path);
  const diff = await G.git(['-c', 'core.quotepath=off', 'diff', '--binary', '--no-color', '--no-ext-diff', 'HEAD', '--', '.', ...not], m.path);
  const stat = await G.git(['-c', 'core.quotepath=off', 'diff', '--numstat', 'HEAD', '--', '.', ...not], m.path);
  const files = stat.split('\n').filter(Boolean).map(l => { const [a, d, p] = l.split('\t'); return { path: p, added: Number(a) || 0, removed: Number(d) || 0 }; });
  for (const f of files) f.status = (diff.includes(`diff --git a/${f.path} b/${f.path}\nnew file mode`) ? 'added' : diff.includes(`diff --git a/${f.path} b/${f.path}\ndeleted file mode`)?'deleted':'modified');
  const text = diff ? diff + '\n' : '';
  fs.writeFileSync(path.join(scopeMeta(), `${id}.patch`), text);
  return { id, repo: `${m.project}/${m.repo}`, base: m.sha, ref: m.ref, files, patch: text, apply: `git checkout ${m.sha.slice(0, 12)} && git apply --index ${id}.patch` };
}

// glob of branch names: * within a segment, ** across them; a trailing /* covers everything below
// (release/* protects release/1.2 and release/1/2)
const branchGlob = (p) => (/\/\*$/.test(p) ? new RegExp(`^${p.slice(0, -1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}.+$`) : branchGlobExact(p));
const branchGlobExact = (p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`);

// Commit the workspace's changes and push them to branch: a new branch from the workspace's commit, or on
// top of an existing one (the commit is replayed on its tip when the branch moved; a conflict stops it).
// Refused when push is off, for the default branch and protected patterns; never forced.
async function push(id, { branch, message } = {}) {
  if (checkId(id).local) throw new Error('This is a local repository without a publication target. Open an existing remote workspace and copy the reviewed files there before workspace_push.');
  require('./task-harness').assertWorkspaceWrite(id);
  const lifecycle = require('./state-machine').create(require('./lifecycles').workspacePush);
  try {
  const m = checkId(id);
  const cfg = require('./config').getPush();
  if (!cfg.enabled) throw new Error('pushing is off: set "push": { "enabled": true } in config.json (main, master, release/* and the default branch stay protected)');
  if (!branch) throw new Error('branch: which branch to push to (a new one, or an existing one that is not protected)');
  if (!message || !String(message).trim()) throw new Error('message: the commit message');
  await G.git(['check-ref-format', '--branch', branch], m.path).catch(() => { throw new Error(`"${branch}" is not a valid branch name`); });
  const hit = cfg.protect.find(p => branchGlob(p).test(branch));
  if (hit) throw new Error(`${branch} is protected (${hit}): push to another branch, e.g. dt/${m.repo}-tests`);
  const url = m.remote || G.remote(m.project, m.repo);
  const auth = G.authArgs(url);
  // the remote's default branch and where branch is now
  const refs = await G.git(['ls-remote', '--symref', url, 'HEAD', `refs/heads/${branch}`], m.path, auth);
  const def = (refs.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m) || [])[1];
  if (def && def === branch) throw new Error(`${branch} is the default branch of ${m.project}/${m.repo}: push to another branch`);
  const tip = (refs.match(new RegExp(`^([0-9a-f]{40})\\s+refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm')) || [])[1] || null;
  // the commit: everything changed but dt's own files
  const not = [':(exclude,glob)**/.dt/**'];
  lifecycle.to('staging');
  await G.git(['add', '-A', '--', '.', ...not], m.path);
  const staged = await G.git(['diff', '--cached', '--name-only'], m.path);
  if (!staged) throw new Error('nothing to push: no changes in the workspace since its commit');
  const who = cfg.author && cfg.author.match(/^\s*(.+?)\s*<([^>]+)>\s*$/);
  const ident = who ? ['-c', `user.name=${who[1]}`, '-c', `user.email=${who[2]}`] : [];
  lifecycle.to('committing');
  await G.git(['commit', '-q', '-m', message], m.path, ident).catch(async (e) => {
    if (/Please tell me who you are|empty ident|unable to auto-detect email address|no (?:email|name) was given/i.test(e.message)) return G.git(['commit', '-q', '-m', message], m.path, ['-c', 'user.name=dt', '-c', 'user.email=dt@localhost']);
    throw e;
  });
  let commit = await G.git(['rev-parse', 'HEAD'], m.path);
  const ours = commit; lifecycle.to('committed');
  let replayed = false;
  if (tip && tip !== m.sha) {
    lifecycle.to('replaying');
    // the branch has commits the workspace does not: replay this commit on its tip
    await G.git(['fetch', '-q', '--depth=1', url, `refs/heads/${branch}`], m.path, auth);
    await G.git(['checkout', '-q', '--detach', 'FETCH_HEAD'], m.path);
    try {
      await G.git(['cherry-pick', commit], m.path, ident.length ? ident : ['-c', 'user.name=dt', '-c', 'user.email=dt@localhost']);
    } catch (e) {
      const conflicts = await G.git(['diff', '--name-only', '--diff-filter=U'], m.path).catch(() => '');
      await G.git(['cherry-pick', '--abort'], m.path).catch(() => {});
      await G.git(['checkout', '-q', '--detach', commit], m.path);
      await G.git(['reset', '-q', '--soft', m.sha], m.path);
      lifecycle.to('conflict');
      throw new Error(`${branch} moved since the workspace was opened and the changes conflict with it${conflicts ? ` in ${conflicts.split('\n').join(', ')}` : ''}: nothing pushed; open a workspace at ${branch} and write the changes there`);
    }
    commit = await G.git(['rev-parse', 'HEAD'], m.path);
    replayed = true; lifecycle.to('replayed');
  }
  lifecycle.to('pushing');
  try {
    await G.git(['push', '-q', url, `HEAD:refs/heads/${branch}`], m.path, auth);
    lifecycle.to('pushed');
  } catch (e) {
    lifecycle.to('unknown');
    // back to where it was: the changes uncommitted on the workspace's commit
    if (replayed) await G.git(['checkout', '-q', '--detach', ours], m.path).catch(() => {});
    await G.git(['reset', '-q', '--soft', m.sha], m.path).catch(() => {});
    throw new Error(`push to ${branch} failed (nothing forced): ${e.message}`);
  }
  const files = staged.split('\n');
  const base = m.sha;
  const pushes = [...(m.pushes || []), { branch, commit, base, at: new Date().toISOString(), files: files.length }];
  lifecycle.to('recording'); writeJson(metaFile(id), { ...m, sha: commit, ref: branch, pushes }); lifecycle.to('completed');
  const bb = require('./config').getPersonal().bitbucket.url;
  return {
    workspace: id, repo: `${m.project}/${m.repo}`, branch, commit, base, files,
    created: !tip, ...(replayed ? { replayedOn: tip } : {}),
    ...(bb && !m.remote ? { compare: `${bb}/projects/${m.project}/repos/${m.repo}/compare/commits?sourceBranch=${encodeURIComponent(`refs/heads/${branch}`)}` } : {}),
    note: 'the workspace now stands on this commit: later changes are a new patch and a new push',
  };
  } catch (error) {
    if (!lifecycle.terminal) lifecycle.to(lifecycle.is('pushing') ? 'unknown' : lifecycle.is('pushed', 'recording') ? 'metadata-failed' : 'failed');
    throw error;
  }
}

async function drop(id) {
  require('./task-harness').assertWorkspaceWrite(id);
  const m = checkId(id, { recordUse:false });
  fs.rmSync(m.path, { recursive: true, force: true });
  fs.rmSync(path.join(require('./access').scopedDirectory(process.env.DT_GIT_DIR || path.join(require('os').tmpdir(), 'dt-git')), 'work', id), { recursive: true, force: true });
  require('./codeindex').remove(`work/${id}`);
  for (const f of [metaFile(id), path.join(scopeMeta(), `${id}.patch`)]) fs.rmSync(f, { force: true });
  return { dropped: id };
}

// Build files of the workspace: the root and modules (pom.xml, build.gradle[.kts], settings)
function buildFiles(dir) {
  const out = [];
  (function rec(d, depth) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory()) { if (depth < 4 && !/^(\.|target$|build$|node_modules$|src$)/.test(e.name)) rec(path.join(d, e.name), depth + 1); continue; }
      if (/^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|mvnw|gradlew)$/.test(e.name)) out.push(path.relative(dir, path.join(d, e.name)).split(path.sep).join('/'));
    }
  })(dir, 0);
  return out.sort();
}

// A running build owns a lease; cleanup must not race it even with a short TTL.
function hold(id) {
  checkId(id);const A=require('./access'),owner=A.owner(),key=JSON.stringify([owner.scopeKey,id]);
  leases.set(key,(leases.get(key)||0)+1);let released=false;
  return ()=>{if(released)return;released=true;const n=leases.get(key)-1;if(n)leases.set(key,n);else leases.delete(key);A.run(owner,()=>touch(id));};
}
function held(id){return leases.has(JSON.stringify([require('./access').current().scopeKey,id]));}
function linked(id){
  // A corrupt context cannot establish that the checkout is disposable.
  for(const entry of require('./context').indices())if(entry.error||entry.context.workspaces.includes(id))return true;
  return false;
}
// Only expired, unreferenced, unchanged checkouts are disposable. Unknown Git
// state (including a missing separate Git directory) always preserves the files.
async function sweep() {
  const days = require('./config').getTests().workspaceDays;
  const out = [];
  if(!Number.isFinite(days)||days<=0)return out;
  for (const w of list()) {
    const m = readJson(metaFile(w.id));
    if (!m||m.local||!w.exists||held(w.id)) continue;
    const used = Date.parse(m.usedAt || m.createdAt);
    if (!Number.isFinite(used)||Date.now()-used<=days*864e5)continue;
    try{
      const options={timeoutMs:10000};
      const root=await G.git(['rev-parse','--show-toplevel'],m.path,[],options);
      if(path.resolve(root)!==path.resolve(fs.realpathSync(m.path)))continue;
      if(await G.git(['status','--porcelain=v1','--untracked-files=normal','--ignore-submodules=none'],m.path,[],options))continue;
      if(await G.git(['rev-parse','HEAD'],m.path,[],options)!==m.sha)continue;
      const latest=readJson(metaFile(w.id));
      if(!latest||latest.usedAt!==m.usedAt||latest.path!==m.path||held(w.id)||linked(w.id))continue;
      await drop(w.id);out.push(w.id);
    }catch{} // Inspection/removal failure never establishes successful cleanup.
  }
  return out;
}

function preparations(){return opening ||= new(require('./keyed-work').KeyedWork)(require('./lifecycles').preparation,{retainTick:false});}

module.exports = { chatList, chatOwner, create, open, sweep, touch, hold, keys, list, read, write, writeBatch, exclusive, remove, patch, push, branchGlob, drop, reindex, index, checkId, resolvePath, buildFiles, WORK };
