const test=require('node:test');
const assert=require('node:assert/strict');
const {candidate}=require('../dev/flow-repair-probe.cjs');

test('only one unique Java statement can be replaced, verbatim apart from indentation',()=>{
  const source='  if (closed) return;\n  debit(amount);\n';
  const before='if (closed) return;',after='if (!closed) return;';
  assert.deepEqual(candidate(source,{before,after}),{line:1,code:'  '+after+'\n  debit(amount);\n'});
  for(const unsafe of [before,'if (closed) run();','new Foo();','return;\nreturn;','return; return;','while (true);','System.exit(0);']){
    assert.throws(()=>candidate(source,{before,after:unsafe}));
  }
  assert.throws(()=>candidate(source+source,{before,after}));
  assert.throws(()=>candidate(source,{before:'closed',after}));
});
