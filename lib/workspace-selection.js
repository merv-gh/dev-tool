// A reference in task memory never confers checkout access. Persist only the
// user's explicit choice in this story, never credentials or old grants.
const path = require('node:path');
const crypto = require('node:crypto');
const A = require('./access'), D = require('./durable-private-store');
const store = () => D.create(A.scopedDirectory(path.join(require('./config').HOME, 'workspace-selections')));
const conflict = message => D.invalid(message, 'DT_WORKSPACE_CONFLICT', 409);
const indexed = new Set(['code_search','code_read','code_symbols','impact']);
const supported = new Set([...indexed,'service_boundaries','change_investigate','workspace_editor','workspace_terminal','workspace_read','workspace_write','workspace_delete','workspace_patch',
  'workspace_coverage','workspace_coverage_plan','test_run','scenario_run','library_search','library_bind','test_suggest','test_context']);
const loads = () => store().read('current');
const call = (name,args) => require('./tools').call(name,args,{source:'workspace-selection'});
const inProject = (project,tool,args) => project
  ? call('global_context_call',{id:project,tool,arguments:args}) : call(tool,args);

// The destination is derived from server-owned metadata on every call. Do not
// enter another chat's selection, context, or credential.
async function checkout(project,name,args,workspace){
  if(project)return inProject(project,name,args);
  const scope=require('./workspace').chatOwner(workspace);
  if(!scope)return call(name,args);
  const actor=A.owner();
  return A.run(scope,async()=>{
    const result=await call(name,args);
    return require('./global-context').expose(result,actor);
  });
}

async function requireEnabled(name){
  A.checkTool(name);
  const tools=require('./tools'),config=require('./config');
  const tool=(await tools.ready()).byName[name];
  if(!tool||!config.live(()=>tools.enabled(config.getTools())(tool)))
    throw D.invalid('Workspace tool is disabled.','DT_ACCESS_DENIED',403);
}

// Never infer current changes from a chat's last receipt. Git also sees edits
// from other chats, deleted files and untracked files created outside dt.
async function changes(id){
  try{
    await requireEnabled('workspace_patch');
    const W=require('./workspace');
    const dir=A.run(W.chatOwner(id)||A.current(),()=>W.checkId(id,{recordUse:false}).path);
    const raw=await require('./git').git(['--no-optional-locks','status','--porcelain=v1','-z','--no-renames',
      '--untracked-files=all','--','.',':(exclude,glob)**/.dt/**'],dir,[],{timeoutMs:5000});
    const rows=raw.split('\0').filter(Boolean);
    return {total:rows.length,files:rows.slice(0,20).map(row=>({status:row.slice(0,2).trim(),path:row.slice(3)}))};
  }catch(e){
    require('./execution').check();
    if(e.code!=='DT_ACCESS_DENIED')return {unavailable:true};
  }
}

async function resume({workspace,project,clear,revision,local,offset=0}={}) {
  const s = store(), old = loads();
  if (clear && (workspace || project)) throw D.invalid('Choose a workspace or clear the selection');
  const current = clear ? null : old;
  const scope = project || (!workspace && !local && current?.project) || null;
  const list = (await inProject(scope,'workspace_list',{})).filter(w=>w.exists&&(!local||project||!w.otherChat));
  // A fresh chat can recover a sole checkout. Never override an explicit clear,
  // guess between branches, or reinterpret a locally scoped request.
  if(A.current().webui&&!old&&!clear&&!workspace&&!project&&!local&&list.length===1)workspace=list[0].id;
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
  const changed=match&&!scope&&A.current().webui?await changes(match.id):undefined;
  return {...(changed?{changes:changed}:{}),story:A.current().storyId,project:scope,revision:selected?.revision||null,
    state:match?'selected':selected?.workspace && selected.project===scope?'unavailable':'choose',
    selected:match||null,choices:list.slice(offset,offset+40),total:list.length,...(offset+40<list.length?{nextOffset:offset+40}:{}),linkedOnly:linked.slice(0,20),
    lastSave:receipt?.binding===selected?.revision?receipt:null,
    next:match?'Use workspace_patch for current changes. Set workspace to '+match.id+' on every read and write. Save with expected_revision from the read, or null to create.':
      'Choose workspace_resume(workspace) from choices, then workspace_patch. For a private project use global_context_find and pass project.'};
}

// Only route an exact selected id. The ordinary project bridge repeats grants,
// ownership and enabled-tool checks and exposes views in the requesting story.
async function route(name,args) {
  if (!args || typeof args!=='object' || Array.isArray(args))return;
  if (!supported.has(name) || ['library_search','change_investigate','service_boundaries'].includes(name) && !args?.workspace) return;
  if(indexed.has(name)){
    // Never redirect a wildcard, list of repositories, or a global search.
    if(!A.current().webui||!!args.repo===!!args.repos)return;
    const id=/^work\/([\w.-]+)$/.exec(args.repo||args.repos)?.[1];
    if(!id||!require('./workspace').chatOwner(id))return;
    await requireEnabled('workspace_resume');
    return checkout(null,name,args,id);
  }
  // A poll belongs to the job's original checkout. A later selection in
  // this story must not rebind the job. Keep cross-chat routing for jobs
  // that are only visible through the resumed checkout's owner.
  if (name==='test_run' && args.job && !args.workspace && require('./jobs').get(args.job)?.key.startsWith('tests:')) return;
  let selected = loads();
  if (A.current().webui && (!selected?.workspace || args.workspace && args.workspace!==selected.workspace)) {
    if(name==='workspace_patch' && !args.workspace){
      const available=(await call('workspace_list',{})).filter(w=>w.exists);
      if(available.length!==1)throw conflict('Choose a checkout with workspace_resume first, then pass its id as workspace to workspace_patch.');
      selected={workspace:available[0].id,project:null};
    }else if(args.workspace&&require('./workspace').chatOwner(args.workspace)){
      if(!['workspace_read','workspace_patch','workspace_coverage','workspace_coverage_plan','change_investigate','service_boundaries'].includes(name))
        throw conflict('Select this checkout with workspace_resume(workspace) before changing files or starting jobs.');
      selected={workspace:args.workspace,project:null};
    }
  }
  if (!selected?.workspace) {
    if(args?.request_id!==undefined && name==='workspace_write')throw conflict('Select a checkout with workspace_resume before using request_id.');
    if(args?.binding!==undefined)throw conflict('Selection cleared. Resume the checkout first.');
    return;
  }
  if (args.workspace && args.workspace!==selected.workspace) {
    if (['workspace_write','workspace_delete','test_run','scenario_run','workspace_editor','workspace_terminal'].includes(name)) throw conflict('Different workspace selected. Switch or clear with workspace_resume first.');
    return;
  }
  await requireEnabled('workspace_resume');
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
  if (name==='workspace_write' && args.files===undefined && args.expected_revision===undefined)
    throw conflict('Read the file and pass expected_revision, or null to create it.');
  if (name==='test_run' && args.files?.some(f=>f.expected_revision===undefined))
    throw conflict('Each test_run file needs expected_revision, or null for a new file.');
  if (name==='test_run' && !args.job && !require('./test-targets').isWorker(args.target)) input.coverage ??= true;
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
        const read = Array.isArray(input.files) ? {paths:input.files.map(f=>f.path)} : {path:input.path};
        const file=await checkout(selected.project,'workspace_read',{workspace:selected.workspace,...read,from:1,to:1},selected.workspace);
        if(!prior.receipt)throw conflict('Uncertain save. Read the current file and reconcile before a new request.');
        return {id:selected.workspace,...prior.receipt,receipt:prior.receipt,replayed:true,current:file.revision===prior.receipt.revision};
      }
      s.write(key,{digest});
    }
    // Only reuse a read from this story and selection. Never infer a version
    // from disk at save time or silently allow a whole-file overwrite.
    if (name==='workspace_write' && Array.isArray(input.files) && input.expected_revision===undefined) {
      const pin = s.read('batch-read');
      if (pin && pin.binding===target.binding && pin.workspace===target.workspace && pin.project===target.project &&
          input.files.length===pin.paths.length && input.files.every(f=>f && pin.paths.includes(f.path) &&
            f.expected_revision===undefined && (f.content===undefined || pin.missing.includes(f.path)))) {
        input.expected_revision = pin.revision;
      }
    }
    const result = await checkout(selected.project,name,input,selected.workspace);
    if (name==='workspace_read' && Array.isArray(input.paths) && target.binding) {
      s.write('batch-read',{...target,revision:result.revision,paths:result.files.map(f=>f.path),
        missing:result.files.filter(f=>f.missing).map(f=>f.path)});
      result.next='For these same paths use workspace_write with files [{path,find,replace}]. The read revision is checked automatically. Pass expected_revision explicitly to replace an entire existing file.';
    }
    if(name==='workspace_editor' && Array.isArray(result.workspaces))
      return {...result,workspaces:result.workspaces.filter(w=>w.id===selected.workspace),destination:target};
    if(name==='workspace_write' || (name==='workspace_editor' && args.action==='save')) {
      const saved = name==='workspace_write' && Array.isArray(input.files)
        ? {files:result.files.map(({path,revision,bytes,created})=>({path,revision,bytes,created}))}
        : {path:result.path,bytes:result.bytes};
      const receipt={...target,...saved,revision:result.revision,at:new Date().toISOString()};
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
