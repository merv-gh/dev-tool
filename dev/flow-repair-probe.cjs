// The oracle and probes live outside the indexed application. Do not send them
// to the provider, even after an unsuccessful repair.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');

const root=path.join(__dirname,'../test/fixtures/flow-repair');
const tickets={
  Stock:'Customers report that exact-fit orders are rejected even with sufficient inventory. Fix the reservation bug.',
  Batch:'The payments import sometimes loses later valid payments when a small payment appears in the middle of a batch. Fix the data loss.',
  Dispatch:'We received complaints about shipments of cancelled orders. Expired orders also occasionally ship. Fix the dispatch bug without disrupting normal shipments.',
};

function candidate(source,{before,after}){
  // Free-form edits to a single Java statement in a disposable fixture only.
  // Never run arbitrary provider output or expose a general-purpose executor.
  for(const s of [before,after]){
    assert.equal(typeof s,'string');
    assert.ok(s.length>0&&s.length<240&&!/[\r\n]/.test(s),'Expected one complete line');
  }
  const lines=source.split('\n'),indices=lines.flatMap((l,i)=>l.trim()===before.trim()?[i]:[]);
  assert.equal(indices.length,1,'Edit must match one original line');
  const i=indices[0],value=after.trim();
  assert.notEqual(value,lines[i].trim(),'Unchanged line');
  assert.match(value,/^[\w ()!<>=&|+*;-]+$/);
  assert.ok(!/\b(?:new|class|static|while|for|do|throw|synchronized|assert|try|catch|switch|import|package)\b/.test(value));
  for (const [,name] of value.matchAll(/([A-Za-z_]\w*)\s*\(/g)) assert.equal(name,'if','Calls are not permitted');
  assert.ok(value.split(';').length<=2,'One statement per edit');
  lines[i]=lines[i].match(/^\s*/)[0]+value;
  return {code:lines.join('\n'),line:i+1};
}
function run(name,source){
  assert.ok(Object.hasOwn(tickets,name));
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'dt-guard-probe-'));
  try{
    fs.writeFileSync(path.join(folder,name+'.java'),source);
    fs.copyFileSync(path.join(root,'probes',name+'Probe.java'),path.join(folder,name+'Probe.java'));
    const opts={cwd:folder,timeout:30000,encoding:'utf8',env:{PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME}};
    const build=spawnSync('javac',['-proc:none',name+'.java',name+'Probe.java'],opts);
    if(build.error)throw build.error;
    if(build.status!==0)return 'compile-error';
    const test=spawnSync('java',['-Xmx64m','-cp',folder,name+'Probe'],opts);
    if(test.error)throw test.error;
    if(test.status===0)return 'green';
    if(test.stderr.includes('java.lang.AssertionError: incorrect '))return 'red';
    throw Error('Unexpected Java runtime failure');
  }finally{fs.rmSync(folder,{recursive:true,force:true});}
}
// Resolve an exact expression back to one node in one analysis. A sink
// argument or a different guard on the same path cannot certify the edit.
function citation(evidence,edit,name,line,diagnose){
  const found=new Map();
  for(const p of evidence.paths.dataflow)for(const n of p.nodes){
    if(n.file!==name+'.java'||!/ [*+-] /.test(n.code)||!n.nodeId||!p.analysis)continue;
    if(diagnose?n.code!==edit.calculation:n.nodeId!==edit.nodeId)continue;
    const i=evidence.paths.controlflow.findIndex((c,i)=>c.analysis===p.analysis&&
      (!diagnose||evidence.guards[i]?.some(g=>g.line===line&&g.expression===edit.guard&&g.mustBe!=='unknown')));
    if(i<0)continue;
    found.set(p.analysis+':'+n.nodeId,{analysis:p.analysis,nodeId:n.nodeId,code:n.code,line:n.line});
  }
  return found.size===1?[...found.values()][0]:null;
}
module.exports={root,tickets,candidate,run,citation};
