// One action inventory drives both VS Code contributions and command handlers.
const sources = {
  pg:'PostgreSQL', kafka:'Kafka', es:'Elasticsearch', consul:'Consul', api:'API Requests', svc:'Services'
}
const actions = {
  environment:['Select Environment…','server-environment'],
  search:['Search Cached Catalog…','search'],
  openResource:['Open Catalog Resource…','go-to-file'],
  dependencies:['Show Resource Dependencies…','references'],
  copyReference:['Copy Resource Reference…','copy'],
  attach:['Attach Resource to Task…','attach'],
  addStep:['Add Resource to Playbook…','add'],
  compare:['Compare Resource Across Environments…','diff'],
  status:['Show Index and Storage Status','database'],
  sync:['Refresh Index…','sync'],
  reload:['Reload Cached Panels','refresh'],
  openNote:['Open Context File…','file'],
  history:['Open Run Result…','history'],
  createScript:['New Playbook…','new-file']
}
// The third field is an editable argument template. Live tools require confirmation.
const tools = {
  pg_query:['pg','Run PostgreSQL Query…',{sql:'select 1'},true],
  kafka_last:['kafka','Read Kafka Messages…',{topic:'',n:10},true],
  kafka_lag:['kafka','Check Kafka Consumer Lag',null,true],
  es_search:['es','Search Elasticsearch…',{index:'',query:'',size:20},true],
  es_health:['es','Check Elasticsearch Health',null,true],
  health:['consul','Check Consul Health',null,true],
  consul_service:['consul','Inspect Live Consul Service…',{name:'',exact:true},true],
  api_request_replay:['api','Send API Request…',{request:{method:'GET',url:''}},true],
  passport:['svc','Open Service Passport…',{service:''},true],
  files_stores:['storage','List File Stores'],
  files_list:['storage','Browse File Store…',{store:'',dir:''},true],
  which_analyses_exist:['analysis','Joern · List Retained Analyses'],
  semantic_capabilities:['analysis','Joern · Check Engine Readiness',null,true],
  semantic_index:['analysis','Joern · Index Workspace…',{repo:'',waitMs:5000},true],
  joern_service:['analysis','Joern · Analyze Service…',{service:'',branch:'HEAD',waitMs:5000},true],
  joern_compare:['analysis','Joern · Compare Revisions…',{service:'',before:'',after:'',waitMs:5000},true],
  semantic_search:['analysis','Joern · Search Symbols…',{analysis:'',query:''}],
  semantic_query:['analysis','Joern · Flow Map or Query…',{analysis:'',operation:'flowmap',from:{name:''},waitMs:5000},true],
  semantic_trace:['analysis','Joern · Trace Path…',{analysis:'',from:{name:''},to:{name:''},waitMs:5000},true],
  entry_exits:['analysis','Joern · Entry and Exit Paths…',{analysis:'',entry:'',waitMs:5000},true],
  tla_path:['analysis','Draw TLA+ Path…',{steps:['service | receive','postgres: read orders','kafka: order.checked']},true]
}
const visualizations=['semantic-analysis','semantic-flow-map','semantic-path-trace','semantic-snapshot','entry-exits','tla-path','workspace-coverage']
const sections={...sources,analysis:'Joern & TLA+',storage:'Storage & Indexes'}
const focus=id=>'devTool.browse.'+id
const command=id=>'devTool.'+id
const toolCommand=id=>'devTool.tool.'+id
function contribute(manifest){
  const c=manifest.contributes,m=c.menus
  const add=(id,title,icon)=>c.commands.push({command:id,title,category:'Dev-tool',...(icon?{icon:'$('+icon+')'}:{})})
  for(const [id,[title,icon]] of Object.entries(actions))add(command(id),title,icon)
  for(const [id,[,title]] of Object.entries(tools))add(toolCommand(id),title)
  c.views.devTool.push({id:'devTool.playbooks',name:'Playbooks & Scripts'},{id:'devTool.runs',name:'Run Results'})
  m['view/item/context'][0].when='view == devTool.playbooks && viewItem == playbook'
  m['view/title'].push({command:command('environment'),when:'view == devTool.context',group:'navigation@1'},
    {command:command('createScript'),when:'view == devTool.playbooks',group:'navigation'},
    {command:command('sync'),when:'view == devTool.storage',group:'navigation'})
  for(const [id,title] of Object.entries(sections)){
    add(focus(id),'Browse '+title)
    c.views.devTool.push({id:command(id),name:title,visibility:'collapsed'})
    for(const action of ['environment','reload',...(sources[id]||id==='storage'?['search']:[])])
      m['view/title'].push({command:command(action),when:'view == '+command(id),group:'navigation'})
  }
  for(const id of ['openResource','dependencies','copyReference','compare','attach','addStep'])
    m['view/item/context'].push({command:command(id),when:'viewItem == dtResource',group:id==='addStep'?'inline':'resources'})
  for(const [id,[section]] of Object.entries(tools)){
    if(!sources[section]||['health','kafka_lag','es_health'].includes(id))continue
    m['view/item/context'].push({command:toolCommand(id),when:'view == '+command(section)+' && viewItem == dtResource',group:'tools'})
  }
}
module.exports={sources,sections,tools,visualizations,focus,command,toolCommand,contribute}
