// Run the installed desktop editor with its own disposable profile, extension folder and dt home.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawn,execFileSync}=require('node:child_process')
const {setTimeout:delay}=require('node:timers/promises')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const binary=process.env.DT_BINARY||path.resolve(__dirname,'../../native/target/release/dt')
const code=process.env.VSCODE_CLI||'code'
const managed=process.env.DT_SETUP_TEST==='1'
const kilo=process.env.DT_KILO_EXTENSION
const vsix=path.join(__dirname,'out/dev-tool-workspaces.vsix')
const artifacts=process.argv[2]
if(artifacts)fs.mkdirSync(artifacts,{recursive:true})
const root=fs.mkdtempSync(path.join(os.tmpdir(),'dt-desktop-'))
const profile=path.join(root,'profile')
const config=path.join(root,'config.json')
const env={...process.env}
for(const key of Object.keys(env))if(/^(DT_|VSCODE_|ELECTRON_)/.test(key))delete env[key]
const deploy=process.env.DT_DEPLOY_TEST_ALIAS
if(deploy&&process.env.DT_SSH_CONFIG)env.DT_SSH_CONFIG=process.env.DT_SSH_CONFIG
if(kilo){
  for(const key of Object.keys(env))if(/^(KILO|OPENCODE|XDG_|OPENAI_|ANTHROPIC_)/.test(key))delete env[key]
  Object.assign(env,{HOME:root,USERPROFILE:root,XDG_CONFIG_HOME:path.join(root,'.config'),KILO_DISABLE_SHARE:'1'})
}
const options=['--user-data-dir',profile,'--extensions-dir',path.join(root,'extensions'),
  ...(kilo?['--password-store=basic','--use-mock-keychain']:[])]
const port=Number(process.env.DT_PORT||4000)
let seq=0,dt,editor,browser,page
async function rpc(method,params={}){
  const res=await fetch('http://127.0.0.1:'+port+'/mcp',{method:'POST',
    headers:{'content-type':'application/json'},signal:AbortSignal.timeout(10000),
    body:JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})})
  const body=await res.json()
  if(body.error||body.result?.isError)throw Error(body.error?.message||body.result.content[0].text)
  return body.result
}
async function tool(name,args){
  const r=await rpc('tools/call',{name:'dt',arguments:{name,arguments:args}})
  return JSON.parse(r.content[0].text)
}
async function waitFor(fn,what){
  for(let i=0;i<120;i++){
    const value=await fn()
    if(value)return value
    await delay(200)
  }
  throw Error('Timed out waiting for '+what)
}
async function seed(id,amount){
  const {id:workspace}=await tool('workspace_create',{name:'payments'})
  await tool('workspace_write',{workspace,path:'receipt.md',expected_revision:null,content:'Order '+id})
  await tool('context_open',{id,title:'Refund '+id,workspaces:[workspace]})
  const {view}=await tool('show',{view:'json',data:{paid:amount},title:'Receipt '+id})
  const script=id+'/compare'
  await tool('script_save',{id:script,description:'Check receipt',expected_revision:null,
    steps:[{tool:'result_read',args:{id:view.split('/').pop(),all:true},as:'receipt',
      assertions:[{name:'Refund matches',path:'value.paid',op:'equal',value:4200}]}]})
  return {id,workspace,script,view}
}
async function main(){
  const probe=require('node:net').createServer()
  probe.listen(port,'127.0.0.1')
  await once(probe,'listening')
  await new Promise(resolve=>probe.close(resolve))
  fs.writeFileSync(config,JSON.stringify({envs:{local:{},empty:{}},server:{apiKey:'${DT_API_KEY}'},tools:{starters:false},files:{test:{path:'${FIXTURE_PATH}'}}}))
  fs.writeFileSync(path.join(root,'.env'),'DT_API_KEY=\nFIXTURE_PATH=cache/local/kafka\n')
  dt=spawn(binary,['--config',config],{env:{...env,DT_PORT:String(port)},stdio:['ignore','ignore','pipe']})
  let log=''
  dt.stderr.on('data',chunk=>{log=(log+chunk).slice(-1000)})
  await waitFor(async()=>{
    if(dt.exitCode!==null)throw Error('Local dt exited '+log)
    return rpc('initialize').catch(()=>false)
  },'dt --config')
  assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name),['dt'])
  const cache=path.join(root,'cache/local/kafka')
  fs.mkdirSync(cache,{recursive:true})
  fs.writeFileSync(path.join(cache,'local-refunds.json'),JSON.stringify({topic:'local-refunds',fields:{amount:'number'},messages:1,samples:[{amount:42}]}))
  await tool('catalog_sync',{env:'local',what:'index'})
  const first=await seed('pay-101',5000), second=await seed('pay-102',4200)
  const {value}=await rpc('dev-tool/ide',{action:'workspaces'})
  const folder=value.find(w=>w.id===first.workspace).folder
  assert.ok(folder.startsWith(fs.realpathSync(root)+path.sep))
  console.log('Native dt and MCP ready, workspaces seeded')
  if(managed){
    const exited=once(dt,'exit')
    dt.kill('SIGTERM')
    await exited
    // Simulate starting the editor from a shell used for a different server.
    Object.assign(env,{DT_HOME:profile,DT_CACHE_DIR:path.join(profile,'wrong-cache'),DT_PORT:'1',
      DT_SECURITY_PROFILE:'team',DT_API_KEY:'fixture-only',DT_RUNNER_URL:'http://127.0.0.1:1'})
  }
  fs.mkdirSync(path.join(profile,'User'),{recursive:true})
  fs.writeFileSync(path.join(profile,'User/settings.json'),JSON.stringify({
    'window.dialogStyle':'custom','workbench.startupEditor':'none','telemetry.telemetryLevel':'off',
    'update.mode':'none','extensions.autoUpdate':false,'chat.disableAIFeatures':true,
    ...(port!==4000&&{'devTool.mcpPort':port})
  }))
  if(kilo)fs.cpSync(kilo,path.join(root,'extensions',path.basename(kilo)),{recursive:true})
  execFileSync(code,[...options,'--install-extension',vsix],{env,stdio:'inherit',timeout:60000})
  const debug=path.join(profile,'DevToolsActivePort')
  editor=spawn(code,[...options,'--new-window','--wait','--disable-workspace-trust','--disable-updates',
    '--skip-welcome','--skip-release-notes','--remote-debugging-port=0',folder],{env,stdio:'inherit'})
  await waitFor(()=>fs.existsSync(debug),'isolated VS Code window')
  const [debugPort,ws]=fs.readFileSync(debug,'utf8').trim().split(/\r?\n/)
  browser=await chromium.connectOverCDP('ws://127.0.0.1:'+Number(debugPort)+ws)
  page=await waitFor(()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('workbench.html')),'workbench')
  page.setDefaultTimeout(kilo?35000:13000)
  await page.locator('.monaco-workbench').waitFor()
  console.log('VS Code desktop ready')
  await verify(first,second)
  if(managed){
    await waitFor(async()=>!(await rpc('ping').catch(()=>false)),'shutdown of extension-managed dt')
    console.log('Verified Stop Local dt')
  }else await rpc('ping')
}
async function capture(name){
  if(artifacts && page && !page.isClosed())await page.screenshot({path:path.join(artifacts,name+'.png')})
}
async function close(){
  if(browser){
    const session=await browser.newBrowserCDPSession().catch(()=>null)
    await Promise.race([session?.send('Browser.close').catch(()=>{}),delay(1000)])
    await Promise.race([browser.close().catch(()=>{}),delay(1000)])
  }
  if(dt?.exitCode===null){dt.kill('SIGTERM');await Promise.race([once(dt,'exit'),delay(3000)])}
  if(editor?.exitCode===null)await Promise.race([once(editor,'exit'),delay(4000)])
  if(editor?.exitCode===null){console.error('Temporary VS Code profile still in use:',root);editor.unref()}
  else fs.rmSync(root,{recursive:true,force:true})
}
main().catch(async e=>{
  console.error(e)
  await Promise.race([capture('error').catch(()=>{}),delay(5000)])
  process.exitCode=1
}).finally(close)
async function verify(first,second){
  const side=page.locator('.activitybar [aria-label*="Dev-tool"]').first()
  const row=label=>page.locator('.sidebar .monaco-list-row').filter({hasText:label}).first()
  const picker=page.locator('.quick-input-widget')
  const command=async(title,category='Dev-tool')=>{
    await picker.waitFor({state:'hidden'})
    await page.keyboard.press('F1')
    await picker.locator('input:visible').first().waitFor()
    await picker.locator('input:visible').first().fill('>'+category+' '+title)
    await picker.locator('.monaco-list-row').filter({hasText:category+': '+title}).first().click()
  }
  const line=text=>page.locator('.view-line').filter({hasText:text}).first()
  const save=async text=>{
    await page.keyboard.insertText(text)
    await command('Save','File')
    await picker.waitFor({state:'hidden'})
  }
  const frame=page.frameLocator('iframe.webview:visible').last().frameLocator('#active-frame').frameLocator('iframe[title="Dev-tool result"]')
  const snapshot=frame.locator('#notebook-snapshot table').first()
  const captures=async task=>(await tool('context_list',{id:task.id,recursive:true})).entries.filter(e=>e.path.startsWith('calls/')&&!e.dir)
  async function checkRun(task,ok){
    const status=ok?'Passed':'Failed'
    await page.getByText('Run saved playbook',{exact:true}).first().click()
    await page.locator('.tabs-container').getByText(task.script+' · '+status).first().waitFor()
    assert.match(await snapshot.innerText(),new RegExp('result_read.*'+status))
    const runs=await captures(task)
    assert.equal(runs.length,1)
    const evidence=JSON.parse((await tool('context_read',{id:task.id,path:runs[0].path})).content)
    assert.equal(evidence.result.ok,ok)
    assert.equal(evidence.result.tests.list[0].ok,ok)
    console.log('Verified '+task.id+' run through MCP - '+status)
  }
  if(await page.locator('.auxiliarybar').first().isVisible())await command('Toggle Secondary Side Bar Visibility','View')
  if(managed){
    const configFiles=[config,path.join(root,'.env')]
    const original=configFiles.map(file=>fs.readFileSync(file,'utf8'))
    await side.click()
    await row('Set Up Local dt').waitFor()
    await command('Set Up Local dt')
    await picker.getByText('Enter a trusted config folder',{exact:false}).first().waitFor()
    const box=picker.locator('input:visible').first()
    await box.fill(root)
    await box.press('Enter')
    await row('progress.md').waitFor({timeout:30000})
    assert.match(JSON.stringify(await tool('files_list',{store:'test'})),/local-refunds.json/)
    assert.deepEqual(configFiles.map(file=>fs.readFileSync(file,'utf8')),original)
    assert.ok(!fs.existsSync(env.DT_CACHE_DIR))
    const storage=path.join(profile,'User','globalStorage','dev-tool.workspaces')
    const files=fs.readdirSync(storage,{recursive:true})
    assert.ok(files.some(name=>/^dt(\.exe)?$/.test(path.basename(name))))
    assert.ok(!files.some(name=>/^(config\.json|\.env(\..*)?)$/i.test(path.basename(name))))
    console.log('Verified managed installation, unchanged config and .env, no copies in global storage')
    if(deploy){
      await command('Deploy Worker over SSH')
      await picker.getByText('Trusted Linux x64 SSH destination',{exact:false}).first().waitFor()
      await box.fill(deploy)
      await box.press('Enter')
      await picker.getByText('Worker name for runOn',{exact:false}).first().waitFor()
      await box.fill('labpc')
      await box.press('Enter')
      await page.getByText(config,{exact:false}).first().waitFor()
      await page.getByText('Deploy',{exact:true}).first().click()
      await page.getByText('Worker labpc installed',{exact:false}).first().waitFor({timeout:60000})
      assert.equal(JSON.parse(fs.readFileSync(config,'utf8')).execution.workers.labpc.ssh,deploy)
      assert.match(JSON.stringify(await tool('files_list',{store:'test'})),/local-refunds.json/)
      console.log('Verified SSH worker registration, managed restart and MCP')
    }
    await command('Show Explorer','View')
  }
  if(kilo){
    const config=path.join(env.XDG_CONFIG_HOME,'kilo','kilo.jsonc')
    await page.locator('.activitybar [aria-label*="Kilo Code"]').first().waitFor()
    await command('Connect Kilo Code')
    // Never confirm unless the dialog points into this disposable test home.
    await page.getByText(config,{exact:false}).first().waitFor()
    await page.getByText('Connect',{exact:true}).first().click()
    await waitFor(()=>fs.existsSync(config)&&fs.readFileSync(config,'utf8').includes('127.0.0.1:'+port+'/mcp'),'Kilo config')
    const cli=path.join(kilo,'bin',process.platform==='win32'?'kilo.exe':'kilo')
    const report=execFileSync(cli,['mcp','list'],{env,cwd:root,encoding:'utf8',timeout:45000})
    assert.match(require('node:util').stripVTControlCharacters(report),/devtool\s+connected\b/)
    console.log('Verified Kilo Code MCP connection from extension settings')
  }
  await page.locator('.explorer-folders-view').getByText('receipt.md',{exact:true}).first().click()
  await line('Order '+first.id).click()
  await page.keyboard.press(process.platform==='darwin'?'Meta+ArrowRight':'End')
  await save(' verified')
  await waitFor(async()=>JSON.stringify(await tool('workspace_read',{workspace:first.workspace,path:'receipt.md'}))
    .includes('Order '+first.id+' verified'),'native checkout edit through MCP')
  console.log('Verified native checkout edit')
  await side.click()
  await row('progress.md').click()
  await line('Refund '+first.id).click()
  await save(' desktop edit')
  await waitFor(async()=>(await tool('context_read',{id:first.id,path:'progress.md'})).content.includes('desktop edit'),'note through MCP')
  await row('compare.json').click()
  await line('Check receipt').click()
  await page.keyboard.press(process.platform==='darwin'?'Meta+ArrowRight':'End')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await save(' reviewed')
  await waitFor(async()=>(await tool('script_get',{id:first.script})).description.includes('reviewed'),'script through MCP')
  console.log('Verified note and playbook saves')
  await command('Run Playbook')
  await checkRun(first,false)
  await page.mouse.move(12,40)
  await capture('desktop')
  const failed=page.locator('.tabs-container .tab').filter({hasText:'Failed'}).first()
  await failed.hover()
  await failed.locator('.tab-actions .action-label').first().click()
  await snapshot.waitFor({state:'hidden'})
  await row('#1 ').click()
  await snapshot.waitFor()
  assert.equal((await captures(first)).length,1)
  await command('Switch Workspace')
  await picker.getByText(new RegExp(second.workspace)).first().click()
  await page.locator('.explorer-folders-view').getByText('receipt.md',{exact:true}).first().waitFor()
  await side.click()
  await row(second.id).waitFor()
  await row('No runs yet').waitFor()
  const playbook=row('compare.json')
  await playbook.hover()
  await playbook.locator('.action-label.codicon-play').first().click()
  await checkRun(second,true)
  await command('JSON')
  await picker.getByText('Retained json result ID',{exact:false}).first().waitFor()
  await picker.locator('input:visible').first().fill(second.view)
  await page.keyboard.press('Enter')
  await page.locator('.tabs-container').getByText('Receipt '+second.id).first().waitFor()
  await frame.getByText(/4200/).first().waitFor()
  await require('./panel-smoke.cjs')({page,command,row,frame,capture,tool,script:second.script})
  if(kilo){
    await page.locator('.activitybar [aria-label*="Kilo Code"]').first().click()
    await page.locator('.sidebar .title-actions [aria-label*="Settings"]').first().click()
    const settings=await waitFor(async()=>{
      for(const f of page.frames()){
        if(f===page.mainFrame())continue
        if(await f.getByText('Agent Behaviour',{exact:true}).first().isVisible().catch(()=>false))return f
      }
    },'Kilo settings webview')
    await settings.getByText('Agent Behaviour',{exact:true}).first().click()
    await settings.getByText('MCP Servers',{exact:true}).first().click()
    await settings.getByText('devtool',{exact:true}).first().waitFor()
    await settings.getByText('connected',{exact:true}).first().waitFor()
    await capture('kilo-status')
    console.log('Kilo MCP Servers shows devtool connected after workspace switch')
  }
  await command('Stop Local dt')
  await page.getByText('Automatic startup is off.',{exact:false}).first().waitFor()
  console.log('Desktop VSIX verified with one standalone local dt')
}
