// The VSIX pins a complete release. The config directory never selects executable code here.
const fs=require('node:fs')
const path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const assets={
  'darwin-arm64':'dt-aarch64-apple-darwin',
  'darwin-x64':'dt-x86_64-apple-darwin',
  'linux-x64':'dt-x86_64-unknown-linux-gnu',
  'win32-x64':'dt-x86_64-pc-windows-msvc.exe'
}
const platform=process.platform+'-'+process.arch
const tagPattern=/^v[\w.+-]+$/
async function digest(file){
  const hash=createHash('sha256')
  for await(const part of fs.createReadStream(file))hash.update(part)
  return hash.digest('hex')
}
async function install({manifest,storage,extension,signal,progress=()=>{}}){
  const asset=assets[platform]
  const pin=asset&&manifest?.assets?.[asset]
  if(!pin)throw Error('This VSIX has no dt for '+platform+'. Use the matching release VSIX or start dt manually.')
  const {sha256,size}=pin
  if(!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(size)||size<=0||
     !(manifest.offline===true||tagPattern.test(manifest.tag)))throw Error('Invalid VSIX release metadata')
  const dir=path.join(storage,'bin',sha256)
  const dest=path.join(dir,process.platform==='win32'?'dt.exe':'dt')
  await fs.promises.mkdir(dir,{recursive:true,mode:0o700})
  try{
    if(await digest(dest)===sha256)return dest
  }catch(e){if(e.code!=='ENOENT')throw e}
  const tmp=dest+'.'+randomUUID()
  try{
    let source
    if(manifest.offline){
      source=fs.createReadStream(path.join(extension,'runtime',asset))
    }else{
      const url='https://github.com/merv-gh/dev-tool/releases/download/'+manifest.tag+'/'+asset
      const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(300000)])})
      if(!response.ok||!response.body)throw Error('Cannot download '+asset+' ('+response.status+'). Check your connection or install the offline VSIX.')
      source=response.body
    }
    const hash=createHash('sha256')
    let bytes=0
    async function* checked(){
      for await(const chunk of source){
        signal.throwIfAborted()
        bytes+=chunk.length
        if(bytes>size)throw Error('dt download exceeds expected size')
        hash.update(chunk)
        progress(bytes,size)
        yield chunk
      }
    }
    await fs.promises.writeFile(tmp,checked(),{mode:0o600,flag:'wx',signal})
    if(bytes!==size||hash.digest('hex')!==sha256)throw Error('dt checksum mismatch. The binary was not installed.')
    await fs.promises.chmod(tmp,0o700)
    await fs.promises.rename(tmp,dest)
    return dest
  }finally{await fs.promises.rm(tmp,{force:true})}
}
module.exports={assets,platform,tagPattern,digest,install}
