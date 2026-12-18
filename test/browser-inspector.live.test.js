// Run with the same Playwright MCP endpoint and host settings as api-client.live.test.js.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const endpoint=process.env.DT_TEST_BROWSER_MCP;
test('signed-in page → field rectangle → handler → saved trace → mock → restored traffic', {skip:!endpoint,timeout:150000},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-browser-inspector-'));
  Object.assign(process.env,{DT_HOME:home,DT_BROWSER_MCP:endpoint,DT_NO_DOCTOR:'1',DT_STATE_BACKEND:'legacy'});
  for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_PASSPORTS_DIR','DT_TOOLS'])delete process.env[key];
  let hits=0;
  const site=http.createServer((req,res)=>{
    if(req.url==='/login')res.setHeader('set-cookie','sid=fixture-secret; HttpOnly; SameSite=Lax');
    else if(!req.headers.cookie?.includes('sid=fixture-secret')){res.statusCode=403;return res.end('Please sign in');}
    if(req.url==='/api/orders/42'){
      hits++;res.setHeader('content-type','application/json');
      res.setHeader('content-encoding','gzip');
      return res.end(require('node:zlib').gzipSync(JSON.stringify({order:{state:'Paid',total:1250.5}})));
    }
    res.setHeader('content-type','text/html');
    res.end(`<!doctype html><style>body{margin:60px;font:24px system-ui}h1{font-size:36px}</style>
      <h1>Order 42</h1><a href="/detail">Details</a><a href="/login?token=hidden">Secret</a>
      <p id="state">Waiting</p><p>$1,250.50</p><input type="password" value="sensitive-field">
      <script>fetch('/api/orders/42').then(r=>r.json()).then(j=>document.querySelector('#state').textContent=j.order.state)</script>`);
  });
  await new Promise(resolve=>site.listen(0,'0.0.0.0',resolve));
  const url='http://'+(process.env.DT_TEST_BROWSER_HOST||'host.docker.internal')+':'+site.address().port;
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},browser:{mcp:endpoint},scripts:{starters:false}}));
  fs.mkdirSync(path.join(home,'passports','orders'),{recursive:true});
  fs.writeFileSync(path.join(home,'passports','orders','passport.json'),JSON.stringify({service:'orders',repo:{project:'P',repo:'orders',sha:'a'.repeat(40)},summary:{endpoints:1,tables:{},calls:[]},effective:{endpoints:[{method:'GET',path:'/orders/{id}',handler:'OrderController.get',file:'OrderController.java',line:42}]}}));
  const app=require('../server').start({port:0});
  await new Promise(r=>app.once('listening',r));
  const browser=await require('playwright').chromium.launch();
  const page=await browser.newPage({viewport:{width:1360,height:840}});
  let session;
  const tools=require('../lib/tools');
  t.after(async()=>{
    if(session)await tools.call('api_browser_close',{session});
    await browser.close();app.close();site.close();
    await require('../lib/isolate').stop();await require('../lib/observations').close();await require('../lib/state-store').close();
    fs.rmSync(home,{recursive:true,force:true});
  });
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(20000);
  const ready=async()=>{
    await page.locator('body[aria-busy]').waitFor({state:'detached'});
    assert.equal(await page.locator('#status.error').count(),0,await page.textContent('#status'));
  };
  await page.goto('http://127.0.0.1:'+app.address().port+'/browser');
  await page.fill('#url',url+'/login');
  await page.click('#address .primary');await ready();
  session=new URL(page.url()).searchParams.get('session');
  assert.ok(session);
  await page.click('#interact');
  const box=await page.locator('[title="Details"]').evaluate(b=>[parseFloat(b.style.left),parseFloat(b.style.top),parseFloat(b.style.width),parseFloat(b.style.height)]);
  const screen=await page.locator('#screen').boundingBox();
  await page.mouse.click(screen.x+(box[0]+box[2]/2)*screen.width/100,screen.y+(box[1]+box[3]/2)*screen.height/100);
  await ready();
  assert.equal(await page.inputValue('#url'),url+'/detail');
  await page.click('#inspect');await page.click('.box[title="Paid"]');
  assert.match(await page.textContent('#panel'),/OrderController.get/);
  assert.match(await page.textContent('#panel'),/\/order\/state/);
  if(process.env.DT_INSPECTOR_SCREEN_DIR){
    for(const width of [1360,390]){
      await page.setViewportSize({width,height:840});
      await page.screenshot({path:path.join(process.env.DT_INSPECTOR_SCREEN_DIR,width+'.png'),fullPage:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
    await page.setViewportSize({width:1360,height:840});
  }
  await page.click('#save');await ready();
  await page.click('.box[title="Paid"]');
  await page.getByText('Trace to database').click();await ready();
  const traceUrl=await page.getByText('Open database trace',{exact:false}).getAttribute('href');
  const graph=require('../lib/ui-trace').retained(new URL(traceUrl,page.url()).searchParams.get('result'));
  assert.ok(graph.state.image.data);assert.equal(graph.counts.services,1);
  assert.ok(graph.gaps.some(g=>g.kind==='analysis-missing'));
  const saved=new URL(await page.locator('#receipt a').getAttribute('href'),page.url()).searchParams.get('saved');
  const result=await tools.call('code',{code:`return await tools.api_browser_inspect({saved:"${saved}",details:true});`});
  assert.equal(result.ok,true,result.error);
  assert.ok(result.returned.pages.some(p=>p.links.includes(url+'/detail')));
  assert.equal(result.returned.fields.find(f=>f.text==='$1,250.50').matches[0].pointer,'/order/total');
  assert.doesNotMatch(JSON.stringify(result.returned),/fixture-secret|sensitive-field|token=hidden/);
  await page.click('[data-panel="network"]');
  await page.getByText('Edit as mock').first().click();await ready();
  await page.fill('#rules',(await page.inputValue('#rules')).replace('Paid','Refunded'));
  await page.click('#apply');await ready();
  const before=hits;
  await page.click('#address .primary');await ready();
  assert.equal(hits,before);
  assert.match(await page.textContent('#panel'),/1 hits/);
  await page.click('[title="Refunded"]');
  assert.match(await page.textContent('#panel'),/Mock · GET/);
  await page.click('[data-panel="mocks"]');await page.click('#clear');await ready();
  await page.click('#address .primary');await ready();
  assert.equal(hits,before+1);
  assert.equal(await page.locator('[title="Paid"]').count(),1);
  assert.deepEqual(errors,[]);
});
