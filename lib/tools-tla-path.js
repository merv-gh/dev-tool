// One occurrence-ordered path. The diagram and the exported actions share the
// same segmentation. Never merge package runs across a call or another package.
const {direction,route}=require('../web/tla-flow');
const invalid = message => Object.assign(Error(message), {code:'DT_ARGUMENT_INVALID',statusCode:400});
const demo = [
  'orders.api | Accept POST /orders',
  'orders.domain | Validate cart',
  'orders.domain | Sum line items',
  'service: inventory.reserve',
  'orders.domain | Apply reservation',
  'orders.store | Map order row',
  'postgres: INSERT sales.orders',
  'orders.events | Build OrderPlaced',
  'kafka: Publish orders.placed',
  'orders.api | Return 201 Created'
];

// Explicitly annotated illustrative data. Free-form steps have no inferred
// dependencies. Retained analyses supply their own per-occurrence evidence.
const demoFlow={
  parameters:[{name:'cart',to:0}],
  writes:[{name:'total',at:2},{name:'reservation',at:3},{name:'order',at:5},{name:'event',at:7}],
  edges:[[0,1],[0,2],[0,3],[2,4],[3,4],[4,5],[5,6],[5,7],[7,8],[5,9]]
    .map(([from,to])=>({from,to,via:'example'}))
};

function declared(text, i) {
  text = text.trim();
  const match = /^(service|http|kafka|postgres|pg|kafka-consume|db-read|postgres-read)\s*:\s*([\s\S]*)$/i.exec(text);
  if (match) {
    const prefix=match[1].toLowerCase();
    let target=match[2],kind=({http:'service',pg:'postgres','postgres-read':'db-read'})[prefix]||prefix;
    if(kind==='postgres'&&/^(read|select)(?:\s|$)/i.test(target)){
      kind='db-read';
      target=target.replace(/^read(?:\s+|$)/i,'');
    }else if(kind==='kafka'&&/^consume(?:\s|$)/i.test(target)){
      kind='kafka-consume';
      target=target.replace(/^consume(?:\s+|$)/i,'');
    }
    if (!target) throw invalid('Missing effect target at step '+(i+1));
    return {kind:'call',code:text,effects:[{kind,target}]};
  }
  const split = /^([\w.$/-]+)\s*\|(?!\|)\s*([\s\S]*)$/.exec(text);
  if (!text || split && !split[2]) throw invalid('Missing code at step '+(i+1));
  return {kind:'code',package:split?.[1] || 'Code',code:split ? split[2] : text};
}

function packageName(step) {
  if (step.package) return step.package;
  const file = step.source?.file || '';
  const folder = file.replaceAll('\\','/').replace(/^.*?src\/(?:main|test)\/(?:java|kotlin)\//,'').split('/').slice(0,-1).join('.');
  return [step.source?.repo,folder || file || step.method].filter(Boolean).join(' · ') || 'Code';
}
function effectType(kind) {
  if (/^(db-|postgres)/.test(kind)) return 'Postgres';
  if (/^kafka/.test(kind)) return 'Kafka';
  return /^(http|service)/.test(kind) ? 'Service' : 'External';
}
const atSite = step => (step.effects || []).filter(e => e.scope !== 'method');

function segment(steps) {
  const groups = [];
  for (const [index,step] of steps.entries()) {
    const effects = atSite(step);
    if (effects.length) {
      // Multiple targets of one SQL expression have no independent ordering.
      const type = [...new Set(effects.map(e => effectType(e.kind)))].join(' / ');
      groups.push({type,label:effects.map(e => e.target).join(' · '),index,effects,direction:direction(effects)});
      continue;
    }
    let group = groups.at(-1);
    if (group?.type !== 'Code') {
      group = {type:'Code',runs:[],index};
      groups.push(group);
    }
    const name = packageName(step);
    let run = group.runs.at(-1);
    if (run?.name !== name) {
      run = {name,start:index,count:0};
      group.runs.push(run);
    }
    run.count++;
    group.count = index - group.index + 1;
    const first = group.runs[0].name;
    group.label = (first === 'Code' ? steps[group.index].code : first) + (group.runs.length > 1 ? ' +'+(group.runs.length-1) : '');
  }
  return groups;
}

function build(title,steps,context,groups=segment(steps)) {
  if (steps.length > 2048) throw invalid('Path exceeds 2048 steps. Start a new path.');
  const states = [{id:'Start'}], transitions = [];
  for (const [i,g] of groups.entries()) {
    const id = ('A'+(i+1)+'_'+g.type+'_'+g.label).replace(/[^a-zA-Z0-9]+/g,'_').slice(0,64);
    const terminal = i === groups.length-1;
    const to = terminal ? (context.outcome === 'incomplete' ? 'Unknown' : 'End') : 'S'+(i+1);
    transitions.push({id,from:states.at(-1).id,to,label:((g.effects?route(g):g.type)+' · '+g.label).slice(0,300),
      source:{firstStep:g.index+1,lastStep:g.index+(g.count||1)}});
    states.push({id:to,terminal});
  }
  const model = {version:1,title,initial:'Start',states,transitions};
  const exported = require('./logic-model').exportPath(model);
  return {protocol:'dt.tla-path/v1',...context,title,steps,groups,model,export:exported,behaviorVerified:false};
}

function select(report, path) {
  const {paths,sites} = report;
  if (!paths.length) return;
  if (path && path > paths.length) throw invalid('Choose path 1 through '+paths.length);
  // Prefer a complete path with the most effect sites. Preserve the original
  // one-based entry_exits numbering even when the first exit is a rejection.
  const scores = paths.map(p => (p.outcome === 'incomplete' ? -1000 : 0) +
    p.steps.filter(id => atSite(sites[id]).length).length);
  const number = path || scores.indexOf(Math.max(...scores))+1;
  const selected = paths[number-1];
  return {path:number,pathCount:paths.length,outcome:selected.outcome,steps:selected.steps.map(id => sites[id]),
    siteIds:selected.steps,flow:selected.flow};
}

// Inline views cannot fetch other branches. Keep their models and exports
// together, with one shared coverage check across the entire retained report.
function branches(data,report){
  let budget=Math.min(3*1024*1024,19000000-Buffer.byteLength(JSON.stringify(data)));
  data.alternatives=[];
  for(const [i,p] of report.paths.entries()){
    if(budget<=0)break;
    if(i+1===data.path)continue;
    const steps=p.steps.map(id=>report.sites[id]),groups=segment(steps);
    if(steps.length>2048)continue;
    let branch;
    try{branch=build(data.title,steps,{path:i+1,outcome:p.outcome,siteIds:p.steps,flow:p.flow},groups);}
    catch(e){
      // A very large alternative can exceed the model byte limit independently.
      if(e.code==='DT_ARGUMENT_INVALID'&&e.message==='Generated path model must fit 4 MiB')continue;
      throw e;
    }
    const size=Buffer.byteLength(JSON.stringify(branch));
    if(size>budget)break;
    budget-=size;
    data.alternatives.push(branch);
  }
  data.omittedPaths=report.paths.length-1-data.alternatives.length;
}

function previousPath(id) {
  const prior=require('./results').load(id);
  if (prior?.view!=='tla-path' || prior.data?.origin!=='Declared' ||
      (prior.owner?.webui?.user||null)!==(require('./access').current().webui?.user||null))
    throw invalid('Use the appendId from a retained steps diagram in this chat.');
  return prior.data;
}

async function run(a) {
  if (a.append_to && !a.steps) throw invalid('Pass the next list of steps with append_to.');
  const title = a.title?.trim();
  if ((a.report || a.base || a.tlc) && !a.workspace) throw invalid('Include workspace to check Git and test coverage.');
  if (a.workspace) {
    if (a.demo || a.steps) throw invalid('Coverage requires a retained Joern entry or job.');
    require('./feature-coverage').authorize(a.workspace);
  }
  let data;
  if (a.demo || a.steps) {
    if (a.demo && a.steps || a.entry || a.analysis || a.revisionSet || a.job || a.path || a.signature)
      throw invalid('Use only steps, demo:true, or a retained entry with optional path.');
    const prior=a.append_to?previousPath(a.append_to):null;
    const steps=[...(prior?.steps||[]), ...(a.demo ? demo : a.steps).map(declared)];
    if (Buffer.byteLength(JSON.stringify(steps))>5*1024*1024)
      throw invalid('Combined path exceeds 5 MiB of parsed steps. Start a new path.');
    data = build(title || prior?.title || (a.demo ? 'Place an order' : 'Feature path'),steps,
      {origin:a.demo ? 'Demo' : 'Declared',path:1,pathCount:1,...(a.demo?{flow:demoFlow}:{}),...(prior?.lens?{lens:prior.lens}:{})});
  } else {
    if (a.job ? a.entry || a.analysis || a.revisionSet || a.signature : !a.entry || !!a.analysis === !!a.revisionSet)
      throw invalid('Supply steps, demo:true, analysis + entry, revisionSet + entry, or job.');
    const value = await require('./entry-exits').queryEntry(a,{diagram:true});
    if (['running','queued'].includes(value.state))
      return {...value,next:{tool:'tla_path',arguments:{job:value.job,path:a.path,title,lens:a.lens,workspace:a.workspace,base:a.base,report:a.report,tlc:a.tlc}}};
    if (!value.report) return value;
    const {report,raw} = value, selected = select(report,a.path);
    if (!selected) return {ready:false,job:raw.job,gaps:report.gaps,truncated:report.truncated,
      guidance:'No retained path. Inspect the flow map or choose a narrower entry.'};
    const {steps,...path} = selected;
    const coverage=a.workspace ? await require('./feature-coverage').check(a,value) : undefined;
    data = build(title || report.entry?.name?.slice(0,160) || 'Entry path',steps,{...path,origin:'Static',job:raw.job,
      coverage,entry:report.entry,gaps:report.gaps,truncated:report.truncated,unplaced:report.unplaced,assumptions:report.assumptions});
    branches(data,report);
  }
  if(a.lens)data.lens=a.lens;
  const {origin,path,pathCount,outcome,job,truncated,gaps,groups} = data;
  const effects = groups.filter(g => g.effects);
  const guards = data.steps.filter(s => s.assume).map(s => s.assume+' · '+String(s.code).slice(0,100));
  const c=data.coverage;
  const view=require('./results').saveView('tla-path',data,{title:data.title});
  return {...(c?{coverage:{ok:c.ok,status:c.status,...c.summary,blockers:c.blockers,base:c.pin.base,report:c.pin.report,
    testOutcome:c.testOutcome,counts:c.counts,tlc:c.tlc?.status,limits:c.limits}}:{}),view,...(origin==='Declared'?{appendId:view.split('/').pop()}:{}),origin,path,pathCount,outcome,job,
    steps:data.steps.length,actions:groups.length,effectSites:effects.length,
    effects:effects.slice(0,12).map(g => (g.direction==='out'?g.type:route(g))+' · '+g.label.slice(0,100)),omittedEffectSites:Math.max(0,effects.length-12),
    ...(guards.length ? {when:guards.slice(0,5),omittedGuards:Math.max(0,guards.length-5)} : {}),
    truncated,gaps:gaps?.slice(0,10),behaviorVerified:false,
    hint:c ? 'Check coverage.ok across all retained paths. Keep workspace and report when switching path.' : pathCount>1 ? 'One static candidate. Use job and path (1 to '+pathCount+') to switch branches.' : 'Open view for code and TLA+. Execution is unverified.'};
}

const text = description => ({type:'string',minLength:1,description});
module.exports = {
  name:'tla_path',group:'semantic',origin:'built-in',strictInput:true,
  description:'Draw an inline TLA+ process diagram with collapsible code between service, Kafka and Postgres effects. Use {"steps":["shop.api | validate","service: stock","postgres: save","kafka: paid","reply"]} or {"demo":true}. For a static path use analysis and entry, or an entry_exits job. Switch control flow, data flow, side effects and branches in the view. Add workspace to check changed executable JVM lines against all retained paths and test_run coverage. Optional tlc:true checks the coverage invariant.',
  codeHint:'Return view unchanged. Switch control, data, effects and retained branches inline. Use job and path for another export.',
  input:{
    steps:{type:'array',minItems:1,maxItems:2048,items:{type:'string',minLength:1,maxLength:16384},description:'Ordered strings. Plain code or package | code. Inbound: kafka: consume orders.paid, postgres: read orders or postgres: SELECT ... . Outbound: service: stock, postgres: save orders, kafka: publish shipped.'},
    append_to:{type:'string',pattern:'^[a-z0-9]{16,96}$',description:'Previous appendId to add steps in batches. Creates a new diagram. Max 2048 steps total.'},
    lens:{type:'string',enum:['control','data','effects','map'],description:'Initial diagram. Defaults to control. Data links need Joern or demo:true.'},
    title:{...text('Optional heading'),maxLength:512},demo:{type:'boolean',description:'Use the order demo alone.'},
    analysis:text('ID from which_analyses_exist'),entry:text('Exact method name or ingress ID'),
    revisionSet:text('Instead of analysis'),signature:text('Disambiguate overloaded entry'),
    job:text('Poll or reuse a flowmap job'),path:{type:'integer',minimum:1,maximum:128,description:'One-based entry_exits path. Defaults to the complete path with most effects.'},
    workspace:text('Check a workspace diff using its Joern entry and test_run coverage.'),
    report:{...text('test_run coverage.id, default latest'),pattern:'^[a-f0-9]{24}$'},
    base:text('Git base used in test_run coverage_base. Defaults to workspace base.'),
    tlc:{type:'boolean',description:'Also run the configured pinned TLC checker on changed-line evidence.'},
    env:text('Environment'),waitMs:{type:'integer',minimum:0,maximum:30000}
  },run
};
