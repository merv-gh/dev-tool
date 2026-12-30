// Disposable preview adapter. Use the real stores and script engine, with no live tool dispatch.
const fs = require('node:fs')
const {isDeepStrictEqual} = require('node:util')
const {randomUUID} = require('node:crypto')
const example = require('./refund-check.json')
const tasks = [
  {id:'pay-184',title:'Refund only the amount paid',folder:'payments',order:1042},
  {id:'pay-191',title:'Audit refund dispatch',folder:'payments-audit',order:1043}
]

function validate(definition) {
  const scripts = require('../../lib/scripts')
  scripts.validate(definition)
  // Whitelist the preview subset, including declarative checks only. No hooks,
  // nested scripts, browser actions or raw HTTP calls can bypass the fixtures.
  const only = (item, keys) => {
    if (!item || Object.keys(item).some(k => !keys.includes(k))) throw Error('Unsupported field in fixture playbook')
  }
  only(definition, ['description','params','steps'])
  if (definition.steps.length > 10) throw Error('Preview supports up to 10 steps')
  for (const step of definition.steps) {
    only(step,['tool','as','args','assertions','capture'])
    if (!example.steps.some(s=>s.tool===step.tool)) throw Error('Unknown fixture tool')
    for (const assertion of step.assertions || []) only(assertion,['path','name','op','value','hard'])
  }
}

// Match the request, bound SQL values and topic explicitly. An edited request
// outside the fixture must not silently return the original order's results.
function response(tool, args) {
  for (const order of [1042,1043]) {
    const expected = example.steps.find(s=>s.tool===tool)
    if (!expected || !isDeepStrictEqual(args,require('../../lib/scripts').fill(expected.args,{order}))) continue
    const paid = order===1042 ? 4200 : 3600
    if (tool==='api_request_replay') return {request:args.request,response:{status:200,body:{value:{order,paid}}}}
    if (tool==='pg_query') return {db:'payments',rows:[{order,cents:order===1042 ? 5000 : paid}]}
    // kafka_last has no order filter. The caller supplies the task-specific sample.
  }
  throw Error('No matching fixture for '+tool)
}

async function request({id,action,file,revision,content}) {
  const task = tasks.find(t=>t.id===id)
  if (!task) throw Error('Unknown preview task')
  const context = require('../../lib/context')
  const scripts = require('../../lib/scripts')
  const script = id+'/refund-check'
  const playbook = 'refund-check.json'
  const notes = () => context.list({id,recursive:true}).entries.filter(f=>!f.dir)
  if (action==='seed') {
    context.open({id,title:task.title,tasks:[id],workspaces:[task.folder],summary:'Compare the API, ledger and Kafka record for order '+task.order+'.'})
    context.write({id,path:'refund-contract.md',content:'# Refund contract\n\nRefund the amount paid after discounts. Compare the receipt, ledger and outgoing event in cents.\n',expected_revision:null})
    const baseline=require('../../lib/results').saveView('json',{
      run:'previous-'+id,order:task.order,cents:task.order===1042?4200:3600,source:'offline fixture'
    }).split('/').pop()
    context.write({id,path:'baseline.json',content:JSON.stringify({baseline},null,2),expected_revision:null})
    scripts.save(script,{...example,params:{order:{default:task.order},baseline:{default:baseline}}},{expected_revision:null})
    return
  }
  const {id:scriptId,savedAt,revision:current,...definition} = scripts.get(script)
  if (scriptId!==script) throw Error('Playbook unavailable')
  if (action==='list') return {
    notes:notes().filter(f=>!f.path.startsWith('runs/')).map(f=>f.path),
    playbooks:[playbook],
    runs:notes().filter(f=>f.path.startsWith('runs/')).reverse().map(f=>({file:f.path,label:f.summary}))
  }
  if (action==='read' || action==='save') {
    if (action==='save' && !revision) throw Error('Read the file before saving')
    if (file===playbook) {
      if (action==='read') return {revision:current,content:JSON.stringify(definition,null,2)+'\n'}
      const edited=JSON.parse(content)
      validate(edited)
      return scripts.save(script,edited,{expected_revision:revision})
    }
    if (!notes().some(f=>f.path===file && !f.path.startsWith('runs/'))) throw Error('Unknown context file')
    return action==='read' ? context.read({id,path:file}) : context.write({id,path:file,content,expected_revision:revision})
  }
  if (action==='run') {
    if (file!==playbook || revision!==current) throw Error('Playbook changed. Reload before running.')
    validate(definition)
    const baseline=JSON.parse(context.read({id,path:'baseline.json'}).content).baseline
    const result = await scripts.run({id:script,...definition},{},{
      collectionChains:{[script]:[]},
      call:async (tool,args) => {
        if (tool==='result_read' && isDeepStrictEqual(args,{id:baseline,all:true})) {
          const retained=require('../../lib/chat-context').read(args)
          if (retained.value?.run!=='previous-'+id) throw Error('Baseline belongs to a different task')
          return retained
        }
        if (tool==='kafka_last' && isDeepStrictEqual(args,example.steps.find(s=>s.tool===tool).args))
          return {rows:[{order:task.order,cents:task.order===1042 ? 4200 : 3600,partition:1,offset:8721}]}
        return response(tool,args)
      }
    })
    const run = Date.now()+'-'+randomUUID().slice(0,6)
    const path = 'runs/'+run+'.json'
    const label=(result.ok?'Passed':'Failed')+' · Refund check'
    context.write({id,path,content:JSON.stringify({run,revision,definition,result}),expected_revision:null,summary:label})
    return {file:path,label}
  }
  if (action==='result') {
    if (!file?.startsWith('runs/') || !notes().some(f=>f.path===file)) throw Error('Unknown run')
    const record = JSON.parse(context.read({id,path:file}).content)
    const {result,run}=record
    const stale=record.revision!==current
    const sources={api_request_replay:'API',pg_query:'PostgreSQL',kafka_last:'Kafka',result_read:'Prior run'}
    const source=s=>sources[record.definition.steps[s.step-1].tool]
    const observed=s=>s.result?.response?.body?.value?.paid ?? s.result?.rows?.[0]?.cents ?? s.result?.value?.cents
    const checks=result.steps.map(s=>{
      const tests=(result.tests?.list||[]).filter(t=>t.step===s.step)
      const failures=tests.filter(t=>!t.ok)
      return {source:source(s),cents:observed(s)??'—',status:!s.ok?'Error':failures.length?'Failed':tests.length?'Passed':'Unchecked',
        checks:(failures.length?failures:tests).map(t=>t.name).join(' · ')||s.error||''}
    })
    const data={
      id,run,revision:record.revision.slice(0,12),title:id.toUpperCase()+' · Refund check',
      execution:'Offline fixtures',verdict:(result.ok?'Passed':'Failed')+(stale?' · Previous playbook revision':''),
      definition:{report:record.definition.description},params:record.definition.params,
      checks,
      gaps:[...(result.error?[result.error]:[]),...(result.tests?.list||[]).filter(t=>!t.ok).map(t=>t.error),
        'Sample responses only. No live services queried.'],
      cells:result.steps.map(s=>{
        const tool=record.definition.steps[s.step-1].tool
        return {id:String(s.step),title:source(s),
          kind:tool,status:s.ok?'received':'error',error:s.error,data:tool==='result_read'?{state:s.result?.value}:s.result}
      })
    }
    return {html:require('../../lib/views').render('notebook',data,{}, {embed:false,metaCsp:true}),ok:result.ok,stale}
  }
  throw Error('Unknown action')
}

module.exports={request,tasks}
if (require.main===module) {
  if (!process.env.DT_HOME || process.env.DT_PREVIEW!=='1') throw Error('Use the isolated preview launcher')
  request(JSON.parse(fs.readFileSync(0,'utf8'))).then(value=>process.stdout.write(JSON.stringify({value})),
    error=>process.stdout.write(JSON.stringify({error:error.message})))
}
