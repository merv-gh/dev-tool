// A reference in task memory never confers checkout access. Persist only the
// user's explicit choice in this story, never credentials or old grants.
const path = require('node:path');
const crypto = require('node:crypto');
const A = require('./access'), D = require('./durable-private-store');
const store = () => D.create(A.scopedDirectory(path.join(require('./config').HOME, 'workspace-selections')));
const conflict = message => D.invalid(message, 'DT_WORKSPACE_CONFLICT', 409);
const supported = new Set(['change_investigate','workspace_editor','workspace_terminal','workspace_read','workspace_write','workspace_delete','workspace_patch',
  'workspace_coverage','workspace_coverage_plan','test_run','scenario_run','test_context']);
const loads = () => store().read('current');
const call = (name,args) => require('./tools').call(name,args,{source:'workspace-selection'});
const inProject = (project,tool,args) => project
  ? call('global_context_call',{id:project,tool,arguments:args}) : call(tool,args);

async function resume({workspace,project,clear,revision,local}={}) {
  const s = store(), old = loads();
  if (clear && (workspace || project)) throw D.invalid('Choose a workspace or clear the selection');
  const current = clear ? null : old;
  const scope = project || (!workspace && !local && current?.project) || null;
  const list = (await inProject(scope,'workspace_list',{})).filter(w=>w.exists);
  let selected = current;
  if (workspace || clear) {
    if (workspace && !list.some(w=>w.id===workspace)) throw D.invalid('Checkout unavailable here. Choose an accessible project or reopen its original chat.','DT_NOT_FOUND',404);
    selected = s.update('current', previous=>{
      if ((previous?.revision || null) !== (revision===undefined ? old?.revision ?? null : revision)) throw conflict('Selection changed. Refresh workspace_resume.');
      return s.write('current',{project:scope,workspace:workspace||null,revision:crypto.randomUUID()});
    });
  }
  const match = list.find(w=>w.id===selected?.workspace && selected.project===scope);
  let task;
  try { task = await call('continuation_get',{}); } catch (e) {
    if (!['DT_TOOL_UNKNOWN','DT_ACCESS_DENIED','DT_NOT_FOUND'].includes(e.code)) throw e;
  }
  const linked = task?.attached ? (task.workspaces||[]).filter(id=>!list.some(w=>w.id===id)) : [];
  const receipt = match ? s.read('last') : null;
  return {story:A.current().storyId,project:scope,revision:selected?.revision||null,
    state:match?'selected':selected?.workspace && selected.project===scope?'unavailable':'choose',
    selected:match||null,choices:list.slice(0,40),total:list.length,linkedOnly:linked.slice(0,20),
    lastSave:receipt?.binding===selected?.revision?receipt:null,
    next:match?'Set workspace to '+match.id+' on every read and write. Save with expected_revision from the read, or null to create.':
      'Choose workspace_resume(workspace, project if private). A task link alone cannot open a checkout. Return to its original chat or use global_context_find.'};
}

// Only route an exact selected id. The ordinary project bridge repeats grants,
// ownership and enabled-tool checks and exposes views in the requesting story.
async function route(name,args) {
  if (!supported.has(name) || name==='change_investigate' && !args?.workspace) return;
  const selected = loads();
  if (!selected?.workspace) {
    if(args?.request_id!==undefined && name==='workspace_write')throw conflict('Select a checkout with workspace_resume before using request_id.');
    if(args?.binding!==undefined)throw conflict('Selection cleared. Resume the checkout first.');
    return;
  }
  if (args.workspace && args.workspace!==selected.workspace) {
    if (['workspace_write','workspace_delete','test_run','scenario_run','workspace_editor','workspace_terminal'].includes(name)) throw conflict('Different workspace selected. Switch or clear with workspace_resume first.');
    return;
  }
  A.checkTool('workspace_resume');
  const tools=require('./tools'), config=require('./config');
  const resumeTool=(await tools.ready()).byName.workspace_resume;
  if (!resumeTool || !config.live(()=>tools.enabled(config.getTools())(resumeTool)))
    throw D.invalid('Workspace selection is disabled.','DT_ACCESS_DENIED',403);
  const input = {...args,workspace:selected.workspace};
  const important = name==='workspace_write' || name==='workspace_delete' ||
    name==='workspace_editor' && args.action==='save' || name==='test_run' && args.files?.length;
  if (important && args.workspace!==selected.workspace)
    throw conflict('Retry with workspace set to '+selected.workspace+' and expected_revision from workspace_read (null for a new file).');
  if(input.binding!==undefined) {
    if(input.binding!==selected.revision)throw conflict('Selection changed. Read the selected checkout again.');
    delete input.binding;
  }
  if(name==='workspace_editor' && (!args.action || args.action==='list'))delete input.workspace;
  if (name==='workspace_write' && args.expected_revision===undefined)
    throw conflict('Read the file and pass expected_revision, or null to create it.');
  if (name==='test_run' && args.files?.some(f=>f.expected_revision===undefined))
    throw conflict('Each test_run file needs expected_revision, or null for a new file.');
  if (name==='test_run' && !args.job) input.coverage ??= true;
  const s=store();
  const release = important ? s.lock('current') : null;
  const target = {workspace:selected.workspace,project:selected.project,binding:selected.revision};
  try {
    if (important && s.read('current')?.revision!==selected.revision)throw conflict('Selection changed. Read the checkout again.');
    const key = name==='workspace_write' && input.request_id!==undefined
      ? 'save-'+D.hash(D.key(input.request_id)) : null;
    const digest = key && D.hash(JSON.stringify([target,input]));
    if (key) {
      const prior=s.read(key);
      if (prior) {
        if(prior.digest!==digest)throw conflict('Request id already used for a different save.');
        // Verify current grants and distinguish the original receipt from
        // the present file. A retry must never overwrite subsequent edits.
        const file=await inProject(selected.project,'workspace_read',{workspace:selected.workspace,path:input.path,from:1,to:1});
        if(!prior.receipt)throw conflict('Uncertain save. Read the current file and reconcile before a new request.');
        return {id:selected.workspace,...prior.receipt,receipt:prior.receipt,replayed:true,current:file.revision===prior.receipt.revision};
      }
      s.write(key,{digest});
    }
    const result = await inProject(selected.project,name,input);
    if(name==='workspace_editor' && Array.isArray(result.workspaces))
      return {...result,workspaces:result.workspaces.filter(w=>w.id===selected.workspace),destination:target};
    if(name==='workspace_write' || (name==='workspace_editor' && args.action==='save')) {
      const receipt={...target,path:result.path,revision:result.revision,bytes:result.bytes,at:new Date().toISOString()};
      try {
        if(key)s.write(key,{digest,receipt});
        s.write('last',receipt);
      } catch { receipt.warning='Saved, but receipt storage failed. Read back before retrying.'; }
      return {...result,receipt};
    }
    return {...result,destination:target};
  } finally {release?.();}
}
module.exports={resume,route,supported};
