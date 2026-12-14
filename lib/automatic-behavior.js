// Differential characterization. Never learn expectations from the edited tree.
// Both builds use private snapshots. No generated sources in the developer checkout.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const W=require('./workspace'),CI=require('./codeindex'),G=require('./git');
const check=require('./execution').check;
const adapter='dtprobe.DtBehaviorTest';
const fail=message=>{throw new Error(message);};
const dependencies=[
  ['org.junit.jupiter','junit-jupiter','5.10.5'],
  ['com.fasterxml.jackson.core','jackson-databind','2.17.2'],
  ['org.springframework','spring-jdbc','6.1.14'],
  ['org.springframework','spring-web','6.1.14'],
  ['org.aspectj','aspectjweaver','1.9.22.1'],
  ['org.springframework.kafka','spring-kafka','3.2.4'],
  ['org.springframework.kafka','spring-kafka-test','3.2.4'],
  ['com.zaxxer','HikariCP','5.1.0'],
  ['org.yaml','snakeyaml','2.2'],
  ['org.postgresql','postgresql','42.7.4']
];
function plan(id,files,required){
  const graph=require('./impact').load({repos:'work/'+id});
  const classes=W.keys(id).flatMap(k=>CI.load(k).impact_().classes.filter(c=>!c.test).map(c=>({...c,repo:k})));
  const app=classes.filter(c=>c.repo==='work/'+id);
  const primary=app.filter(c=>files.includes(c.file));
  const roots=new Set(primary.map(c=>c.id));
  const entryTypes=new Set();
  // Walk back to application services when an edited helper/aspect has no external entry of its own.
  const queue=[...graph.nodes.values()].filter(n=>n.kind==='method'&&n.repo==='work/'+id&&files.includes(n.file)).map(n=>n.id);
  const seen=new Set(queue);
  for(const key of queue){
    if(seen.size>1000)fail('Too many callers for automatic probes. Narrow the entry scope.');
    const n=graph.nodes.get(key);
    if(n?.repo==='work/'+id)roots.add(n.legacyId.split('#')[0]);
    for(const edge of graph.rev.get(key)||[])if(['calls','dispatch','possible-advice'].includes(edge.kind)&&!seen.has(edge.from)){
      queue.push(edge.from);seen.add(edge.from);
    }
  }
  for(const c of app)if(roots.has(c.id)&&['service','controller'].includes(c.role))entryTypes.add(c);
  if(!entryTypes.size)for(const c of primary)if(!c.annos.includes('Aspect'))entryTypes.add(c);
  const bootRoots=app.filter(c=>c.annos.includes('SpringBootApplication')).map(c=>c.file.split('src/main/')[0]);
  const entries=[];
  if(bootRoots.length===1){
    const belongs=c=>c.file.split('src/main/')[0]===bootRoots[0];
    for(const c of entryTypes)if(!belongs(c))entryTypes.delete(c);
    if(!entryTypes.size)for(const c of app)if(belongs(c)&&['service','controller'].includes(c.role))entryTypes.add(c);
  }
  for(const c of entryTypes)for(const m of c.methods){
    if(m.ctor||m.abstract||!m.mods.includes('public')||m.mods.includes('static')||!m.params.length)continue;
    entries.push({type:c.id,method:m.name,file:c.file});
  }
  if(!entries.length||entries.length>12)fail('Automatic replay needs 1–12 public application methods with inputs.');
  const aspects=classes.filter(c=>c.annos.includes('Aspect')).map(c=>c.id);
  const implementations=classes.filter(c=>c.role==='service'||c.annos.includes('Component')||
    (c.repo==='work/'+id&&c.annos.includes('Configuration')&&!c.annos.some(a=>['ComponentScan','EnableAutoConfiguration','SpringBootApplication'].includes(a))&&
      (!bootRoots.length||bootRoots.includes(c.file.split('src/main/')[0])))).map(c=>c.id);
  const group=prefix=>required.filter(k=>k.startsWith(prefix+' ')).map(k=>k.slice(prefix.length+1));
  const topics=group('kafka'),tables=group('table');
  const projections=require('./change-effects').project(graph,[...graph.nodes.values()].filter(n=>n.kind==='method'&&n.repo==='work/'+id&&files.includes(n.file)).map(n=>n.id));
  // Read dependencies may gate the observed writes. Unexpected writes to a
  // read-only fixture have no matching effects array and fail observation.
  for(const e of projections?.effects||[])if(e.kind==='table'&&e.access==='read'&&!tables.includes(e.target))tables.push(e.target);
  if(group('http').some(r=>!/^\w+ [\w.:-]*\//.test(r)))fail('Unresolved HTTP method or route');
  if(topics.some(t=>!/^[-\w.]{1,249}$/.test(t)))fail('Unresolved Kafka topic');
  const ddl=[],fixtures=[];
  const modules=[...new Set(app.map(c=>c.file.split('src/main/')[0]).filter(m=>!m||m.endsWith('/')))];
  if(tables.length){
    ddl.push('create table dt_observed(seq bigserial,relation text,payload jsonb)',
      `create function dt_capture() returns trigger language plpgsql as $$
       begin insert into public.dt_observed(relation,payload) values(tg_argv[0],jsonb_build_object(
        'op',lower(tg_op),'before',case when tg_op!='INSERT' then to_jsonb(old) end,
        'after',case when tg_op!='DELETE' then to_jsonb(new) end));return null;end $$`);
    for(const t of tables){
      if(!/^[a-z_]\w*(\.[a-z_]\w*)?$/.test(t))fail('Unsupported table identifier');
      const columns=new Set();
      let where;
      for(const effect of projections?.effects||[])if(effect.kind==='table'&&effect.target===t){
        const source=effect.where.replace(/:\d+$/,'');
        const text=CI.read(effect.repo,source,{from:1,to:10000}).text;
        for(const m of text.matchAll(/\b(?:update\s+([\w.]+)\s+set\s+([^";]+?)|delete\s+from\s+([\w.]+))\s+where\s+(\w+)\s*=\s*\?/gi)){
          if((m[1]||m[3]).toLowerCase()!==t)continue;
          where=m[4].toLowerCase();
          columns.add(where);
          for(const a of (m[2]||'').matchAll(/(?:^|,)\s*(\w+)\s*=/g))columns.add(a[1].toLowerCase());
        }
        for(const m of text.matchAll(/\binsert\s+into\s+([\w.]+)\s*\(([\w,\s]+)\)/gi))
          if(m[1].toLowerCase()===t)for(const col of m[2].split(','))columns.add(col.trim().toLowerCase());
      }
      fixtures.push({table:t,columns:[...columns],where,index:ddl.length+Number(t.includes('.'))});
      if(t.includes('.'))ddl.push('create schema if not exists '+t.split('.')[0]);
      ddl.push('create table '+t+' ('+[...columns].map(c=>c+' text').join(',')+')',
        "create trigger dt_changes after insert or update or delete on "+t+" for each row execute function dt_capture('"+t+"')");
    }
  }
  return {fixtures,modules,input:{entries,aspects,implementations,boot:!!bootRoots.length,application:bootRoots.length===1?app.find(c=>c.annos.includes('SpringBootApplication')).id:null,internal:classes.map(c=>c.id),seeds:[],topics,tables,http:!!group('http').length,required},ddl};
}
async function checkout(root,dir,revision){
  const env={GIT_INDEX_FILE:dir+'.index'};
  await G.git(['read-tree',revision],root,[],{env});
  const listing=await G.git(['ls-files','--stage','-z'],root,[],{env});
  if(listing.split('\0').some(s=>s&&!/^100(644|755) /.test(s)))fail('Replay requires regular Git files without symlinks or submodules');
  fs.mkdirSync(dir);
  await G.git(['checkout-index','--all','--prefix='+dir+'/'],root,[],{env});
}
function install(dir,probe,cfg){
  const TR=require('./testrun');
  const p=TR.plan(dir,probe.entries.map(e=>e.file));
  if(!p.tool||probe.entries.some(e=>TR.plan(dir,[e.file]).module!==p.module))fail('Select one Maven or Gradle application module');
  const file=path.join(p.modDir,'src/test/java/dtprobe/DtBehaviorTest.java');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'DtBehaviorTest.java'),file,fs.constants.COPYFILE_EXCL);
  if(probe.application)fs.copyFileSync(path.join(__dirname,'DtBoot.java'),path.join(path.dirname(file),'DtBoot.java'),fs.constants.COPYFILE_EXCL);
  p.selectors=[adapter];
  const cmd=TR.command(dir,p,[adapter],cfg);
  if(p.tool==='maven'){
    const pom=path.join(p.modDir,'pom.xml'),xml=fs.readFileSync(pom,'utf8');
    const managed=xml.includes('spring-boot-starter-parent');
    const added=dependencies.filter(([,a])=>!xml.includes('<artifactId>'+a+'</artifactId>')).map(([g,a,v])=>
      '<dependency><groupId>'+g+'</groupId><artifactId>'+a+'</artifactId>'+(managed?'':'<version>'+v+'</version>')+'<scope>test</scope></dependency>').join('');
    const body=xml.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g,m=>' '.repeat(m.length));
    const at=body.indexOf('</dependencies>');
    if(at<0)fail('Missing project dependency section');
    fs.writeFileSync(pom,xml.slice(0,at)+added+xml.slice(at));
  }else{
    const init=dir+'.gradle';
    fs.writeFileSync(init,"gradle.projectsEvaluated { allprojects { if(plugins.hasPlugin('java')) {\n"+
      [...dependencies,['org.junit.platform','junit-platform-launcher','1.10.5']].map(d=>"dependencies.add('testImplementation','"+d.join(':')+"')").join('\n')+
      "\ntasks.withType(Test).configureEach { useJUnitPlatform() } } } }");
    cmd.args.push('--init-script',init,'--rerun-tasks','--no-build-cache');
  }
  return {cmd,p};
}
// Read each revision independently. Never forward system endpoints or credentials.
function settings(modDir){
  const files=['application.yml','application.yaml','application.properties'].map(name=>path.join(modDir,'src/main/resources',name))
    .filter(file=>fs.existsSync(file)).map(file=>({path:file,text:fs.readFileSync(file,'utf8')}));
  const {merged}=require('./passport/extract').loadConfig(files,{profile:''});
  const result={};
  for(let [key,value] of Object.entries(merged)){
    if(/password|token|secret|credential|url|host|server|endpoint|username|api[-_.]?key|private[-_.]?key/i.test(key))continue;
    if(/^spring\./.test(key)&&!/^spring\.kafka\.producer\./.test(key))continue;
    key=key.replace(/(key|value)Serializer$/,'$1-serializer');
    if(/^spring\.kafka\.producer\.(key|value)-serializer$/.test(key)&&!/^[-\w.$]+$/.test(value))fail('Unresolved Kafka serializer');
    if(/^[\w.$-]{1,256}$/.test(value))result[key]=value;
  }
  return result;
}
async function run(session,{workspace,cfg,root,env,executionTarget,coverage,log}){
  const {input,ddl}=session.auto;
  if(executionTarget.metadata.kind!=='local')fail('Generated probes require a local scratch target');
  const TR=require('./testrun'),db=require('./testdb');
  const tmp=fs.mkdtempSync(path.join(path.dirname(root),'.dt-probe-'));
  async function replay(label,revision){
    check();
    const start=performance.now();
    const dir=path.join(tmp,label);
    log('Automatic effects: build '+label+' in a private snapshot');
    await checkout(root,dir,revision);
    const digest=require('./semantic-observations').digest(dir);
    const {cmd,p}=install(dir,input,cfg);
    const schema=[...ddl],seeds=[];
    if(!input.application&&session.auto.fixtures.length){
      const F=require('./probe-fixtures'),sql=F.resources(dir,session.auto.modules);
      for(const f of session.auto.fixtures){
        const fixture=F.fixture(f.table,sql,f.columns,f.where);
        schema[f.index]=fixture.ddl;
        seeds.push(...fixture.seeds);
      }
    }
    const nonce=crypto.randomUUID(),file=path.join(tmp,nonce+'.json');
    const planFile=path.join(tmp,nonce+'.plan');

    const vars={...env,DT_EFFECT_OUTPUT:file,DT_EFFECT_NONCE:nonce,DT_PROBE_PLAN:planFile};
    for(const k of Object.keys(vars))if(/^DT_(SCENARIO|FIXTURE)_|^SPRING_(DATASOURCE|KAFKA|ELASTICSEARCH)_/.test(k))delete vars[k];
    if(label==='candidate'&&coverage?.state==='collecting'){
      if(p.tool==='maven')cmd.args.push('-DargLine='+JSON.stringify('-javaagent:'+coverage.agent+'=destfile='+coverage.exec+',append=true'));
      else cmd.args.push('--init-script',require('./workspace-coverage').gradleInit(coverage,p));
    }
    const databases=[];
    try{
      const boot=!!input.application;
      const count=boot?input.entries.length*2:1;
      if(ddl.length||boot&&fs.existsSync(path.join(p.modDir,'src/main/resources/db'))){
        for(let i=0;i<count;i++)databases.push(await db.create(nonce,boot?[]:schema,{privateRole:true}));
      }
      const scratch=databases[0];
      const capture=ddl.filter((s,i)=>i<2||s.startsWith('create trigger'));
      fs.writeFileSync(planFile,JSON.stringify({...input,seeds,capture,databases,settings:settings(p.modDir)}),{flag:'wx',mode:0o600});
      const prepared=performance.now();
      if(scratch)Object.assign(vars,{DT_PROBE_JDBC:scratch.jdbcUrl,DT_PROBE_USER:scratch.user,DT_PROBE_PASSWORD:scratch.password});
      const result=await TR.exec(cmd.cmd,cmd.args,{...executionTarget,cwd:cmd.cwd,env:vars,timeoutMs:cfg.timeoutMs});
      check();
      const test=TR.parseReports([path.join(p.modDir,'target/surefire-reports'),path.join(p.modDir,'build/test-results/test')],0)
        .find(c=>c.class===adapter&&c.name.replace(/\(\)$/,'')==='replay');
      if(result.code!==0||test?.status!=='passed'||!fs.existsSync(file))fail('Automatic '+label+' replay failed. Check test dependencies, Spring wiring, serializers, input types and scratch fixtures.'+(test?.type?' '+test.type:''));
      if(label==='candidate'&&coverage?.state==='collecting'){
        const modules=new Map([[p.module,p]]);
        for(const f of coverage.scope.files){
          const module=TR.plan(dir,[f.path]);
          if(module.tool)modules.set(module.module,module);
        }
        coverage.classes=[...modules.values()].flatMap(m=>require('./workspace-coverage').snapshot(coverage,m,dir));
      }
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.size>4194304)fail('Invalid probe report');
      const report=JSON.parse(fs.readFileSync(file,'utf8'));
      if(report.nonce!==nonce||report.cases?.length!==input.entries.length*2)fail('Incomplete '+label+' observations');
      return {nonce,report,digest,ms:test.ms,timings:{prepareMs:Math.round(prepared-start),buildAndTestMs:Math.round(performance.now()-prepared),cases:report.timings}};
    }finally{
      const drops=await Promise.allSettled(databases.map(d=>db.drop(d.database)));
      const failed=drops.find(d=>d.status==='rejected');
      if(failed)throw failed.reason;
    }
  }
  try{
    const {verify}=require('./behavior-proof');
    const baseline=await replay('HEAD',session.candidate.head);
    const expected={version:1,quietMs:500,cases:baseline.report.cases};
    const diagnostics=require('./semantic-observations');
    const capture=workspace&&diagnostics.enabled()&&session.base.analysis.revisionSet;
    if(!capture)verify(expected,input.required,baseline.nonce,baseline.report);
    const current=await replay('candidate',session.candidate.tree);
    if(capture){
      try{diagnostics.save(workspace,session,baseline,current);}
      catch{log('Could not retain comparison diagnostics');}
      verify(expected,input.required,baseline.nonce,baseline.report);
    }
    const checked=verify(expected,input.required,current.nonce,current.report);
    return {...checked,level:'generated-regression',head:session.candidate.head,tree:session.candidate.tree,
      runtime:input.application?'spring-boot':'spring-context',timings:{head:baseline.timings,candidate:current.timings},
      entries:input.entries.map(e=>e.type+'#'+e.method),ms:current.ms};
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
module.exports={plan,run};
