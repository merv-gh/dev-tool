const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-inspector-'));
Object.assign(process.env,{DT_HOME:home,DT_STATE_BACKEND:'legacy',DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_PASSPORTS_DIR','DT_TOOLS'])delete process.env[key];
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false}}));
const A=require('../lib/access'),C=require('../lib/api-client'),P=require('../lib/browser-page'),I=require('../lib/browser-inspector');
const T=require('../lib/tools');
const origin='https://shop.example';
const field=text=>({text,rect:[5,5,45,20]});
const response=(id,value)=>({id,response:{body:{kind:'json',value}}});
const png={mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
test.after(async()=>{
  await require('../lib/isolate').stop();await require('../lib/observations').close();await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});

test('visible values retain ambiguity, escaped JSON pointers, numeric formatting and gaps',()=>{
  const results=I.match(['PAID','5,200.00 USD','Order 42','missing','[redacted]','false'].map(field),[
    response('a',{'a/b~c':[{status:'paid',value:5200,visible:false}]}),
    response('b',{other:'Paid',order:42,token:'[redacted]'})],[]);
  assert.deepEqual(results[0].matches.map(m=>[m.exchange,m.pointer]),[['b','/other'],['a','/a~1b~0c/0/status']]);
  assert.equal(results[1].matches[0].via,'number');
  assert.equal(results[2].matches[0].pointer,'/order');
  assert.deepEqual(results[3].matches,[]);assert.deepEqual(results[4].matches,[]);
  assert.equal(results[5].matches[0].pointer,'/a~1b~0c/0/visible');
  const gaps=[];
  const [common]=I.match([field('1')],[response('a',Array(25100).fill(1))],gaps);
  assert.equal(common.matches.length,8);assert.ok(common.more);assert.equal(gaps[0].kind,'field-index-limit');
});

test('direct URL map excludes sensitive query keys, fragments and unsupported protocols',()=>{
  for(const u of ['javascript:1','data:text/plain,x','https://foo:bar@test/',origin+'?%74oken=abc',origin+'#access_token=secret',origin+'#/path?password=x'])assert.equal(I.direct(u),null);
  assert.equal(I.direct(origin+'/#/users/1?tab=orders'),origin+'/#/users/1?tab=orders');
});

test('real PNG and snapshot are private, paged, readable via code mode and expire together',async()=>{
  let saved;
  const actor={multiUser:true,principalId:'test',storyId:'one',role:'admin'};
  await A.run(actor,async()=>{
    saved=I.store(png,{fields:I.match([field('a'),field('b')],[response('abc',{field:'b'})],[]),network:[{id:'abc'}],pages:[]});
    assert.equal(fs.statSync(saved.file).mode&0o777,0o600);
    assert.deepEqual(fs.readFileSync(saved.file),Buffer.from(png.data,'base64'));
    assert.equal((await I.inspect({saved:saved.id,limit:1})).nextOffset,1);
    const r=await T.call('code',{code:`return await tools.api_browser_inspect({saved:"${saved.id}",q:"/field"});`});
    assert.equal(r.ok,true,r.error);assert.equal(r.returned.fields[0].text,'b');
    assert.equal(r.returned.network[0].id,'abc');assert.ok(!r.returned.image);
    assert.equal(I.load(saved.id,true).image.data,png.data);
    assert.throws(()=>I.load('../outside',true),/Invalid/);
  });
  A.run({...actor,storyId:'two'},()=>assert.throws(()=>I.load(saved.id,true),/unavailable/));
  A.run(actor,()=>{
    for(let i=0;i<51;i++)I.store(png);
    assert.throws(()=>I.load(saved.id,true),/expired/);
    assert.equal(fs.readdirSync(path.dirname(saved.file)).length,50);
  });
});

test('fixed adapter applies only the exact verb, URL and resource type. Rule data cannot become code',async()=>{
  const url=origin+'/api?x=3',page={route:async(_,fn)=>{page.handle=fn;},unroute:async(_,fn)=>{assert.equal(fn,page.handle);delete page.handle;}};
  const json=JSON.parse('{"__proto__":{"bad":1},"value":"\\\"}); throw Error(1); //"}');
  const run=rules=>require('node:vm').runInNewContext(P.code(P.intercept,rules))(page);
  await run([{url,method:'POST',json,status:202,hits:0}]);
  const handle=(method='POST',target=url,type='fetch')=>page.handle({request:()=>({method:()=>method,url:()=>target,resourceType:()=>type,headers:()=>({})}),fallback:()=>null,fulfill:r=>r,abort:()=>false});
  assert.equal(await handle('GET'),null);assert.equal(await handle('POST',url+'1'),null);
  assert.equal(await handle('POST',url,'document'),null);
  const r=await handle();assert.equal(r.status,202);assert.deepEqual(JSON.parse(r.body),json);
  assert.equal((await P.counts(page)).hits[0],1);
  await run([{url,method:'POST',block:true,hits:0}]);assert.equal(await handle(),false);
  await run([]);assert.equal(page.handle,undefined);
});

test('session scope, screenshot tool, field after manual drain, synthetic provenance and mock validation',async()=>{
  const browser=require('../lib/browser-mcp'),previous=browser.session;
  const entries=[{request:{url:origin+'/only-mocked'},response:{status:200,headers:{'x-dt-mock':'synthetic'},body:{state:'Paid'}}}];
  browser.session=()=>({
    tools:async()=>[{name:'browser_run_code_unsafe'}],close:async()=>{},
    call:async(name,args)=>{
      if(name==='browser_take_screenshot')return {imageData:[png]};
      assert.equal(name,'browser_run_code_unsafe');
      if(args.code===C.captureRead)return {text:JSON.stringify({entries:entries.splice(0)})};
      if(args.code===C.captureInstall)return {text:'{}'};
      return {text:JSON.stringify({url:origin+'/orders',fields:[field('Paid')],links:[origin+'/next',origin+'?token=bad'],width:640,height:480})};
    }
  });
  let session;
  try{
    ({session}=await T.call('api_browser_open',{}));
    await assert.rejects(A.run({storyId:'other'},()=>C.browserAction({session,action:'scroll',args:{delta:2}})),/story/);
    await assert.rejects(C.browserAction({session,action:'insert',args:{text:'x',code:'x'}}),/Invalid argument/);
    const capture=await C.browserCapture({session});
    assert.ok(capture.exchanges[0].source.mock);
    assert.equal(require('../lib/routes').list({q:'only-mocked'}).length,0);
    const info=await T.call('api_browser_inspect',{session,details:true});
    assert.deepEqual(info.pages[0].links,[origin+'/next']);
    assert.equal(info.fields[0].matches[0].exchange,capture.exchanges[0].id);
    assert.ok(info.network[0].mock);
    assert.ok(fs.existsSync((await T.call('api_browser_screenshot',{session})).file));
    for(const rule of [{url:origin},{url:'file:///tmp/x',json:{}},{url:origin,json:1,block:true},{url:origin,status:204,json:1}]){
      await assert.rejects(T.call('api_browser_mock',{session,rules:[rule]}));
    }
    await assert.rejects(T.call('api_browser_trace',{url:origin,exchange:info.network[0].id,pointer:'/absent'}),/unavailable/);
  }finally{if(session)await C.browserClose({session});browser.session=previous;}
});

test('one selected response pointer reaches the retained Joern entry and catalog column, without replay or SQL',async t=>{
  const sha='a'.repeat(40);
  const analysis={id:'retained-orders',repo:'P/orders',sha};
  const passport={env:'dev',service:'orders',repo:{project:'P',repo:'orders',sha},effective:{endpoints:[
    {method:'GET',path:'/orders/{id}',handler:'Orders.get',file:'Orders.java',line:4}
  ]}};
  t.mock.method(require('../lib/routes'),'resolver',()=>()=>({path:'/orders/<id>',status:'matched',candidates:[
    {service:'orders',method:'GET',path:'/orders/{id}',where:'Orders.java:4',handler:'Orders.get'}
  ]}));
  t.mock.method(require('../lib/passport'),'load',()=>passport);
  t.mock.method(require('../lib/semantic-code'),'list',()=>({analyses:[analysis]}));
  t.mock.method(require('../lib/semantic-code'),'load',()=>analysis);
  t.mock.method(require('../lib/semantic-query'),'query',async(args,analyses)=>{
    assert.deepEqual(args.from,{kind:'method',file:'Orders.java',line:4});
    assert.equal(analyses[0].id,analysis.id);
    return {flowMap:{entries:['entry'],nodes:[{id:'entry',kind:'entry',file:'Orders.java',line:4,ports:['read']}],edges:[],
      ports:[{id:'read',portType:'db-read',boundary:{db:'orders',table:'sales.orders',columns:['status']}}]}};
  });
  t.mock.method(require('../lib/pgindex'),'describe',(_,name)=>name==='orders:sales.orders'?
    [{db:'orders',object:'sales.orders',kind:'table',columns:[{name:'status',type:'text'}]}]:[]);
  const e=C.importExchanges({request:{url:origin+'/orders/42'},response:{status:200,body:{order:{status:'Paid'}}}}).exchanges[0];
  const [fieldHit]=I.match([field('Paid')],[e],[]);
  const {exchange,pointer}=fieldHit.matches[0];
  let result=await T.call('api_browser_trace',{url:origin+'/detail',exchange,pointer});
  if(result.state==='running')result=await T.call('ui_trace',{job:result.job,waitMs:5000});
  assert.equal(result.counts?.fields,1,JSON.stringify(result));
  const graph=require('../lib/ui-trace').retained(result.view.split('/').pop());
  assert.equal(graph.nodes.find(n=>n.kind==='column').column,'status');
  assert.equal(graph.proof.fieldValues,'unverified');
  assert.match(graph.title,/\/order\/status/);
});
