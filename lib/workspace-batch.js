// A batch revision is a compare-and-swap value, not a stored selection or a grant.
// It covers full file bytes (even for ranged reads), paths and missing files.
const crypto = require('node:crypto');
const path = require('node:path');
const { invalid } = require('./durable-private-store');
const limit = 16;

function revision(id, files) {
  const versions = files.map(f => [f.path, f.revision]).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  return 'batch-' + crypto.createHash('sha256').update(JSON.stringify([id, versions])).digest('hex').slice(0,24);
}

function checkPaths(paths) {
  const seen = new Set();
  for (const file of paths) {
    if (!file || path.isAbsolute(file) || path.win32.isAbsolute(file) || file.split(/[\\/]/).includes('..'))
      throw invalid('Use relative workspace file paths without ..');
    const key = path.normalize(file).normalize('NFC').toLowerCase();
    if (seen.has(key)) throw invalid('Duplicate batch path ' + file + '. Put all replacements for one file in edits.');
    seen.add(key);
  }
}

function read(a) {
  const W = require('./workspace');
  if (a.path !== undefined) throw invalid('Choose path or paths, not both.');
  checkPaths(a.paths);
  const files = a.paths.map(file => {
    try {
      const {id,entries,...result} = W.read(a.workspace,file,{
        from:a.from, to:a.to ?? (a.all ? Number.MAX_SAFE_INTEGER : (a.from || 1) + 79), lineNumbers:a.line_numbers === true
      });
      if (entries) throw invalid('Use path for a directory. Expected a file at ' + file);
      return result;
    } catch (error) {
      if (error.code !== 'DT_WORKSPACE_FILE_MISSING') throw error;
      return {path:W.resolvePath(W.checkId(a.workspace),file).rel,revision:null,missing:true};
    }
  });
  const token = revision(a.workspace,files);
  if (!a.all) for (const file of files) {
    if (!file.missing) delete file.revision;
    if (!file.line_numbers) delete file.line_numbers;
  }
  return {id:a.workspace,revision:token,files,
    next:'Use one workspace_write with this revision as expected_revision and files [{path,find,replace}] for the same paths. Use content for a new file.'};
}

function normalize(a) {
  if (['path','content','edits','find','replace'].some(k => a[k] !== undefined))
    throw invalid('Use files alone. Put each path and change inside files.');
  checkPaths(a.files.map(f=>f.path));
  return a.files.map((file,i) => {
    const {path,content,edits,find,replace,expected_revision} = file;
    const flat = find !== undefined || replace !== undefined;
    const label = 'files['+i+'] '+path;
    if (Number(content !== undefined) + Number(edits !== undefined) + Number(flat) !== 1 ||
        flat && (!find || replace === undefined) || edits && !edits.length)
      throw invalid(label + ': provide content, find and replace, or a non-empty edits array.');
    if (a.expected_revision === undefined && expected_revision === undefined && content === undefined)
      throw invalid(label + ': read the paths first and pass expected_revision for the batch or each existing file.');
    // Without a read, content is strictly create-only, even for direct callers.
    const expected = expected_revision === undefined && a.expected_revision == null ? null : expected_revision;
    if (a.expected_revision === null && expected !== null) throw invalid(label + ': null batch revision only creates files.');
    return {path,content,edits:flat ? [{find,replace}] : edits,expected_revision:expected};
  });
}

async function save(a) {
  const W = require('./workspace');
  const files = normalize(a);
  const written = W.writeBatch(a.workspace,files,a.expected_revision);
  const checks = [];
  if (a.check !== false) {
    const root = W.checkId(a.workspace).path;
    const groups = new Map();
    for (const {path:file} of written) {
      if (!/\.(java|kt)$/.test(file)) continue;
      const module = require('./testrun').plan(root,[file]).module;
      if (!groups.has(module)) groups.set(module,[]);
      groups.get(module).push(file);
    }
    for (const [module,paths] of groups) {
      const result = await require('./javacheck').check(a.workspace,paths,{fix:a.fix}).catch(e=>({skipped:e.message}));
      if (result) checks.push({module,...result});
    }
  }
  // Compiler fixes can change file contents after installation.
  const results = written.map(({id,...file}) => {
    if (checks.length && file.path.endsWith('.java')) {
      const current = W.read(id,file.path,{from:1,to:1});
      file.revision = current.revision;
      file.lines = current.lines;
      file.bytes = require('node:fs').statSync(W.resolvePath(W.checkId(id),file.path).full).size;
    }
    return file;
  });
  return {id:a.workspace,revision:revision(a.workspace,results),files:results,
    ...(checks.length ? {compile:checks.length===1 ? checks[0] : {modules:checks}} : {})};
}

module.exports = { limit, read, revision, save };
