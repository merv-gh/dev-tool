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

const fs=require('node:fs'),path=require('node:path');
const {root,tickets,run}=require('../dev/flow-repair-probe.cjs');

for(const fileName of ['qwen-joern-3b','qwen-joern-fix'])test(fileName+' repairs match messages, graph nodes, guards and compiled probes',()=>{
  const report=require('../docs/benchmarks/'+fileName+'.json');
  assert.equal(report.protocol,'dt.qwen-joern-fix/v2');
  assert.deepEqual(report.cases.map(c=>c.ticket),Object.values(tickets));
  for(const [i,t] of report.cases.entries()){
    if(t.result!=='green'){
      assert.ok(t.failure);
      continue;
    }
    const name=Object.keys(tickets)[i],file=name+'.java';
    const source=fs.readFileSync(path.join(root,'src',file),'utf8');
    assert.equal(t.turns.length,2);
    assert.equal(JSON.parse(t.turns[0].content).file,file);
    const {system,content}=t.turns[1],edit=JSON.parse(content),r=t.evidence;
    assert.ok(system.includes(source));
    assert.equal(r.sourceDigest,report.sourceDigest);
    assert.equal(r.sha,report.sha);
    assert.ok(r.guards.flat().some(g=>system.includes(g.expression+' is '+g.mustBe)));
    const value=r.paths.dataflow.find(p=>p.nodes.some(n=>n.nodeId===edit.nodeId&&n.file===file));
    assert.ok(value&&system.includes('['+edit.nodeId+']'));
    const arithmetic=value.nodes.some(n=>n.nodeId===edit.nodeId&&/ [*+-] /.test(n.code));
    assert.equal(t.failure,arithmetic?undefined:'Missing arithmetic node citation');
    assert.ok(r.paths.controlflow.some(p=>p.analysis===value.analysis&&p.nodes.some(n=>n.file===file)));
    const patch=candidate(source,edit);
    assert.equal(t.line,patch.line);
    assert.equal(t.baseline,'red');
    assert.equal(t.result,'green');
    if(process.env.DT_VERIFY_FLOW_JAVA==='1'){
      assert.equal(run(name,source),'red');
      assert.equal(run(name,patch.code),'green');
    }
  }
  if(fileName==='qwen-joern-3b')assert.equal(report.cases[1].failure,undefined);
  else assert.deepEqual(report.cases.map(t=>t.result),['green','green','green']);
});

test('source citations require one calculation and the edited guard in the same analysis',()=>{
  const {citation}=require('../dev/flow-repair-probe.cjs');
  const r=structuredClone(require('../docs/benchmarks/qwen-joern-fix.json').cases[0].evidence);
  const edit={guard:'units >= available',calculation:'packs * 6L'};
  const resolve=()=>citation(r,edit,'Stock',8,true);
  const hit=resolve();
  assert.equal(hit.code,'packs * 6L');
  assert.equal(hit.line,7);
  assert.equal(citation(r,{...edit,calculation:'units'},'Stock',8,true),null);
  assert.equal(citation(r,{...edit,guard:'packs <= 0'},'Stock',8,true),null);
  const other=structuredClone(r.paths.dataflow[0]);
  other.analysis='other';
  r.paths.dataflow.push(other);
  assert.deepEqual(resolve(),hit);
  const duplicate=structuredClone(r.paths.dataflow[0]);
  for(const n of duplicate.nodes)n.nodeId+='0';
  r.paths.dataflow.push(duplicate);
  assert.equal(resolve(),null);
});
