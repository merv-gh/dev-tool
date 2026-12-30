// Run only against the throwaway test-stack.yml project. Creates two real workspaces.
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const api='http://127.0.0.1:24400', ide='http://127.0.0.1:24808'
const state=process.argv[2]
if(!state || !process.argv[3])throw Error('Pass an empty test directory and code-server password file')
const password=fs.readFileSync(process.argv[3],'utf8').trim()
async function tool(name,args){
  const res=await fetch(api+'/api/tool/'+name,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args)})
  const body=await res.json()
  if(!res.ok)throw Error(name+' '+JSON.stringify(body))
  return body.result
}
async function seed(order){
  const id='refund-'+order+'-'+require('node:crypto').randomBytes(3).toString('hex')
  const path=state+'/'+id+'.json'
  const workspace=(await tool('workspace_create',{name:'payments'})).id
  await tool('workspace_write',{workspace,path:'receipt.md',expected_revision:null,content:'Order '+order})
  await tool('context_open',{id,title:'Refund '+order,workspaces:[workspace]})
  await tool('context_write',{id,path:'notes/contract.md',content:'Compare refunds in cents.',expected_revision:null})
  const {view}=await tool('show',{view:'json',data:{order,cents:order===1042?4200:3600},title:'Baseline '+order})
  const definition=structuredClone(require('./refund-check.json'))
  definition.params={order:{default:order},baseline:{default:view.split('/').pop()}}
  const [http,pg,kafka]=definition.steps
  http.args.request.url='http://refund-api:8080/refunds/{{order}}'
  pg.args.env=kafka.args.env='lab'
  kafka.args.topic='refunds-{{order}}'
  for(const a of kafka.assertions)a.path=a.path.replace('rows.0.','rows.0.value.')
  const script=id+'/refund-check'
  await tool('script_save',{id:script,definition,description:definition.description,steps:definition.steps,expected_revision:null})
  const task={id,workspace,script,view,order}
  fs.writeFileSync(path,JSON.stringify(task))
  return task
}
async function indexFixture(){
  const {id:workspace}=await tool('workspace_create',{name:'paymentanalysis'})
  for(const name of ['Ledger.java','PaymentService.java']){
    const content=fs.readFileSync(__dirname+'/fixture/'+name,'utf8')
    await tool('workspace_write',{workspace,path:'src/main/java/shop/payments/'+name,content,expected_revision:null,check:false})
  }
  let graph=await tool('semantic_index',{env:'lab',repo:'work/'+workspace,language:'java',waitMs:30000})
  for(let i=0;i<5 && graph.state==='running';i++)
    graph=await tool('semantic_index',{job:graph.job,waitMs:30000})
  assert.ok(graph.analyses?.[0]?.id,graph.error||'Expected a retained Java analysis from the semantic worker')
  console.log('Indexed payment fixture with Joern')
  return graph.analyses[0].id
}
async function main(){
  if(process.env.DT_PANEL_JOERN==='1')process.env.DT_PANEL_ANALYSIS=await indexFixture()
  for(const what of ['pg','kafka','consul','es']){
    let sync=await tool('catalog_sync',{env:'lab',what})
    while(sync.state==='running')sync=await tool('catalog_sync',{env:'lab',job:sync.job})
    assert.equal(sync.state,'done')
  }
  const first=await seed(1042),second=await seed(1043)
  console.log('Created checkout, linked context, baseline and script for each case')
  await verify(first,second)
}
main().catch(e=>{console.error(e);process.exitCode=1})
async function verify(first,second){
  const browser=await chromium.launch()
  const page=await browser.newPage({colorScheme:'dark',viewport:{width:1700,height:970}})
  page.setDefaultTimeout(16000)
  const picker=page.locator('.quick-input-widget')
  const prompt=picker.locator('input:visible').first()
  const sidebar=page.locator('.sidebar .monaco-list-row')
  const row=label=>sidebar.filter({hasText:label}).first()
  const command=async (title,category='Dev-tool')=>{
    await picker.waitFor({state:'hidden'})
    await page.keyboard.press('F1')
    await prompt.waitFor()
    await picker.locator('input:visible').first().fill('>'+category+' '+title)
    await picker.locator('.monaco-list-row').filter({hasText:category+': '+title}).first().click()
  }
  const openSidebar=async()=>{
    if(!await page.locator('.sidebar .title-label').filter({hasText:/dev-tool/i}).first().isVisible())
      await page.locator('.activitybar [aria-label*="Dev-tool"]').first().click()
    await row('progress.md').waitFor()
  }
  const line=text=>page.locator('.view-line').filter({hasText:text}).first()
  async function saved(check){
    for(let i=0;i<40;i++){
      if(await check())return
      await new Promise(resolve=>setTimeout(resolve,150))
    }
    assert.fail('Save not visible through dev-tool')
  }
  async function edit(text){
    await page.keyboard.insertText(text)
    await command('Save','File')
    await page.locator('.tab.dirty').first().waitFor({state:'hidden'})
    await page.keyboard.press('Escape')
  }
  const frame=page.frameLocator('iframe.webview:visible').last().frameLocator('#active-frame').frameLocator('iframe[title="Dev-tool result"]')
  const snapshot=frame.locator('#notebook-snapshot table').first()
  async function run(task,passed){
    for(const text of ['order ·','baseline ·']){
      await picker.getByText(text,{exact:false}).first().waitFor()
      await page.keyboard.press('Enter')
    }
    await page.getByText('Run saved playbook',{exact:true}).first().click()
    const status=passed?'Passed':'Failed'
    await page.locator('.tabs-container').getByText(task.script+' · '+status).first().waitFor()
    const rows=await snapshot.innerText()
    console.log(rows.slice(0,600))
    for(const [name,expected] of Object.entries({api_request_replay:'Passed',pg_query:status,kafka_last:'Passed',result_read:'Passed'}))
      assert.match(rows,new RegExp(name+'.*'+expected))
    const {entries}=await tool('context_list',{id:task.id,recursive:true})
    const file=entries.filter(e=>e.path.startsWith('calls/')&&!e.dir).at(-1).path
    const capture=JSON.parse((await tool('context_read',{id:task.id,path:file})).content)
    assert.equal(capture.result.ok,passed)
    assert.equal(capture.result.tests.list.length,6)
    return entries.length
  }
  try{
    await page.goto(ide+'/?folder='+encodeURIComponent('/var/dt-work/'+first.workspace))
    await page.locator('input[type=password]').fill(password)
    await page.keyboard.press('Enter')
    const trust=async()=>{
      const yes=page.getByText("Yes, I trust the authors",{exact:false}).first()
      const manage=page.getByText('Manage',{exact:true}).first()
      await yes.or(manage).first().waitFor({timeout:4000}).catch(()=>{})
      if(await yes.isVisible())await yes.click()
      else if(await page.getByText("Manage",{exact:true}).first().isVisible()){
        await page.getByText("Manage",{exact:true}).first().click()
        await page.getByText(/^Trust$/).first().click({timeout:4000})
        await yes.click({timeout:1500}).catch(()=>{})
        await page.keyboard.press("Escape")
      }
    }
    await page.locator('.monaco-workbench').waitFor()
    await trust()
    console.log('Trusted')
    await page.locator('.explorer-folders-view').getByText('receipt.md',{exact:true}).first().click()
    await line('Order 1042').click()
    await page.keyboard.press('Home')
    await edit('Verified. ')
    await saved(async()=>JSON.stringify(await tool('workspace_read',{workspace:first.workspace,path:'receipt.md'})).includes('Verified'))
    await openSidebar()
    await row('notes/contract.md').click()
    await line('Compare refunds in cents.').waitFor()
    await row('progress.md').click()
    await line('Refund 1042').click()
    await page.keyboard.press('Home')
    await edit('Investigating. ')
    await saved(async()=>(await tool('context_read',{id:first.id,path:'progress.md'})).content.includes('Investigating'))
    await row('refund-check.json').click()
    await line('Check the refund').click()
    await page.keyboard.press(process.platform==='darwin'?'Meta+ArrowRight':'End')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await edit(' reviewed')
    await saved(async()=>(await tool('script_get',{id:first.script})).description.includes('reviewed'))
    console.log('Explorer, Task Context and saved playbook edits verified via tool reads')
    await Promise.all([page.waitForEvent('domcontentloaded'),command('Reload Window','Developer')])
    await page.locator('.monaco-workbench').waitFor()
    await row('refund-check.json').waitFor()
    await line('reviewed').click()
    console.log('Restored the live playbook tab after reload')
    if(await page.locator('.auxiliarybar').first().isVisible())await command('Toggle Secondary Side Bar Visibility','View')
    await command('Run Playbook')
    const count=await run(first,false)
    await page.mouse.move(10,20)
    await page.screenshot({path:state+'/failed-run.png'})
    const failed=page.locator('.tabs-container .tab').filter({hasText:'Failed'}).first()
    await failed.hover()
    await failed.locator('.tab-actions .action-label').first().click()
    await snapshot.waitFor({state:'hidden'})
    await row('#1 ').click()
    await snapshot.waitFor()
    assert.equal((await tool('context_list',{id:first.id,recursive:true})).entries.length,count)
    await command('Switch Workspace')
    await page.keyboard.insertText(second.workspace)
    await picker.getByText(new RegExp(second.workspace)).first().click()
    await page.waitForURL(new RegExp(second.workspace))
    await page.locator('.monaco-workbench').waitFor()
    await trust()
    await openSidebar()
    await row(second.id).waitFor()
    await row('No runs yet').waitFor()
    const playbook=row('refund-check.json')
    if(await page.locator('.auxiliarybar').first().isVisible())await command('Toggle Secondary Side Bar Visibility','View')
    await playbook.hover()
    await playbook.locator('.action-label.codicon-play').first().click()
    await run(second,true)
    await page.screenshot({path:state+'/passed-run.png'})
    await command('JSON')
    await picker.getByText('Retained json result ID',{exact:false}).first().waitFor()
    await prompt.fill(second.view)
    await page.keyboard.press('Enter')
    await page.locator('.tabs-container').getByText('Baseline 1043').first().waitFor()
    await frame.getByText(/3600/).first().waitFor()
    console.log('History, workspace switch, inline run and retained JSON view verified')
    await command('Select Task Context')
    await picker.getByText('Create linked task context…').first().click()
    await picker.getByText('New task context').first().waitFor()
    await prompt.fill('New refund investigation')
    await page.keyboard.press('Enter')
    await row('New refund investigation').waitFor()
    await row('No runs yet').waitFor()
    assert.equal(await row('notes/contract.md').count(),0)
    await command('Select Task Context')
    await picker.getByText('Refund 1043').first().click()
    await row('notes/contract.md').waitFor()
    await row('#1 ').waitFor()
    console.log('Created a new linked context and switched back to its sibling')
    await require('./panel-smoke.cjs')({page,command,row,frame,tool,script:second.script,remote:true,capture:name=>page.screenshot({path:state+'/'+name+'.png'})})
  }catch(e){
    await page.screenshot({path:state+'/debug.png'}).catch(()=>{})
    console.error((await page.locator('body').innerText()).slice(-500))
    throw e
  }finally{await browser.close()}
}
