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

function root(id) {
  const meta = W.checkId(id, {recordUse:false});
  const folder = fs.realpathSync(meta.path);
  if (meta.id !== id || path.dirname(folder) !== fs.realpathSync(W.WORK) ||
      path.basename(folder) !== id || !fs.statSync(folder).isDirectory())
    throw Error('Workspace directory does not match its saved identity');
  return folder;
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
  return rows.filter(w=>w.exists).map(w=>({
    id:w.id, repo:w.repo, ref:w.ref, folder:root(w.id), contexts:links.get(w.id)||[]
  }));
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

async function request(input,signal) {
  localOnly();
  const {action,workspace,context:id,file,revision,content} = input;
  if (action === 'workspaces') return workspaces(signal);
  const active = (await workspaces(signal)).find(w=>w.id===workspace);
  if (!active) throw Error('Workspace unavailable');
  if (action === 'createContext') {
    if (typeof input.title !== 'string' || !input.title.trim()) throw Error('A context title is required');
    const created = await tool('context_open',{title:input.title,workspaces:[workspace],repositories:[active.repo]},signal);
    return {id:created.id,title:created.title};
  }
  if (!active.contexts.some(c=>c.id===id)) throw Error('Select a context linked to this workspace');
  if (action === 'list') {
    const files = await inventory(id,signal);
    const {scripts} = await tool('script_list',{},signal);
    const related = new Set([id,workspace,W.checkId(workspace).service].filter(Boolean));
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
  if (file.startsWith('notes/') && !file.startsWith('notes/calls/')) {
    const args = {id,path:file.slice(6)};
    if (action==='read') {
      const r = await tool('context_read',{...args,encoding:'base64'},signal);
      const data = Buffer.from(r.content,'base64');
      if (data.includes(0) || !Buffer.from(data.toString()).equals(data)) throw Error('Only UTF-8 text files can be edited');
      return {content:data.toString(),revision:r.revision};
    }
    if (action==='save') return tool('context_write',{...args,content,expected_revision:revision},signal);
  }
  if (file.startsWith('playbooks/') && file.endsWith('.json')) {
    const key = file.slice(10,-5);
    const saved = await script(key,signal);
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
