const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const home=process.env.DT_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'dt-obs-'));
fs.writeFileSync(path.join(home,'config.json'),'{"envs":{"dev":{}}}');
process.env.DT_SEMANTIC_VALUES='1';
const O=require('../lib/semantic-observations');
test.after(()=>fs.rmSync(home,{force:true,recursive:true}));
const replay=(nonce,digest,n)=>({nonce,digest,report:{version:1,nonce,cases:[{id:'p',action:{method:'submit',input:[1],returned:1},quietMs:500,effects:{
 'table sales.orders':[{op:'update',before:{n:0},after:{n}}],
 'kafka audit':n===1?[]:[{key:null,value:Buffer.from(JSON.stringify({n,accessToken:'hidden-value'})).toString('base64')}],
 'http POST /orders':[{method:'POST',path:'/orders',body:JSON.stringify({order:{n}})}]
}}]}});
test('replay values compare concrete fields and distinguish explicit empty from absent or stale observations',()=>{
 const a=replay('one','old',1),b=replay('two','new',2);
 const d=O.delta(a,b,[]);
 assert.equal(d.total,3);assert.equal(d.events[0].before['/after/n'],'1');
 assert.equal(d.events[1].beforeCount,0);assert.equal(d.events[1].after['/value/n'],'2');
 assert.equal(d.events[2].after['/body/order/n'],'2');
 assert(!JSON.stringify(d).includes('hidden-value'));
 assert(!O.delta(a,{...b,nonce:'wrong'},[]));
 assert.throws(()=>require('../lib/behavior-proof').verify({...a.report,quietMs:500},[],b.nonce,b.report));
 delete a.report.cases[0].effects['kafka audit'];
 assert(!O.delta(a,b,[]));
});
test('only paired source digests, pinned libraries, workspace and revision set can reopen local evidence',()=>{
 const analysis={sourceDigest:'new',revisionSet:'set',libraryGraphComplete:true};
 O.save('w',{base:{analysis,required:[]},candidate:{head:'abc'}},replay('one','old',1),replay('two','new',2));
 const snapshots=[{},{workspace:'w',revisionSet:'set'}];
 const pair=['old','new'].map(sourceDigest=>({repo:'P/orders',sha:'abc',sources:[{sourceDigest},{repo:'P/lib',sha:'xyz',sourceDigest:'lib'}]}));
 assert.equal(O.load(pair,snapshots).total,3);
 assert(!O.load(pair,[{},{workspace:'w',revisionSet:'other'}]));
 pair[0].sources[0].sourceDigest='changed';assert(!O.load(pair,snapshots));
 pair[0].sources[0].sourceDigest='old';pair[1].sources[1].sha='other';assert(!O.load(pair,snapshots));
});
