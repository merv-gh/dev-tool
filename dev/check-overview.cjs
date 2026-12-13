// Local Bitbucket-shaped file remote, actual workspace, Maven and JaCoCo.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ov-'));
const maven=process.env.DT_TEST_MAVEN||'mvn',javaHome=process.env.JAVA_HOME;
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
function put(file,data){
  file=path.join(home,file);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(data));
}
put('config.json',{envs:{dev:{}},bitbucket:{url:'file://'+home},tests:{maven,javaHome},scripts:{starters:false}});
async function main(){
  const CI=require('../lib/codeindex'),W=require('../lib/workspace');
  const src=path.join(home,'scm/shop/orders.git');
  fs.cpSync(path.join(__dirname,'../test/fixtures/lombok-service'),src,{recursive:true});
  const git=(...args)=>execFileSync('git',args,{cwd:src,encoding:'utf8'}).trim();
  git('init','-q','-b','main');git('add','.');git('-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','-qm','Baseline');
  const sha=git('rev-parse','HEAD');
  CI.build(path.join(__dirname,'../test/fixtures/spring-reactor/common'),'LIB/audit',{project:'LIB',repo:'audit',sha:'rev'});
  CI.build(src,'SHOP/orders',{project:'SHOP',repo:'orders',ref:'main',sha,service:'orders',libs:[{index:'LIB/audit',artifactId:'audit'}]});
  for(const [service,effective] of Object.entries({
    notifications:{consumes:[{topic:'orders.audit',file:'Notify.java',line:9}]},
    'ledger.invalid':{endpoints:[{method:'POST',path:'/record',file:'Payment.java',line:7}]},
    fulfillment:{tables:[{table:'orders',access:'read',file:'Ship.java',line:21}]}
  }))put('passports/'+service+'/passport.json',{service,repo:{project:'SHOP',repo:service},env:'dev',effective});
  put('cache/dev/consul.json',{syncedAt:new Date().toISOString(),services:{orders:{instances:[{status:'passing'}]},notifications:{instances:[{status:'warning'},{status:'passing'}]}}});
  const server=require('../server').start({port:0,host:'127.0.0.1'});
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1380,height:900}});
    page.on('pageerror',e=>console.error(e.message));
    const detail=page.locator('#ovDetail');
    await page.goto('http://127.0.0.1:'+server.address().port+'/admin#overview');
    await page.waitForFunction(()=>document.querySelector('#ovStatus')?.textContent.includes('checked'));
    await page.locator('.ov-row').filter({hasText:'SHOP/orders'}).click();
    for(const text of ['Library candidate','REST','Kafka','Postgres','Passing'])assert.ok((await detail.innerText()).includes(text),text);
    await page.locator('[data-op=open]').click();
    await page.waitForFunction(()=>document.querySelector('.ov-result')?.textContent&&!document.querySelector('#ovReload').disabled);
    assert.match(await detail.innerText(),/Workspace ready/);
    const [ws]=W.list();
    W.write(ws.id,'src/main/java/demo/Quote.java',{edits:[{find:'return subtotal;',replace:'return Math.max(0, subtotal);'}]});
    await page.locator('[data-op=test]').click();
    await page.waitForFunction(()=>!document.querySelector('#ovReload').disabled,null,{timeout:240000});
    const result=await page.locator('.ov-result').innerText();
    assert.match(result,/passed/);assert.match(result,/changed executable lines/);
    await page.locator('[data-op=coverage]').click();
    await page.waitForFunction(()=>!document.querySelector('#ovReload').disabled);
    assert.match(await detail.innerText(),/Retained diff coverage.*\n.*changed executable lines/);
    await page.setViewportSize({width:390,height:840});
    assert.equal(await page.evaluate(()=>document.body.scrollWidth),390);
    await detail.getByRole('button',{name:/notifications/}).click();
    assert.equal(await detail.locator('h3').innerText(),'notifications');
    console.log(JSON.stringify({result,connectionNavigation:true,mobile:true}));
  }finally{await browser.close();server.close();await require('../lib/isolate').stop();await require('../lib/state-store').close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(home,{recursive:true,force:true}));
