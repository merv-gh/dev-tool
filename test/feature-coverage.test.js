const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-feature-check-'));
Object.assign(process.env,{DT_HOME:home,DT_STATE_BACKEND:'legacy',DT_LOG:'quiet'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const F=require('../lib/feature-coverage');
test.after(()=>fs.rmSync(home,{force:true,recursive:true}));

function fixture(){
  const file='src/main/java/demo/Order.java';
  const pin={workspace:'orders',repo:'DEMO/orders',sha:'0123',sourceDigest:'d',currentDigest:'d'};
  const site=(line,kind='call')=>({kind,source:{...pin,file,line,revisionKey:'work/orders'}});
  const report={sites:{a:site(3,'decision'),b:site(4),c:site(5),end:site(7,'exit')},
    paths:[{steps:['a','b','b','end'],outcome:'return'},{steps:['a','c','end'],outcome:'throw'}]};
  const plan={workspace:pin.workspace,base:pin.sha,sourceFingerprint:'pin',files:[{path:file,changed:[3,4,5,7]}]};
  const lines=plan.files[0].changed.map(line=>({line,state:line===7?'non-executable':'covered',
    coveredInstructions:4,missedInstructions:0,coveredBranches:line===3?2:0,missedBranches:0}));
  const measurement={...plan,files:[{path:file,mapped:true,lines}],available:true,state:'measured',
    collector:{engine:'JaCoCo'},testOutcome:'passed',summary:{complete:true}};
  return {pin,report,plan,measurement,lines,check:()=>F.evaluate(plan,measurement,report,pin)};
}

test('count each changed executable line once across shared prefixes, loops and alternative exits',()=>{
  const {check,lines}=fixture();
  const c=check();
  assert.equal(c.ok,true);
  assert.equal(c.nonExecutable,1);
  assert.equal(c.summary.required,3);
  assert.deepEqual(c.summary.instructions,[12,12]);
  assert.deepEqual(c.rows.map(r=>r.paths),[[1,2],[1],[2]]);
  assert.deepEqual(c.paths.map(p=>p.required),[[1,2],[1,3]]);
  lines[0].coveredBranches=1;
  lines[0].missedBranches=1;
  lines[2].missedInstructions=1;
  const partial=check();
  assert.equal(partial.status,'violated');
  assert.equal(partial.summary.satisfied,1);
  assert.deepEqual(partial.summary.firstGap.issues,['branches']);
  assert.deepEqual(partial.paths.map(p=>p.missing),[[1],[1,3]]);
  assert.deepEqual(partial.rows[2].issues,['instructions']);
});

test('JaCoCo hits alone cannot cover a different checkout, library, revision or synthetic exit',()=>{
  for(const key of ['repo','sha','workspace','revisionKey','file']){
    const {report,check}=fixture();
    report.sites.c.source[key]='elsewhere';
    assert.equal(check().summary.outside,1);
    assert.equal(check().status,'violated');
  }
  const {lines,check}=fixture();
  lines[3].state='covered';
  assert.deepEqual(check().summary.firstGap.issues,['outside entry']);
});

test('empty, truncated, stale, failed and unmapped evidence never passes',()=>{
  for (const change of [
    f=>f.report.truncated=true,
    f=>f.report.paths[0].outcome='incomplete',
    f=>f.plan.manualReviewCount=1,
    f=>f.plan.files[0].removedOnlyLines=1,
    f=>f.plan.files[0].deleted=true,
    f=>f.pin.currentDigest='different',
    f=>f.measurement.stale=true,
    f=>f.measurement.workspace='other',
    f=>f.measurement.base='other',
    f=>f.measurement.sourceFingerprint='other',
    f=>f.measurement.testOutcome='failed',
    f=>f.measurement.available=false,
    f=>f.measurement.summary.complete=false,
    f=>f.measurement.gaps=['missing class'],
    f=>f.measurement.files[0].mapped=false,
    f=>f.lines.pop(),
    f=>delete f.lines[1].missedBranches,
    f=>f.lines.forEach(l=>l.state='non-executable')
  ]){
    const f=fixture();
    change(f);
    if(f.pin.currentDigest!==f.pin.sourceDigest)assert.equal(f.check().summary.satisfied,0);
    assert.equal(f.check().status,'inconclusive',String(change));
    assert.equal(f.check().ok,false,String(change));
  }
});

test('generated finite invariant agrees with the evaluator and maps a TLC counterexample to its line',async()=>{
  const tc=require('../lib/logic-tlc');
  const {check,lines,plan}=fixture();
  const full=check();
  lines[1].missedInstructions++;
  const partial=check();
  plan.manualReviewCount=1;
  const blocked=check();
  assert.match(F.specification(full).module,/Required == \{1, 2, 3\}/);
  assert.match(F.specification(partial).module,/AllInstructions == \{1, 3\}/);
  assert.match(F.specification(blocked).module,/EvidenceReady == FALSE/);
  if(!tc.diagnostics().available)return;
  for(const c of [full,partial,blocked]){
    const result=await tc.checkCoverage(c);
    assert.equal(result.status,c.ok?'checked':'violated',result.checker.output);
    if(c===partial)assert.match(result.checker.output,/obligation = 2/);
  }
});
