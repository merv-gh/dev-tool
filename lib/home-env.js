// One home layout shared by pairing and operator-initiated builds.
const fs=require('node:fs'),path=require('node:path');
const candidates=name=>['envs/.env.'+name,'envs/'+name+'.env','envs/'+name+'/.env','.env.'+name];
function environmentFiles(root,cfg) {
  const index=Object.create(null);
  for (const [name,def] of Object.entries(cfg.envs)) {
    if (!/^[\w-]+$/.test(name) || !def || typeof def!=='object' || Array.isArray(def)) throw Error('Invalid environment entry.');
    const matches = candidates(name).filter(f=>fs.existsSync(path.join(root,f)));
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
function privateFile(root,name) {
  const file=path.join(root,name);
  const within=path.relative(fs.realpathSync(root),fs.realpathSync(file));
  if(path.isAbsolute(within) || within.startsWith('..'+path.sep) || !fs.lstatSync(file).isFile())
    throw Error('Environment files must be regular files inside the source home.');
  return file;
}
function readSelected(root,name,def,parse) {
  const values={};
  for(const file of environmentFiles(root,{envs:{[name]:def}})[name])Object.assign(values,parse(privateFile(root,file)));
  return values;
}
module.exports={candidates,environmentFiles,privateFile,readSelected};

const credentials=['DT_UI_TOKEN','DT_WORKER_TOKEN','DT_MODEL_TOKEN'];
const managedIds=new Set(['lab-ui','lab-model']);
function applicationTokens(entries,resolve=value=>value) {
  if(entries===undefined)return [];
  if(!Array.isArray(entries))throw Error('server.accessTokens must be a list');
  // An old alias must never authenticate as the current SSH connection.
  return entries.filter(t=>!managedIds.has(resolve(t?.id)) && !managedIds.has(resolve(t?.principal)) &&
    !(typeof t?.token==='string' && /\$\{DT_(?:UI|MODEL|WORKER)_TOKEN(?:\}|:-)/i.test(t.token)));
}
module.exports.applicationTokens=applicationTokens;

// The home supplies application settings. Only the active connection can
// supply worker routes, service identities and their credentials.
function linked(root,paired,parse,{session=false,interpolate}={}) {
  const source=JSON.parse(fs.readFileSync(privateFile(root,'config.json'),'utf8').replace(/^\uFEFF/,''));
  if(!source.envs || Array.isArray(source.envs) || !Object.keys(source.envs).length)
    throw Error('Expected named environments in config.json');
  const files=environmentFiles(root,source);
  function read(file){
    const vars=parse(privateFile(root,file));
    for(const k of Object.keys(vars))if(credentials.includes(k.toUpperCase()))delete vars[k];
    return vars;
  }
  const secrets={};
  for(const name of ['.env.browser','.env.personal','.env'])
    if(fs.existsSync(path.join(root,name)))Object.assign(secrets,read(name));
  const envVars={};
  for(const [name,names] of Object.entries(files)){
    const vars={};
    for(const f of names)Object.assign(vars,read(f));
    envVars[name]=vars;
  }
  const lab=paired.server?.accessTokens?.find(t=>t.id==='lab-ui');
  if(!lab || paired.execution?.workers?.lab?.transport!=='openssh' || !lab.envs?.every(n=>Object.hasOwn(source.envs,n)))
    throw Error('Review paired WebUI environment grants before removing a source environment');
  const resolve=interpolate && (value=>interpolate(value,k=>secrets[k]??process.env[k]));
  const accessTokens=applicationTokens(source.server?.accessTokens,resolve);
  // A native session adds the current credentials only at authentication
  // time. Older linked installations resolve their own token references.
  if(!session)accessTokens.push(...paired.server.accessTokens.filter(t=>managedIds.has(t.id)));
  const local=Object.entries(source.tests?.targets||{}).filter(([,target])=>!target?.worker);
  const targets={...Object.fromEntries(local),...paired.tests.targets};
  const raw={...source,execution:paired.execution,server:{...source.server,securityProfile:'team',accessTokens},
    tests:{...source.tests,compileCheck:false,gradleSourceHome:root,gradleEnvFiles:files,
      targets,webuiTarget:paired.tests.webuiTarget}};
  if(paired.llm?.pairedProvider)raw.llm={...source.llm,pairedProvider:paired.llm.pairedProvider};
  return {raw,secrets,envVars,credentials};
}
module.exports.linked=linked;
