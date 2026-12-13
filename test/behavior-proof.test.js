const test=require('node:test'),assert=require('node:assert/strict');
const contract=require('./fixtures/spring-effects/src/test/resources/dt-effects.json');
const {verify}=require('../lib/behavior-proof');
const targets=Object.keys(contract.cases[0].effects);
function observations(){
  return {version:1,nonce:'fresh',cases:structuredClone(contract.cases).map(c=>({...c,quietMs:501}))};
}
const check=(actual,expected=contract)=>verify(expected,targets,'fresh',actual);
test('behavior proof requires all concrete observations, explicit negatives and bound actions',()=>{
  const result=check(observations());
  assert.deepEqual(result.asserted,[...targets].sort());
  assert.equal(result.cases,3);
  assert.ok(!JSON.stringify(result).includes('external'));
  for(const key of targets){
    const c=structuredClone(contract);
    for(const entry of c.cases)delete entry.effects[key];
    assert.throws(()=>check(observations(),c),/Missing observation/);
    const count=structuredClone(contract);
    count.cases[2].effects[key]=[{count:1}];
    assert.throws(()=>check(observations(),count),/concrete records/);
    for(const i of [0,1,2]){
      const actual=observations();
      actual.cases[i].effects[key].push(actual.cases[2].effects[key][0]);
      assert.throws(()=>check(actual),/mismatch/);
      delete actual.cases[i].effects[key];
      assert.throws(()=>check(actual),/mismatch/);
    }
  }
  for(const mutate of [
    r=>r.cases[2].effects['kafka orders.audit'][0].key='other',
    r=>r.cases[2].effects['kafka orders.audit'][0].value='other',
    r=>r.cases[2].effects['table audit_log'][0].after.order_id='other',
    r=>r.cases[2].effects['http POST /record'][0].path='/wrong',
    r=>r.cases[2].effects['http POST /record'][0].body='wrong',
    r=>r.cases[1].action.threw='IOException',r=>r.cases[0].quietMs=499,
    r=>r.cases.pop(),r=>r.nonce='stale',r=>r.cases[1]=r.cases[0],
  ]){
    const actual=observations();mutate(actual);
    assert.throws(()=>check(actual));
  }
  for(const cases of [contract.cases.slice(2),contract.cases.slice(0,2)])
    assert.throws(()=>check(observations(),{...contract,cases}),/positive and explicit negative/);
});

test('identical Kafka bytes do not conceal a changed registry schema under a reused ID',()=>{
  const expected=structuredClone(contract);
  expected.cases[2].schemas={'orders.audit-value':[{id:1,version:1,schema:'"string"'}]};
  const actual=observations();
  actual.cases[2].schemas=structuredClone(expected.cases[2].schemas);
  assert.equal(check(actual,expected).ok,true);
  actual.cases[2].schemas['orders.audit-value'][0].schema='"bytes"';
  assert.throws(()=>check(actual,expected),/Schema registry mismatch/);
});
