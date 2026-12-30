// Run tests in a workspace with its own build (Maven or Gradle, the wrapper when the repo has one) and
// report what failed and where: JUnit XML reports (surefire / Gradle), compile errors from the output,
// and for each failure the code parts to work on (the frames of stack traces that are in the repo,
// with the lines around them). With a db snapshot the run gets a throwaway database loaded with it,
// given to Spring Boot as SPRING_DATASOURCE_* (env vars reach the test JVM under Maven and Gradle).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const W = require('./workspace');
const { getTests } = require('./config');

// Which build, where, how: the module of the tests (nearest build file), run from the build root
function plan(root, testFiles) {
  const near = (file) => {
    let dir = path.dirname(path.join(root, file));
    while (dir.startsWith(root)) {
      if (['pom.xml', 'build.gradle', 'build.gradle.kts'].some(f => fs.existsSync(path.join(dir, f)))) return dir;
      if (dir === root) break;
      dir = path.dirname(dir);
    }
    return root;
  };
  const modDir = testFiles.length ? near(testFiles[0]) : root;
  const mod = path.relative(root, modDir).split(path.sep).join('/') || '.';
  const gradle = fs.existsSync(path.join(root, 'settings.gradle')) || fs.existsSync(path.join(root, 'settings.gradle.kts')) || fs.existsSync(path.join(modDir, 'build.gradle')) || fs.existsSync(path.join(modDir, 'build.gradle.kts'));
  const maven = fs.existsSync(path.join(modDir, 'pom.xml'));
  return { tool: maven ? 'maven' : gradle ? 'gradle' : null, module: mod, modDir };
}

function which(cmd, extra = []) {
  for (const d of [...extra, ...(process.env.PATH || '').split(path.delimiter)]) {
    if (!d) continue;
    const f = path.join(d, cmd);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return null;
}

// the wrapper runs through sh: on some mounts the execute bit is lost
function mavenCmd(root, cfg) {
  const javaBin = cfg.javaHome ? [path.join(cfg.javaHome, 'bin')] : [];
  if (fs.existsSync(path.join(root, 'mvnw'))) return ['sh', ['mvnw']];
  const m = cfg.maven || which('mvn', [...javaBin, ...(process.env.MAVEN_HOME ? [path.join(process.env.MAVEN_HOME, 'bin')] : [])]);
  if (!m) throw new Error('no Maven: the repo has no mvnw, and mvn is not on PATH (set tests.maven in config.json, or run with the compose jdk profile)');
  return [m, []];
}

// A test given as FooTest, com.acme.FooTest, FooTest#method or a path -> { file, fqn }
const TEST_EXT = /\.(java|kt|groovy|scala)$/;
function findTest(root, g, t) {
  const name = t.split('#')[0].replace(TEST_EXT, '');
  const simple = name.split('/').pop().split('.').pop();
  const c = g.classes.find(x => x.test && (x.id === name || x.name === name || x.file === t.split('#')[0]));
  if (c) return { file: c.file, fqn: c.id };
  // not in the graph: the file under a src/test folder, its package line gives the full name
  const want = name.includes('.') && !name.includes('/') ? name : null;
  const hits = [];
  (function rec(d, depth) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 12 && !/^(\.|build$|target$|node_modules$|out$)/.test(e.name)) rec(f, depth + 1); continue; }
      if (!TEST_EXT.test(e.name) || e.name.replace(TEST_EXT, '') !== simple) continue;
      const rel = path.relative(root, f).split(path.sep).join('/');
      if (!/(^|\/)src\/(test|it|integrationTest)\//.test(rel)) continue;
      const pkg = (fs.readFileSync(f, 'utf8').match(/^\s*package\s+([\w.]+)/m) || [])[1];
      const fqn = pkg ? `${pkg}.${simple}` : simple;
      if (!want || want === fqn) hits.push({ file: rel, fqn });
    }
  })(root, 0);
  return hits[0] || null;
}

// the major version of the JDK the tests run on (cached)
let jdkSeen = null;
async function jdkMajor(cfg) {
  const key = `${cfg.runnerUrl || ''}|${cfg.javaHome || 'PATH'}`;
  if (jdkSeen && jdkSeen.key === key) return jdkSeen.major;
  // java -version writes to stderr; on the runner when builds run there
  let text = '';
  if (cfg.runnerUrl) { try { text = (await require('./runner').remoteInfo({ runnerUrl: cfg.runnerUrl, runnerToken: cfg.runnerToken })).java?.out || ''; } catch {} }
  if (!text) { const r = require('child_process').spawnSync(cfg.javaHome ? path.join(cfg.javaHome, 'bin', 'java') : 'java', ['-version'], { encoding: 'utf8', timeout: 15000, env: { ...process.env, JAVA_TOOL_OPTIONS: '' } }); text = `${r.stderr || ''}${r.stdout || ''}`; }
  const major = Number((text.match(/version "(?:1\.)?(\d+)/) || [])[1] || 0);
  jdkSeen = { key, major };
  return major;
}

const KEEP_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|TZ|TERM|JAVA_HOME|MAVEN_HOME|M2_HOME|MAVEN_OPTS|GRADLE_OPTS|GRADLE_USER_HOME|JAVA_TOOL_OPTIONS|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|DOCKER_HOST|TESTCONTAINERS_\w+)$/;
function cleanEnv(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.test(k) || (cfg.passEnv || []).includes(k)) out[k] = v;
  return out;
}

function gradleCmd(root, cfg) {
  const javaBin = cfg.javaHome ? [path.join(cfg.javaHome, 'bin')] : [];
  const gr = fs.existsSync(path.join(root, 'gradlew')) ? ['sh', ['gradlew']] : [cfg.gradle || which('gradle', javaBin), []];
  if (!gr[0]) throw new Error('no Gradle: the repo has no gradlew, and gradle is not on PATH (set tests.gradle in config.json)');
  return gr;
}

// What a build gets: a clean environment, the repository credentials (gradle.properties, tests.env), the JDK
async function envFor(p, cfg, executionTarget) {
  const B = require('./buildenv').forBuild(cfg, p.tool);
  // builds run the project's code (build scripts, tests): they get what they need, not dt's secrets
  const env = { ...cleanEnv(cfg), MAVEN_OPTS: process.env.MAVEN_OPTS || '-Xmx1g', CI: 'true', ...B.env };
  if (cfg.javaHome) { env.JAVA_HOME = cfg.javaHome; env.PATH = `${path.join(cfg.javaHome, 'bin')}${path.delimiter}${env.PATH}`; }
  if (cfg.gradleHome) env.GRADLE_USER_HOME = cfg.gradleHome;
  // a JDK newer than the project's Mockito/Byte Buddy (22+): let Byte Buddy try anyway (forked test JVMs
  // read it). Optional compatibility flags stay off Gradle unless requested.
  // The mandatory UTF-8 setting is added after this selection for every build.
  const javaMajor = p.tool === 'node' ? 0 : await jdkMajor(executionTarget ? { ...cfg, runnerUrl: executionTarget.runnerUrl, runnerToken: executionTarget.runnerToken } : cfg);
  if (cfg.javaToolOptions && javaMajor >= 22 && (p.tool !== 'gradle' || cfg.javaToolOptionsGradle)) env.JAVA_TOOL_OPTIONS = [process.env.JAVA_TOOL_OPTIONS, cfg.javaToolOptions].filter(Boolean).join(' ');
  else if (p.tool === 'gradle') delete env.JAVA_TOOL_OPTIONS;
  return { env: require('./utf8').environment(env), B, javaMajor, hide: (t) => require('./buildenv').mask(t, B.secrets) };
}

function command(root, p, tests, cfg) {
  const sel = tests.map(t => t.replace(/\.(java|kt)$/, '').split('/').pop());
  if (p.tool === 'maven') {
    const mvn = mavenCmd(root, cfg);
    const args = [...mvn[1], '-B', '-ntp', 'test',
      ...(!p.buildAll ? [`-Dtest=${sel.join(',')}`] : []), '-Dsurefire.failIfNoSpecifiedTests=false', '-DfailIfNoTests=false',
      '-Djacoco.skip=true', '-Dcheckstyle.skip=true', '-Dspotless.check.skip=true', '-Denforcer.skip=true', '-Dpmd.skip=true', '-Dspotbugs.skip=true',
      `-Dmaven.repo.local=${cfg.mavenRepo}`];
    if (p.module !== '.' && fs.existsSync(path.join(root, 'pom.xml'))) args.push('-pl', p.module, '-am');
    if (cfg.offline) args.push('-o');
    if (cfg.mavenSettings) args.push('-s', cfg.mavenSettings);
    return { cmd: mvn[0], args: [...args, ...cfg.args], cwd: p.module !== '.' && fs.existsSync(path.join(root, 'pom.xml')) ? root : p.modDir };
  }
  if (p.tool === 'gradle') {
    const gr = gradleCmd(root, cfg);
    const task = p.module === '.' ? 'test' : `:${p.module.split('/').join(':')}:test`;
    // only these tests (--tests with the class's full name, or Class.method); -q: the console says little,
    // the messages come from the XML reports; the daemon stays warm between runs
    // exactly these tests, by full name (Class or Class.method): no patterns that may match nothing or too much
    const fq = p.selectors || sel;
    const args = [...gr[1], '--console=plain', '-q', '--warning-mode=none', '--no-watch-fs', ...(cfg.gradleBuildCache ? ['--build-cache'] : []), task, ...fq.flatMap(t => ['--tests', t.replace('#', '.')])];
    if (cfg.offline) args.push('--offline');
    return { cmd: gr[0], args: [...args, ...cfg.args], cwd: root };
  }
  throw new Error('no pom.xml or build.gradle for these tests');
}

// <testsuite>/<testcase> from JUnit XML
function parseReports(dirs, since, onlyFiles) {
  const cases = [];
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(d).filter(f => /^TEST-.*\.xml$/.test(f) && (!onlyFiles || onlyFiles.includes(f))).map(f => path.join(d, f)); } catch { continue; }
    for (const f of files) {
      if (fs.statSync(f).mtimeMs < since - 1000) continue;
      const x = fs.readFileSync(f, 'utf8');
      for (const m of x.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
        const attr = (n) => { const a = m[1].match(new RegExp(`\\b${n}="([^"]*)"`)); return a ? unxml(a[1]) : null; };
        const inner = m[3] || '';
        const fail = inner.match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
        const skipped = /<skipped\b/.test(inner);
        const msg = fail ? unxml((fail[2].match(/\bmessage="([^"]*)"/) || [])[1] || '') : null;
        const stack = fail ? unxml((fail[3] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '')) : null;
        const out = unxml(((inner.match(/<system-out>([\s\S]*?)<\/system-out>/) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, ''));
        cases.push({ class: attr('classname'), file: attr('file') || undefined, name: attr('name'), ms: Math.round(Number(attr('time') || 0) * 1000), status: fail ? (fail[1] === 'error' ? 'error' : 'failed') : skipped ? 'skipped' : 'passed', message: msg, type: fail ? (fail[2].match(/\btype="([^"]*)"/) || [])[1] || null : null, stack, output: out ? out.slice(-4000) : undefined });
      }
    }
  }
  return cases;
}

const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');

// compile errors: Maven "[ERROR] /abs/Foo.java:[12,5] msg", javac "Foo.java:12: error: msg", Kotlin "e: file:///x.kt:12:5 msg"
function compileErrors(output, root) {
  const out = [];
  const roots=[path.resolve(root)];try{roots.push(fs.realpathSync(root));}catch{}
  const rel = (f) => { const p = f.replace(/^file:\/\//, '');for(const base of roots)if(p===base||p.startsWith(base+path.sep))return path.relative(base,p).split(path.sep).join('/');return p; };
  const add=(m,error)=>{
    const following=output.slice(m.index+m[0].length).split('\n',9),details=[];
    for(const line of following){const text=line.replace(/^\s*\[ERROR\]\s*/,'').trim();if(/\.(?:java|kt):(?:\[?\d+)|^e:|^\* |^FAILURE:/.test(text))break;if(/^(symbol|location|required|found|reason):\s*/.test(text))details.push(text.slice(0,500));}
    out.push({...error,...(details.length?{details:details.slice(0,5)}:{})});
  };
  for (const m of output.matchAll(/^\[ERROR\]\s+(.+\.(?:java|kt)):\[(\d+),(\d+)\]\s*(.*)$/gm)) add(m,{ file: rel(m[1]), line: +m[2], col: +m[3], message: m[4].trim() });
  for (const m of output.matchAll(/^(.+\.java):(\d+): error: (.*)$/gm)) add(m,{ file: rel(m[1]), line: +m[2], message: m[3].trim() });
  for (const m of output.matchAll(/^e: (?:file:\/\/)?(.+\.kts?):(\d+):(\d+):? (.*)$/gm)) add(m,{ file: rel(m[1]), line: +m[2], col: +m[3], message: m[4].trim() });
  const seen = new Set();
  return out.filter(e => { const k = `${e.file}:${e.line}:${e.message}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// The repo's frames of a stack trace -> file:line with the code around it
function codeParts(root, g, stack, max = 3) {
  const byClass = new Map(g.classes.map(c => [c.id, c.file]));
  const parts = [];
  for (const m of String(stack || '').matchAll(/at (?:[\w.$-]+(?:@[\w.-]+)?\/\/?)?([\w$.]+)\.([\w$<>]+)\(([\w$]+\.(?:java|kt)):(\d+)\)/g)) {
    const cls = m[1].replace(/\$.*$/, '');
    const file = byClass.get(cls) || byClass.get(m[1].replace(/\$/g, '.'));
    if (!file) continue;
    const line = Number(m[4]);
    if (parts.some(p => p.file === file && p.line === line)) continue;
    parts.push({ file, line, method: `${cls.split('.').pop()}#${m[2]}`, test: /(^|\/)src\/test\//.test(file), snippet: snippet(root, file, line) });
    if (parts.length >= max) break;
  }
  return parts;
}

// Mockito verification failures: the mocked method's own frame says nothing; the test's verify line and
// where the real calls happened ("-> at" after "However" / "Actual invocations") do
function partsOf(root, g, k) {
  if (!/org\.mockito\.exceptions\.verification/.test(k.type || '') && !/^(Wanted but not invoked|Argument\(s\) are different|Never wanted here|Too (many|few) actual invocations)/m.test(k.message || '')) return codeParts(root, g, k.stack);
  const after = String(k.message || '').split(/\n(?=However|Actual invocations?|But (was|invoked))/).slice(1).join('\n');
  const calls = codeParts(root, g, after.replace(/-> at /g, '\tat '));
  const tests = codeParts(root, g, String(k.stack || '').split('\n').filter(l => /^\s*at /.test(l)).join('\n'), 6).filter(p => p.test);
  return [...tests.slice(0, 1), ...calls].slice(0, 3);
}

function snippet(root, file, line, around = 4) {
  try {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    const from = Math.max(1, line - around), to = Math.min(lines.length, line + around);
    return { from, to, text: lines.slice(from - 1, to).map((l, i) => `${from + i === line ? '>' : ' '}${String(from + i).padStart(4)}  ${l}`).join('\n') };
  } catch { return null; }
}

// a build command: on the runner when there is one (compose: Docker for Testcontainers, no dt secrets), else here
function exec(cmd, args, opts = {}) { return require('./limit').schedule('build', () => execCommand(cmd, args, opts)); }
async function execCommand(cmd, args, opts = {}) {
  if (!opts.forceLocal && (opts.runnerUrl || getTests().runnerUrl)) {
    // commands without a folder of their own (javac -version, the launcher) run in the shared build folder
    const r = await require('./runner').exec(cmd, args, { ...opts, cwd: opts.cwd || require('./config').PATHS.build });
    if (!r.unreachable || opts.requireRunner) return r;
    if (!r.quiet) require('./trace').note(`${r.out}: running the build in dt itself (Testcontainers has no Docker here)`);
  }
  return execLocal(cmd, args, opts);
}

function execLocal(cmd, args, { cwd, env, timeoutMs = 900000, log }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const p = require('./trace').child(require('./process-tree').spawnTree(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }));
    require('./utf8').streams(p.stdout, p.stderr);
    let out = '', killed = false;
    const keep = (b) => { out += b.toString(); if (out.length > 4e6) out = out.slice(-3e6); const last = b.toString().trim().split('\n').pop(); if (last && log) log(last.slice(0, 200)); };
    p.stdout.on('data', keep); p.stderr.on('data', keep);
    const timer = setTimeout(() => { killed = true; require('./process-tree').stop(p); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + `\n${e.message}`, ms: Date.now() - started }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, killed, ms: Date.now() - started, runner: { placement: 'local', hostname: require('os').hostname() } }); });
  });
}

// tests: class names (FooTest), Class#method, or test file paths. db: { env, db, tables, service } -> throwaway database
// mode: "fast" (Maven modules: javac + dt's JUnit launcher after one Maven prepare), "build" (the
// project's Maven/Gradle), "auto" (fast where it fits). files: written first [{ path, content | edits }].
async function runUnlocked(id, { nativeJob, serviceLease, postgres, tests = [], scope, base, db, fixturePath, fixtureRuntime, fixtureBindings, fixtureTemplate = false, allowIncomplete = false, scenarioPath, scenarioOutput, behavior, log = () => {}, mode = 'auto', target = 'local', sourceEnv, files: writes = [], check: checkFiles = true, fix, coverage = false, coverageBase } = {}) {
  if (fixtureRuntime !== undefined && !/^[a-f0-9]{24}$/.test(fixtureRuntime || '')) throw new Error('invalid fixture_runtime lease id');
  if (fixtureRuntime && (db || fixturePath || fixtureTemplate)) throw new Error('choose fixture_runtime or db/ddl_path/fixture_path/template, never both');
  if (db && fixturePath) throw new Error('choose fixture_path or db/ddl_path for the test database');
  const executionTarget = require('./test-targets').resolve(target, { env: sourceEnv || db?.env, fixturePath, fixtureRuntime, db, postgres });
  const remote = executionTarget.worker;
  if (remote && (behavior || scenarioPath || scenarioOutput))
    throw Error('Behavior replay needs the local JVM harness. For ordinary PC tests omit behavior and joern and call test_run with workspace and optional tests. No behavior proof was collected.');
  if (remote && fixtureTemplate)
    throw Error('fixture_template uses a laptop fixture. For PC tests omit it or use postgres with mode=template and a saved name.');
  const requestedFast = remote && mode === 'fast';
  if (requestedFast) mode = 'build';
  const nativeFixture = fixtureRuntime ? await require('./fixture-runtime-bridge').resolve(fixtureRuntime, { workspace: id, executionTarget, fixtureBindings }) : null;
  const m = W.checkId(id);
  const root = m.path;
  // Invalid diff bases must fail before applying caller-provided edits.
  if(scope==='diff') await require('./test-selection').verifyBase(root,base || m.sha || 'HEAD');
  if (postgres?.prepare_only && (tests.length || scope==='diff' || base)) throw Error('prepare_only cannot select tests');
  const written = W.writeBatch(id,writes);
  if (postgres?.prepare_only) {
    const r=await require('./limit').schedule('build',()=>require('./native-runner').run({
      id,nativeJob,postgres,root,target:executionTarget,tool:'node',module:'.',selectors:[],
      timeoutMs:require('./config').getTests().timeoutMs,log,
    }));
    if (!r.runner.postgres?.savedRevision || r.killed) throw Error('Database preparation did not commit');
    return {workspace:id,outcome:'database-prepared',execution:{...executionTarget.metadata,host:r.runner},
      counts:{tests:0,passed:0,failed:0,errors:0,skipped:0},written:written.map(f=>f.path),ms:r.ms};
  }
  // what was written compiles? (clear fixes applied); errors left: no run, they are the answer
  const check = !remote && written.length && checkFiles !== false ? await require('./javacheck').check(id, written.map(w => w.path), { fix }).catch(e => ({ skipped: e.message })) : null;
  if (check?.errors?.length) {
    const compile = check.errors.map(e => ({ file: e.file, line: e.line, message: e.message }));
    return {
      workspace: id, tool: null, mode: 'check', written: written.map(w => w.path), module: null, command: `compile check (${check.compileMs} ms)`, outcome: 'compile-error', exit: 1, ms: check.ms,
      counts: { tests: 0, passed: 0, failed: 0, errors: 0, skipped: 0 }, failureKinds: { assertions: 0, testErrors: 0 }, cases: [], compile, check,
      parts: compile.map(e => ({ file: e.file, line: e.line, why: `compile: ${e.message}`, snippet: snippet(root, e.file, e.line) })), hints: [], database: null, tail: '', history: [],
    };
  }
  if (nativeFixture && written.length) {
    const current = await require('./fixture-runtime-bridge').resolve(fixtureRuntime, { workspace: id, executionTarget, fixtureBindings });
    if (current.metadata.fixtureDigest !== nativeFixture.metadata.fixtureDigest || current.metadata.profileDigest !== nativeFixture.metadata.profileDigest) throw new Error('native fixture changed while applying test files; restart the reviewed lease');
  }
  const idx = W.index(id);
  const g = idx.graph_();
  const selected = await require('./test-selection').select(root,m,{tests,scope,base});
  tests=selected.tests;
  const selection=selected.selection;
  if(selected.noRun) return {workspace:id,selection,execution:executionTarget.metadata,outcome:'not-run',reason:'no-affected-tests',mode:'build',counts:{tests:0,passed:0,failed:0,errors:0,skipped:0},failureKinds:{assertions:0,testErrors:0},cases:[],compile:[],parts:[],hints:[],ms:0,written:written.map(w=>w.path)};
  // each test by its full name: from the code graph, else from its file (Groovy/Spock, Scala are not in it)
  const nodeFound = tests.map(t => require('./node-test').find(root, t));
  if (nodeFound.some(Boolean) && !nodeFound.every(Boolean)) throw new Error('do not mix Node file selectors with JVM class selectors in one run');
  const isNode = !selected.buildAll && nodeFound.every(Boolean);
  const found = isNode ? nodeFound : tests.map(t => findTest(root, g, t));
  const missing = tests.filter((t, i) => !found[i]);
  if (missing.length) throw new Error(`no test class ${missing.join(', ')} in ${id} (write it with workspace_write first, or give the full name com.acme.FooTest)`);
  const files = found.map(f => f.file);
  const p = isNode ? { tool: 'node', module: '.', modDir: root } : plan(root, files);
  if(selected.buildAll){p.buildAll=true;mode='build';}
  const cfg = getTests();
  const fast = require('./fastrun');
  const why = isNode ? 'reviewed node:test profile' : executionTarget.requireRunner ? 'reviewed remote target requires its project build' : mode === 'build' ? 'mode=build' : fast.supported(root, p, files);
  if (mode === 'fast' && why && !isNode && p.tool !== 'gradle') throw new Error(`no fast run here: ${why} (use mode="build")`);
  // the tests by their full names
  p.selectors = found.map((f, i) => { const meth = tests[i].split('#')[1]; return meth ? `${f.fqn}#${meth}` : f.fqn; });
  const nodeRunId = `${Date.now().toString(36)}${require('crypto').randomBytes(4).toString('hex')}`;
  if (remote && !p.tool) throw Error('No supported remote build profile');
  const c = remote ? {cmd:p.tool, args:p.selectors} : isNode ? require('./node-test').command(root, files, cfg, nodeRunId) : why ? command(root, p, tests, cfg) : null;
  const { env, B, hide: buildHide } = remote
    ? {env:{},B:{args:[],sources:[],secrets:[]},hide:t=>t}
    : await envFor(p, cfg, executionTarget);
  Object.assign(env, executionTarget.env);
  if (nativeFixture) {
    for (const key of ['SPRING_DATASOURCE_URL', 'SPRING_DATASOURCE_USERNAME', 'SPRING_DATASOURCE_PASSWORD', 'SPRING_ELASTICSEARCH_URIS', 'SPRING_KAFKA_BOOTSTRAP_SERVERS']) delete env[key];
    Object.assign(env, nativeFixture.env);
    executionTarget.metadata.environment = 'owned-local-fixture';
    executionTarget.metadata.fixtureRuntime = nativeFixture.metadata;
    executionTarget.metadata.provenance = 'caller-owned native dependency lease; test success does not prove service actions or effects; run fixture_runtime_check independently';
  }
  const privacy = require('./execution-privacy'), knownSecrets = [...new Set([...B.secrets, ...privacy.secrets(cfg, executionTarget), ...(nativeFixture?.secrets || [])])];
  const hide = text => privacy.mask(buildHide(text), knownSecrets);
  const originalLog = log; log = line => originalLog(hide(line));
  const observation=behavior && !isNode ? await require('./behavior-proof').begin(id,behavior,env,log) : null;
  if (scenarioPath || scenarioOutput) {
    if (!scenarioPath || !scenarioOutput) throw new Error('scenarioPath and scenarioOutput are required together');
    env.DT_SCENARIO_PACKAGE = require('./scenario-package').workspacePath(id, scenarioPath).full;
    env.DT_SCENARIO_OUTPUT = require('./scenario-package').workspacePath(id, scenarioOutput, { missing: true }).full;
  }
  if (c) c.args.splice(c.args.indexOf('--console=plain') + 1 || 0, 0, ...(p.tool === 'gradle' ? B.args : []));
  let database = null, fixture = null;
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  if (db) {
    const opts = { tables: db.tables, service: db.service, functions: db.functions };
    let statements;
    if (db.ddlPath) statements = splitSql(fs.readFileSync(W.resolvePath(m, db.ddlPath).full, 'utf8'));
    else statements = require('./ddl').snapshot(db.env, db.db, opts).statements;
    log(`test db: loading ${statements.length} statements`);
    database = await require('./trace').step('test database', () => require('./testdb').create(runId, statements), `${statements.length} statements`);
    if (database.errors.length) log(`test db: ${database.errors.length} statements failed`);
    Object.assign(env, { SPRING_DATASOURCE_URL: database.jdbcUrl, SPRING_DATASOURCE_USERNAME: database.user, SPRING_DATASOURCE_PASSWORD: database.password, SPRING_JPA_HIBERNATE_DDL_AUTO: 'none', SPRING_SQL_INIT_MODE: 'never', SPRING_FLYWAY_ENABLED: 'false', SPRING_LIQUIBASE_ENABLED: 'false' });
  }
  if (fixturePath) {
    fixture = await require('./reproduction').replay(id, fixturePath, { allowIncomplete, runId, template: fixtureTemplate });
    try {
      Object.assign(env, fixtureEnvironment(fixture.databases, fixtureBindings));
      env.DT_FIXTURE_PATH = W.resolvePath(m, fixturePath).full;
    } catch (e) { try { await fixture.cleanup(); } catch (cleanup) { e.cleanupErrors = [cleanup.message]; } throw e; }
  }
  let r, cases, fastInfo = null;
  const coverageSession=coverage && !remote?await require('./workspace-coverage').begin(id,coverageBase,root,p,cfg,env,executionTarget).catch(e=>({state:'unavailable',gaps:[hide(e.message)]})):null;
  if(coverageSession?.state==='collecting'&&c){
    if(p.tool==='maven')c.args.push('-DargLine='+(c.args.filter(a=>a.startsWith('-DargLine=')).at(-1)?.slice(10)||'')+' '+JSON.stringify('-javaagent:'+coverageSession.agent+'=destfile='+coverageSession.exec+',append=true'));
    else if(p.tool==='gradle')c.args.push('--init-script',require('./workspace-coverage').gradleInit(coverageSession,p));
  }
  const failureKinds = { assertions: 0, testErrors: 0 };
  const cleanupErrors = [];
  let executionError;
  // reports of this run only
  // A test-free checkout needs no build output in its working tree. The
  // generated candidate still runs the project's own Maven/Gradle build.
  const generatedOnly=observation?.auto && selected.buildAll && selection.testSourceFiles===0 && !scenarioPath;
  const reportDirs = isNode || generatedOnly ? [] : (selected.buildAll?require('./test-selection').discover(root).modules.map(d=>path.join(root,d)):[p.modDir]).flatMap(d=>[path.join(d,'target','surefire-reports'),path.join(d,'build','test-results','test')]);
  try {
  // a classpath preparation for compile checks builds in the same folder: after it
  await require('./javacheck').idle(id);
  const started = Date.now();
  if(generatedOnly){
    cases=[];
    r={code:0,ms:0,out:''};
  } else if (remote) {
    r = await require('./limit').schedule('build', () => require('./native-runner').run({
      id, nativeJob, serviceLease, postgres, root, target:executionTarget, tool:p.tool, module:p.module, selectors:p.selectors,
      timeoutMs:cfg.timeoutMs, log,
    }));
    cases = r.cases;
  } else if (!why) {
    const selectors = p.selectors;
    log(`fast: ${selectors.join(' ')}`);
    r = await fast.run({ id, root, plan: p, cfg, executionTarget, env, mvn: { cmd: mavenCmd(root, cfg)[0], args: mavenCmd(root, cfg)[1] }, selectors, graph: g, log: (l) => log(hide(l)),coverage:coverageSession });
    cases = r.cases;
    fastInfo = { compiler:r.compiler, compiled: r.compiled, prepared: !!r.prepared, prepareMs: r.prepareMs, phase: r.phase };
  } else {
    for (const d of reportDirs) fs.rmSync(d, { recursive: true, force: true });
    log(`${p.tool}: ${path.basename(c.cmd)} ${c.args.filter(a => !/^-Dmaven\.repo\.local|^-s$/.test(a)).join(' ')}`);
    r = await require('./trace').step(`${p.tool} test`, () => exec(c.cmd, c.args, { ...executionTarget, cwd: c.cwd, env, timeoutMs: cfg.timeoutMs, log: (l) => log(hide(l)) }), `${p.module} ${tests.join(',')}`);
    // a Gradle run that was stopped (timeout, cancel) leaves its daemon holding locks: stop it too
    if (p.tool === 'gradle' && (r.killed || r.code === null)) {
      require('./trace').note('the Gradle run was stopped: stopping its daemon (gradle --stop)');
      await exec(c.cmd, [...c.args.filter((a, i) => i < c.args.indexOf('--console=plain') && !/^-D/.test(a)), '--stop'], { cwd: c.cwd, env, timeoutMs: 60000 }).catch(() => {});
    }
    if (r.code !== 0 && !r.out.trim()) require('./trace').note(`${p.tool} exited ${r.code} with no output: is ${c.cmd} runnable here?`);
    cases = isNode ? require('./node-test').parse(c.report, root) : parseReports(reportDirs, started);
  }
  if(observation?.auto && r.code===0){
    try{
      const proof=await require('./automatic-behavior').run(observation,{workspace:id,cfg,root,env,executionTarget,coverage:coverageSession,log});
      if(W.reindex(id).sourceDigest!==observation.base.analysis.sourceDigest)throw Error('Source changed during automatic replay');
      observation.proof={...observation.base,...proof};
      cases.push({class:'dtprobe.DtBehaviorTest',name:'replay',status:'passed',ms:proof.ms});
    }catch(error){
      require('./execution').check();
      observation.proof={...observation.base,ok:false,error:hide(error.message).slice(0,320)};
    }
    r.ms=Date.now()-started;
  }
  for (const k of cases) {
    if (k.status !== 'failed' && k.status !== 'error') continue;
    k.failureKind = /(?:^|[.$])(?:AssertionError|AssertionFailedError|ComparisonFailure)$/.test(k.type || '') || /^\s*(?:[\w$]+\.)*(?:AssertionError|AssertionFailedError|ComparisonFailure)(?=\s|:|\[|$)/.test(k.stack || '') ? 'assertion' : 'test-error';
    failureKinds[k.failureKind === 'assertion' ? 'assertions' : 'testErrors']++;
  }
  cases = privacy.clean(cases, hide);
  } catch (e) { e.message = hide(e.message); executionError = e; throw e; } finally {
    try { if (!remote) privacy.reports(isNode ? [c.report] : privacy.filesIn(reportDirs), knownSecrets); } catch (e) { cleanupErrors.push({ kind: 'report-redaction', error: hide(e.message) }); log(`test report redaction failed: ${e.message}`); }
    if (database) { try { await require('./testdb').drop(database.database); } catch (e) { cleanupErrors.push({ kind: 'database', error: e.message }); log(`test db: drop failed: ${e.message}`); } }
    if (fixture) { try { await fixture.cleanup(); } catch (e) { cleanupErrors.push({ kind: 'fixture', error: e.message }); log(`fixture: drop failed: ${e.message}`); } }
    if (executionError && cleanupErrors.length) executionError.cleanupErrors = cleanupErrors;
  }
  // one name per test in both kinds of run: "fee(String, String)[1]" (surefire) and "fee [1] amount=…" (launcher) -> "fee[1]"
  if (!isNode) for (const k of cases) k.name = testName(k.name);
  // short stacks (repo frames, the frames that threw), expected/actual, output kept for the view only
  const O = require('./testout');
  const pkgs = new Set(), ids = new Set();
  for (const key of (() => { try { return W.keys(id); } catch { return [`work/${id}`]; } })()) {
    for (const c of require('./codeindex').load(key)?.graph_().classes || []) { ids.add(c.id); pkgs.add(c.id.slice(0, c.id.length - c.name.length - 1)); }
  }
  const repo = (cls) => ids.has(cls) || ids.has(cls.replace(/\$/g, '.')) || pkgs.has(cls.slice(0, cls.lastIndexOf('.')));
  for (const k of cases) {
    if (k.status !== 'failed' && k.status !== 'error') continue;
    const ea = k.expected != null || k.actual != null ? { expected: k.expected, actual: k.actual } : O.expectedActual(k.message);
    if (ea) Object.assign(k, ea);
    k.stackShort = O.compactStack(k.stack, repo);
    if (k.stack && k.stack.length > 30000) k.stack = `${k.stack.slice(0, 30000)}\n... (cut)`;
  }
  const compile = privacy.clean(cases.length ? [] : compileErrors(r.out, root), hide);
  for (const k of cases) if (k.status === 'failed' || k.status === 'error') k.parts = partsOf(root, g, k);
  const counts = { tests: cases.length, passed: cases.filter(k => k.status === 'passed').length, failed: cases.filter(k => k.status === 'failed').length, errors: cases.filter(k => k.status === 'error').length, skipped: cases.filter(k => k.status === 'skipped').length };
  const parts = [];
  for (const e of compile) parts.push({ file: e.file, line: e.line, why: `compile: ${e.message}`, snippet: snippet(root, e.file, e.line) });
  for (const k of cases) for (const pt of k.parts || []) if (!parts.some(x => x.file === pt.file && x.line === pt.line)) parts.push({ file: pt.file, line: pt.line, method: pt.method, test: pt.test, why: `${k.class.split('.').pop()}.${k.name}: ${((k.message || k.type || '').split('\n').find(l => l.trim()) || '').trim().slice(0, 200)}`, snippet: pt.snippet });
  const hints = [];
  if (requestedFast) hints.push('The PC used the project build. Fast JVM compilation is only available locally.');
  if (remote && coverage) hints.push('No change coverage was measured on the PC.');
  if (/Mockito cannot mock this class|Java \d+ \(\d+\) is not supported by the current version of Byte Buddy/.test(r.out + cases.map(k => k.message).join('\n'))) hints.push('Mockito/Byte Buddy of this project does not support the JDK the tests ran on: point tests.javaHome at the JDK the project builds with (17 or 21), or keep tests.javaToolOptions = "-Dnet.bytebuddy.experimental=true".');
  if (/registry\.bin|Timeout waiting to lock|Could not (write|read) cache value|could not acquire lock|Gradle could not start your build|Unable to lock|DaemonRegistry/i.test(r.out)) hints.push(`Gradle cannot lock its files in ${cfg.gradleHome || '~/.gradle'} or the workspace: that folder is on a mount without working file locks (a Windows drive, SMB, some Docker Desktop mounts). Keep the Gradle home and the workspaces on a local disk or a Docker volume (compose: DT_GRADLE_USER_HOME=/var/dt-build/gradle, DT_WORK_DIR=/var/dt-work); doctor shows which folders are on such mounts.`);
  if (/Could not get unknown property '(\w+)'|Could not resolve all (files|dependencies)|Received status code 401|status code 401|Unauthorized/.test(r.out)) hints.push(`The build needs settings of this machine (a private repository and its credentials): put them in gradle.properties in dt's config folder (or tests.gradleProperties; values may be \${VAR} from .env), or tests.env for environment variables${p.tool === 'maven' ? '; for Maven, maven-settings.xml in the config folder (or tests.mavenSettings)' : ''}.`);
  if (/Could not find a valid Docker environment|DockerClientProviderStrategy|Previous attempts to find a Docker environment failed/.test([r.out,...cases.map(k=>k.message+' '+k.stack)].join(' '))) hints.push(remote
    ? 'Testcontainers could not connect to private Docker. Probe the PC with test_targets and the Gradle or Maven profile. Check the rootless engine image, Linux user namespaces and worker capacity. For trusted projects you can also use executor.ps1 test -Project <path> in a terminal with Docker.'
    : getTests().runnerUrl ? 'Testcontainers found no Docker on the runner: doctor shows its Docker check (the socket mount, DT_DOCKER_GID).' : 'Testcontainers needs Docker: run builds on the runner (compose: the jdk profile starts it with the host\'s Docker socket), or give dt a DOCKER_HOST.');
  if (/Failed to determine a suitable driver class|Connection to .* refused|password authentication failed/.test(r.out)) hints.push(remote ? 'If the project accepts a Spring datasource, check test_targets for PostgreSQL and use postgres with mode=fresh.' : 'The tests wanted a database: run with db (env + db) so test_run loads the DDL snapshot into a throwaway database.');
  const effects=observation && require('./behavior-proof').finish(id,observation,cases);
  const ok = !cleanupErrors.length && r.code === 0 && counts.failed === 0 && counts.errors === 0 && !compile.length && counts.passed > 0;
  const outcome = effects && !effects.ok && r.code===0 ? 'failed' : ok ? 'passed' : cleanupErrors.length ? 'cleanup-failed' : r.killed ? 'timeout' : compile.length ? 'compile-error' : counts.tests === 0 ? 'no-tests-ran' : counts.passed === 0 && counts.skipped === counts.tests ? 'all-tests-skipped' : 'failed';
  record(id, root, cases, why ? 'build' : 'fast', idx.list);
  if(coverageSession){coverageSession.testOutcome=outcome;coverageSession.tests=tests;coverageSession.testCounts=counts;}
  const changeCoverage=remote && coverage
    ? {state:'unavailable',available:false,gaps:['PC tests do not collect JaCoCo change coverage. This run cannot verify changed lines or branches.']}
    : coverageSession?await require('./workspace-coverage').finish(coverageSession,p,cfg,env,executionTarget).catch(e=>({state:'unavailable',available:false,gaps:[hide(e.message)]})):null;
  // what the failures ask for, as ready edits (strict stubs, a missing property or bean)
  const suggestions = (() => { try { return require('./javacheck').runHints(id, root, cases); } catch { return []; } })();
  return {
    execution: { ...executionTarget.metadata, host: r.runner || executionTarget.metadata.host },
    workspace: id, selection, tool: p.tool, mode: why ? (p.tool === 'gradle' ? 'gradle' : 'build') : 'fast', ...(why && mode !== 'build' && p.tool !== 'gradle' ? { buildBecause: why } : {}), ...(fastInfo ? { fast: fastInfo } : {}),
    written: written.length ? written.map(w => w.path) : undefined, module: p.module,
    command: generatedOnly ? p.tool+' · generated HEAD and candidate builds' : hide(c ? `${path.basename(c.cmd)} ${c.args.filter(a => !/^-Dmaven\.repo\.local/.test(a)).join(' ')}` : `${fastInfo.compiler==='project-build'?'project annotation compiler':'javac'} (${fastInfo.compiled ?? 0} changed) + JUnit launcher${fastInfo.prepared ? ' (prepared with Maven first)' : ''}`),
    ...(B.sources.length ? { gradleProperties: B.sources.map(f => path.basename(path.dirname(f)) + '/' + path.basename(f)) } : {}),
    outcome, ...(effects?{behavior:effects}:{}), ...(changeCoverage?{coverage:changeCoverage}:{}), ...(cleanupErrors.length ? { cleanupErrors: privacy.clean(cleanupErrors, hide) } : {}), exit: r.code, ms: r.ms, counts, failureKinds, cases, compile, parts: privacy.clean(parts, hide), hints: privacy.clean(hints, hide), ...(check ? { check: privacy.clean(check, hide) } : {}), ...(suggestions.length ? { suggestions: privacy.clean(suggestions, hide) } : {}),
    database: database ? { name: database.database, failedStatements: database.errors } : null,
    ...(nativeFixture ? { fixture: { runtime: nativeFixture.metadata } } : {}),
    ...(fixture ? { fixture: { path: fixturePath, databases: Object.keys(fixture.databases), topics: fixture.topics, ...(fixture.lease ? { lease: fixture.lease, template: fixture.template, timings: fixture.timings } : {}) } } : {}),
    tail: hide(require('./testout').compactLog(r.out)),
    history: history(id, cases),
  };
}

function fixtureEnvironment(databases, bindings) {
  const names = Object.keys(databases);
  if (!bindings && names.length !== 1) throw new Error('multiple fixture databases need fixture_bindings: {db:"SPRING_DATASOURCE",other:"BILLING_DATASOURCE"}');
  bindings ||= { [names[0]]: 'SPRING_DATASOURCE' };
  if (names.some(name => !Object.hasOwn(bindings, name)) || Object.keys(bindings).some(name => !Object.hasOwn(databases, name))) throw new Error('fixture_bindings must name every captured database exactly once');
  if (new Set(Object.values(bindings)).size !== names.length) throw new Error('fixture datasource prefixes must be unique');
  const env = { SPRING_JPA_HIBERNATE_DDL_AUTO: 'none', SPRING_SQL_INIT_MODE: 'never', SPRING_FLYWAY_ENABLED: 'false', SPRING_LIQUIBASE_ENABLED: 'false' };
  for (const [name, prefix] of Object.entries(bindings)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(prefix)) throw new Error(`invalid fixture datasource prefix ${prefix}`);
    const db = databases[name];
    Object.assign(env, { [`${prefix}_URL`]: db.jdbcUrl, [`${prefix}_USERNAME`]: db.user, [`${prefix}_PASSWORD`]: db.password });
  }
  return env;
}

const testName = (n) => String(n || '').replace(/\s*\[(\d+)\].*$/, '[$1]').replace(/\([^)]*\)(?=\[|$)/, '');

// ── red first ────────────────────────────────────────────────────────────
// Every result of every test is kept with a fingerprint of the code under test (non-test sources), so a
// patch can say which tests were seen failing before the code changed and passing after: proof that
// they catch the bug.
const runsFile = (id) => { W.checkId(id); return path.join(require('./access').scopedDirectory(path.join(require('./util').CACHE, 'work')), `${id}.runs.json`); };
function fingerprint(root, { includeTests = false } = {}) {
  const parts = [];
  (function rec(d) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const f = path.join(d, e.name), rel = path.relative(root, f).split(path.sep).join('/');
      if (e.isDirectory()) { if (!/^(\.git|\.dt|target|build|node_modules|\.gradle)$/.test(e.name) && (includeTests || !/(^|\/)(?:src\/(?:test|it)|test|tests|__tests__)$/.test(rel))) rec(f); }
      else if (/\.(java|kt|kts|groovy|gradle|toml|lock|[cm]?jsx?|[cm]?tsx?|json|ya?ml|properties|xml|sql|xsd|wsdl|proto|config)$/.test(e.name) && (includeTests || !/\.(?:test|spec)\.[cm]?[jt]s$/.test(e.name))) { parts.push(`${rel}:${require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`); }
    }
  })(root);
  return require('crypto').createHash('sha1').update(parts.sort().join('\n')).digest('hex').slice(0, 12);
}

// Class-level test identity keeps an unrelated new test from erasing a
// valid red run. Never infer a unique test from duplicate module paths.
function testSources(root,files,classes) {
  const sources=new Map();
  for(const {path:file} of files){
    const m=file.match(/(?:^|\/)src\/test\/(?:java|kotlin)\/(.+)\.(?:java|kt)$/);
    if(!m)continue;
    const cls=m[1].replaceAll('/','.');
    if(!classes.has(cls))continue;
    if(sources.has(cls)){sources.set(cls,null);continue;}
    const full=path.join(root,file);
    if(!fs.lstatSync(full,{throwIfNoEntry:false})?.isFile())continue;
    sources.set(cls,require('crypto').createHash('sha256').update(file+'\0').update(fs.readFileSync(full)).digest('hex'));
  }
  return sources;
}
function record(id, root, cases, mode, files) {
  const { readJson, writeJson } = require('./util');
  const runs = readJson(runsFile(id), []);
  const fp = fingerprint(root), at = new Date().toISOString();
  const sources=testSources(root,files,new Set(cases.map(k=>k.class)));
  for (const k of cases) runs.push({ testFp:sources.get(k.class), test: `${k.class}#${k.name}`, status: k.status, fp, at, mode });
  writeJson(runsFile(id), runs.slice(-2000));
}

// the last results of each test of this run, oldest first: the view's row of dots
function history(id, cases) {
  const runs = require('./util').readJson(runsFile(id), []);
  const want = new Set(cases.map(k => `${k.class}#${k.name}`));
  const out = {};
  for (const r of runs) if (want.has(r.test)) (out[r.test] ||= []).push({ status: r.status, mode: r.mode, at: r.at });
  for (const k of Object.keys(out)) out[k] = out[k].slice(-12);
  return out;
}

// per test: red-green (failed, then passed after the code changed), green-only, still failing
function proof(id,{patchFiles}={}) {
  const runs = require('./util').readJson(runsFile(id), []);
  const by = new Map();
  for (const r of runs) (by.get(r.test) || by.set(r.test, []).get(r.test)).push(r);
  const out = [];
  const root=patchFiles&&W.checkId(id).path;
  const current=root&&by.size?fingerprint(root):null;
  const sources=root&&testSources(root,patchFiles,new Set([...by.keys()].map(t=>t.split('#')[0])));
  for (const [test, rs] of by) {
    const last = rs[rs.length - 1];
    const evidence = require('./state-machine').create(require('./lifecycles').testProof);
    const expected=sources?.get(test.split('#')[0]);
    if(root&&(!expected||expected!==last.testFp||last.fp!==current)){
      out.push({test,verdict:'stale',runs:rs.length,last:last.status,fullBuild:false});
      continue;
    }
    const red = rs.findLast(run => ['failed', 'error'].includes(run.status));
    if (red) evidence.to('red-seen');
    if(red&&last.status==='passed'&&last.at>red.at&&last.fp!==red.fp&&last.testFp===red.testFp)
      evidence.to('changed-green-seen');
    const greenAfter = evidence.is('changed-green-seen');
    const verdict = last.status !== 'passed' ? 'failing' : greenAfter ? 'red-green' : red ? 'green (failed only while the test itself changed)' : 'green-only';
    out.push({ test, verdict, runs: rs.length, last: last.status, fullBuild: rs.some(r => r.mode === 'build' && r.status === 'passed' && r.fp===last.fp && r.testFp===last.testFp && r.at >= (rs.filter(x => x.status !== 'passed').pop()?.at || '')) });
  }
  return out;
}

// a DDL file -> statements: split on ";" at line ends, outside dollar quotes and strings
function splitSql(text) {
  const out = [];
  const MODE = Object.freeze({ SQL: 0, STRING: 1, DOLLAR: 2 });
  let cur = '', dollar = null, mode = MODE.SQL;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (mode === MODE.SQL && ch === '-' && text[i + 1] === '-') { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; cur += '\n'; continue; }
    if (mode !== MODE.STRING && ch === '$') { const m = text.slice(i).match(/^\$[\w]*\$/); if (m) { if (mode === MODE.SQL) { dollar = m[0]; mode = MODE.DOLLAR; } else if (dollar === m[0]) { dollar = null; mode = MODE.SQL; } cur += m[0]; i += m[0].length - 1; continue; } }
    if (mode !== MODE.DOLLAR && ch === "'") mode = mode === MODE.STRING ? MODE.SQL : MODE.STRING;
    if (mode === MODE.SQL && ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const activeWorkspaces = new Set();
async function run(id, options) {
  const key = `${require('./access').current().scopeKey}:${id}`;
  if (activeWorkspaces.has(key)) throw new Error(`workspace ${id} already has a test execution; wait or use a separate workspace for conflicting targets/inputs`);
  let releaseWorkspace;
  const lifecycle = require('./state-machine').create(require('./lifecycles').testInvocation);
  activeWorkspaces.add(key);
  try { releaseWorkspace = W.hold(id); const result = await W.exclusive(id,()=>runUnlocked(id, options)); lifecycle.to('settled'); return result; }
  catch (error) { lifecycle.to('failed'); throw error; }
  finally { activeWorkspaces.delete(key); releaseWorkspace?.(); }
}

module.exports = { run, command, envFor, gradleCmd, mavenCmd, findTest, jdkMajor, cleanEnv, proof, testName, fingerprint, plan, parseReports, compileErrors, codeParts, splitSql, fixtureEnvironment, exec, execLocal };
