// Generate offline diagrams from the repository's Java fixtures with a real
// semantic worker. The only submitted code is under test/fixtures.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const env=process.env;
const dir=path.resolve(env.DT_FEATURE_DEMO||'work/real-flows');
async function run(){
  if(!env.DT_SEMANTIC_LIVE_URL||!env.DT_SEMANTIC_LIVE_TOKEN)
    throw Error('Set DT_SEMANTIC_LIVE_URL and DT_SEMANTIC_LIVE_TOKEN for the Joern worker.');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-tla-live-'));
  Object.assign(env,{DT_HOME:home,DT_LOG:'quiet',DT_STATE_BACKEND:'legacy'});
  for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR','DT_SEMANTIC_TOKEN','DT_SEMANTIC_URL','DT_TOOLS','DT_RUNNER_URL'])delete env[key];
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false},
    tests:{maven:env.DT_TEST_MAVEN,mavenRepo:env.DT_MAVEN_REPO||path.join(os.homedir(),'.m2/repository'),offline:true},
    semantic:{url:env.DT_SEMANTIC_LIVE_URL,token:env.DT_SEMANTIC_LIVE_TOKEN}}));
  const T=require('../lib/tools'),W=require('../lib/workspace');
  async function settle(tool,args){
    const wait=tool==='test_run'?{}:{waitMs:30000};
    let r=await T.call(tool,{...args,...wait});
    for(let i=0;i<20&&['running','queued'].includes(r.state);i++)
      r=await T.call(tool,{job:r.job,...wait});
    if(r.error)throw Error(r.error.message||r.error);
    return r;
  }
  try{
    fs.mkdirSync(dir,{recursive:true});
    const repo='shipping-service',root=path.join(__dirname,'../test/fixtures',repo);
    const sha=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
    const idx=require('../lib/codeindex').build(root,'fixtures/'+repo,{project:'fixtures',repo,sha,ref:'HEAD'});
    const built=await settle('semantic_index',{revisionKey:idx.revisionKey,language:'java'});
    for(const entry of ['changeStatus','createFor','onOrderPaid']){
      const listener=entry==='onOrderPaid'?'OrderPaidListener':null;
      const r=await settle('tla_path',{revisionSet:built.revisionSet,entry,title:(listener||'ShipmentService')+'.'+entry,
        ...(listener?{lens:'effects'}:{})});
      if(!r.view)throw Error(JSON.stringify(r).slice(0,600));
      const data=require('../lib/results').load(new URL(r.view).pathname.split('/').pop()).data;
      const html=require('../lib/views').render('tla-path',data,{title:data.title},{metaCsp:true});
      fs.writeFileSync(path.join(dir,entry+'.html'),html);
      console.log(entry,r.steps,r.pathCount,r.effects,r.gaps);
    }
    if(env.DT_TEST_MAVEN){
      // Use the fixture as the candidate. A temporary base removes just its
      // SENT branch and delivered guard so the coverage denominator is clear.
      const source=path.join(home,'shipping');
      fs.cpSync(root,source,{recursive:true,filter:f=>!['target','.git'].includes(path.basename(f))});
      fs.cpSync(path.join(root,'../dict-lib/src/main/java'),path.join(source,'src/main/java'),{recursive:true});
      const pom=path.join(source,'pom.xml');
      fs.writeFileSync(pom,fs.readFileSync(pom,'utf8').replace(/<dependency><groupId>com\.acme\.common<\/groupId>.*?<\/dependency>/,''));
      const tests=path.join(source,'src/test/java/com/acme/ship');
      fs.mkdirSync(tests,{recursive:true});
      fs.copyFileSync(path.join(__dirname,'tla/ShipmentFlowTest.java'),path.join(tests,'ShipmentFlowTest.java'));
      const file='src/main/java/com/acme/ship/ShipmentService.java';
      const original=fs.readFileSync(path.join(source,file),'utf8');
      fs.writeFileSync(path.join(source,file),original.replace(/        if \(s.getStatus.*?\n/,'').replace(/        if \(change.status[\s\S]*?        }\n/,''));
      const git=(...args)=>execFileSync('git',['-c','user.name=Tester','-c','user.email=test@example.test',...args],{cwd:source,stdio:'pipe'});
      git('init','-q','-b','main');git('add','.');git('commit','-qm','Before status rules');
      const {id:workspace}=await W.open({project:'fixtures',repo,url:'file://'+source,ref:'main'});
      W.write(workspace,file,{content:original});
      W.reindex(workspace);
      const idx=await settle('semantic_index',{repo:'work/'+workspace,language:'java'});
      let job;
      for(const [name,selector] of [['sent-only','ShipmentFlowTest#sent'],['all-statuses','ShipmentFlowTest']]){
        const test=await settle('test_run',{workspace,mode:'build',coverage:true,tests:[selector]});
        if(test.outcome!=='passed'||!test.coverage?.id)throw Error(JSON.stringify({...test,execution:undefined,coverage:test.coverage?.gaps}).slice(0,2000));
        const args=job?{job}:{revisionSet:idx.revisionSet,entry:'changeStatus'};
        const result=await settle('tla_path',{...args,workspace,report:test.coverage.id,tlc:!!env.DT_TLC_JAR,
          title:'Shipment status · '+selector+' · mock broker and repository'});
        job=result.job;
        console.log(name,JSON.stringify(result.coverage));
        if(result.coverage?.status!==(name==='sent-only'?'violated':'satisfied'))throw Error('Unexpected coverage verdict');
        const data=require('../lib/results').load(new URL(result.view).pathname.split('/').pop()).data;
        fs.writeFileSync(path.join(dir,name+'.html'),require('../lib/views').render('tla-path',data,{title:data.title},{metaCsp:true}));
      }
    }
  }finally{
    await require('../lib/isolate').stop();
    await require('../lib/state-store').close();
    fs.rmSync(home,{force:true,recursive:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
