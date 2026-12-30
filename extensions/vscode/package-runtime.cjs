// Package only the selected laptop executables or their release digests.
const fs=require('node:fs')
const path=require('node:path')
const {assets,platform,tagPattern,digest}=require('./runtime.cjs')
async function prepare(stage,mode,...args){
  const file=path.join(stage,'package.json')
  const pkg=JSON.parse(fs.readFileSync(file))
  const offline=mode==='--offline'
  const [dir,tag]=offline?[]:args
  const [target=platform,binary]=offline?args:[]
  if(!offline&&(mode!=='--release'||!tagPattern.test(tag)))throw Error('Expected --offline or --release ASSET_DIRECTORY vTAG')
  if(offline&&(!Object.hasOwn(assets,target)||(args.length&&(!binary||args.length!==2))))
    throw Error('Use --offline or --offline PLATFORM BINARY')
  const runtime={assets:{},...offline?{offline:true}:{tag}}
  if(offline)fs.mkdirSync(path.join(stage,'runtime'))
  for(const name of offline?[assets[target]]:Object.values(assets)){
    const source=offline?(binary||path.join(__dirname,'../../native/target/release',process.platform==='win32'?'dt.exe':'dt')):path.join(dir,name)
    const stat=fs.lstatSync(source)
    if(!stat.isFile()||!stat.size)throw Error('Invalid release asset '+name)
    runtime.assets[name]={sha256:await digest(source),size:stat.size}
    if(offline)fs.copyFileSync(source,path.join(stage,'runtime',name))
  }
  fs.writeFileSync(file,JSON.stringify({...pkg,devToolRuntime:runtime},null,2))
}
if(require.main===module)prepare(...process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1})
module.exports={prepare}
