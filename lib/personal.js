const placement = require('./placement');
const C = require('./config');
let active;
function activate(){
  active=JSON.stringify(settings());
  require('node:worker_threads').setEnvironmentData('dt.personal',true);
}
async function ready() {
  if(!process.env.DT_NATIVE_URL)return;
  const r=await fetch(process.env.DT_NATIVE_URL+'/ready',{method:'POST',redirect:'error',
    headers:{authorization:'Bearer '+process.env.DT_NATIVE_TOKEN},signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error('Could not start worker connections');
}
function plans(){
  const cfg=settings();
  const ids=Object.keys(cfg.workers||{});
  return [placement.build(),...ids.flatMap(runOn=>['offline','local','direct',...ids.filter(id=>id!==runOn)]
    .map(networkVia=>placement.build(cfg,{runOn,networkVia})))];
}
function target(id,opts){
  const [runOn,networkVia]=String(id).split('--via--');
  const plan=id==='local'?placement.build():placement.build(settings(),{runOn,networkVia});
  if(plan.id!==id)throw Error('Unknown personal placement');
  const remote=plan.runOn!=='local';
  if(remote && (opts.fixturePath || opts.fixtureRuntime || opts.db || opts.postgres))
    throw Error('Personal workers do not mount laptop fixtures or database leases');
  if(opts.postgres)throw Error('Postgres leases require the legacy launcher');
  const metadata={...plan,sourceEnvironment:opts.env||null,kind:'local',network:plan.networkVia,
    manifestSha256:require('./test-targets').digest(plan),
    host:remote?{placement:'remote',worker:plan.runOn}:{placement:'local',hostname:require('node:os').hostname()}};
  return {metadata,...(remote?{worker:plan.runOn}:{}),env:{},forceLocal:!remote,requireRunner:remote,runnerUrl:null};
}
const schema = {
  name:'dt',
  description:'Call a dev-tool operation. Start with name="tool_search", arguments={query:"..."}, then tool_describe with {name}. Set runOn and networkVia for test_run. pg_query runs on the laptop and supports networkVia.',
  inputSchema:{type:'object',additionalProperties:false,required:['name'],properties:{
    name:{type:'string'},arguments:{type:'object'},runOn:{type:'string'},networkVia:{type:'string'}
  }}
};
function settings() {
  const snapshot = C.load(), server = C.getServer();
  // The shipped template explicitly sets DT_API_KEY= in .env.example.
  // Keep failing closed for missing credentials and other unresolved references.
  const key=snapshot.raw.server?.apiKey;
  const blankTemplate=key==='${DT_API_KEY}' && snapshot.lookup()('DT_API_KEY')==='';
  const reason=snapshot.format!=='config.json' || C.generation().lastError ? 'invalid config.json'
    : snapshot.linkedRoot ? 'linked config'
    : server.securityProfile!=='local' || snapshot.raw.server?.securityProfile==='team' ? 'team security profile'
    : server.accessTokens.length ? 'server.accessTokens'
    : server.apiKey || (key && !blankTemplate) ? 'server.apiKey or DT_API_KEY'
    : null;
  if (reason) throw Error('Personal mode requires an unprotected local config.json ('+reason+'). Use the existing launcher for protected profiles.');
  const tests=C.getTests();
  if (tests.runnerUrl || Object.keys(tests.targets).length)
    throw Error('Legacy test targets and runner URLs require the existing launcher');
  const settings=placement.validate(snapshot.raw.execution);
  if (active && JSON.stringify(settings)!==active) throw Error('Execution settings changed. Restart dt.');
  return settings;
}
function operation(params) {
  const input=params?.arguments;
  if (params?.name!=='dt' || !input || typeof input.name!=='string' ||
      Object.keys(input).some(k=>!Object.hasOwn(schema.inputSchema.properties,k)) ||
      (input.arguments!==undefined && (!input.arguments || typeof input.arguments!=='object' || Array.isArray(input.arguments))))
    throw Error('Use dt with name and an arguments object');
  const args={...input.arguments};
  if(input.name==='test_run' && !args.job && !args.remote_history && !args.remote_run) {
    if(args.target!==undefined) throw Error('Choose runOn and networkVia instead of target');
    args.target=placement.build(settings(),input).id;
  } else if(input.name==='pg_query') {
    const plan=placement.resolve(settings(),{...input,runOn:input.runOn===undefined?'local':input.runOn});
    if(plan.runOn!=='local' || plan.networkVia==='offline')throw Error('pg_query runs on the laptop and requires a network');
    return {name:input.name,arguments:args,networkVia:plan.networkVia};
  } else if(input.runOn!==undefined || input.networkVia!==undefined) {
    throw Error('Placement overrides require a new test_run');
  }
  return {name:input.name,arguments:args};
}
module.exports={settings,schema,operation,plans,target,activate,ready};
