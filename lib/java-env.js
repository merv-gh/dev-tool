// The compose runner gets DT_JAVA_HOME, while Maven's launcher reads JAVA_HOME.
const fs=require('node:fs'),path=require('node:path');
function environment(cfg,env){
  const home=cfg.javaHome||env.JAVA_HOME;
  if(!home)return env;
  const bin=path.join(home,'bin');
  return {...env,JAVA_HOME:home,PATH:[bin,...(env.PATH||'').split(path.delimiter).filter(p=>p&&p!==bin)].join(path.delimiter)};
}
let cachedPath,cachedHome;
function discover(){
  if(cachedPath!==undefined&&cachedPath===process.env.PATH)return cachedHome;
  cachedPath=process.env.PATH;
  cachedHome=locate();
  return cachedHome;
}
function locate(){
  // Only accept a real JDK behind the javac on PATH. /usr/bin on macOS
  // contains launchers, not an installed Java home.
  for(const dir of (process.env.PATH||'').split(path.delimiter)){
    if(!path.isAbsolute(dir))continue;
    try{
      const compiler=fs.realpathSync(path.join(dir,process.platform==='win32'?'javac.exe':'javac'));
      const home=path.dirname(path.dirname(compiler));
      if(fs.existsSync(path.join(home,'release'))&&fs.existsSync(path.join(home,'bin',process.platform==='win32'?'java.exe':'java')))return home;
    }catch{}
  }
  if(process.platform==='darwin'){
    const result=require('node:child_process').spawnSync('/usr/libexec/java_home',[],{encoding:'utf8',timeout:2000});
    const home=result.stdout?.trim();
    if(result.status===0&&home&&fs.existsSync(path.join(home,'bin','javac')))return home;
  }
  return null;
}
module.exports={environment,discover};
