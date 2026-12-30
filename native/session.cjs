// The only application configuration is the operator's original home.
// The OS-local record remembers SSH trust choices, never generated credentials.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,execFileSync}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {applyNetwork,privateRanges,starter,indexing}=require('./connect.cjs');
const {linked,privateFile}=require('../lib/home-env');
const base=require('./config.example.json');
const digest=b=>createHash('sha256').update(b).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const defaults=path.join(process.env.LOCALAPPDATA || process.env.XDG_STATE_HOME || path.join(os.homedir(),'.local','state'),'dev-tool');
const address=/^([\w][\w.-]{0,62})@([a-zA-Z0-9][\w.-]{0,252})$/;
function locations(legacy){
  const dir=legacy ? path.dirname(path.resolve(legacy)) : defaults;
  return {legacy:legacy || path.join(dir,'paired'),file:path.join(dir,'connection.json')};
}
const offlineIds=['lab-offline','lab-pg'];
function webuiTarget(t){
  if(t?.worker!=='lab' || t.reviewed!==true || !Array.isArray(t.principals) || !t.principals.includes('lab-ui'))return;
  // Only the shared WebUI grant belongs to this connection.
  return {...t,principals:['lab-ui']};
}
function migrateTargets(old,settings){
  const targets=old.tests?.targets||{};
  // Missing or restricted targets must not reappear with fresh-install defaults.
  // Keep only supported non-secret preferences, never arbitrary command or env fields.
  for(const id of offlineIds){
    const t=webuiTarget(targets[id]);
    const expected=base.tests.targets[id];
    if(same(t,expected))continue;
    const overrides={};
    if(t?.gradleBuildCache===false || t?.gradleBuildCache===undefined)overrides.gradleBuildCache=false;
    if(id==='lab-pg' && Array.isArray(t?.postgresModes) && t.postgresModes.includes('fresh') &&
       t.postgresModes.every(m=>['fresh','persistent','template'].includes(m)))overrides.postgresModes=t.postgresModes;
    const normalized=t && {routes:[],gradleBuildCache:false,...t};
    (settings.offline??={})[id]=same(normalized,{...expected,...overrides})?overrides:false;
  }
  // Ignore unrelated workers, private targets and disabled examples. A live
  // grant must still match the generated route and its reviewed revision.
  for(const id of ['lab-executor','lab-vpn']){
    const t=webuiTarget(targets[id]);
    const route=old.execution.routes?.[id];
    if(!t || !route || !settings.envs.includes(t.environment))continue;
    const policy=id==='lab-executor'?{executorRouting:true,allowedAddresses:[]}:
      {vpnInterface:route.vpnInterface,allowedAddresses:route.allowedAddresses};
    if(id==='lab-vpn' && (typeof policy.vpnInterface!=='string' || !policy.vpnInterface.trim() ||
       !Array.isArray(policy.allowedAddresses) || !policy.allowedAddresses.length))continue;
    const generated={envs:{[t.environment]:{}},execution:{workers:old.execution.workers},tests:{targets:{}}};
    applyNetwork(generated,settings,t.environment,policy);
    if(same(t,generated.tests.targets[id]) && same(route,generated.execution.routes[id]))
      (settings.routes??=[]).push({environment:t.environment,policy});
  }
  const selected=old.tests?.webuiTarget;
  settings.target=[...offlineIds,'lab-executor','lab-vpn'].includes(selected)?selected:'lab-offline';
}
function previous(old,options) {
  const ssh=path.join(old,'ssh.config');
  if(!fs.existsSync(ssh))return;
  const lines=fs.readFileSync(ssh,'utf8').trim().split(/\r?\n/).map(x=>x.trim());
  const host=lines.find(x=>x.startsWith('HostName '))?.slice(9);
  const user=lines.find(x=>x.startsWith('User '))?.slice(5);
  if(!host || !user || !same(lines,['Host dt-lab','HostName '+host,'User '+user,'StrictHostKeyChecking yes','LocalForward 127.0.0.1:3000 127.0.0.1:3000']))
    throw Error('Custom SSH configuration detected. Keep using the explicit -PairedHome launcher for that installation.');
  const destination=user+'@'+host;
  const explicit=options.source && options.pc===destination;
  if(!fs.existsSync(path.join(old,'config.json'))){
    if(explicit)return;
    throw Error('Incomplete previous connection. Start once with -SourceHome and -Pc '+destination+'.');
  }
  const oldConfig=read(privateFile(old,'config.json'));
  const root=fs.existsSync(path.join(old,'source-home')) ? fs.readFileSync(privateFile(old,'source-home'),'utf8').trim() : oldConfig.tests?.gradleSourceHome;
  const clients=oldConfig.server?.accessTokens||[];
  const ui=clients.find(t=>t.id==='lab-ui');
  const model=clients.find(t=>t.id==='lab-model');
  if(!ui && !clients.some(t=>t.principal==='lab-ui')){
    if(explicit)return;
    throw Error('Incomplete previous connection. Start once with -SourceHome and -Pc '+destination+' to use the original folder.');
  }
  if(!ui || ui.revoked || ui.modelOnly || (ui.principal && ui.principal!=='lab-ui') ||
    clients.filter(t=>t.id==='lab-ui').length!==1 || !Array.isArray(ui.envs))
    throw Error('Cannot migrate revoked or customized WebUI access. The old installation is unchanged.');
  const settings={source:root,pc:destination,envs:ui.envs,model:false};
  if(['work','cache','repos','passports'].some(dir=>fs.existsSync(path.join(old,dir))))
    settings.data=fs.realpathSync(old);
  // Keep the existing restrictions. Never import tokens or application values.
  for(const field of ['tools','story','expiresAt'])if(ui[field]!==undefined)settings[field]=ui[field];
  const worker=oldConfig.execution?.workers?.lab;
  if(worker?.transport!=='openssh')throw Error('Expected an SSH worker for migration.');
  settings.semantic=worker.semantic;
  settings.maxBuilds=worker.maxBuilds;
  if(model?.revoked)settings.modelRevoked=true;
  if(model && !model.revoked && model.modelOnly && oldConfig.llm?.pairedProvider?.useLaptopModels){
    const provider=oldConfig.llm.pairedProvider;
    settings.model={environment:provider.environment,models:provider.models,expiresAt:model.expiresAt};
  }
  migrateTargets(oldConfig,settings);
  const trust=path.join(old,'pc-builder');
  if(fs.existsSync(trust)){
    if(fs.readFileSync(trust,'utf8').trim().toLowerCase()!==digest(fs.readFileSync(ssh)))
      throw Error('Saved SSH host settings changed. Verify the PC before migration.');
    settings.builder='pc';
  }
  return settings;
}
function resolve(options={},paths=locations()) {
  const saved=fs.existsSync(paths.file)?read(paths.file):previous(paths.legacy,options);
  const source=options.source || saved?.source || process.env.DT_HOME || process.env.DT_CONFIG_DIR ||
    (fs.existsSync(path.resolve('config.json')) ? process.cwd() : undefined);
  const pc=options.pc || saved?.pc;
  if(!pc)return {source,local:true};
  if(!address.test(pc))throw Error('Use an SSH destination in user@host form.');
  if(!source)throw Error('Select your existing folder containing config.json with -SourceHome.');
  const root=fs.realpathSync(source);
  if(saved && (saved.pc!==pc || (saved.source && fs.realpathSync(saved.source)!==root)))
    throw Error('This connection belongs to another home or PC. Use up with the desired folder for local operation.');
  const cfg=read(privateFile(root,'config.json'));
  const names=Object.keys(cfg.envs||{});
  if(!names.length || !names.every(n=>/^[\w-]+$/.test(n)))throw Error('Expected named environments in config.json.');
  const state={...saved,source:root,pc};
  state.envs??=names;
  if(!saved)state.semantic=true;
  if(!saved || options.pc)state.builder??='pc';
  if(options.builder && options.builder!=='auto')state.builder=options.builder;
  if(options.envs)state.envs=options.envs==='all'?names:options.envs.split(',').map(x=>x.trim());
  if(!Array.isArray(state.envs)||state.envs.some(n=>!names.includes(n)))throw Error('Choose only environments in config.json. Use -WebUIEnvs to update the saved list.');
  if(options.tools){
    if(state.tools && !same(state.tools,starter) && !same(state.tools,indexing))
      throw Error('Refusing to overwrite customized tool permissions.');
    if(options.tools==='enabled')delete state.tools;
    else if(options.tools==='starter')state.tools=starter;
    else throw Error('Unknown tool policy');
  }
  if(options.semantic){
    state.semantic=true;
    if(same(state.tools,starter))state.tools=indexing;
  }
  if(options.models || options.modelEnv) {
    if(state.modelRevoked)throw Error('The previous model connection was revoked.');
    state.model={...state.model,environment:options.modelEnv||state.model?.environment};
  }
  if(state.model?.environment && !names.includes(state.model.environment))throw Error('Unknown model environment.');
  if(options.network || options.vpnInterface){
    if(options.network && options.vpnInterface)throw Error('Select one network mode.');
    const policy=options.network ? {executorRouting:true,allowedAddresses:[]} :
      {vpnInterface:options.vpnInterface,allowedAddresses:privateRanges(options.ranges||'')};
    const old=state.routes?.find(r=>!!r.policy.executorRouting===!!options.network);
    const environment=options.vpnEnv||old?.environment||state.envs[0];
    state.routes=[...(state.routes||[]).filter(r=>r!==old),{environment,policy}];
    state.target=options.network?'lab-executor':'lab-vpn';
  }
  const [,login,host]=address.exec(pc);
  const ui={id:'lab-ui',role:'user',envs:state.envs};
  for(const field of ['tools','story','expiresAt'])if(state[field]!==undefined)ui[field]=state[field];
  const config={envs:Object.fromEntries(names.map(n=>[n,{}])),server:{accessTokens:[ui]},
    execution:{workers:{lab:{transport:'openssh',hostAlias:host,maxBuilds:state.maxBuilds||2,semantic:state.semantic}}},
    tests:{targets:{}}};
  for(const id of offlineIds){
    const overrides=state.offline?.[id];
    if(overrides===false)continue;
    const target={...base.tests.targets[id]};
    if(overrides?.gradleBuildCache===false)target.gradleBuildCache=false;
    if(id==='lab-pg' && overrides?.postgresModes)target.postgresModes=overrides.postgresModes;
    config.tests.targets[id]=target;
  }
  for(const r of state.routes||[])applyNetwork(config,ui,r.environment,r.policy);
  // Never switch an unavailable default to a live route implicitly.
  config.tests.webuiTarget=Object.hasOwn(config.tests.targets,state.target) ? state.target : 'lab-offline';
  linked(root,config,()=>({}),{session:true});
  return {state,config,login,record:paths.file};
}

const sshOptions=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
  '-o','ForwardAgent=no','-o','ForwardX11=no','-o','ConnectTimeout=10'];
function fetchKeys(pc) {
  // The PC installer creates distinct random keys on first use and retains
  // them across restarts. Never read or transfer any application env files.
  const cmd="cd ~/dt-executor && sh native/provision-worker.sh >&2 && systemctl --user start dt-worker.service && sed -n '/^DT_WORKER_TOKEN=/p' .env.worker && sed -n '/^DT_UI_TOKEN=/p; /^DT_MODEL_TOKEN=/p' .env.webui";
  try{return execFileSync('ssh',[...sshOptions,pc,cmd],{encoding:'utf8',timeout:45000,maxBuffer:2048,stdio:['ignore','pipe','ignore']});}
  catch {throw Error('Cannot start the PC connection. Check SSH host trust, key login and the installed dt-worker service.');}
}
function prepare(plan,fetch=fetchKeys) {
  const {config,state,login,record}=plan;
  const keys=new Map();
  for(const line of fetch(state.pc).trim().split(/\r?\n/)){
    const pair=/^DT_(WORKER|UI|MODEL)_TOKEN=([a-f0-9]{64})$/.exec(line);
    if(!pair || keys.has(pair[1]))throw Error('Unexpected SSH credential response.');
    keys.set(pair[1],pair[2]);
  }
  const workerToken=keys.get('WORKER'),uiToken=keys.get('UI'),modelToken=keys.get('MODEL');
  if(!workerToken || !uiToken || new Set(keys.values()).size!==keys.size)
    throw Error('The installed PC returned missing or overlapping internal credentials.');
  if(state.model && !modelToken)throw Error('The PC model bridge is unavailable. Check the installed model provider.');
  if(modelToken && state.model!==false && !state.modelRevoked){
    config.server.accessTokens.push({id:'lab-model',role:'user',tools:[],envs:[],modelOnly:true,expiresAt:state.model?.expiresAt});
    config.llm={pairedProvider:{useLaptopModels:true,environment:state.model?.environment,models:state.model?.models}};
  }
  const data=state.data||state.source;
  const text=JSON.stringify(state)+'\n';
  fs.mkdirSync(path.dirname(record),{recursive:true,mode:0o700});
  if(!fs.existsSync(record) || fs.readFileSync(record,'utf8')!==text){
    const temp=record+'.'+randomUUID();
    try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});fs.renameSync(temp,record);}
    finally{fs.rmSync(temp,{force:true});}
  }
  return {config,data,record,stamp:digest(text),login,workerToken,uiToken,modelToken:config.llm ? modelToken : undefined};
}

function options(args){
  const out={};
  while(args.length){
    const arg=args.shift();
    if(['network','models','semantic'].includes(arg))out[arg]=true;
    else if(['source','pc','builder','envs','tools','vpnEnv','vpnInterface','ranges','modelEnv'].includes(arg)&&args.length)out[arg]=args.shift();
    else throw Error('Invalid launcher option.');
  }
  return out;
}
async function run(binary,plan) {
  const source=plan.state.source;
  const payload=prepare(plan);
  const env={...process.env,DT_HOME:source};
  delete env.DT_SSH_CONFIG;
  for(const name of ['DT_WORKER_TOKEN','DT_UI_TOKEN','DT_MODEL_TOKEN'])delete env[name];
  const target=payload.config.tests.webuiTarget;
  console.error('Using '+source+' with '+plan.state.pc+'.');
  if(target==='lab-executor')console.error('Builds use laptop DNS and TCP, including VPN destinations.');
  else if(target==='lab-vpn')console.error('Builds use the selected VPN interface and private ranges.');
  else if(!Object.hasOwn(payload.config.tests.targets,target))console.error('No approved default build. To use the laptop network for trusted builds, restart with -ExecutorNetwork.');
  else console.error('Offline builds. For trusted builds needing private downloads, restart with -ExecutorNetwork.');
  const child=spawn(binary,['connect'],{env,stdio:['pipe','inherit','inherit']});
  const stop=()=>{if(child.exitCode===null)child.kill('SIGTERM');};
  process.once('SIGTERM',stop);
  // Ctrl+C is delivered to the entire foreground process group.
  process.once('SIGINT',()=>{if(process.platform!=='win32')child.kill('SIGINT');});
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify(payload));
  const [code,signal]=await require('node:events').once(child,'exit');
  process.exitCode=code??(signal==='SIGINT'?130:1);
}

async function main(){
  const [mode,...args]=process.argv.slice(2);
  if(mode==='--serve'){
    const chunks=[];
    for await(const chunk of process.stdin)chunks.push(chunk);
    process[Symbol.for('dt.native.session')]=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    process.argv.splice(1,2);
    require(process.argv[1]);
    return;
  }
  if(mode==='--resolve'){
    const plan=resolve(options(args));
    // Windows PowerShell 5 decodes external command output with the active code page.
    const result=plan.local?{source:plan.source}:{source:plan.state.source,pc:plan.state.pc,builder:plan.state.builder};
    console.log(JSON.stringify(result).replace(/[^\x00-\x7f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
    return;
  }
  if(mode==='--start'){
    const binary=args.shift();
    const plan=resolve(options(args));
    if(plan.local)throw Error('First connection needs the PC SSH address, for example -Pc user@host.');
    await run(binary,plan);
    return;
  }
  throw Error('Use the executor launcher.');
}
if(require.main===module)main().catch(e=>{console.error(e instanceof SyntaxError?'Invalid JSON in the home or connection record.':e.message);process.exitCode=1;});
module.exports={resolve,prepare,locations,fetchKeys};
