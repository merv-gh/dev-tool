// Create a separate laptop home from a private installation. Never modify the
// source home, transmit it, or copy a build cache, plugin or checkout.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

function credentials(host, user) {
  const cmd = "cd ~/dt-executor && sed -n '/^DT_WORKER_TOKEN=/p' .env.worker && sed -n '/^DT_UI_TOKEN=/p' .env.webui";
  try {
    return execFileSync('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
      '-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','ForwardX11=no',
      '-o','ConnectTimeout=10',user+'@'+host,cmd],{encoding:'utf8',timeout:20000,maxBuffer:2048,stdio:['ignore','pipe','ignore']});
  } catch {
    throw Error('Cannot read the two pairing values. Verify the SSH host key, key-based login and ~/dt-executor on the PC.');
  }
}
const {environmentFiles,privateFile}=require('../lib/home-env');
function gradleHome(home,source){
  const file=path.join(home,'config.json');
  const root=fs.realpathSync(source);
  const cfg=JSON.parse(fs.readFileSync(file,'utf8'));
  const original=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  if(!cfg.tests || cfg.execution?.workers?.lab?.transport!=='openssh' ||
     !original.envs || !Object.keys(cfg.envs).every(k=>Object.hasOwn(original.envs,k)))
    throw Error('Choose the original configuration folder for this pairing.');
  cfg.tests.gradleSourceHome=root;
  cfg.tests.gradleEnvFiles=environmentFiles(root,original);
  publishConfig(file,cfg);
  publish(path.join(home,'source-home'),root+'\n');
}
function connect(destination, source, address, fetchPair = credentials) {
  const parts = /^([a-zA-Z0-9_][\w.-]{0,62})@([a-zA-Z0-9][\w.-]{0,252})$/.exec(address || '');
  if (!parts || !source || !destination) throw Error('Specify a private source home and user@host.');
  const [,user,host] = parts;
  const root = fs.realpathSync(source);
  const target = path.resolve(destination);
  if (fs.existsSync(target)) throw Error('Paired home exists. Use connect without import arguments to start it.');
  if (target.startsWith(root+path.sep)) throw Error('Use a paired home outside the original directory.');
  const read = name => {
    const rel = String(name).replaceAll('\\','/');
    if (!/^[\w. /-]+$/.test(rel) || rel.split('/').some(s=>!s || s==='.' || s==='..'))
      throw Error('Use relative environment file names in the source home.');
    const file = privateFile(root,rel);
    return fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');
  };
  let cfg;
  try { cfg = JSON.parse(read('config.json')); }
  catch { throw Error('Expected valid config.json in the source home.'); }
  const names = Object.keys(cfg?.envs || {});
  if (!names.length || Array.isArray(cfg.envs) || !names.every(name=>/^[\w-]+$/.test(name)))
    throw Error('Expected named environments under config.json envs.');
  if (cfg.execution || cfg.tests?.targets?.['lab-offline'] || cfg.tests?.targets?.['lab-pg'] ||
      cfg.server?.accessTokens?.some(t=>t.id==='lab-ui' || t.principal==='lab-ui'))
    throw Error('Pairing would overlap existing targets, execution settings or identities. Merge manually.');
  const envFiles=environmentFiles(root,cfg);
  const inputNames=['.env','.env.browser','.env.personal'].filter(f=>fs.existsSync(path.join(root,f)));
  for(const name of new Set([...inputNames,...Object.values(envFiles).flat()]))
    if(/^\s*(?:export\s+)?DT_(?:WORKER|UI|MODEL)_TOKEN\s*=/m.test(read(name)))
      throw Error('Pairing tokens already exist in the source. Merge manually.');
  const example = structuredClone(require('./config.example.json'));
  const principal = example.server.accessTokens[0];
  principal.envs=[names[0]];
  const pair=fetchPair(host,user).trim();
  const keys=/^DT_WORKER_TOKEN=([a-f0-9]{64})\r?\nDT_UI_TOKEN=([a-f0-9]{64})$/.exec(pair);
  if (!keys || keys[1]===keys[2]) throw Error('Invalid or overlapping pairing credentials.');
  // Only PC credentials belong in the private pairing. The runtime reads the
  // application and its environment files directly from the original home.
  const files=new Map();
  files.set('.env',pair+'\n');
  files.set('source-home',root+'\n');
  const settings={envs:Object.fromEntries(names.map(name=>[name,{}])),
    server:{securityProfile:'team',accessTokens:[principal]},execution:{workers:example.execution.workers},
    tests:{compileCheck:false,gradleSourceHome:root,gradleEnvFiles:envFiles,
      targets:Object.fromEntries(['lab-offline','lab-pg'].map(id=>[id,example.tests.targets[id]]))}};
  files.set('config.json',JSON.stringify(settings,null,2)+'\n');
  files.set('ssh.config',[
    'Host dt-lab','  HostName '+host,'  User '+user,'  StrictHostKeyChecking yes',
    '  LocalForward 127.0.0.1:3000 127.0.0.1:3000',''
  ].join('\n'));
  fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  const tmp=fs.mkdtempSync(target+'.tmp-');
  try {
    fs.mkdirSync(path.join(tmp,'envs'),{mode:0o700});
    for (const [name,body] of files) fs.writeFileSync(path.join(tmp,name),body,{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,target);
  } catch(e) { fs.rmSync(tmp,{recursive:true,force:true}); throw e; }
  return names.length;
}
// Apply only to the generated WebUI identity. Absence of "tools" means
// follow the active registry, still subject to the normal user policy.
function pairedUI(home) {
  const file=path.join(home,'config.json');
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile())
    throw Error('Missing paired config.json. Choose the saved pairing folder with -PairedHome. Use -SourceHome for the original settings.');
  let cfg;
  try {cfg=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
  catch {throw Error('Cannot read the paired config.json. Check the JSON in the pairing folder.');}
  if (!cfg?.execution?.workers?.lab)
    throw Error('Missing execution.workers.lab in the paired config.json. Use -PairedHome for the saved connection and -SourceHome for your original folder.');
  const tokens=cfg.server?.accessTokens;
  const ui=Array.isArray(tokens)?tokens.filter(t=>t?.id==='lab-ui'):[];
  if (!ui.length) throw Error('No lab-ui entry in the paired config.json under server.accessTokens. Restore the original paired entry or select the correct -PairedHome.');
  if (ui.length!==1) throw Error('Duplicate lab-ui entries in the paired config.json under server.accessTokens. Only one WebUI account is supported.');
  const [token]=ui;
  if (token.revoked) throw Error('The paired lab-ui account is revoked. Connection settings were left unchanged.');
  if (token.modelOnly) throw Error('The paired lab-ui account is marked modelOnly. Use a separate lab-model account for model requests.');
  if (token.principal!==undefined && token.principal!=='lab-ui')
    throw Error('The paired lab-ui entry overrides its principal. Worker permissions belong to lab-ui. Restore that identity before connecting.');
  if (token.token!=='${DT_UI_TOKEN}')
    throw Error('The paired lab-ui entry needs the literal token reference ${DT_UI_TOKEN}. Keep the value in the private pairing .env file.');
  if (!['user','admin'].includes(token.role??'user'))
    throw Error('Invalid role in the paired lab-ui entry. Use user for the shared WebUI connection.');
  // The runtime constrains the shared account to user access even if an older
  // pairing names the admin role. Never rewrite a role or widen a grant here.
  return {cfg,token,file};
}
const starter=require('./config.example.json').server.accessTokens[0].tools;
const indexing=[...starter,'semantic_capabilities','semantic_index','semantic_search','semantic_query','semantic_trace','tla_path'];
const same=require('node:util').isDeepStrictEqual;
function pcSemantic(home) {
  const {file,cfg,token}=pairedUI(home);
  const lab=cfg.execution.workers.lab;
  if (lab.transport!=='openssh') throw Error('Joern requires a paired SSH worker.');
  if (lab.semantic!==true || same(token.tools,starter)) {
    if(same(token.tools,starter))token.tools=indexing;
    lab.semantic=true;
    publishConfig(file,cfg);
  }
}
function webuiEnvironments(home,selection) {
  const {cfg,token,file}=pairedUI(home);
  const link=path.join(home,'source-home');
  const current=fs.existsSync(link)?JSON.parse(fs.readFileSync(privateFile(fs.readFileSync(link,'utf8').trim(),'config.json'),'utf8')).envs:cfg.envs;
  const known=Object.keys(current||{});
  if(known.some(n=>!/^[\w-]+$/.test(n)))throw Error('Invalid source environment name');
  const names=selection==='all'?known:String(selection||'').split(',').map(s=>s.trim());
  if(!names.length || names.some(name=>!name || !known.includes(name)))
    throw Error('Choose configured environment names separated by commas or all. Available: '+known.join(', '));
  // Persist the exact set so adding a new environment later never grants access silently.
  const allowed=known.filter(name=>names.includes(name));
  if(!require('node:util').isDeepStrictEqual(allowed,token.envs)){
    token.envs=allowed;
    if(fs.existsSync(link))cfg.envs=Object.fromEntries(known.map(n=>[n,{}]));
    publishConfig(file,cfg);
  }
  return allowed;
}
function toolPolicy(home,mode) {
  if (!['enabled','starter'].includes(mode)) throw Error('Expected enabled or starter.');
  const {cfg,token,file}=pairedUI(home);
  if (Object.hasOwn(token,'tools') && !same(token.tools,starter) && !same(token.tools,indexing))
    throw Error('The lab-ui tools list was customized. Review server.accessTokens in the paired config.json before changing it.');
  if (mode==='enabled' ? !Object.hasOwn(token,'tools') : same(token.tools,starter))return;
  if (mode==='enabled') delete token.tools;
  else token.tools=starter;
  publishConfig(file,cfg);
}
function publishConfig(file,cfg){publish(file,JSON.stringify(cfg,null,2)+'\n');}
function publish(file,content){
  const tmp=file+'.'+require('node:crypto').randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,content,{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
function privateRanges(list) {
  const ranges=[...new Set(list.split(',').map(s=>s.trim()))];
  if (ranges.length>32) throw Error('Use up to 32 private IPv4 networks.');
  for (const range of ranges) {
    const [ip,len,...extra]=range.split('/');
    const [a,b]=ip.split('.').map(Number);
    const bits=Number(len);
    const min=a===10?8:a===172&&b>=16&&b<=31?12:a===192&&b===168?16:33;
    const value=ip.split('.').reduce((n,x)=>n*256+Number(x),0);
    if(extra.length||!require('node:net').isIPv4(ip)||!/^\d{1,2}$/.test(len)||bits<min||bits>32||value%2**(32-bits))
      throw Error('Use comma-separated private IPv4 network addresses with CIDR prefixes, for example 10.42.0.0/16.');
  }
  return ranges;
}
function laptopNetwork(home,vpnInterface,ranges,envName){
  configureNetwork(home,envName,{vpnInterface,allowedAddresses:privateRanges(ranges)});
}
function executorNetwork(home,envName){
  return configureNetwork(home,envName,{executorRouting:true,allowedAddresses:[]});
}
function configureNetwork(home,envName,policy){
  const {file,cfg,token:ui}=pairedUI(home);
  const result=applyNetwork(cfg,ui,envName,policy);
  publishConfig(file,cfg);
  return result;
}
function applyNetwork(cfg,ui,envName,policy){
  const name=policy.executorRouting?'lab-executor':'lab-vpn';
  const environment=envName||cfg.execution?.routes?.[name]?.environment||ui?.envs?.[0];
  if((!policy.executorRouting&&!policy.vpnInterface?.trim())||cfg.execution?.workers?.lab?.transport!=='openssh'||
     !Object.hasOwn(cfg.envs||{},environment)||!ui.envs?.includes(environment))
    throw Error('Choose an environment granted to WebUI for laptop routing. Pinned routes also require an adapter and ranges.');
  function generated(environment){
  const route={network:true,worker:'lab',environment,dependency:name,...policy,ttlSeconds:3600};
  const revision=require('node:crypto').createHash('sha256').update(JSON.stringify(route)).digest('hex');
  const target={worker:'lab',principals:['lab-ui'],reviewed:true,kind:'live-dev',allowLive:true,
    environment,effects:'read-only',deployment:{revision},resolveDependencies:true,
    ...(policy.executorRouting?{gradleRepository:true}:{}),
    dependencies:[{id:name,environment,kind:'vpn-network',access:'read-only'}],routes:[name]};
  return {route,target};
  }
  cfg.execution.routes??={};
  const old=cfg.execution.routes[name];
  if(old || cfg.tests.targets[name]){
    const expected=generated(old?.environment);
    if(!same(old,expected.route)||!same(cfg.tests.targets[name],expected.target))
      throw Error('Review the existing '+name+' route and target in the paired config.json before changing them.');
  }
  const next=generated(environment);
  cfg.execution.routes[name]=next.route;
  cfg.tests.targets[name]=next.target;
  cfg.tests.webuiTarget=name;
  return {environment,linked:!!cfg.tests.gradleSourceHome};
}
if (require.main===module) {
  try {
    if(process.argv[2]==='--summary'){
      const {cfg,token}=pairedUI(process.argv[3]);
      if (token.role==='admin') console.error('The shared lab-ui connection runs as user even if configured as admin. Use a separate operator account for administration.');
      const tools=token.tools ? token.tools.length+' named tools' : 'all enabled user tools, including writes';
      const id=cfg.tests?.webuiTarget||'lab-offline';
      const target=cfg.tests?.targets?.[id];
      const route=cfg.execution.routes?.[target?.routes?.[0]];
      const network=route?.executorRouting?'through laptop DNS and TCP':route?.network?'through selected laptop VPN ranges':route?'through selected service routes':'offline';
      console.error('Open WebUI uses lab-ui (user), '+tools+' in '+(token.envs||['all environments']).join(', ')+'. Home restrictions still apply.');
      console.error('Use test_run with workspace only. Default PC build '+id+' is '+network+'. Use test_targets to check permissions.');
      if (!route) console.error('Offline builds cannot download dependencies. To allow laptop networking, restart with executor.ps1 connect -ExecutorNetwork.');
      console.error('Gradle and Maven tests can use private Docker on the PC. For a trusted local checkout use executor.ps1 test -Project <path>.');
      return;
    }
    if(process.argv[2]==='--gradle-home'){
      gradleHome(process.argv[3],process.argv[4]);
      console.error('Linked the original config.json, environment files and Gradle settings. Paired credentials, grants and routes stay separate.');
      return;
    }
    if(process.argv[2]==='--executor-network'){
      const {environment,linked}=executorNetwork(process.argv[3],process.argv[4]);
      console.error('WebUI tests now default to lab-executor ('+environment+'). Trusted builds can use laptop DNS and private and public TCP routes, including VPN destinations.');
      if (!linked) console.error('No original Gradle folder linked. Use -SourceHome with the folder containing config.json and envs to load its gradle.properties.');
      return;
    }
    if(process.argv[2]==='--laptop-network'){
      laptopNetwork(...process.argv.slice(3));
      console.error('WebUI tests now default to lab-vpn. Trusted test code on this target can reach every TCP port in the approved ranges. Offline targets are unchanged.');
      return;
    }
    if(process.argv[2]==='--pc-semantic'){
      pcSemantic(process.argv[3]);
      console.error('Paired WebUI indexing uses the PC Joern worker over SSH. Starter access includes semantic tools and tla_path. Customized tool grants are preserved.');
      return;
    }
    if(process.argv[2]==='--webui-envs'){
      const names=webuiEnvironments(process.argv[3],process.argv[4]);
      console.error('Shared WebUI environment access: '+names.join(', ')+'. Default: '+names[0]+'.');
      return;
    }
    if(process.argv[2]==='--webui-tools'){
      toolPolicy(process.argv[3],process.argv[4]);
      console.error(process.argv[4]==='enabled'
        ? 'All users of this WebUI connection can use enabled non-admin tools, including write operations. Environment restrictions still apply.'
        : 'Restored the starter tools for this WebUI connection.');
      return;
    }
    const count=connect(...process.argv.slice(2,5));
    console.error('Created a separate paired home for '+count+' environment(s). WebUI access is limited to the first environment. VPN routes are off.');
  } catch(e) { console.error(e instanceof SyntaxError?'Invalid source configuration':e.message); process.exitCode=1; }
}
module.exports={starter,indexing,applyNetwork,privateRanges,connect,toolPolicy,pcSemantic,laptopNetwork,executorNetwork,gradleHome,webuiEnvironments};
