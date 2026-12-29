// Operator CLI only. Never register this with MCP or fall back here from a worker.
const fs=require('node:fs'),path=require('node:path');
const C=require('./config'), B=require('./buildenv');
const {readSelected}=require('./home-env');
const system=/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|USERNAME|USER|SHELL|TMPDIR|TEMP|TMP|LANG|LC_\w+|TZ|TERM|JAVA_HOME|JDK_HOME|MAVEN_HOME|M2_HOME|MAVEN_OPTS|JAVA_TOOL_OPTIONS|GRADLE_OPTS|GRADLE_USER_HOME|(?:HTTPS?|NO|ALL)_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|XDG_RUNTIME_DIR)$/i;
const docker=/^(DOCKER_(HOST|TLS_VERIFY|CERT_PATH|CONFIG|CONTEXT|API_VERSION)|TESTCONTAINERS_[A-Z0-9_]+)$/;
const internal=/^DT_(?:WORKER|RUNNER|NATIVE|UI|MODEL)_TOKEN$/i;
function options(input) {
  const pos=input.indexOf('--'), tasks=pos<0?[]:input.slice(pos+1);
  const own=pos<0?input:input.slice(0,pos);
  let name,project;
  for(let i=0;i<own.length;i++){
    if(own[i]==='--env' && own[i+1] && !name) name=own[++i];
    else if(!own[i].startsWith('-') && !project)project=own[i];
    else throw Error('Use test-local [project] [--env NAME] [-- task ...]');
  }
  const cwd=fs.realpathSync(project||'.');
  name??=C.envNames()[0];
  const state=C.load();
  if(!Object.hasOwn(state.raw.envs||{},name))throw Error('Choose a configured environment from '+C.envNames().join(', '));
  const vars={...state.secrets,...(state.envVars?.[name]??readSelected(C.HOME,name,state.raw.envs[name],C.parseEnvFile))};
  const cfg=C.getTests(vars);
  const has=file=>fs.existsSync(path.join(cwd,file));
  const tool=['gradlew','gradlew.bat','build.gradle','build.gradle.kts','settings.gradle','settings.gradle.kts'].some(has)
    ?'gradle':['mvnw','mvnw.cmd','pom.xml'].some(has)?'maven':null;
  if(!tool)throw Error('Choose a Gradle or Maven project directory');
  const gradle=tool==='gradle';
  const build=B.forBuild(cfg,tool,vars);
  const env={}, props={};
  for(const [key,value] of Object.entries(process.env))if(system.test(key))env[key]=value;
  for(const [key,value] of Object.entries({...process.env,...vars})) {
    if(docker.test(key) || B.repositoryName(key) || cfg.passEnv.includes(key) ||
       (gradle && /^ORG_GRADLE_PROJECT_\w+$/.test(key)))env[key]=value;
  }
  Object.assign(env,build.env);
  if(gradle){
    for(const [k,v] of Object.entries(env))if(k.startsWith('ORG_GRADLE_PROJECT_'))props[k.slice('ORG_GRADLE_PROJECT_'.length)]=v;
    B.bridgeRepository(props,env);
    for(const [k,v] of Object.entries(props))env['ORG_GRADLE_PROJECT_'+k]=v;
  }
  for(const key of Object.keys(env))if(internal.test(key))delete env[key];
  if(cfg.javaHome){
    env.JAVA_HOME=cfg.javaHome;
    const key=Object.keys(env).find(k=>k.toUpperCase()==='PATH')||'PATH';
    env[key]=[path.join(cfg.javaHome,'bin'),env[key]].filter(Boolean).join(path.delimiter);
  }
  if(gradle && cfg.gradleHome)env.GRADLE_USER_HOME=cfg.gradleHome;
  const args=[...build.args,...(tasks.length?tasks:['test']),...cfg.args];
  if(cfg.offline)args.push(gradle?'--offline':'-o');
  if(!gradle && cfg.mavenSettings)args.push('-s',cfg.mavenSettings);
  const win=process.platform==='win32';
  const wrapper=gradle?(win?'gradlew.bat':'gradlew'):(win?'mvnw.cmd':'mvnw');
  let cmd=cfg[tool] || (gradle?(win?'gradle.bat':'gradle'):(win?'mvn.cmd':'mvn'));
  if(has(wrapper)){
    if(win)cmd=wrapper;
    else {cmd='sh';args.unshift(wrapper);}
  }
  const secrets=[...build.secrets,...Object.entries(env).filter(([k])=>/pass|secret|token|key|auth|cred/i.test(k)).map(([,v])=>v)].filter(v=>v && v.length>=3);
  return {tool,name,cmd,args,cwd,env,secrets,timeoutMs:cfg.timeoutMs};
}
function windowsBatch(cmd,args) {
  const parts=[cmd,...args].map(s=>{
    if(/["\r\n%!^&|<>]/.test(s))throw Error('Unsupported Windows batch argument');
    return '"'+s+'"';
  });
  return ['/d','/v:off','/s','/c','"'+parts.join(' ')+'"'];
}
// Older docker-java clients use an API below the floor enforced by newer
// engines. Probe the user's selected engine without altering the daemon.
function dockerApi(env,probe) {
  if(/-Dapi\.version=/.test([env.JAVA_TOOL_OPTIONS,env.GRADLE_OPTS,env.MAVEN_OPTS].join(' ')))return;
  let version=env.DOCKER_API_VERSION;
  if(!version){
    const value=probe();
    const match=/^1\.(\d{2,3}) (1\.\d{2,3})$/.exec(value);
    if(!match || Number(match[1])<=32)return;
    version='1.'+Math.min(Number(match[2].slice(2)),Math.max(44,Number(match[1])));
  }
  if(!/^1\.\d{2,3}$/.test(version))return;
  env.JAVA_TOOL_OPTIONS=[env.JAVA_TOOL_OPTIONS,'-Dapi.version='+version].filter(Boolean).join(' ');
}
async function run(args) {
  const o=options(args);
  dockerApi(o.env,()=>{
    const result=require('node:child_process').spawnSync('docker',['version','--format','{{.Server.MinAPIVersion}} {{.Server.APIVersion}}'],
      {env:o.env,encoding:'utf8',timeout:3500,windowsHide:true,stdio:['ignore','pipe','ignore']});
    return result.status===0?result.stdout.trim():'';
  });
  const tree=require('./process-tree');
  const batch=process.platform==='win32' && /\.(bat|cmd)$/i.test(o.cmd);
  console.error('Running trusted '+o.tool+' project on this computer ('+o.name+'). Uses this terminal’s Docker access.');
  const p=tree.spawnTree(batch?process.env.ComSpec||'cmd.exe':o.cmd,batch?windowsBatch(o.cmd,o.args):o.args,
    {cwd:o.cwd,env:o.env,windowsVerbatimArguments:batch,stdio:['inherit','pipe','pipe']});
  let timedOut=false;
  const stop=()=>tree.stop(p);
  const timer=setTimeout(()=>{timedOut=true;stop();},o.timeoutMs);
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,stop);
  try {
    const read=async stream=>{
      const lines=require('node:readline').createInterface({input:stream,crlfDelay:Infinity});
      for await(const line of lines)console.error(B.mask(line,o.secrets));
    };
    const [exit]=await Promise.all([require('node:events').once(p,'close'),read(p.stdout),read(p.stderr)]);
    return {tool:o.tool,environment:o.name,placement:'terminal',code:timedOut?124:exit[0]??1,timedOut};
  } finally {
    clearTimeout(timer);
    for(const sig of ['SIGINT','SIGTERM'])process.off(sig,stop);
  }
}
module.exports={run,options,windowsBatch,dockerApi};
