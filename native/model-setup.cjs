// One-time, opt-in configuration of a paired laptop. A dedicated credential
// authenticates WebUI. It never authenticates to the upstream model service.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');

function credential(home){
  try{
    const value=execFileSync('ssh',['-F',path.join(home,'ssh.config'),'-T','-o','BatchMode=yes',
      '-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no',
      '-o','ForwardX11=no','-o','ConnectTimeout=10','dt-lab',
      "cd ~/dt-executor && sed -n 's/^DT_MODEL_TOKEN=//p' .env.webui"],
      {encoding:'utf8',timeout:20000,maxBuffer:256,stdio:['ignore','pipe','ignore']}).trim();
    if(/^[a-f0-9]{64}$/.test(value))return value;
  }catch{}
  throw Error('Cannot read the model pairing token. Run ./executor model-provider on the PC and verify SSH access.');
}
function replace(file,data){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,data,{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
  } finally {fs.rmSync(tmp,{force:true});}
}
function setup(home,environment,readToken=credential){
  const config=path.join(home,'config.json'),env=path.join(home,'.env');
  if(![config,env].every(f=>fs.lstatSync(f).isFile()))throw Error('Use regular paired configuration files.');
  const cfg=JSON.parse(fs.readFileSync(config,'utf8'));
  let vars=fs.readFileSync(env,'utf8');
  const tokens=cfg.server?.accessTokens;
  if(!cfg.execution?.workers?.lab || !tokens?.some(t=>t.id==='lab-ui'))throw Error('Use a paired laptop home.');
  const existing=tokens.find(t=>t.id==='lab-model');
  if(existing && (existing.modelOnly!==true || existing.token!=='${DT_MODEL_TOKEN}' || existing.revoked))
    throw Error('Existing model identity must be reviewed before setup.');
  if(environment && (!Object.hasOwn(cfg.envs||{},environment) || !/^[\w-]+$/.test(environment)))
    throw Error('Unknown provider environment. Use the name from config.json.');
  const provider={useLaptopModels:true,...(environment&&{environment})};
  const allowed=cfg.llm?.pairedProvider?.models;
  if(allowed!==undefined)provider.models=allowed;
  const token=readToken(home);
  if(!/^[a-f0-9]{64}$/.test(token)||vars.split(/\r?\n/).some(line=>!line.startsWith('DT_MODEL_TOKEN=')&&line.includes(token)))
    throw Error('Invalid or overlapping model credentials.');
  if (!existing && /^\s*(?:export\s+)?DT_MODEL_TOKEN\s*=/m.test(vars))
    throw Error('Existing model secrets require a manual merge.');
  if(!existing)tokens.push({id:'lab-model',role:'user',token:'${DT_MODEL_TOKEN}',modelOnly:true,tools:[],envs:[]});
  cfg.llm??={};
  cfg.llm.pairedProvider=provider;
  vars=vars.replace(/^DT_MODEL_TOKEN=.*(?:\r?\n|$)/gm,'');
  vars+=(vars && !vars.endsWith('\n')?'\n':'')+'DT_MODEL_TOKEN='+token+'\n';
  replace(env,vars);
  replace(config,JSON.stringify(cfg,null,2)+'\n');
}
if(require.main===module){
  try{
    setup(process.argv[2],process.argv[3]);
    console.error('Paired OpenAI provider configured. WebUI will use http://dt-gateway:8443/model/v1');
  }catch(e){console.error(e instanceof SyntaxError?'Invalid paired configuration':e.message);process.exitCode=1;}
}
module.exports={setup};
