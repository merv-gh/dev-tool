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
function environmentFiles(root,cfg) {
  const index=Object.create(null);
  for (const [name,def] of Object.entries(cfg.envs)) {
    if (!def || typeof def!=='object' || Array.isArray(def)) throw Error('Invalid environment entry.');
    const candidates = ['envs/.env.'+name,'envs/'+name+'.env','envs/'+name+'/.env','.env.'+name];
    const matches = candidates.filter(f=>fs.existsSync(path.join(root,f)));
    if (!def.envFile && !def.envFiles && matches.length>1) throw Error('Set envFile explicitly for '+name+' because multiple files match.');
    if (def.envFiles && def.envFile) throw Error('Choose envFile or envFiles for '+name);
    const selected = def.envFiles ?? (def.envFile ? [def.envFile] : matches);
    if (!Array.isArray(selected) || selected.some(f=>typeof f!=='string')) throw Error('Invalid envFiles for '+name);
    index[name]=selected.map(file=>{
      const rel=file.replaceAll('\\','/');
      if(!/^[\w. /-]+$/.test(rel) || rel.split('/').some(s=>!s || s==='.' || s==='..'))
        throw Error('Use relative environment file names in the source home.');
      return rel;
    });
  }
  return index;
}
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
    const file = path.join(root,rel);
    const within = path.relative(root,fs.realpathSync(file));
    if (path.isAbsolute(within) || within.startsWith('..'+path.sep) || !fs.lstatSync(file).isFile())
      throw Error('Environment files must be regular files inside the source home.');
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
  const files = new Map();
  for (const name of ['.env','.env.browser','.env.personal']) {
    if (fs.existsSync(path.join(root,name))) files.set(name,read(name));
  }
  cfg.tests??={};
  cfg.tests.gradleSourceHome=root;
  cfg.tests.gradleEnvFiles=environmentFiles(root,cfg);
  for (const [name,def] of Object.entries(cfg.envs)) {
    const selected=cfg.tests.gradleEnvFiles[name];
    if (!selected.length) continue;
    const dest = 'envs/.env.'+name;
    if ([...files.keys()].some(f=>f.toLowerCase()===dest.toLowerCase())) throw Error('Conflicting environment names.');
    files.set(dest,selected.map(read).join('\n'));
    def.envFile=dest;
    delete def.envFiles;
  }
  if ([...files.values()].some(s=>/^\s*(?:export\s+)?DT_(?:WORKER|UI)_TOKEN\s*=/m.test(s)))
    throw Error('Pairing tokens already exist in the source. Merge manually.');
  const example = structuredClone(require('./config.example.json'));
  const principal = example.server.accessTokens[0];
  principal.envs=[names[0]];
  cfg.server ??= {};
  cfg.server.securityProfile='team';
  (cfg.server.accessTokens ??= []).push(principal);
  cfg.execution={workers:example.execution.workers};
  cfg.tests ??= {};
  cfg.tests.targets ??= {};
  for (const id of ['lab-offline','lab-pg']) cfg.tests.targets[id]=example.tests.targets[id];
  const pair=fetchPair(host,user).trim();
  const keys=/^DT_WORKER_TOKEN=([a-f0-9]{64})\r?\nDT_UI_TOKEN=([a-f0-9]{64})$/.exec(pair);
  if (!keys || keys[1]===keys[2]) throw Error('Invalid or overlapping pairing credentials.');
  files.set('.env',(files.get('.env') || '')+'\n'+pair+'\n');
  files.set('config.json',JSON.stringify(cfg,null,2)+'\n');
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
  if (!fs.lstatSync(file).isFile()) throw Error('Expected a regular paired config.json.');
  const cfg=JSON.parse(fs.readFileSync(file,'utf8'));
  const ui=cfg.server?.accessTokens?.filter(t=>t.id==='lab-ui')||[];
  const [token]=ui;
  if (!cfg.execution?.workers?.lab || ui.length!==1 || token.role!=='user' ||
      token.token!=='${DT_UI_TOKEN}' || token.revoked || token.modelOnly || token.principal && token.principal!=='lab-ui')
    throw Error('Expected the generated lab-ui user in a paired home.');
  return {cfg,token,file};
}
function pcSemantic(home) {
  const {file,cfg}=pairedUI(home);
  const lab=cfg.execution.workers.lab;
  if (lab.transport!=='openssh') throw Error('Joern requires a paired SSH worker.');
  if (lab.semantic!==true) {
    lab.semantic=true;
    publishConfig(file,cfg);
  }
}
function webuiEnvironments(home,selection) {
  const {cfg,token,file}=pairedUI(home);
  const known=Object.keys(cfg.envs||{});
  const names=selection==='all'?known:String(selection||'').split(',').map(s=>s.trim());
  if(!names.length || names.some(name=>!name || !known.includes(name)))
    throw Error('Choose configured environment names separated by commas or all. Available: '+known.join(', '));
  // Persist the exact set so adding a new environment later never grants access silently.
  const allowed=known.filter(name=>names.includes(name));
  if(!require('node:util').isDeepStrictEqual(allowed,token.envs)){
    token.envs=allowed;
    publishConfig(file,cfg);
  }
  return allowed;
}
function toolPolicy(home,mode) {
  if (!['enabled','starter'].includes(mode)) throw Error('Expected enabled or starter.');
  const {cfg,token,file}=pairedUI(home);
  const starter=require('./config.example.json').server.accessTokens[0].tools;
  if (Object.hasOwn(token,'tools') && JSON.stringify(token.tools)!==JSON.stringify(starter))
    throw Error('The lab-ui tools list was customized. Review server.accessTokens in the paired config.json before changing it.');
  if ((mode==='enabled')===!Object.hasOwn(token,'tools'))return;
  if (mode==='enabled') delete token.tools;
  else token.tools=starter;
  publishConfig(file,cfg);
}
function publishConfig(file,cfg){
  const tmp=file+'.'+require('node:crypto').randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,JSON.stringify(cfg,null,2)+'\n',{mode:0o600,flag:'wx'});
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
  const name=policy.executorRouting?'lab-executor':'lab-vpn';
  const environment=envName||cfg.execution?.routes?.[name]?.environment||ui?.envs?.[0];
  if((!policy.executorRouting&&!policy.vpnInterface?.trim())||cfg.execution?.workers?.lab?.transport!=='openssh'||
     !Object.hasOwn(cfg.envs||{},environment)||!ui.envs?.includes(environment))
    throw Error('Use a paired home and an environment granted to lab-ui. Pinned routes also require an adapter and ranges.');
  const route={network:true,worker:'lab',environment,dependency:name,...policy,ttlSeconds:3600};
  const revision=require('node:crypto').createHash('sha256').update(JSON.stringify(route)).digest('hex');
  const target={worker:'lab',principals:['lab-ui'],reviewed:true,kind:'live-dev',allowLive:true,
    environment,effects:'read-only',deployment:{revision},resolveDependencies:true,
    ...(policy.executorRouting?{gradleRepository:true}:{}),
    dependencies:[{id:name,environment,kind:'vpn-network',access:'read-only'}],routes:[name]};
  cfg.execution.routes??={};
  for(const [entries,expected] of [[cfg.execution.routes,route],[cfg.tests.targets,target]]){
    if(Object.hasOwn(entries,name)&&!require('node:util').isDeepStrictEqual(entries[name],expected))
      throw Error('Review the existing '+name+' route and target in the paired config.json before changing them.');
    entries[name]=expected;
  }
  cfg.tests.webuiTarget=name;
  publishConfig(file,cfg);
  return {environment,linked:!!cfg.tests.gradleSourceHome};
}
if (require.main===module) {
  try {
    if(process.argv[2]==='--gradle-home'){
      gradleHome(process.argv[3],process.argv[4]);
      console.error('Linked the original laptop folder for repository settings on trusted networked Gradle builds.');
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
      console.error('Paired WebUI indexing uses the PC Joern worker over SSH. Existing tool grants are unchanged.');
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
module.exports={connect,toolPolicy,pcSemantic,laptopNetwork,executorNetwork,gradleHome,webuiEnvironments};
