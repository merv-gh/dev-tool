// Model-facing wording only. Keep validation, defaults, required fields and
// permissions identical to the full contracts returned by tool_describe.
const descriptions={
  service_boundaries:'List service boundaries. Choose exactly ONE scope. For a checkout supply only workspace. Never invent repo. Diff example {\"workspace\":\"w1\",\"compare\":\"prior snapshot\"}. Poll with same arguments and job.',
  scenario_run:'For automatic JVM checks pass workspace alone. Compare generated positive and negative cases against HEAD. Supply package only for an existing packaged scenario. Poll with job.',
  workspace_open:'Open a writable checkout by service or project and repo. Reuse preserves local edits. Check id and revision.',
  test_run:'Run all tests or scope=diff. files writes first. For JVM edits use behavior=true and coverage=true. Poll with job only.',
  workspace_read:'For multiple files make ONE call {"workspace":"ID","paths":["A","B"]}. Use path only for a single file.',
  workspace_write:'After a selected batch read, save the same files in ONE call {"workspace":"ID","files":[{"path":"A","find":"old","replace":"new"},{"path":"B","find":"old","replace":"new"}]}. Whole files: content with expected_revision (null to create). Single file: path and edits.',
  workspace_resume:'Resume across chats. Inspect choices, select workspace by id, then use workspace_patch for live changes.',
  change_investigate:'Trace callers and effects before edits. Use repos=PROJECT/repo or workspace=ID with target=path and joern=true. For Joern flows use target=entry method and sink=call. Poll with same arguments plus job.',
  code:'Execute JavaScript with await tools.NAME(args). Use tools.tool_describe({name}) for contracts. Return only needed facts and evidence links. Never expose secrets.',
  result_read:'Page or aggregate a retained result by id. Check retainedComplete and sourceComplete separately.',
  code_search:'Search indexed source. Scope repos to PROJECT/repo or work/checkout. Prefer change_investigate for callers and effects.',
  workspace_coverage:'Inspect measured changed lines, missed branches and staleness for the checkout.',
  context_find:'Find retained task context by issue, repository or text. Reuse an existing context when available.',
};
const hints={
  'test_run.postgres':'lab-pg: persistent saves name, template clones it. seed_path is .sql or .dump.',
  'test_run.behavior':'Compare Kafka records, row changes and REST requests, including negative cases.',
  'test_run.tests':'Class, Class#method or Node path, individually or as a list.',
  'test_run.target':'Reviewed execution target. env only selects the source catalog.',
  'test_run.files':'Write before testing. Read existing file revisions first.',
  'test_run.fixture_runtime':'Owned local lease. Mutually exclusive with db, ddl_path and fixture_path.',
  'test_run.coverage':'Measure changed JVM lines and branches.',
  'workspace_write.expected_revision':'File or batch revision, null to create.',
  'change_investigate.sink':'For paths either endpoint can be kafka:topic or METHOD /path. Example target="POST /orders", sink="kafka:orders".',
  'change_investigate.joern':'Require exact Java analysis.',
  'code.code':'JavaScript with explicit return.',
};
function compact(tool){
  if(!Object.hasOwn(descriptions,tool.name))return tool;
  const properties=Object.fromEntries(Object.entries(tool.inputSchema.properties||{}).map(([key,value])=>{
    const {description,...schema}=value;
    if(tool.name==='test_run' && key==='postgres')
      schema.properties=Object.fromEntries(Object.entries(schema.properties).map(([field,{description,...rule}])=>[field,rule]));
    const hint=key==='all'?'Full output within limits.':hints[tool.name+'.'+key]||(description?.length<=78?description:null);
    return [key,hint?{...schema,description:hint}:schema];
  }));
  return {...tool,description:tool.name==='test_run' && !properties.behavior ? tool.description : descriptions[tool.name],inputSchema:{...tool.inputSchema,properties}};
}
function wire(tools){
  return tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
}
function pressure(tools,window){
  const bytes=Buffer.byteLength(JSON.stringify(wire(tools)));
  const estimatedTokens=Math.ceil(bytes/3);
  return {count:tools.length,bytes,estimatedTokens,windowPercent:Math.round(10000*estimatedTokens/window)/100};
}
const everyday='workspace_resume,workspace_read,workspace_write,change_investigate,find,result_read,tool_search,tool_describe,tool_execute,pg_query,es_search,kafka_last,logs_search,code_search,test_run'.split(',');
const production=['service_boundaries',...everyday,'workspace_open','scenario_run'];
const qwen=['service_boundaries','change_investigate','scenario_run','workspace_resume','tool_search','tool_describe','tool_execute'];
module.exports={compact,wire,pressure,everyday,production,qwen};
