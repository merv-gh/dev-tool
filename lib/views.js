// Views: how a result is shown (in Open WebUI, embedded; or on its own). A view is an HTML fragment
// with a first-line comment <!-- { "description": "...", "sample": <data> } -->; its script reads DATA
// and META and uses the `dt` helpers (web/views/_helpers.js, plus dt.diffLists / dt.diffLines).
//   built-in: web/views/<name>.html     custom: views/<name>.html in the config folder (wins by name)
// Pages are served sandboxed (CSP sandbox, no same origin, no network: connect-src 'none'), with the
// data written into the page, so a custom view cannot call dt or send data anywhere.
const fs = require('fs');
const path = require('path');
const { PATHS, ROOT } = require('./config');

const BUILTIN = path.join(__dirname, path.basename(__dirname) === 'lib' ? '../web/views' : 'web/views');
const DIR = PATHS.views;
const scopeDirectory = () => require('./access').scopedDirectory(DIR);
const NAME = /^[a-z][a-z0-9-]{1,40}$/;

const CSP = [
  'sandbox allow-scripts allow-popups allow-downloads',
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com",
  "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com data:',
  'img-src data: blob:',
  "connect-src 'none'", "form-action 'none'", "base-uri 'none'", 'frame-ancestors *',
].join('; ');

// The fixed capability navigator opens explicit Workbench links in a normal
// new tab. Custom HTML/overrides retain the full sandbox; the snapshot itself
// still cannot fetch, submit forms or access its parent's origin.
function policy(view) { return ['notebook','code','data-lineage','mapping-debugger','service-environment','ui-page','ui-trace','capabilities','ci','workspace-coverage','workbench','feature-model','semantic-snapshot','semantic-analysis','semantic-flow-map','semantic-path-trace','entry-exits'].includes(view.name)&&view.builtin ? CSP.replace('allow-popups ', 'allow-popups allow-popups-to-escape-sandbox ') : CSP; }

function parse(text) {
  const m = text.match(/^\s*<!--\s*(\{[\s\S]*?\})\s*-->\s*/);
  let meta = {};
  if (m) { try { meta = JSON.parse(m[1]); } catch (e) { meta = { error: `first-line comment is not JSON: ${e.message}` }; } }
  return { meta, html: m ? text.slice(m[0].length) : text };
}

function files(dir) { try { return fs.readdirSync(dir).filter(f => f.endsWith('.html') && !f.startsWith('_')).map(f => f.slice(0, -5)); } catch { return []; } }

function get(name) {
  if (!NAME.test(name || '')) throw new Error(`bad view name "${name}": lowercase letters, digits and -`);
  const lifecycle = require('./state-machine').create(require('./lifecycles').definition);
  for (const [dir, builtin] of [[scopeDirectory(), false], [BUILTIN, true]]) {
    const f = path.join(dir, `${name}.html`);
    if (fs.existsSync(f)) {
      const text = fs.readFileSync(f, 'utf8');
      const { meta, html } = parse(text);
      lifecycle.to(builtin ? 'builtin' : 'custom');
      return { name, builtin, overrides: !builtin && fs.existsSync(path.join(BUILTIN, `${name}.html`)), description: meta.description || '', sample: meta.sample, error: meta.error, html, text };
    }
  }
  lifecycle.to('missing'); throw new Error(`no view "${name}"; views: ${list().map(v => v.name).join(', ')}`);
}

function list() {
  const names = [...new Set([...files(scopeDirectory()), ...files(BUILTIN)])].sort();
  return names.map(n => { const v = get(n); return { name: n, builtin: v.builtin, overrides: v.overrides, description: v.description, hasSample: v.sample !== undefined, ...(v.error ? { error: v.error } : {}) }; });
}

function save(name, { html, description = '', sample }) {
  if (!NAME.test(name || '')) throw new Error(`bad view name "${name}": lowercase letters, digits and -`);
  if (typeof html !== 'string' || !html.trim()) throw new Error('html required: the page body, with a <script> that reads DATA');
  const body = parse(html).html; // a pasted first-line comment is replaced by the given meta
  const meta = JSON.stringify({ description: String(description || '').trim(), ...(sample !== undefined ? { sample } : {}) });
  fs.mkdirSync(scopeDirectory(), { recursive: true });
  const f = path.join(scopeDirectory(), `${name}.html`);
  const existed = fs.existsSync(f);
  fs.writeFileSync(f, `<!-- ${meta} -->\n${body.replace(/^\s+/, '')}`);
  return { view: name, saved: true, replaced: existed, overridesBuiltin: fs.existsSync(path.join(BUILTIN, `${name}.html`)) };
}

function remove(name) {
  if (!NAME.test(name || '')) throw new Error('bad view name');
  const f = path.join(scopeDirectory(), `${name}.html`);
  if (!fs.existsSync(f)) throw new Error(`no custom view "${name}" (built-in views cannot be deleted)`);
  fs.unlinkSync(f);
  return { view: name, deleted: true };
}

// JSON inside <script>: no "</script>", no HTML comment openers, no line separators
const safeJson = (v) => JSON.stringify(v === undefined ? null : v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

let shared;
function assets() {
  if (!shared) {
    const web = path.join(BUILTIN, '..');
    const { diffLists, diffLines } = require('./diff');
    shared = {
      css: fs.readFileSync(path.join(web, 'ui.css'), 'utf8') + '\n' + fs.readFileSync(path.join(BUILTIN, '_views.css'), 'utf8') + '\n' + fs.readFileSync(path.join(web, 'inline.css'), 'utf8'),
      js: fs.readFileSync(path.join(web, 'state-machine.js'), 'utf8') + '\n' + fs.readFileSync(path.join(web, 'inline.js'), 'utf8') + '\n' + fs.readFileSync(path.join(BUILTIN, '_helpers.js'), 'utf8') + `\ndt.diffLists = ${diffLists.toString()};\ndt.diffLines = ${diffLines.toString()};\n`,
    };
  }
  return shared;
}

// Sandboxed views cannot import a module over the network. Wrap the vendored
// standalone ESM build locally, exposing only its read-only canvas factory.
function canvasAssets() {
  const dir = path.join(BUILTIN, '../vendor/ecs-canvas');
  const js = fs.readFileSync(path.join(dir, 'canvas.js'), 'utf8');
  const exports = /export \{([^}]+)\};?\s*$/.exec(js);
  const factory = exports && /\b(\w+) as createCanvas\b/.exec(exports[1]);
  if (!factory) throw Error('Missing ECS Canvas createCanvas export');
  // The SDK uses randomUUID only for its local canvas namespace. Opaque
  // preview frames can lack that method. Keep the fallback inside the wrapper.
  const namespace = 'const crypto = globalThis.crypto.randomUUID ? globalThis.crypto : {randomUUID: () => globalThis.crypto.getRandomValues(new Uint32Array(4)).join("-")};\n';
  return '<script>'+fs.readFileSync(path.join(BUILTIN,'../tla-flow.js'),'utf8')+'</script>'+
    '<style>'+fs.readFileSync(path.join(dir,'canvas.css'),'utf8')+'</style>'+
    '<script>dt.createCanvas = (() => { "use strict";\n'+namespace+js.slice(0,exports.index)+'\nreturn '+factory[1]+'; })();</script>';
}

// The full page for a view with this data. html: a view body to use instead of the saved one (admin preview).
// metaCsp: the policy as a <meta> too (for previews in an iframe srcdoc, where there is no header)
function render(name, data, meta = {}, { embed = false, html, metaCsp = false, definition } = {}) {
  const v = definition || (html !== undefined ? { name, html: parse(html).html } : get(name));
  const a = assets();
  const projectContext = name==='project-context' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../project-context.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../project-context-ui.js'),'utf8')+'</script>' : '';
  const diagnostics = ['test-coverage','observability'].includes(name) ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../diagnostics.css'),'utf8')+'\n'+fs.readFileSync(path.join(BUILTIN,'../request-events.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../trace-format.js'),'utf8')+'\n'+fs.readFileSync(path.join(BUILTIN,'../diagnostics.js'),'utf8')+'\n'+fs.readFileSync(path.join(BUILTIN,'../request-events.js'),'utf8')+'</script>' : '';
  const capabilities = name==='capabilities' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../capability-map.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../capability-layout.js'),'utf8')+'\n'+fs.readFileSync(path.join(BUILTIN,'../capability-map.js'),'utf8')+'</script>' : '';
  const uiTrace = name==='ui-trace' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../ui-trace-inline.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../ui-trace-layout.js'),'utf8')+'\n'+fs.readFileSync(path.join(BUILTIN,'../ui-trace-inline.js'),'utf8')+'</script>' : '';
  const uiPage = name==='ui-page' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../pages.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../page-primitives.js'),'utf8')+'</script>' : '';
  const notebook = ['notebook','code'].includes(name) ? '<script>'+fs.readFileSync(path.join(BUILTIN,'../notebook-snapshot.js'),'utf8')+'</script>' : '';
  const repoModel = name==='repo-model' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../repo-model.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../repo-model.js'),'utf8')+'</script>' : '';
  const semantic = ['semantic-snapshot','semantic-analysis','semantic-path-trace','semantic-flow-map','entry-exits'].includes(name) && v.builtin;
  const effects = name==='semantic-snapshot'&&v.builtin&&data?.snapshots?.length&&Array.isArray(data.rows)
    ? '<script>window.DTEffects='+safeJson(require('./semantic-effects').summarize(data))+';window.DTVersions='+safeJson(require('./semantic-effects').branches(data))+';</script><script>'+fs.readFileSync(path.join(BUILTIN,'../semantic-tree.js'),'utf8')+'</script><script>'+fs.readFileSync(path.join(BUILTIN,'../semantic-listing.js'),'utf8')+'</script>' : '';
  const entryPaths = name==='entry-exits'&&v.builtin ? '<script>'+fs.readFileSync(path.join(BUILTIN,'../entry-paths.js'),'utf8')+'</script>' : '';
  const sourceFlow = semantic ? '<style>'+fs.readFileSync(path.join(BUILTIN,'../source-flow.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'../source-flow.js'),'utf8')+'</script>' : '';
  let bitbucketUrl;
  if (semantic) {
    try {
      const u=new URL(require('./config').getPersonal().bitbucket.url);
      if (['https:','http:'].includes(u.protocol) && !u.username && !u.password) bitbucketUrl=u.origin+u.pathname;
    } catch { /* No configured web URL. Preserve local index links. */ }
  }
  const pathBrowser = name==='semantic-path-trace' ? '<style>'+fs.readFileSync(path.join(BUILTIN,'_path-browser.css'),'utf8')+'</style><script>'+fs.readFileSync(path.join(BUILTIN,'_path-browser.js'),'utf8')+'</script>' : '';
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(meta.title || name)}</title>${metaCsp ? `<meta http-equiv="Content-Security-Policy" content="${esc(CSP.split('; ').filter(d => !/^(sandbox|frame-ancestors)/.test(d)).join('; '))}">` : ''}
<style>${a.css}</style>
<script>window.DATA = ${safeJson(data)}; window.META = ${safeJson({ publicUrl: require('./config').getServer().publicUrl, view: name, ...meta, ...(bitbucketUrl?{bitbucketUrl}:{}) })};</script>
<script>${a.js}</script>${name==='tla-path' && v.builtin ? canvasAssets() : ''}${diagnostics}${projectContext}${capabilities}${uiTrace}${uiPage}${notebook}${repoModel}${pathBrowser}${sourceFlow}${entryPaths}${effects}</head>
<body class="${embed ? 'embed' : ''}"><div class="wrap">${v.html}</div><script>dtInline.mount(document.querySelector('.wrap'), dtInline.describe(META.view, DATA, META));</script></body></html>`;
}

module.exports = { list, get, save, remove, render, policy, CSP, BUILTIN, DIR };
