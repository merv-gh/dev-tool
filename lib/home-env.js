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

// A linked home owns application settings. Keep the paired installation's
// identity, route grants and state separate. Do not copy stale source secrets
// over new values, or replace a missing environment with the first one.
function linked(root,paired,parse) {
  const source=JSON.parse(fs.readFileSync(privateFile(root,'config.json'),'utf8').replace(/^\uFEFF/,''));
  if(!source.envs || Array.isArray(source.envs) || !Object.keys(source.envs).length || source.execution)
    throw Error('Expected the original configuration with named environments and no worker settings');
  const files=environmentFiles(root,source);
  const credentials=['DT_UI_TOKEN','DT_WORKER_TOKEN','DT_MODEL_TOKEN'];
  const secrets={};
  for(const name of ['.env.browser','.env.personal','.env'])
    if(fs.existsSync(path.join(root,name)))Object.assign(secrets,parse(privateFile(root,name)));
  if(credentials.some(k=>Object.hasOwn(secrets,k)))throw Error('Use an unpaired source home for application settings');
  const envVars={};
  for(const [name,names] of Object.entries(files)){
    const vars={};
    for(const f of names)Object.assign(vars,parse(privateFile(root,f)));
    if(credentials.some(k=>Object.hasOwn(vars,k)))throw Error('Pairing credentials cannot come from an environment file');
    envVars[name]=vars;
  }
  const lab=paired.server?.accessTokens?.find(t=>t.id==='lab-ui');
  if(!lab || paired.execution?.workers?.lab?.transport!=='openssh' || !lab.envs?.every(n=>Object.hasOwn(source.envs,n)))
    throw Error('Review paired WebUI environment grants before removing a source environment');
  const managed=paired.server.accessTokens.filter(t=>['lab-ui','lab-model'].includes(t.id));
  const accessTokens=[...(source.server?.accessTokens||[]),...managed];
  if(source.server?.accessTokens?.some(t=>['lab-ui','lab-model'].includes(t.id)||['lab-ui','lab-model'].includes(t.principal)))
    throw Error('Source identity conflicts with the paired connection');
  // Source targets may describe ordinary local builds. Only the separate
  // pairing can define a remote worker target.
  const targets={...source.tests?.targets,...paired.tests.targets};
  for(const [id,target] of Object.entries(source.tests?.targets||{}))
    if(target.worker)throw Error('Use the pairing to configure remote targets');
  const raw={...source,execution:paired.execution,server:{...source.server,securityProfile:'team',accessTokens},
    tests:{...source.tests,compileCheck:false,gradleSourceHome:root,gradleEnvFiles:files,
      targets,webuiTarget:paired.tests.webuiTarget}};
  if(paired.llm?.pairedProvider)raw.llm={...source.llm,pairedProvider:paired.llm.pairedProvider};
  return {raw,secrets,envVars,credentials};
}
module.exports.linked=linked;
