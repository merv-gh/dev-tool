// The same checks exercise the installed desktop VSIX and the code-server bundle.
const assert=require('node:assert/strict')
module.exports=async({page,command,row,frame,capture,tool,script,remote=false})=>{
  const picker=page.locator('.quick-input-widget')
  const header=name=>page.locator('.sidebar .pane-header').filter({hasText:new RegExp(name,'i')}).first()
  const modal=label=>page.getByText(label,{exact:true}).first().click()
  const tab=label=>page.locator('.tabs-container .tab').filter({hasText:label}).first()
  const enter=async(title,value)=>{
    await picker.getByText(title,{exact:false}).first().waitFor()
    const prompt=picker.locator('input:visible').first()
    if(value!==undefined)await prompt.fill(value)
    await prompt.press('Enter')
  }
  await header('PostgreSQL').waitFor()
  assert.equal(await page.locator('.sidebar .pane-header').count(),11)
  const topic=remote?'refunds-1042':'local-refunds'
  await command('Browse Kafka')
  await row(topic).click()
  await tab('kafka_topic').waitFor()
  await frame.getByText(new RegExp(topic)).first().waitFor()
  console.log('Opened cached Kafka topic')
  if(remote){
    await command('Read Kafka Messages')
    await enter('Tool arguments as JSON',JSON.stringify({topic,n:1}))
    await modal('Run')
    await tab('kafka_last').waitFor()
    await frame.locator('table').first().waitFor()
    await command('Browse PostgreSQL')
    await row('payments / public / Tables').click()
    await row('public.refunds').click()
    await tab('pg_table').waitFor()
    await command('Run PostgreSQL Query')
    await enter('Tool arguments as JSON',JSON.stringify({db:'payments',sql:'select cents from refunds where order_id=1042 limit 1'}))
    await modal('Run')
    await tab('pg_query').waitFor()
    await frame.getByText('5000',{exact:true}).first().waitFor()
    console.log('Verified live SQL and Kafka actions')
  }
  await command('Select Environment')
  await picker.getByText('empty',{exact:true}).first().click()
  await row('No cached entries').waitFor()
  await row(topic).waitFor({state:'hidden'})
  await command('Select Environment')
  await picker.getByText(remote?'lab':'local',{exact:true}).first().click()
  await row(topic).waitFor()
  await command('Browse Storage & Indexes')
  await row('Index and storage status').click()
  await tab('Storage ·').waitFor()
  await frame.getByText(/sources/).first().waitFor()
  await command('Refresh Index')
  await picker.getByText('index',{exact:true}).first().click()
  await modal('Refresh')
  await tab('catalog_sync').waitFor()
  await frame.getByText(/done/).first().waitFor()
  console.log('Verified environment separation and explicit cached rebuild')
  await command('Browse Joern & TLA+')
  await row('List Retained Analyses').click()
  await tab('which_analyses_exist').waitFor()
  await frame.locator('#sm-summary').waitFor({state:'attached'})
  const analysis=remote && process.env.DT_PANEL_ANALYSIS
  if(analysis){
    await command('Joern · Flow Map or Query')
    await enter('Tool arguments as JSON',JSON.stringify({analysis,operation:'flowmap',from:{kind:'method',name:'submit'},waitMs:30000}))
    await modal('Run')
    await tab('semantic_query').waitFor()
    await frame.locator('#fm-method-name').filter({hasText:'submit'}).waitFor()
    await capture('joern')
  }
  await command('Draw TLA+ Path')
  await enter('Tool arguments as JSON',JSON.stringify(analysis?{analysis,entry:'submit',waitMs:30000}:{steps:['billing | calculate','postgres: read orders','kafka: refund.created']}))
  await modal('Run')
  await tab('tla_path').waitFor()
  await frame.locator('.tp').first().waitFor()
  if(analysis){
    await frame.locator('#tp-gaps').waitFor()
    assert.match(await frame.locator('#tp-evidence').textContent(),/unresolved|coverage/i)
  }
  await capture('sidebar')
  console.log('Verified semantic analysis and TLA+ tabs')
  const choose=async title=>{
    await command(title)
    await enter('Search Cached Catalog ·','kafka: '+topic)
    await picker.getByText(topic,{exact:true}).first().click()
  }
  await choose('Compare Resource Across Environments')
  await picker.getByText('empty',{exact:true}).first().click()
  await tab(topic+' ·').waitFor()
  await frame.locator('#cols li').filter({hasText:topic}).first().waitFor()
  await choose('Attach Resource to Task')
  await page.locator('.view-line').filter({hasText:topic}).first().waitFor()
  await choose('Add Resource to Playbook')
  await enter('Tool arguments as JSON')
  await picker.getByText('Create new playbook…').first().click()
  await enter('Name using letters','topic-check')
  await tab('topic-check.json').waitFor()
  await page.locator('.view-line').filter({hasText:'kafka_last'}).first().waitFor()
  console.log('Verified comparison, task attachment and playbook creation')
  const readSteps=async()=>(await tool('script_get',{id:script})).steps
  const original=await readSteps()
  const append=async()=>{
    await choose('Add Resource to Playbook')
    await enter('Tool arguments as JSON')
    // VS Code only renders the visible slice of long script lists.
    await picker.getByText('Create new playbook…').first().waitFor()
    const path='playbooks/'+script+'.json'
    await picker.locator('input:visible').first().fill(path)
    await picker.locator('.monaco-list-row').filter({hasText:path}).first().click()
  }
  await append()
  const dirty=page.locator('.tabs-container .tab.dirty').filter({hasText:script.split('/').pop()+'.json'})
  const confirm=page.getByText('Add step',{exact:true}).first()
  await confirm.or(dirty).first().waitFor()
  if(await confirm.isVisible()){
    await page.keyboard.press('Escape')
    await confirm.waitFor({state:'hidden'})
    assert.deepEqual(await readSteps(),original)
    await append()
    await confirm.click()
    console.log('Verified Auto Save confirmation and cancellation')
  }else{
    assert.deepEqual(await readSteps(),original)
    console.log('Verified manual edits stay local until Save')
  }
  await command('Save','File')
  await dirty.waitFor({state:'hidden'})
  for(let i=0;i<30 && (await readSteps()).length===original.length;i++)
    await new Promise(resolve=>setTimeout(resolve,150))
  assert.deepEqual(await readSteps(),[...original,{tool:'kafka_last',args:{env:remote?'lab':'local',topic,n:10}}])
  console.log('Verified appended step preserves all existing steps')
  if(remote){
    for(const [panel,item,action,args,title,match] of [
      ['Elasticsearch','refund-events','Search Elasticsearch',{index:'refund-events',query:'order==1042'},'es_search','4200'],
      ['Consul','refund-api','Inspect Live Consul Service',{name:'refund-api',exact:true,version:false},'consul_service','passing'],
      ['API Requests',null,'Send API Request',{request:{method:'GET',url:'http://refund-api:8080/refunds/1042'}},'api_request_replay','4200']
    ]){
      await command('Browse '+panel)
      if(item){
        await row(item).click()
        await tab(item+' · lab').waitFor()
      }
      await command(action)
      await enter('Tool arguments as JSON',JSON.stringify(args))
      await modal('Run')
      await tab(title).waitFor()
      await frame.getByText(new RegExp(match)).first().waitFor({state:'attached'})
      console.log('Verified '+panel)
    }
  }
}
