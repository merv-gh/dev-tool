// Feed the same immutable records to both readers. The MCP child has a
// preload that prevents JS reads of the synthetic result files.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const access=require('../lib/access');
const results=require('../lib/results');
const tools=require('../lib/tools');

module.exports=async function check(call,cache){
  const actor={multiUser:true,principalId:'owner',role:'user',storyId:'compare'};
  let comparisons=0,denied=0;
  async function same(args){
    const original=await access.run(actor,()=>tools.call('result_read',args));
    const native=await call('result_read',args);
    assert.deepEqual(native,JSON.parse(JSON.stringify(original)),JSON.stringify(args));
    comparisons++;
    return native;
  }
  async function reject(args,pattern,headers){
    await assert.rejects(call('result_read',args,headers),pattern);
    denied++;
  }
  const save=(value,owner=actor)=>access.run(owner,()=>results.saveTool('synthetic',JSON.stringify(value))).split('/').pop();
  const values={ rows:[
    {key:'one', amount:1.75, active:true, region:'北', code:null},
    {key:'two', amount:0.25, active:false,region:'南', code:'2'},
    {key:'three',amount:-1,active:true,region:'北',code:'3'}
  ],total:11, truncated:true,context:{nextCursor:'abc',omitted:{keys:1}},
  'literal/key':{'~escaped':{z:'😃'.repeat(78),a:[1e-7,1e-6,1e21,1e20,0.3,1.005]}}, message:'[12 more chars]'};
  const id=save(values);
  for(const [pointer,v] of [['',values],['/literal~1key/~0escaped',values['literal/key']['~escaped']]]){
    let cursor,text='';
    do{
      const page=await same({id,path:pointer,...(cursor?{cursor}:{}),max_bytes:128});
      assert.equal(page.startByte,Buffer.byteLength(text));
      assert(Buffer.byteLength(page.text)<=128);
      text+=page.text;
      cursor=page.nextCursor;
    }while(cursor);
    assert.equal(text,JSON.stringify(v));
  }
  for(const aggregate of ['sum','avg','count','min','max','summary']){
    for(const where of [undefined,{active:true},{amount:1000}]){
      await same({id,aggregate,...(aggregate==='count'?{}:{field:'amount'}),...(where?{where}:{})});
    }
  }
  for(const args of [
    {all:true},{path:'/rows/1',all:true},{path:'/rows/1/code'},{path:'/rows/length',all:true},
    {fields:['amount'],path:'/rows/amount'},{aggregate:'sum',field:'amount',path:'/rows/amount'},
    {fields:['key','amount'],where:{active:false}},{where:{code:null}},
    {where:'{"active":true}',fields:['amount']},{where:{region:'北'}},
    {aggregate:'summary',field:'amount',where:{active:'== true'}},
    {fields:['key'],where:{code:'= "2"'}},{where:{code:'= 2'}},
    {id:results.publicUrl()+'/show/'+id+'?embed=1',all:true}
  ]) await same({id,...args});
  const large=save({text:'🦊'.repeat(1000000),rows:values.rows});
  await same({id:large,max_bytes:129});
  await same({id:large,field:'amount',aggregate:'summary'});
  // The number of fields exceeds the in-memory tree reader's expansion
  // limit. A complete answer here has to use the row-by-row reducer.
  {
    const rows=Array.from({length:128000},(_,i)=>({id:i,amount:i%10,active:i%2===0,x:0,y:null,z:'value'}));
    const big=save({rows,total:rows.length});
    const result=await same({id:big,field:'amount',aggregate:'summary',where:{active:true}});
    assert.equal(result.value.count,64000);
    assert.equal(result.value.sum,256000);
    assert.equal(result.sourceCoverage.status,'unknown');
    rows[rows.length-1].amount='9';
    await reject({id:save({rows}),aggregate:'sum',field:'amount'},/invalid row 127999/);
  }
  const tuple=save([[1,2],[3,4,5]]);
  await same({id:tuple,fields:['0','length'],where:{length:2}});
  await same({id:tuple,field:'length',aggregate:'sum'});
  const view=access.run(actor,()=>results.saveView('json',{rows:values.rows,total:7}));
  const linked=save({view,rows:[values.rows[0]],total:3,complete:false});
  await same({id:linked,all:true});
  await same({id:view,all:true});
  const saved=access.run(actor,()=>results.save('map',values.rows,{truncated:true}));
  await same({id:saved});
  await same({id:saved,aggregate:'max',field:'amount'});
  const array=save(values.rows);
  await same({id:array,where:{active:true},all:true});
  await same({id:array,field:'amount',aggregate:'avg'});
  for(const v of [null,'plain',123,true,[]])await same({id:save(v),all:true});
  const cursor=(await same({id,max_bytes:128})).nextCursor;
  for(const [args,msg] of [
    [{path:'/rows',cursor},/Cursor does not belong/],[{id:array,cursor},/Cursor does not belong/],
    [{cursor:'garbage'},/Cursor does not belong/],[{fields:['key'],cursor},/omit cursor/],
    [{path:'/__proto__'},/does not exist/],[{path:'/bad~2'},/escape/],
    [{path:'/sourceCoverage'},/not stored/],[{path:'/rows/03'},/does not exist/],
    [{fields:['absent']},/missing/],[{where:{unknown:1}},/absent/],
    [{where:{code:[]}},/primitive/],[{aggregate:'count',field:'key'},/omit field/],
    [{aggregate:'sum',field:'code'},/safe number/],
    [{id:save([{n:Number.MAX_SAFE_INTEGER},{n:1}]),aggregate:'sum',field:'n'},/safe numeric precision/],
    [{id:save([{n:1e30}]),aggregate:'max',field:'n'},/safe number/],
    [{id:'../bad'},/unavailable/],[{id:'https://other.invalid/show/'+id},/unavailable/]
  ])await reject({id,...args},msg);
  await reject({id},/unavailable/,{'x-dt-story':'other'});
  await reject({id:save(values,{...actor,principalId:'other'})},/unavailable/);
  const headers={'x-openwebui-chat-id':'compare','x-openwebui-user-id':'viewer'};
  const chat=save(values,{...actor,webui:{chat:'compare',user:crypto.createHash('sha256').update('viewer').digest('hex')}});
  assert.equal((await call('result_read',{id:chat,aggregate:'count'},headers)).value,3);
  await reject({id:chat},/unavailable/,{...headers,'x-openwebui-user-id':'other'});
  const broken=save('test');
  const file=path.join(cache,'results',broken+'.json');
  fs.appendFileSync(file,'x');
  await reject({id:broken},/unavailable/);
  fs.unlinkSync(file);
  await reject({id:broken},/unavailable/);
  console.log('Native result parity passed for '+comparisons+' comparisons and '+denied+' denied or invalid reads');
};
