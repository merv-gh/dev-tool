// A lexical coupling estimate, including lazy require() calls. No application imports.
const fs=require('node:fs');
const path=require('node:path');
function sources(root,dir,extension) {
  return fs.readdirSync(path.join(root,dir),{recursive:true})
    .filter(name=>name.endsWith(extension)).map(name=>path.join(dir,name));
}
function inventory(root,files) {
  const entries=files.map(name=>[name,fs.readFileSync(path.join(root,name),'utf8')]);
  const count=pattern=>entries.filter(([,text])=>pattern.test(text)).length;
  return {files:entries.length,lines:entries.reduce((n,[,text])=>n+text.split('\n').length-1,0),
    environmentReaders:count(/\bprocess\.env\b|\benv::var(?:_os)?\b/),
    pairingNames:count(/\blab-(ui|model|offline|vpn|executor|pg)\b/)};
}
module.exports=function structure(root,old){
  const files=['cli.js','server.js',...sources(root,'lib','.js')];
  const edges=new Map(files.map(f=>[f,new Set()]));
  for(const file of files) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    for (const [,spec] of source.matchAll(/\brequire\(\s*['"]([.][^'"]+)['"]\s*\)/g)) {
      const base=path.join(path.dirname(file),spec);
      const target=[base,base+'.js',path.join(base,'index.js')].find(t=>edges.has(t));
      if(target) edges.get(file).add(target);
    }
  }
  function reachable(start) {
    const seen=new Set([start]);
    for(const file of seen) for(const to of edges.get(file)) seen.add(to);
    return seen;
  }
  const modules=Object.fromEntries(['config','access','tools','test-targets','testrun','jobs','results'].map(name=>{
    const f=path.join('lib',name+'.js');
    return [name,{importers:files.filter(x=>edges.get(x).has(f)).length,dependencies:edges.get(f).size}];
  }));
  const config=path.join('lib','config.js');
  const component=name=>[...reachable(name)].filter(f=>reachable(f).has(name));
  const cycle=component(config).length, registryCycle=component(path.join('lib','tools.js')).length;
  // Counterfactual on a copy in memory. All source and runtime behavior stay untouched.
  edges.get(config).delete(path.join('lib','test-targets.js'));
  const withoutTargetPolicy=component(config).length;
  return {javascript:{...inventory(root,files),modules,mutuallyReachableWithConfig:cycle,mutuallyReachableWithTools:registryCycle,withoutTargetPolicy},
    ...(!old && {rust:inventory(root,sources(root,'native/src','.rs'))})};
};
