const {deepStrictEqual: equal, ok} = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');
const {direct,related,topic,retired,edge,data,current,previous} = require('./fixtures.cjs');

// Compare semantic answers. Do not compare implementation-generated IDs, prose or clocks.
module.exports = async function contracts({call,worker,fixture,check,restart}) {
  const {id,config,save} = fixture;
  const search = args => call('catalog_search',args);
  const read = (args,as) => call('result_read',{id,...args},as);
  const denied = async (promise,pattern) => {
    try { await promise; }
    catch (e) {
      ok(e.rejection && pattern.test(e.message),'Wrong rejection: '+e.message);
      return 'rejected';
    }
    return 'accepted';
  };
  const reject = (label,fn,pattern) => check(label,'rejected',()=>denied(fn(),pattern));
  const forbidden = /401|403|unauthorized|forbidden|principal|denied|not available|not allowed|allowed value|enum|administrator/i;
  const privateData = /unavailable|not found|no workspace|unknown workspace|not available|different story|expired/i;
  const find = async (q,env,as) => {
    const v = await call('find',{q,env},as);
    return v.result ?? v;
  };
  for (const account of ['anonymous','expired','disabled'])
    await reject('identity/'+account,()=>find('parcel','indexed',{account}),forbidden);
  await check('identity/reader discovery',['find'],async()=> (await call(null,{},{account:'reader'})).map(t=>t.name));
  await reject('identity/story pin',()=>find('parcel','indexed',{account:'bound',story:'other'}),/story|403/i);
  await check('identity/bound user',[topic],()=>find('kafka: parcel','indexed',{account:'bound'}));
  await check('identity/default permitted env',[topic],()=>find('kafka: parcel',undefined,{account:'reader'}));
  await reject('identity/explicit env',()=>find('internal','private'),forbidden);
  await reject('identity/other tool',()=>call('test_targets',{},{account:'reader'}),forbidden);
  await reject('identity/admin tool',()=>call('catalog_manage',{env:'indexed',action:'list'}),forbidden);
  await check('identity/admin can list',2,async()=>{
    const v = await call('catalog_manage',{env:'indexed',action:'list'},{account:'admin'});
    return (v.result ?? v).length;
  });

  for (const env of ['indexed','stream']) {
    for (const [q,expect] of [
      ['parcel',[direct,topic,related]], ['PG: CITTÀ',[direct]], ['kafka: sent',[topic]],
      ['pg: parcel id',[direct,related]], ['pg: parcel\tid',[direct,related]]
    ]) await check(env+'/'+JSON.stringify(q),expect,()=>find(q,env));
    await check(env+'/no match',[],async()=> (await search({env,q:'absent'})).results);
    await check(env+'/limited',[direct],async()=> (await search({env,q:'parcel',limit:1})).results.map(x=>x.line));
    await reject(env+'/unknown generation',()=>search({env,generation:'missing'}),/generation|retained/i);
  }
  await check('stream/last unterminated line',['es box60 1: label'],()=>find('box60','stream'));
  await check('stream/explicit page size',60,async()=> (await search({env:'stream',q:'box',limit:60})).results.length);
  await check('stream/zero uses schema default',50,async()=> (await search({env:'stream',q:'box',limit:0})).results.length);
  await check('stream/incomplete',[false,null],async()=>{
    const v=await search({env:'stream',q:'box',limit:2});
    return [v.complete,v.nextCursor];
  });
  await check('indexed/only sqlite search',[topic],async()=> (await search({env:'archive',q:'sent'})).results.map(x=>x.line));
  await check('indexed/only sqlite find',[topic],()=>find('sent','archive'));
  await check('indexed/history',[{line:retired}],async()=> (await search({generation:previous})).results);
  await check('indexed/next-line character',[],async()=> (await search({q:'parcel\u0085id'})).results);
  let cursor;
  await check('indexed/first page',[current,false,direct],async()=>{
    const p = await search({q:'parcel',limit:1});
    ok(p.nextCursor); cursor=p.nextCursor;
    return [p.generation,p.complete,p.results[0].line];
  });
  await check('indexed/cursor matches v1',true,()=>{
    const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(['indexed','parcel','','users'])).digest('hex');
    return cursor===Buffer.from(JSON.stringify({generation:current,query:hash,rank:0,id:3})).toString('base64url');
  });
  await check('indexed/continue across ranks',[[topic,related],true,null],async()=>{
    ok(cursor);
    const p = await search({q:'parcel',cursor,limit:2});
    return [p.results.map(x=>x.line),p.complete,p.nextCursor];
  });
  await reject('indexed/change query',()=>search({q:'città',cursor}),/cursor/i);
  await reject('indexed/change generation',()=>search({q:'parcel',cursor,generation:previous}),/cursor/i);
  for (const [object,direction,expect] of [['billing:shop.parcel','users',[edge]],['parcel','users',[edge]],
    ['freight','uses',[edge]],['other:parcel','users',[]]]) {
    await check('indexed/usage '+object,expect,async()=> (await call('catalog_usage',{object,direction})).results);
  }

  await check('result/v1 continuation',new TextDecoder().decode(Buffer.from(JSON.stringify(data)).subarray(12,140),{stream:true}),async()=>{
    const hash=require('node:crypto').createHash('sha256').update(id+'\0').digest('hex');
    const cursor=Buffer.from(JSON.stringify({hash,offset:12})).toString('base64url');
    return (await read({cursor,max_bytes:128})).text;
  });
  await check('result/empty summary',{count:0,sum:0,min:null,max:null,avg:null},async()=>
    (await read({aggregate:'summary',field:'n',where:{n:700}})).value);
  await check('result/page source partial','partial',async()=>(await read({all:true})).sourceCoverage.status);
  await check('result/whole',data,async()=> (await read({all:true})).value);
  await check('result/escaped pointer',data['a/b']['~'],async()=> (await read({path:'/a~1b/~0',all:true})).value);
  await check('result/utf8 pages',JSON.stringify(data),async()=>{
    let text='',cursor;
    do {
      const p=await read({cursor,max_bytes:128});
      equal(p.startByte,Buffer.byteLength(text));
      ok(Buffer.byteLength(p.text)<=128 && p.text.length>0);
      text+=p.text; cursor=p.nextCursor;
      ok(text.length<=JSON.stringify(data).length);
    } while (cursor);
    return text;
  });
  for (const [aggregate,value] of Object.entries({sum:3,min:-2,max:4,avg:1,count:3,
    summary:{count:3,sum:3,avg:1,min:-2,max:4}})) {
    await check('result/'+aggregate,[value,true,false],async()=>{
      const v=await read({aggregate,field:aggregate==='count'?undefined:'n'});
      return [v.value,v.retainedComplete,v.sourceComplete];
    });
  }
  await check('result/project',[{key:'東'},{key:null}],async()=> (await read({fields:['key'],where:{paid:true}})).value);
  await check('result/exact type',0,async()=> (await read({where:{key:2},aggregate:'count'})).value);
  await check('result/null match',1,async()=> (await read({where:{key:null},aggregate:'count'})).value);
  await reject('result/foreign story',()=>read({all:true},{story:'other'}),privateData);
  await reject('result/foreign principal',()=>read({all:true},{account:'peer'}),privateData);
  await reject('result/absent field',()=>read({fields:['absent']}),/missing|absent/i);
  await reject('result/non numeric',()=>read({field:'key',aggregate:'sum'}),/number|numeric/i);
  await reject('result/count with field',()=>read({field:'n',aggregate:'count'}),/omit|count/i);
  await reject('result/fields plus sum',()=>read({fields:['n'],field:'n',aggregate:'sum'}),/aggregate|fields/i);

  const targets = as => call('test_targets',{},as);
  await check('execution/default available',true,async()=>{
    const v=await targets();
    return v.targets.some(t=>t.id===(v.defaultTarget??'local') && t.available);
  });
  await check('execution/no draft',false,async()=> (await targets()).targets.some(t=>t.id==='draft' && t.available));
  if (worker) {
    await check('worker/default for second authorized user',true,async()=>{
      const v=await targets({account:'peer'});
      return v.targets.some(t=>t.id===v.defaultTarget && t.available);
    });
    await check('worker/explicit grant',false,async()=> (await targets()).targets.find(t=>t.id==='restricted').available);
    await check('worker/no host postgres',false,async()=> (await targets()).targets.find(t=>t.id==='scratch').available);
    await reject('worker/unsupported postgres probe',()=>call('test_targets',{probe:'scratch',profile:'node'}),/postgres|host mode/i);
    await check('worker/readiness',true,async()=> (await call('test_targets',{probe:'bench',profile:'node'})).probe.ready);
  }
  let workspace,job,view;
  await check('execution/create',true,async()=>{
    workspace=(await call('workspace_create',{name:'cargo-check'})).id;
    return !!workspace;
  });
  const run = async args => {
    ok(workspace);
    let response = await call('test_run',{workspace,...args});
    for (let i=0;response.job && !response.outcome && i<40;i++) {
      await delay(250);
      response=await call('test_run',{job:response.job});
    }
    return response;
  };
  if (worker) {
    await reject('worker/no laptop',()=>run({target:'local'}),/worker|laptop/i);
    await reject('worker/restricted',()=>run({target:'restricted'}),forbidden);
  }
  for (const pass of [true,false]) {
    const file=pass?'addition.test.cjs':'difference.test.cjs';
    const content="require('node:test')('arithmetic',()=>require('node:assert/strict').equal(6*7,"+(pass?42:40)+"))";
    await check('execution/'+(pass?'green':'red'),[pass?'passed':'failed',1],async()=>{
      const result=await run({tests:[file],files:[{path:file,content,expected_revision:null}]});
      if (pass) ({job,view}=result);
      return [result.outcome,result.counts?.[pass?'passed':'failed']];
    });
  }
  await check('execution/list own workspace',true,async()=>{
    ok(workspace); return JSON.stringify(await call('workspace_list',{})).includes(workspace);
  });
  await check('execution/list independent story',false,async()=>{
    ok(workspace); return JSON.stringify(await call('workspace_list',{},{story:'other'})).includes(workspace);
  });
  await reject('execution/reject stale edit',()=>call('workspace_write',{workspace,path:'addition.test.cjs',
    expected_revision:null,content:'replaced'}),/revision|exist|conflict|changed/i);
  await check('execution/rerun all',['failed',1,1],async()=>{
    const r=await run({});
    return [r.outcome,r.counts?.passed,r.counts?.failed];
  });
  for(const [kind,body,expected] of [
    ['skip',"test.skip('deferred',()=>{})",['all-tests-skipped',0,0,1]],
    ['todo',"test.todo('pending',()=>{throw Error('known pending')})",['all-tests-skipped',0,0,1]],
    ['nested',"test('group',async t=>{await t.test('one',()=>{});await t.test('two',()=>{})})",['passed',2,0,0]]
  ]) {
    await check('execution/'+kind,expected,async()=>{
      const file=kind+'.test.cjs';
      const r=await run({tests:[file],files:[{path:file,content:"const test=require('node:test');"+body,expected_revision:null}]});
      return [r.outcome,r.counts?.passed,r.counts?.failed,r.counts?.skipped];
    });
  }
  await check('execution/retained cases',1,async()=>{
    ok(view);
    return (await read({id:view,path:'/cases',aggregate:'count',where:{status:'passed'}})).value;
  });
  await check('execution/job only poll','passed',async()=>{ok(job);return (await call('test_run',{job})).outcome});
  await check('execution/job', 'done',async()=>{ok(job);return (await call('job_get',{job})).state});
  await reject('execution/job story',()=>{ok(job);return call('job_get',{job},{story:'other'})},privateData);
  await reject('execution/workspace story',()=>{ok(workspace);return call('workspace_read',
    {workspace,path:'addition.test.cjs'},{story:'other'})},privateData);

  if(worker) {
    await check('worker/history before restart',6,async()=> (await run({target:'bench',remote_history:true})).runs.length);
  }
  await restart();
  await check('restart/poll original job','passed',async()=>{ok(job);return (await call('test_run',{job})).outcome});
  await check('restart/result',1,async()=>{
    ok(view);
    return (await read({id:view,path:'/cases',aggregate:'count'})).value;
  });
  await check('restart/workspace',true,async()=>{
    ok(workspace);
    return JSON.stringify(await call('workspace_read',{workspace,path:'addition.test.cjs'})).includes('arithmetic');
  });
  if(worker) {
    await check('worker/history after restart',6,async()=> (await run({target:'bench',remote_history:true})).runs.length);
  }
  // Configuration changes last, after all builds are complete.
  config.server.accessTokens.find(t=>t.id==='reader').revoked=true;
  save(); await delay(1200);
  await reject('reload/revocation',()=>find('box60','stream',{account:'reader'}),/401|403|unauthorized|forbidden/i);
  await check('reload/unrelated grant',[topic],()=>find('sent','indexed'));
  if (worker) {
    await check('worker/policy change visible',false,async()=> (await targets()).configuration.current);
    await check('worker/stale targets for peer',false,async()=> (await targets({account:'peer'})).targets.some(t=>t.id==='bench' && t.available));
    await reject('worker/stale probe for peer',()=>call('test_targets',{probe:'bench',profile:'node'},{account:'peer'}),/restart|changed/i);
  }
};
