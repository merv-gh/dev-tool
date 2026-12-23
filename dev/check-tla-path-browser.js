// Exercise the real inline response in an opaque sandbox, without a Joern worker.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'dt-tla-demo-'));
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_RATE_PER_SEC:'0'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{demo:{}}}));
const server = require('../server').start({port:0,host:'127.0.0.1'});

async function run(){
  await require('node:events').once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const response=await fetch(base+'/oapi/tla_path',{method:'POST',headers:{'content-type':'application/json'},body:'{"demo":true}'});
  assert.equal(response.headers.get('content-disposition'),'inline');
  const location=new URL(response.headers.get('location'));
  assert.equal(location.searchParams.get('embed'),'1');
  const [kind,result]=await response.json();
  assert.equal(kind,'embed'); assert.equal(result.effectSites,3);
  if(process.argv[4]){
    const full=await fetch(base+location.pathname);
    assert.ok(full.ok);
    fs.writeFileSync(process.argv[4],await full.text());
  }
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({viewport:{width:1080,height:840}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    const host=require('node:http').createServer((req,res)=>res.end('<iframe sandbox="allow-scripts allow-downloads" style="border:0;width:100%;height:800px" src="'+base+location.pathname+location.search+'"></iframe>'));
    host.listen(0,'127.0.0.1');
    await require('node:events').once(host,'listening');
    try {await page.goto('http://127.0.0.1:'+host.address().port);} finally {host.close();}
    const frame=page.frameLocator('iframe'), stage=frame.locator('#tp-stage');

    const mode=name=>frame.locator('[data-mode="'+name+'"]').click();
    await frame.locator('.inline-result[open] #tp-plot svg').waitFor();
    assert.equal(await frame.locator('[data-block]').count(),4);
    await mode('data');
    assert.equal(await frame.locator('#tp-field option').count(),6);
    await mode('effects');
    assert.equal(await frame.locator('#tp-plot [data-go]').count(),3);
    await mode('map');
    await frame.locator('.inline-result[open] .ecs-canvas .shell').waitFor();
    await page.waitForTimeout(500);
    if(process.argv[2]) await frame.locator('.inline-result').screenshot({path:process.argv[2]});
    const nodes=stage.locator('[data-node-color]');
    assert.equal(await nodes.count(),7);
    assert.equal(await stage.locator('.edge-line[marker-end]').count(),6);
    const rows=frame.locator('.action');
    assert.equal(await rows.count(),7);
    assert.equal(await frame.locator('.action[open]').count(),0);
    await nodes.filter({hasText:'Step0'}).click();
    await stage.locator('[data-node-color]').nth(11).waitFor();
    await rows.first().getByText('Validate cart',{exact:true}).last().waitFor();
    await rows.first().locator('.run summary').last().click();
    assert.equal(await rows.first().locator('.run[open]').count(),1);
    await stage.getByText('Validate cart',{exact:true}).waitFor({state:'hidden'});
    assert.equal(await nodes.count(),10);
    if(process.argv[3]) {
      await page.waitForTimeout(500);
      await frame.locator('.inline-result').screenshot({path:process.argv[3]});
    }
    await frame.getByText('Expand code',{exact:true}).click();
    assert.equal(await frame.locator('.action[open]').count(),4);
    await frame.getByText('Collapse all',{exact:true}).click();
    assert.equal(await frame.locator('.action[open]').count(),0);
    await frame.locator('#tp-model summary').click();
    assert.match(await frame.locator('#tp-spec').innerText(),/Step6 ==/);
    const downloaded=page.waitForEvent('download');
    await frame.locator('#tp-tla').click();
    assert.equal((await downloaded).suggestedFilename(),'LogicModel.tla');
    await page.setViewportSize({width:390,height:840});
    await page.emulateMedia({colorScheme:'dark'});
    await stage.locator('.shell[data-theme=dark]').waitFor();
    assert.ok(await frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth));
    // Admin previews can use a sandboxed srcdoc with no secure context.
    const preview=await browser.newPage();
    preview.on('pageerror',e=>errors.push(e.message));
    await preview.setContent('<iframe sandbox="allow-scripts"></iframe>');
    const embedded=await fetch(base+location.pathname+location.search);
    assert.ok(embedded.ok);
    await preview.locator('iframe').evaluate((iframe,html)=>{iframe.srcdoc=html;},await embedded.text());
    await preview.frameLocator('iframe').locator('[data-mode="map"]').click();
    await preview.frameLocator('iframe').locator('#tp-stage [data-node-color]').nth(6).waitFor({timeout:5000});
    const incoming=await fetch(base+'/oapi/tla_path',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({lens:'effects',steps:['kafka: consume orders.paid','postgres: read orders','kafka: publish shipped']})});
    assert.equal(incoming.headers.get('content-disposition'),'inline');
    const url=new URL(incoming.headers.get('location'));
    await preview.locator('iframe').evaluate((iframe,html)=>{iframe.srcdoc=html;},await (await fetch(base+url.pathname+url.search)).text());
    const flow=preview.frameLocator('iframe').locator('#tp-plot');
    await flow.getByRole('button',{name:/Kafka → Entry.*orders.paid/}).waitFor();
    assert.deepEqual(await flow.locator('[data-direction]').evaluateAll(els=>els.map(e=>e.dataset.direction)),['in','in','out']);
    assert.deepEqual(errors,[]);
    console.log('Verified inline demo, code and package toggles, TLA+ download and narrow dark layout.');
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  server.close();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});
});
