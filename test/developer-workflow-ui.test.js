const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('Workbench opens the same project in a second story, traces a consumer and opens the editor',{skip:process.env.DT_TEST_BROWSER!=='1',timeout:60000},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-journey-ui-'));
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_RATE_PER_SEC:'0',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tools:{workerHeapMb:0},scripts:{starters:false},tests:{compileCheck:false,waitMs:0}}));
  const dir=path.join(require('../lib/passport').DIR,'billing');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'passport.json'),JSON.stringify({service:'billing',env:'dev',repo:{project:'P',repo:'billing',sha:'a'.repeat(40)},effective:{consumes:[{topic:'order_created',file:'Listener.java',line:9}]}}));
  const server=require('../server').start({port:0});
  t.after(async()=>{
    server.close();
    await require('../lib/isolate').stop();
    await require('../lib/state-store').close();
    await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  });
  await require('node:events').once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const post=async(name,args)=>{
    const r=await fetch(base+'/api/tool/'+name,{method:'POST',headers:{'content-type':'application/json','x-openwebui-chat-id':'chat-A'},body:JSON.stringify(args)});
    assert.ok(r.ok);
    return (await r.json()).result;
  };
  await post('global_context_open',{id:'billing'});
  const scoped=(tool,args)=>post('global_context_call',{id:'billing',tool,arguments:args});
  const w=await scoped('workspace_create',{name:'billing'});
  await scoped('workspace_write',{workspace:w.id,path:'Price.txt',content:'price=20',check:false});
  for(const name of ['shop/Orders.java','shop/Tracked.java','starter/OrderAspect.java','shared/Audit.java']){
    const file='src/main/java/'+name;
    await scoped('workspace_write',{workspace:w.id,path:file,content:fs.readFileSync(path.join(__dirname,'fixtures/spring-effects',file),'utf8'),check:false});
  }
  const browser=await require('playwright').chromium.launch();
  try {
    for(const width of [1280,390]){
      const page=await browser.newPage({viewport:{width,height:844}});
      page.setDefaultTimeout(9000);
      await page.goto(base+'/workbench?story=chat-B-'+width);
      const desk=page.locator('#wbDeveloperDesk');
      await desk.getByLabel('Workspace scope').selectOption('billing');
      await desk.getByLabel('Checkout',{exact:true}).selectOption(w.id);
      await desk.getByText('Use checkout').click();
      await desk.getByText('Open editor').waitFor();
      await page.fill('#wbChangeTarget','order_created');
      await desk.getByText('Trace usage').click();
      await desk.getByText(/Known consumers.*billing/).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      await desk.getByLabel('Trace the selected checkout and its libraries').check();
      await page.fill('#wbChangeTarget','Orders#place');
      await desk.getByText('Trace usage').click();
      await desk.getByText(/Conditional @AfterReturning/).first().waitFor();
      for(const effect of ['orders.audit','audit_log','POST /record'])await desk.getByText(effect,{exact:false}).first().waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      if(process.env.SPRING_EFFECTS_SCREENSHOTS)await page.screenshot({path:path.join(process.env.SPRING_EFFECTS_SCREENSHOTS,'effects-'+width+'.png'),fullPage:true});
      await desk.getByText('Open editor').click();
      await page.getByText('Price.txt',{exact:true}).first().waitFor();
    }
  } finally {await browser.close();}
});
