const placement = require('./placement');
const C = require('./config');
const schema = {
  name:'dt',
  description:'Call a dev-tool operation. Start with name="tool_search", arguments={query:"..."}, then tool_describe with {name}. Set runOn and networkVia on test_run to override the default.',
  inputSchema:{type:'object',additionalProperties:false,required:['name'],properties:{
    name:{type:'string'},arguments:{type:'object'},runOn:{type:'string'},networkVia:{type:'string'}
  }}
};
function settings() {
  const snapshot = C.load(), server = C.getServer();
  if (snapshot.format!=='config.json' || snapshot.linkedRoot || server.securityProfile!=='local' ||
      server.apiKey || server.accessTokens.length || snapshot.raw.server?.apiKey ||
      snapshot.raw.server?.securityProfile==='team' || C.generation().lastError)
    throw Error('Personal mode requires an unprotected local config.json. Use the existing launcher for protected profiles.');
  const tests=C.getTests();
  if (tests.runnerUrl || Object.keys(tests.targets).length)
    throw Error('Legacy test targets and runner URLs require the existing launcher');
  return placement.validate(snapshot.raw.execution);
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
    const plan=placement.build(settings(),input);
    if(plan.runOn!=='local') throw Error('Remote worker unavailable');
    args.target=plan.id;
  } else if(input.runOn!==undefined || input.networkVia!==undefined) {
    throw Error('Placement overrides require a new test_run');
  }
  return {name:input.name,arguments:args};
}
module.exports={settings,schema,operation};
