// Recheck a check-qwen-joern report in a disposable Maven workspace.
// No repository, test, build command or file path comes from the model.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {root,tickets,candidate,citation}=require('./flow-repair-probe.cjs');
const proof={protocol:'dt.workspace-repair/v1',cases:[]};
const pom=`<project xmlns="http://maven.apache.org/POM/4.0.0">
<modelVersion>4.0.0</modelVersion>
<parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.3.5</version><relativePath/></parent>
<groupId>demo</groupId><artifactId>repair</artifactId><version>1</version>
<properties><java.version>21</java.version></properties>
<dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><scope>test</scope></dependency></dependencies>
</project>`;

async function main(){
  const input=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  const {DT_SEMANTIC_LIVE_URL:url,DT_SEMANTIC_LIVE_TOKEN:token,DT_TEST_MAVEN:maven}=process.env;
  assert.ok(url&&token&&new URL(url).hostname==='127.0.0.1','Use a disposable local Joern worker');
  assert.equal(input.protocol,'dt.qwen-joern-fix/v2');
  const names=input.only?[input.only]:Object.keys(tickets);
  assert.equal(input.cases.length,names.length);
  const changes=names.map((name,i)=>{
    const test=input.cases[i];
    assert.ok(Object.hasOwn(tickets,name));
    assert.equal(test.ticket,tickets[name]);
    assert.ok((!test.failure||test.failure==='Missing arithmetic node citation')&&test.result==='green'&&test.baseline==='red','Missing passing model repair for '+name);
    const source=fs.readFileSync(path.join(root,'src',name+'.java'),'utf8');
    const edit=JSON.parse(test.turns.at(-1).content);
    const fixed=candidate(source,edit);
    assert.ok(test.turns.at(-1).system.includes(source),'Model saw different source');
    const citedCalculation=citation(test.evidence,edit,name,fixed.line,input.citationMode==='expression');
    const probe=fs.readFileSync(path.join(root,'probes',name+'Probe.java'),'utf8')
      .replace('class '+name+'Probe','class '+name+'Test')
      .replace('public static void main(String[] args)','@org.junit.jupiter.api.Test void entrypoint()');
    return {name,source,fixed,probe,edit,citedCalculation,target:test.evidence.target,sink:test.evidence.sink};
  });
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-repair-'));
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{maven,offline:true},semantic:{url,token,waitMs:0}}),{mode:0o600});
  try{
    const W=require('../lib/workspace'),T=require('../lib/tools');
    const dir=path.join(home,'fixture');
    fs.cpSync(path.join(root,'src'),path.join(dir,'src/main/java'),{recursive:true});
    fs.writeFileSync(path.join(dir,'pom.xml'),pom);
    const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
    git('init','-q','-b','main');git('add','.');
    git('-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','-qm','Baseline');
    const {id:workspace,sha}=await W.open({project:'DEMO',repo:'repair',ref:'main',url:'file://'+dir});
    proof.base=sha;proof.model=input.model;
    async function call(tool,args={}){
      const start=Date.now();
      let r=await T.call(tool,{workspace,...args});
      while(r.state==='running'){
        assert.ok(Date.now()-start<600000,tool+' exceeded ten minutes');
        r=await T.call(tool,{workspace,...args,job:r.job});
      }
      if(r.error)throw Error(tool+' '+JSON.stringify(r.error));
      return r;
    }
    const graph=async({target,sink,name,fixed},statement)=>{
      const r=await call('change_investigate',{target,sink,joern:true});
      assert.equal(r.sourceDigest,W.reindex(workspace).sourceDigest);
      for(const mode of ['dataflow','controlflow']){
        assert.ok(r.paths[mode].some(p=>p.nodes.some(n=>n.file.endsWith('/'+name+'.java'))),name+' missing '+mode);
      }
      const editedGuards=r.guards.flat().filter(g=>g.line===fixed.line&&g.expression&&statement.includes(g.expression));
      assert.ok(editedGuards.length,'No Joern guard at '+name+':'+fixed.line);
      const calculations=r.paths.dataflow.flatMap(p=>p.nodes.filter(n=>n.file.endsWith('/'+name+'.java')&&/ [*+-] /.test(n.code))
        .map(n=>({analysis:p.analysis,...n})));
      assert.ok(calculations.length,'Missing calculation for '+name);
      return {sourceDigest:r.sourceDigest,revisionSet:r.revisionSet,editedGuards,calculations,guards:r.guards,gaps:r.gaps,
        values:r.paths.dataflow.map(p=>p.nodes.map(n=>n.code))};
    };
    const tests=changes.map(c=>({path:'src/test/java/'+c.name+'Test.java',content:c.probe,expected_revision:null}));
    for(const file of tests)await call('workspace_write',{...file,check:false});
    for(const c of changes){
      const p={name:c.name,target:c.target,sink:c.sink,edit:c.edit,citedCalculation:c.citedCalculation};
      proof.cases.push(p);
      console.error('Tracing baseline',c.name);
      p.before=await graph(c,c.edit.before);
    }
    const run=async coverage=>{
      const r=await call('test_run',{mode:'build',coverage});
      console.error(r.outcome,r.counts);
      assert.equal(r.outcome,coverage?'passed':'failed',JSON.stringify(r).slice(-2000));
      assert.equal(r.counts.tests,names.length);
      if(!coverage){
        assert.equal(r.counts.failed,names.length);
        for(const name of names)assert.ok(r.failures.some(f=>f.test.startsWith(name+'Test#')&&
          f.message?.includes('observed ')), 'Missing counterexample for '+name);
      }
      return {outcome:r.outcome,counts:r.counts,coverage:r.coverage?.summary,
        counterexamples:r.failures?.map(({test,message})=>({test,message}))};
    };
    proof.red=await run(false);
    for(const c of changes){
      const file='src/main/java/'+c.name+'.java';
      const {revision}=await call('workspace_read',{path:file});
      const line=c.fixed.line-1;
      await call('workspace_write',{path:file,expected_revision:revision,check:false,
        edits:[{find:c.source.split('\n')[line],replace:c.fixed.code.split('\n')[line]}]});
      assert.equal(fs.readFileSync(path.join(W.checkId(workspace).path,file),'utf8'),c.fixed.code);
    }
    proof.green=await run(true);
    const patch=await call('workspace_patch');
    proof.tests=patch.tests;proof.files=patch.files;
    assert.equal(patch.files.length,2*names.length);
    assert.equal(patch.tests.length,names.length);
    assert.ok(patch.tests.every(t=>t.startsWith('red-green:'))&& !patch.notes?.length,JSON.stringify(patch.notes));
    assert.ok(proof.green.coverage?.fullyCovered,'Uncovered production changes');
    const full=await W.patch(workspace);
    execFileSync('git',['apply','--check','-'],{cwd:dir,input:full.patch});
    proof.patch=full.patch;
    for(const [i,c] of changes.entries()){
      console.error('Tracing patched source',c.name);
      const p=proof.cases[i];
      p.after=await graph(c,c.edit.after);
      assert.notEqual(p.after.sourceDigest,p.before.sourceDigest);
      assert.notDeepEqual(p.after.revisionSet,p.before.revisionSet);
    }
    // Once either the production file or the test changes, a patch must not
    // present that earlier build as evidence for the current checkout.
    for(const file of ['src/main/java/'+names[0]+'.java',tests[0].path]){
      const read=()=>call('workspace_read',{path:file});
      const fullPath=path.join(W.checkId(workspace).path,file);
      const original=fs.readFileSync(fullPath,'utf8');
      const write=async content=>call('workspace_write',{path:file,content,expected_revision:(await read()).revision,check:false});
      await write(original+'\n// changed since proof\n');
      assert.ok((await call('workspace_patch')).tests.some(t=>t.startsWith('stale: '+names[0]+'Test#')));
      await write(original);
    }
    assert.deepEqual((await call('workspace_patch')).tests,patch.tests);
    proof.staleChecksPassed=true;
    proof.workspacePassed=true;
    proof.allModelCitationsVerified=proof.cases.every(c=>!!c.citedCalculation);
  }finally{
    await require('../lib/isolate').stop();
    await require('../lib/state-store').close();
    await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>console.log(JSON.stringify(proof,null,2)));
