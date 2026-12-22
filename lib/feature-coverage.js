// A finite evidence check, scoped to the current JVM diff. A JaCoCo counter
// cannot witness a path, branch polarity, or a particular external effect.
const W = require('./workspace');
const C = require('./workspace-coverage');
const S = require('./semantic-code');
const {isDeepStrictEqual:equal} = require('node:util');

function authorize(workspace) {
  const enabled = require('./tools').enabled(require('./config').getTools());
  for (const name of ['workspace_coverage_plan','workspace_coverage']) {
    require('./access').checkTool(name);
    if (!enabled({name,group:'code'})) throw Error(name+' disabled');
  }
  return W.checkId(workspace);
}

function location(source, pin) {
  if (source?.workspace !== pin.workspace || source.revisionKey !== 'work/'+pin.workspace ||
      source.repo !== pin.repo || source.sha !== pin.sha ||
      !source.file || !Number.isInteger(source.line)) return;
  return source.file+':'+source.line;
}

// Each (file,line) appears once regardless of how many paths or occurrences
// share it. A switch of the displayed path must never change the denominator.
function evaluate(plan, measured, report, pin, problems=[]) {
  const blockers = new Set(problems);
  if (pin.sourceDigest!==pin.currentDigest) blockers.add('Joern snapshot differs from workspace. Refresh semantic_index.');
  const paths = report.paths.map((p,i)=>({path:i+1,outcome:p.outcome,required:[],missing:[]}));
  const membership = new Map();
  for (const [i,p] of report.paths.entries()) {
    if (p.outcome==='incomplete') { blockers.add('Incomplete entry path'); continue; }
    for (const id of p.steps) {
      const site=report.sites[id];
      if (['entry','exit'].includes(site.kind)) continue;
      const key=location(site.source,pin);
      if (!key || pin.currentDigest!==pin.sourceDigest) continue;
      if (!membership.has(key)) membership.set(key,new Set());
      membership.get(key).add(i);
    }
  }
  if (report.truncated) blockers.add('Bounded Joern traversal');
  if (plan.manualReviewCount) blockers.add('Unmeasured changes need review');
  const files=new Map((measured.files||[]).map(f=>[f.path,f]));
  const valid=measured.workspace===plan.workspace && measured.base===plan.base &&
    measured.state==='measured' && measured.available && !measured.stale &&
    measured.sourceFingerprint===plan.sourceFingerprint && measured.collector?.engine==='JaCoCo';
  if (!valid) blockers.add('Missing, stale or mismatched JaCoCo report. Run test_run with coverage=true on this base.');
  if (!measured.summary?.complete || measured.gaps?.length) blockers.add('Incomplete measurement');
  if (measured.testOutcome && measured.testOutcome!=='passed') blockers.add('Tests did not pass');
  if (!measured.testOutcome) blockers.add('No test outcome');
  if (files.size!==plan.files.length) blockers.add('Diff file set changed');
  const rows=[];
  let nonExecutable=0, instructions=0, hitInstructions=0, branches=0, hitBranches=0;
  for (const f of plan.files) {
    if (f.deleted || f.removedOnlyLines) blockers.add('Removed code needs review');
    const file=files.get(f.path);
    const matches=valid && file?.mapped && !file.deleted && Array.isArray(file.lines) && equal(file.lines.map(l=>l.line),f.changed);
    if (!matches) blockers.add('Diff or bytecode mapping unavailable');
    for (const [i,line] of f.changed.entries()) {
      const l=matches && file.lines[i];
      if (l?.state==='non-executable') { nonExecutable++; continue; }
      const known=l && ['covered','missed'].includes(l.state) &&
        [l.coveredInstructions,l.missedInstructions,l.coveredBranches,l.missedBranches].every(n=>Number.isSafeInteger(n)&&n>=0) &&
        l.coveredInstructions+l.missedInstructions>0;
      const id=rows.length+1, at=f.path+':'+line;
      const onPaths=[...(membership.get(at)||[])].map(i=>i+1);
      const issues=[];
      if (!onPaths.length) issues.push('outside entry');
      if (!known) {
        issues.push('unknown');
        blockers.add('Unknown line counters');
      } else {
        instructions+=l.coveredInstructions+l.missedInstructions;
        hitInstructions+=l.coveredInstructions;
        branches+=l.coveredBranches+l.missedBranches;
        hitBranches+=l.coveredBranches;
        if (l.missedInstructions || l.state!=='covered') issues.push('instructions');
        if (l.missedBranches) issues.push('branches');
      }
      for (const n of onPaths) {
        paths[n-1].required.push(id);
        if (issues.length) paths[n-1].missing.push(id);
      }
      rows.push({id,at,paths:onPaths,issues,...(known?{instructions:[l.coveredInstructions,l.coveredInstructions+l.missedInstructions],
        branches:[l.coveredBranches,l.coveredBranches+l.missedBranches]}:{})});
    }
  }
  if (!rows.length) blockers.add('No executable change');
  const missing=rows.filter(r=>r.issues.length);
  const status=blockers.size?'inconclusive':missing.length?'violated':'satisfied';
  return {protocol:'dt.feature-coverage/v1',status,ok:status==='satisfied',pin,
    blockers:[...blockers],rows,paths,nonExecutable,
    summary:{satisfied:rows.length-missing.length,required:rows.length,instructions:[hitInstructions,instructions],
      branches:[hitBranches,branches],outside:rows.filter(r=>!r.paths.length).length,firstGap:missing[0]},
    testOutcome:measured.testOutcome,tests:measured.tests,counts:measured.testCounts,
    limits:'Aggregate execution counters on changed lines. Whole-path execution, assertions and external effects are unverified.'};
}

// Only generated integer identities enter TLA+. Path.json maps IDs back to
// files, source lines and retained paths. Zero prevents vacuous empty checks.
function specification(check) {
  const rows=check.rows;
  const set=predicate=>'{'+rows.flatMap((r,i)=>predicate(r)?[i+1]:[]).join(', ')+'}';
  const module=[
    '---- MODULE FeatureCoverage ----','EXTENDS Naturals','VARIABLE obligation',
    'Required == '+set(()=>true),
    'OnEntry == '+set(r=>r.paths.length),
    'AllInstructions == '+set(r=>r.instructions && r.instructions[0]===r.instructions[1] && !r.issues.includes('instructions')),
    'AllBranches == '+set(r=>r.branches && r.branches[0]===r.branches[1]),
    'EvidenceReady == '+(check.blockers.length?'FALSE':'TRUE'),
    'Init == obligation \\in (Required \\cup {0})',
    'Next == UNCHANGED obligation',
    'Covered == /\\ EvidenceReady',
    '           /\\ Required # {}',
    '           /\\ (obligation = 0 \\/ obligation \\in (OnEntry \\cap AllInstructions \\cap AllBranches))',
    '====',''
  ].join('\n');
  return {module,config:'INIT Init\nNEXT Next\nINVARIANT Covered\n'};
}

async function check(args, value) {
  const {workspace,base,report:reportId,tlc}=args;
  const {raw,report}=value;
  const map=raw.flowMap, entry=map.nodes.find(n=>n.id===map.entries[0]);
  const analysis=S.load(entry.analysisId);
  const source=(analysis.sources||[analysis]).find(s=>s.revisionKey==='work/'+workspace);
  if (!source || analysis.workspace!==workspace || report.entry?.source?.workspace!==workspace)
    throw Error('Use semantic_index with repo="work/'+workspace+'" and select its entry.');
  const result=await W.exclusive(workspace,async()=>{
    const m=W.checkId(workspace);
    const plan=await C.plan(workspace,{base});
    const measured=C.load(workspace,reportId);
    const digest=require('./codeindex').sourceDigest(m.path);
    const problems=[];
    if (source.sha!==m.sha || source.repo!==m.project+'/'+m.repo)
      problems.push('Joern snapshot differs from workspace. Refresh semantic_index.');
    if (analysis.coverage?.truncated) problems.push('Truncated Joern analysis');
    // Match retained upload bytes as well as the source index manifest.
    for (const f of plan.files) {
      if (f.deleted) continue;
      try {
        const name=source.prefix?source.prefix+'/'+f.path:f.path;
        const bytes=require('./semantic-listing').readSource(analysis.dir,name);
        if (require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==f.hash) throw Error();
      } catch { problems.push('Changed source missing or different in Joern upload'); }
    }
    const pin={workspace,base:plan.base,repo:source.repo,sha:source.sha,analysis:analysis.id,
      sourceDigest:source.sourceDigest,currentDigest:digest,sourceFingerprint:plan.sourceFingerprint,report:measured.id};
    return evaluate(plan,measured,report,pin,problems);
  });
  result.export=specification(result);
  if (tlc) {
    const run=await require('./logic-tlc').checkCoverage(result);
    result.tlc={status:run.status,...run.checker};
    if (run.status!==(result.ok?'checked':'violated')) {
      result.status='inconclusive'; result.ok=false;
      result.blockers.push('TLC did not confirm the finite check');
    }
  }
  return result;
}
module.exports={authorize,check,evaluate,specification};
