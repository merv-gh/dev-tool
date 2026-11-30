// An authenticated execution host, separate from sandboxed, read-only result views.
const A=require('./access'),R=require('./results'),M=require('./ui-page-model');
function snapshot(id){const r=R.raw(id);if(!r||r.kind!=='view'||r.view!=='notebook')throw Object.assign(Error('Notebook snapshot not found'),{statusCode:404});return r;}
function data(id){const r=snapshot(id);return {...r.data,replayUrl:require('./config').getServer().publicUrl+'/play/'+id};}
async function replay(id,args,{restoreStory=false}={}){
 const r=snapshot(id),actor=A.current(),owner=r.owner||A.LEGACY;
 if(actor.principalId!==owner.principalId||(!restoreStory&&actor.scopeKey!==(owner.scopeKey||'legacy')))throw A.deny();
 return A.run({...actor,storyId:owner.storyId},async()=>{
  M.keys(args,['mode','cell','params','runtime','allow_actions','definition','request_id','job','cancel'],'notebook replay');
  const T=require('./tools'),d=r.data,pg=!!d.definition?.db,tool=pg?'pg_notebook':'reproduce_issue',scope=new URL(d.url).searchParams.get('scope')||'private';
  A.checkTool(tool);
  if(args.cancel){if(pg)throw M.invalid('Postgres cells finish under their query timeout');return T.call('job_cancel',{job:args.cancel},{source:'notebook-player'});}
  if(args.job){if(pg)throw M.invalid('Postgres notebooks do not use replay jobs');const result=await T.call(tool,{job:args.job,waitMs:1000,all:true},{source:'notebook-player'});return presented(result);}
  if(!['all','cell','from'].includes(args.mode||'all'))throw M.invalid('Choose all, cell or from');
  let definition=args.definition||d.definition,revision=d.revision,saved; if(!definition||!Array.isArray(definition.cells))throw M.invalid('Notebook definition needs cells');const ids=definition.cells.map(c=>c.id),start=ids.indexOf(args.cell);
  if(args.mode!=='all'&&args.mode!==undefined&&start<0)throw M.invalid('Choose a known cell');
  const edited=JSON.stringify(definition)!==JSON.stringify(d.definition);
  if(edited){saved=await T.call(pg?'pg_notebook':'save_investigation',{...(pg?{action:'save',scope}:{}),id:d.id,expected_revision:revision,definition},{source:'notebook-player'});if(saved.saved===false)throw M.invalid(saved.error);revision=saved.revision;}
  const cells=args.mode==='cell'?[args.cell]:args.mode==='from'?ids.slice(start):ids;
  const params=args.params||{},sameParams=require('node:util').isDeepStrictEqual(params,d.params||{});
  let result;try{result=await T.call(tool,{id:d.id,revision,params,all:true,...(pg?{action:'run',scope,cells}:{cells,runtime:args.runtime||{},allow_actions:args.allow_actions===true,request_id:args.request_id,...(!edited&&sameParams&&!d.runtimeSupplied&&!Object.keys(args.runtime||{}).length&&d.run?{base_run:d.run}:{})})},{source:'notebook-player'});
  }catch(e){if(!saved)throw e;return {...presented(saved),result:{error:e.message}};}
  if(result.error&&saved)return {...presented(saved),result};
  if(pg&&!edited&&sameParams&&args.mode!=='all'&&args.mode!==undefined){const first=ids.indexOf(cells[0]),reused=(d.cells||[]).filter(c=>ids.indexOf(c.id)<first&&!c.error).map(c=>({...c,reused:true,fromRun:d.run||d.replayUrl||id}));if(reused.length){const raw={...result,cells:[...reused,...result.cells],reusedCells:reused.map(c=>c.id),gaps:['Earlier cells reuse retained SQL observations; they were not freshly executed.']};delete raw.view;delete raw.sourceView;delete raw.read;raw.omittedCells=ids.filter(x=>!raw.cells.some(c=>c.id===x));const ref=require('./grafana').retain('pg_notebook_run',raw);result={...raw,...ref,view:require('./notebook-view').attach({...raw,...ref},{definition,url:d.url})};}}
  return {...presented(result),...(saved?{draftSnapshot:require('./notebook-view').fromView(saved.view)}:{})};
 });
}
function presented(result){return {result,...(result.view?{snapshot:require('./notebook-view').fromView(result.view)}:{})};}
module.exports={snapshot,data,replay};
