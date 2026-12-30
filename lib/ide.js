// The trusted single-user IDE sees the same default scope and tool registry as dt.
// Only a registered checkout can select a context. Never accept a filesystem root.
const fs = require('node:fs');
const path = require('node:path');
const W = require('./workspace');
const C = require('./context');
const tool = (name, args, signal) => require('./tools').call(name, args, { source:'ide', signal });

function localOnly() {
  const config = require('./config');
  const server = config.getServer();
  if (config.generation().lastError || server.apiKey || server.accessTokens.length ||
      server.securityProfile !== 'local' || require('./access').current().scopeKey !== 'legacy')
    throw Error('IDE requires the trusted local configuration');
}

function checkout(id) {
  const meta = W.checkId(id, {recordUse:false});
  // The Windows launcher supplies extended-length paths. Resolve them to
  // ordinary drive or UNC paths before VS Code builds file URIs.
  const folder = fs.realpathSync.native(meta.path);
  if (meta.id !== id || path.dirname(folder) !== fs.realpathSync.native(W.WORK) ||
      path.basename(folder) !== id || !fs.statSync(folder).isDirectory())
    throw Error('Workspace directory does not match its saved identity');
  return {folder, repo:meta.project+'/'+meta.repo, service:meta.service};
}

async function workspaces(signal) {
  const rows = await tool('workspace_list', {}, signal);
  const links = new Map();
  for (const {context} of C.indices()) {
    if (!context) continue;
    for (const id of context.workspaces) {
      if (!links.has(id)) links.set(id, []);
      links.get(id).push({id:context.id, title:context.title});
    }
  }
  const available = [];
  for (const w of rows) {
    if (!w.exists) continue;
    try {
      const {folder} = checkout(w.id);
      available.push({id:w.id, repo:w.repo, ref:w.ref, folder, contexts:links.get(w.id)||[]});
    } catch (error) {
      // A moved checkout must not prevent switching to the remaining ones.
      console.error('Skipping unavailable IDE workspace',w.id,error.message);
    }
  }
  return available;
}

async function inventory(id, signal) {
  const entries = [];
  let page;
  do {
    page = await tool('context_list', {id,recursive:true,offset:entries.length}, signal);
    entries.push(...page.entries);
  } while (page.truncated && page.entries.length);
  return entries.filter(e=>!e.dir);
}

async function script(id,signal) {
  const {id:actual, revision, savedAt, requiredParams, ...definition} = await tool('script_get',{id},signal);
  if (actual !== id) throw Error('Exact saved playbook required');
  return {definition,revision};
}

function render(view,data,title) {
  const views=require('./views');
  const definition=views.get(view);
  if (!definition.builtin) throw Error('Open custom views in Admin');
  return views.render(view,data,{title},{definition,metaCsp:true});
}

// Project the actual redacted context capture onto the existing notebook renderer.
// Preserve distinctions between a tool completing, failed assertions and missing data.
async function report(id,file,signal) {
  if (!/^calls\/[a-zA-Z0-9._-]+\.json$/.test(file)) throw Error('Unknown run');
  const capture=JSON.parse((await tool('context_read',{id,path:file},signal)).content);
  const {arguments:args={},result={},error}=capture;
  if (capture.tool!=='script_run') return {html:render('json',capture,capture.tool),title:capture.tool,ok:!!capture.ok};
  const revision=args.expected_revision;
  let stale=false;
  if (revision) {
    try { stale=(await script(args.id,signal)).revision!==revision; } catch { stale=true; }
  }
  const ok=!!capture.ok && result.ok===true;
  const title=args.id || 'Playbook';
  const steps=result.steps||[];
  const checks=steps.map(s=>{
    const tests=(result.tests?.list||[]).filter(t=>t.script===s.script && t.step===s.step);
    const failed=tests.filter(t=>!t.ok);
    return {step:s.step,source:s.do,name:s.name||'',status:!s.ok?'Error':failed.length?'Failed':tests.length?'Passed':'Completed',
      checks:tests.map(t=>t.error?t.name+' · '+t.error:t.name).join(' · ') || s.error || ''};
  });
  const cells=steps.map((s,i)=>{
    const value=s.result;
    let data;
    if (value?.response) data={request:value.request,response:value.response};
    else if (Array.isArray(value?.rows)) data={rows:value.rows};
    else data={state:value===undefined?null:value};
    return {id:String(i),title:s.name||s.do,kind:s.do,status:checks[i].status,data,
      error:s.error,step:s};
  });
  const data={id,title,run:capture.startedAt,revision,execution:ok?'Passed':'Failed',
    verdict:stale?'Previous playbook revision':'Recorded run',checks,cells,
    gaps:[error?.message,result.error,...(result.cleanupErrors||[]).map(e=>e.message||String(e))].filter(Boolean),
    params:args.params,definition:{report:'Captured step previews. Full source coverage depends on the underlying tool.'}};
  return {title,ok,stale,html:render('notebook',data,title)};
}

async function request(input,signal) {
  localOnly();
  const {action,workspace,context:id,file,revision,content} = input;
  if (action === 'configHome') return fs.realpathSync.native(require('./config').CONFIG_DIR);
  if (action === 'workspaces') return workspaces(signal);
  if (['environments','storage','catalog','inspect','compare','panelTool'].includes(action))
    return require('./ide-panels').request(input,tool,render,signal);
  if (action==='view') {
    const record = require('./results').load(input.result);
    if (!record || record.kind!=='view' || record.view!==input.view) throw Error('No matching retained view. Check its ID and type.');
    return {title:record.title||record.view,html:render(record.view,record.data,record.title)};
  }
  // A stat or save only needs this checkout and the current context index.
  const active = checkout(workspace);
  if (action === 'createContext') {
    if (typeof input.title !== 'string' || !input.title.trim()) throw Error('A context title is required');
    const created = await tool('context_open',{title:input.title,workspaces:[workspace],repositories:[active.repo]},signal);
    return {id:created.id,title:created.title};
  }
  if (!id || !C.linkedToWorkspace(id,workspace)) throw Error('Select a context linked to this workspace');
  if(action==='attach') {
    const filename='references/'+require('node:crypto').randomUUID()+'.json';
    return tool('context_write',{id,path:filename,content:JSON.stringify(input.reference,null,2)+'\n',
      summary:'Catalog reference',expected_revision:null},signal);
  }
  if(action==='newPlaybook'){
    if(!/^[a-zA-Z0-9_-]+$/.test(input.name||''))throw Error('Choose a simple playbook name');
    const key=id+'/'+input.name;
    await tool('script_save',{id:key,description:input.name,steps:[input.step],expected_revision:null},signal);
    return {file:'playbooks/'+key+'.json'};
  }
  if (action === 'list') {
    const files = await inventory(id,signal);
    const {scripts} = await tool('script_list',{},signal);
    const related = new Set([id,workspace,active.service].filter(Boolean));
    return {
      notes:files.filter(f=>!f.path.startsWith('calls/')).map(f=>'notes/'+f.path),
      playbooks:scripts.filter(s=>!s.error && (input.all || related.has(s.id.split('/')[0])))
        .map(s=>'playbooks/'+s.id+'.json'),
      runs:files.filter(f=>f.path.startsWith('calls/') && f.path.endsWith('.json')).reverse()
        .map(f=>({file:f.path,label:f.summary || f.path}))
    };
  }
  if (action === 'save' && !/^[0-9a-f]{64}$/.test(revision||'')) throw Error('Read before saving');
  if (action === 'save' && typeof content!=='string') throw Error('Expected text');
  if (typeof file !== 'string') throw Error('File required');
  if (action==='result') return report(id,file,signal);
  if (file.startsWith('notes/') && !file.startsWith('notes/calls/')) {
    const args = {id,path:file.slice(6)};
    if (action==='read') {
      const r = await tool('context_read',{...args,encoding:'base64'},signal);
      const data = Buffer.from(r.content,'base64');
      if (data.includes(0) || !Buffer.from(data.toString()).equals(data)) throw Error('Only UTF-8 text files can be edited');
      return {content:data.toString(),revision:r.revision};
    }
    if (action==='save') {
      const {revision:next}=await tool('context_write',{...args,content,expected_revision:revision},signal);
      return {revision:next};
    }
  }
  if (file.startsWith('playbooks/') && file.endsWith('.json')) {
    const key = file.slice(10,-5);
    const saved = await script(key,signal);
    if (action==='run') {
      if (revision!==saved.revision) throw Error('Playbook changed. Reload before running.');
      const args={id:key,expected_revision:revision,params:input.params||{}};
      const response=await tool('context_run',{id,tool:'script_run',arguments:args,summary:key},signal);
      if (!response.saved) throw Error('Execution attempted. Could not retain evidence. Check effects before retrying. '+(response.saveError||''));
      return {file:response.saved};
    }
    if (action==='read') return {content:JSON.stringify(saved.definition,null,2)+'\n',revision:saved.revision};
    if (action==='save') {
      const definition=JSON.parse(content);
      if (['id','revision','savedAt','requiredParams'].some(k=>Object.hasOwn(definition,k)))
        throw Error('Script identity and revision are managed by dev-tool');
      return tool('script_save',{id:key,expected_revision:revision,definition,
        description:definition.description,steps:definition.steps},signal);
    }
  }
  throw Error('Unsupported IDE operation');
}
module.exports = {request,localOnly};
