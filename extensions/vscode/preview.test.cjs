const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-preview-test-'))
test.after(()=>fs.rmSync(home,{recursive:true,force:true}))
for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key]
process.env.DT_HOME=home
const {tasks,request}=require('./fixture-host.cjs')
const call=(id,action,options={})=>request({...options,id,action})
const first=tasks[0].id,second=tasks[1].id
test.before(async()=>{for(const t of tasks)await call(t.id,'seed')})

test('context edits check revisions and stay out of the other task',async()=>{
  const file='progress.md'
  const {revision}=await call(first,'read',{file})
  await call(first,'save',{file,revision,content:'reproduced'})
  await assert.rejects(call(first,'save',{file,revision,content:'old'}),/changed/)
  assert.equal((await call(first,'read',{file})).content,'reproduced')
  assert.match((await call(second,'read',{file})).content,/Audit refund/)
  await assert.rejects(call(first,'read',{file:'../progress.md'}))
})

test('script steps, saved inputs, outcomes, revisions and isolation',async()=>{
  const file='refund-check.json'
  const {revision,content}=await call(first,'read',{file})
  const run=await call(first,'run',{file,revision})
  const report=await call(first,'result',run)
  assert.equal(report.ok,false)
  assert.match(report.html,/actual 5000/)
  assert.match(report.html,/Event matches payment/)
  assert.match(report.html,/previous-pay-184/)
  assert.match(report.html,/"source":"Prior run","cents":4200,"status":"Passed"/)
  await assert.rejects(call(second,'result',run))
  assert.equal((await call(second,'list')).runs.length,0)
  const {revision:newRev}=await call(first,'save',{file,revision,content:content.replace('1042','1043')})
  await assert.rejects(call(first,'run',{file,revision}),/changed/)
  assert.ok((await call(first,'result',run)).stale)
  const newer=await call(first,'result',await call(first,'run',{file,revision:newRev}))
  assert.match(newer.html,/orders?|order/i)
  assert.match(newer.html,/expected rows.0.order equal 1043; actual 1042/)
  assert.equal(newer.ok,false)
  const pass=await call(second,'run',{file,revision:(await call(second,'read',{file})).revision})
  assert.ok((await call(second,'result',pass)).ok)
})

test('rejects live actions, hooks and unsupported tools in fixture mode',async()=>{
  const file='refund-check.json'
  const {revision,content}=await call(second,'read',{file})
  const definition=JSON.parse(content)
  for(const step of [{http:'GET https://shop.test'}, {tool:'pg_query',before:'return 1'}, {tool:'kafka_produce'}]){
    await assert.rejects(call(second,'save',{file,revision,content:JSON.stringify({...definition,steps:[step]})}))
  }
})
