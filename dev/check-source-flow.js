// Browser regression for the built-in Joern views, including narrow Open WebUI embeds.
const os=require('node:os');
const fs=require('fs'), assert=require('node:assert/strict');
process.env.DT_HOME=fs.mkdtempSync(os.tmpdir()+'/dt-browser-');
fs.writeFileSync(process.env.DT_HOME+'/config.json',JSON.stringify({envs:{dev:{}},bitbucket:{url:'https://git.example.test/scm'}}));
const V=require('../lib/views'),{chromium}=require('playwright');
const code=(service,file,name,line)=>({service:service==='starter'?undefined:service,library:service==='starter',repo:'SHOP/'+service,revisionKey:'SHOP/'+service+'@r1',file:'src/main/java/order/'+file+'.java',line,name,sha:(service==='starter'?'b':'a').repeat(40),kind:'method'});
const nodes=[
 {kind:'port',portType:'http-ingress',boundary:{method:'POST',path:'/orders'}},
 code('orders','OrderController','createOrder',13),code('orders','OrderService','submit',23),
 code('starter','OrderHandler','process',9),code('starter','OrderHandler','publish',10),
 {kind:'port',portType:'kafka-produce',boundary:{topic:'order.created'}},
 code('billing','InvoiceHandler','consume',33),code('billing','InvoiceStore','insert',58),
 {kind:'port',portType:'db-write',boundary:{schema:'sales',table:'invoices'}}
];
const path={kind:'call-reachability',proof:{status:'static-candidate'},nodes};
const d={operation:'paths',mode:'reachability',analyses:[],proof:path.proof,results:[path,{...path,nodes:nodes.slice(0,6)}],gaps:[{kind:'dispatch-runtime-unknown',detail:'Spring bean selection is unverified.'}]};
const trace={operation:'trace',assessment:{status:'single-revision'},sides:[{side:'current',analysis:{id:'a',repo:'SHOP/orders',sha:'a'.repeat(40)},data:{paths:[path],status:'static-candidates'},control:{paths:[],status:'not-requested'},gaps:[]}],request:{arguments:{}},reading:[],gaps:[]};
(async()=>{
const browser=await chromium.launch();
try{
const page=await browser.newPage({viewport:{width:1180,height:840}});
const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
for(const [view,data] of [['semantic-analysis',d],['semantic-path-trace',trace],['semantic-flow-map',V.get('semantic-flow-map').sample]]){
 const html=V.render(view,data,{title:'Order processing · illustrative path',publicUrl:'http://localhost:4000'},{metaCsp:true});
 await page.goto('about:blank');await page.setContent(html);
 assert.ok(await page.locator('.sf-group').count()>0,view);
 if(view==='semantic-analysis'){
  assert.deepEqual(await page.locator('.sf-col').evaluateAll(cols=>cols.map(c=>c.dataset.kind)),['REST','Service','Library','Kafka','Service','Postgres']);
  await page.locator('.sf-class').nth(2).click({timeout:2000});
  const [git,local]=await page.locator('.sf-links a').evaluateAll(as=>as.map(a=>a.href));
  assert.ok(git.includes('/repos/starter/')&&git.endsWith('b'.repeat(40)+'#9'));
  assert.ok(decodeURIComponent(local).includes('SHOP/starter@r1'));
  await page.locator('.sf-chart').press('ArrowRight');assert.match(await page.locator('.sf-inspected').textContent(),/publish/);
  await page.locator('.sf-step').last().click();
  if(process.argv[2])await page.screenshot({path:process.argv[2]});
  await page.locator('.sf-levels button').first().click();assert.equal(await page.locator('.sf-class').count(),0);
  await page.locator('.sf-select').selectOption('1');assert.equal(await page.locator('.sf-group').count(),4);
 }
 await page.setViewportSize({width:375,height:720});await page.locator('.sf-levels button').last().click({timeout:2000});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(view!=='semantic-flow-map'){
    const jump=page.locator('.sf-index button').last();await jump.click({timeout:2000});
    assert.ok(await page.locator('.sf-chart').evaluate(el=>el.scrollLeft>0));
 }
 await page.setViewportSize({width:1180,height:840});
}
await page.goto('about:blank');
// Exercise a sequence with repeated locators, service re-entry and deep callbacks.
const long=Array.from({length:400},(_,i)=>{
 const svc=Math.floor(i/20)%2?'starter':'orders';
 return {...code(svc,'Handler'+(Math.floor(i/5)%4),'process',i+10),callDepth:Math.floor(i/4)};
});
const sequence={...path,nodes:long};
await page.setContent(V.render('semantic-analysis',{...d,results:[sequence]}, {},{metaCsp:true}));
const chart=page.locator('.sf-chart');
assert.equal(await page.locator('.sf-group').count(),20);
await page.locator('.sf-levels button').last().click();
assert.equal(await page.locator('.sf-step').count(),400);
await chart.press('End');
assert.ok(await chart.evaluate(el=>{
 const label=el.querySelector('.sf-col:last-child .sf-group strong').getBoundingClientRect();
 return label.left>=el.getBoundingClientRect().left && label.right<=el.getBoundingClientRect().right;
}));
assert.match(await page.locator('.sf-inspected').textContent(),/Call depth 99.*:409/);
assert.match(await page.locator('.sf-links a').first().getAttribute('href'),/starter.*#409$/);
await page.locator('[data-frame="class-395"]').click();
assert.equal(await page.locator('.sf-step').count(),395);
assert.match(await page.locator('.sf-inspected').textContent(),/:409/);
await chart.press('Home');
assert.match(await page.locator('.sf-inspected').textContent(),/:10/);
await page.setViewportSize({width:375,height:720});
await page.locator('.sf-slider').fill('201');
assert.match(await page.locator('.sf-links a').first().getAttribute('href'),/orders.*#210$/);
await chart.press('ArrowRight');
assert.match(await page.locator('.sf-links a').first().getAttribute('href'),/orders.*#211$/);
assert.ok(await chart.evaluate(el=>{
 const frame=el.querySelector('[aria-current=true]').getBoundingClientRect(),box=el.getBoundingClientRect();
 return frame.left>=box.left && frame.right<=box.right && document.documentElement.scrollWidth<=innerWidth;
}));
await page.locator('.sf-overview button').last().click();
assert.match(await page.locator('.sf-inspected').textContent(),/:409/);
await page.goto('about:blank');
await page.setContent('<section id="ar-dossier"></section>');
for(const script of ['source-flow','architecture-dossier'])await page.addScriptTag({path:'web/'+script+'.js'});
await page.evaluate(()=>{
 const nodes=[{id:'m',name:'save',locator:{repo:'P/orders',file:'Store.java',line:9}},
   {id:'pg',name:'sales.orders',kind:'table',boundary:{kind:'table',target:'sales.orders'}}];
 const paths=[{id:'path',nodes:['m','pg'],boundary:'pg',proof:{status:'candidate'}}];
 const flows=[{id:'one',title:'Save',nodes:['m'],paths}];
 const queries=[{flow:'one',path:'path',view:'https://tools.example.test/show/query',paths:[]}];
 window.dtServiceDossier.render({dossier:{identity:{},coverage:{},connections:[],requirements:[],
   entries:[],code:{nodes,flows},semantic:{queries}}},()=>{});
});
assert.equal(await page.locator('.sf-col').last().getAttribute('data-kind'),'Postgres');
assert.equal(await page.locator('.ar-dossier-path a').getAttribute('href'),'https://tools.example.test/show/query');
assert.deepEqual(errors,[]);
process.stdout.write(JSON.stringify({views:4,sequence:400,maxDepth:99,passed:true})+'\n');
}finally{await browser.close();fs.rmSync(process.env.DT_HOME,{recursive:true,force:true});}
})()
