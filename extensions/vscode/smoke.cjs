// Run against a standalone code-server executable, using only a disposable profile.
const {chromium} = require('playwright')
const {spawn,execFileSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {randomUUID} = require('node:crypto')
const assert = require('node:assert/strict')
const {once} = require('node:events')

async function verify(url, password, workspace, captures) {
  const browser = await chromium.launch({headless:captures!=='--preview'})
    const page = await browser.newPage({colorScheme:'dark', viewport:{width:1700,height:970}})
    page.setDefaultTimeout(9000)
    const capture = async name => {
      if (captures && captures!=='--preview') await page.screenshot({path:path.join(captures,'workspace-concept-'+name+'.png')})
    }
  try {
    await page.goto(url+'/?folder='+encodeURIComponent(workspace))
    await page.locator('input[type=password]').fill(password)
    await page.keyboard.press('Enter')
    await page.locator('.monaco-workbench').waitFor()
    const explorer = page.locator('.explorer-folders-view')
    await explorer.getByText('src',{exact:true}).first().waitFor()
    // Only the isolated fixture is opened in this profile.
    const trust = page.getByText('Yes, I trust the authors',{exact:false}).first()
    await trust.click()
    if(captures==='--preview'){
      console.log('Close the browser window to stop the disposable preview.')
      await page.locator('.activitybar [aria-label*="Dev-tool"]').first().click()
      await page.waitForEvent('close',{timeout:0})
      return
    }
    for (const dir of ['src','main']) {
      await explorer.getByText(dir,{exact:true}).first().click()
    }
    await explorer.getByText('PaymentService.java',{exact:true}).first().dblclick()
    await page.locator('.view-line').filter({hasText:'ledger.save'}).first().click()
    await page.keyboard.press('F1')
    const picker = page.locator('.quick-input-widget')
    await picker.locator('input:visible').first().waitFor()
    await page.keyboard.insertText('Dev-tool')
    await picker.locator('.monaco-list-row').filter({hasText:'Dev-tool: Change Impact'}).first().waitFor()
    await capture('palette')
    await page.keyboard.insertText(' Flow Map')
    const flow = picker.locator('.monaco-list-row').filter({hasText:'Dev-tool: Flow Map'}).first()
    await flow.click()
    const tab = page.locator('.tabs-container').getByText('Flow Map · Sample')
    await tab.waitFor()
    const frame = page.frameLocator('iframe.webview').frameLocator('#active-frame').frameLocator('iframe[title="Dev-tool sample"]')
    await frame.locator('[data-state=change]').first().click()
    assert.match(await frame.locator('#fm-inspector').innerText(),/gross - rebate/)
    await frame.locator('#fm-method-name').evaluate(el => {
      el.scrollIntoView({block:'start'})
      window.scrollBy(0,-54)
      document.querySelector('#fm-canvas').scrollTop = 0
    })
    await capture('ide')
    console.log('Native palette → Dev-tool: Flow Map → interactive shared renderer OK')
    const command=async (title,category='Dev-tool')=>{
      await page.keyboard.press('F1')
      await picker.locator('input:visible').first().waitFor()
      await page.keyboard.insertText(category+' '+title)
      await picker.locator('.monaco-list-row').filter({hasText:category+': '+title}).first().click()
    }
    const sidebar=page.locator('.activitybar [aria-label*="Dev-tool"]').first()
    await sidebar.click()
    const saveEdit=async text=>{
      await page.keyboard.insertText(text)
      await command('Save','File')
      await page.locator('.tab.dirty').first().waitFor({state:'hidden'})
      await page.keyboard.press('Escape')
    }
    await page.getByText('progress.md',{exact:true}).first().click()
    await page.locator('.view-line').filter({hasText:'Refund only'}).first().waitFor()
    await saveEdit('Fixture note. ')
    await page.getByText('refund-check.json',{exact:true}).first().click()
    await page.locator('.view-line').filter({hasText:'api_request_replay'}).first().waitFor()
    await saveEdit(' ')
    await capture('context')
    await command('Run Playbook')
    await picker.getByText('refund-check.json',{exact:true}).first().click()
    await page.locator('.tabs-container').getByText('Refund check · Failed').waitFor()
    await frame.getByText('Ledger matches payment',{exact:true}).first().waitFor()
    const rows = await frame.locator('#notebook-snapshot table').first().innerText()
    assert.match(rows,/API\s+4200\s+Passed/)
    assert.match(rows,/PostgreSQL\s+5000\s+Failed/)
    assert.match(rows,/Kafka\s+4200\s+Passed/)
    assert.match(rows,/Prior run\s+4200\s+Passed/)
    await capture('playbook')
    await command('Switch Workspace')
    const second=picker.getByText(/PAY-191/).first()
    await second.waitFor()
    await picker.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{}))))
    await capture('switch')
    await second.click()
    await page.waitForURL(/payments-audit/)
    await trust.click()
    await page.getByText('audit.md',{exact:true}).first().waitFor()
    await sidebar.click()
    await page.getByText('PAY-191',{exact:true}).first().waitFor()
    await page.getByText('No runs yet',{exact:true}).first().waitFor()
    const playbook=page.locator('.sidebar .monaco-list-row').filter({hasText:'refund-check.json'}).first()
    await playbook.hover()
    await playbook.locator('.action-label.codicon-play').first().click()
    await page.locator('.tabs-container').getByText('Refund check · Passed').waitFor()
    await frame.getByText('PostgreSQL',{exact:true}).first().waitFor()
    assert.match(await frame.locator('#notebook-snapshot table').first().innerText(),/PostgreSQL\s+3600\s+Passed/)
    console.log('Context edits, palette and inline runs, workspace switch and isolated history OK')
  } catch(error) {
    await capture('failure').catch(()=>{})
    throw error
  } finally { await browser.close() }
}

async function main() {
  const executable = process.argv[2] || 'code-server'
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'dt-ide-preview-'))
  const workspace = path.join(root,'payments')
  const profile = path.join(root,'profile')
  const extensions = path.join(root,'extensions')
  const password = randomUUID()
  let server
  try {
    const dest = path.join(extensions,'dev-tool.view-preview')
    const home=path.join(root,'data')
    fs.mkdirSync(home)
    const tasks=require('./fixture-host.cjs').tasks.map(t=>({...t,folder:path.join(root,t.folder)}))
    const preview={home,tasks,node:process.execPath,adapter:path.join(__dirname,'fixture-host.cjs')}
    const config=path.join(root,'preview.json')
    fs.writeFileSync(config,JSON.stringify(preview))
    for(const {id} of tasks) {
      const reply=JSON.parse(execFileSync(process.execPath,[preview.adapter],{
        input:JSON.stringify({action:'seed',id}),env:{DT_HOME:home,DT_PREVIEW:'1'}
      }))
      assert.ifError(reply.error)
    }
    execFileSync(process.execPath,[path.join(__dirname,'build.cjs'),dest,config])
    const commands = require(path.join(dest,'package.json')).contributes.commands
    for (const name of ['devTool.switchWorkspace','devTool.runPlaybook']) assert.ok(commands.some(c=>c.command===name))
    const names = commands.map(c=>c.command).filter(c=>c.startsWith('devTool.view.')).sort()
    assert.deepEqual(names, fs.readdirSync(path.join(dest,'samples')).map(f=>'devTool.view.'+path.basename(f,'.html')).sort())
    const builtins = fs.readdirSync(path.join(__dirname,'../../web/views'))
      .filter(f=>!f.startsWith('_') && f.endsWith('.html')).map(f=>'devTool.view.'+path.basename(f,'.html'))
    assert.deepEqual(names,builtins.sort())
    assert.ok(commands.every(c=>c.category==='Dev-tool'))
    console.log(names.length+' visualization commands matched packaged views')
    fs.cpSync(path.join(__dirname,'fixture'),path.join(workspace,'src/main/java/shop/payments'),{recursive:true})
    fs.mkdirSync(path.join(workspace,'src/test'))
    fs.writeFileSync(path.join(workspace,'build.gradle.kts'),'plugins { java }\n')
    fs.writeFileSync(path.join(workspace,'settings.gradle.kts'),'rootProject.name = "payments"\n')
    fs.writeFileSync(path.join(workspace,'README.md'),'# Payments\n\nIllustrative example.\n')
    fs.cpSync(workspace,tasks[1].folder,{recursive:true})
    fs.writeFileSync(path.join(tasks[1].folder,'audit.md'),'# PAY-191 only')
    fs.mkdirSync(path.join(profile,'User'),{recursive:true})
    fs.writeFileSync(path.join(profile,'User/settings.json'),JSON.stringify({
      'workbench.startupEditor':'none','workbench.colorTheme':'Dark Modern','editor.fontSize':15,
      'editor.lineHeight':23,'editor.minimap.enabled':false,'workbench.tips.enabled':false,
      'telemetry.telemetryLevel':'off','chat.disableAIFeatures':true,'extensions.autoCheckUpdates':false,
      'workbench.secondarySideBar.defaultVisibility':'hidden','security.workspace.trust.startupPrompt':'always'
    }))
    server = spawn(executable,['--bind-addr','127.0.0.1:0','--auth','password',
      '--disable-telemetry','--disable-update-check','--disable-proxy','--user-data-dir',profile,
      '--extensions-dir',extensions,workspace],{
      cwd:root, env:{HOME:root,PATH:process.env.PATH,LANG:'en_US.UTF-8',PASSWORD:password}
    })
    const url = await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('code-server startup timed out')),30000)
      timer.unref()
      let log=''
      function ready(chunk) {
        log += chunk
        const url = log.match(/HTTP server listening on (http:\/\/127\.0\.0\.1:\d+)/)
        if(url){clearTimeout(timer);resolve(url[1])}
      }
      server.on('error',reject)
      server.on('exit',code=>reject(Error('code-server exited '+code)))
      server.stdout.on('data',ready)
      server.stderr.on('data',ready)
    })
    await verify(url,password,workspace,process.argv[3])
    if(process.argv[3]!=='--preview'){
      const read=file=>JSON.parse(execFileSync(process.execPath,[preview.adapter],{
        input:JSON.stringify({action:'read',id:tasks[0].id,file}),env:{DT_HOME:home,DT_PREVIEW:'1'}
      })).value
      assert.match(read('progress.md').content,/Fixture note/)
    }
  } finally {
    if(server?.pid && server.exitCode===null && !server.signalCode) {
      const stopped = once(server,'exit')
      server.kill()
      await stopped
    }
    fs.rmSync(root,{recursive:true,force:true})
  }
}
main().catch(error=>{console.error(error);process.exitCode=1})
