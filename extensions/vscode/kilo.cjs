// Kilo owns the provider and permissions. Add just the local Streamable HTTP endpoint.
const {parseTree,findNodeAtLocation,getNodeValue,modify,applyEdits}=require('jsonc-parser')
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {isDeepStrictEqual}=require('node:util')

function edit(text,port){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid MCP port')
  const endpoint={type:'remote',url:'http://127.0.0.1:'+port+'/mcp',enabled:true,oauth:false,timeout:150000}
  const bom=text.startsWith('\ufeff')?'\ufeff':''
  const source=text.slice(bom.length)||'{}\n'
  const errors=[]
  const root=parseTree(source,errors,{allowTrailingComma:true})
  const mcp=root&&findNodeAtLocation(root,['mcp'])
  const duplicate=(node,key)=>node?.children?.filter(p=>p.children[0].value===key).length>1
  if(errors.length||root?.type!=='object'||(mcp&&mcp.type!=='object')||duplicate(root,'mcp')||duplicate(mcp,'devtool'))
    throw Error('Resolve invalid or duplicate MCP settings in Kilo before connecting.')
  const existing=findNodeAtLocation(root,['mcp','devtool'])
  if(existing){
    const value=getNodeValue(existing)
    if(value?.type==='remote'&&value.url===endpoint.url&&value.enabled!==false)return text
    // Allow port changes for an entry we created. Never replace custom settings.
    if(!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(value?.url)||!isDeepStrictEqual({...value,url:endpoint.url},endpoint))
      throw Error('Kilo already has a different or disabled devtool entry. Review mcp.devtool in Kilo settings.')
  }
  const edits=modify(source,existing?['mcp','devtool','url']:['mcp','devtool'],existing?endpoint.url:endpoint,
    {formattingOptions:{insertSpaces:true,tabSize:2,eol:source.includes('\r\n')?'\r\n':'\n'}})
  return bom+applyEdits(source,edits)
}
async function read(file){
  try{
    if(!(await fs.lstat(file)).isFile())throw Error('Edit the linked Kilo config directly.')
    return await fs.readFile(file,'utf8')
  }catch(e){if(e.code!=='ENOENT')throw e}
}
async function plan(dir,port){
  const files=['kilo.jsonc','kilo.json'].map(name=>path.join(dir,name))
  const values=await Promise.all(files.map(read))
  if(values.every(v=>v!==undefined))throw Error('Both kilo.jsonc and kilo.json exist. Choose the active Kilo config manually.')
  const index=values[1]===undefined?0:1
  const file=files[index],before=values[index]
  const after=edit(before??'',port)
  return {file,changed:before!==after,async save(){
    if(before===after)return
    await fs.mkdir(dir,{recursive:true,mode:0o700})
    if(before===undefined)return fs.writeFile(file,after,{flag:'wx',mode:0o600})
    const scratch=file+'.'+randomUUID()
    try{
      await fs.writeFile(scratch,after,{flag:'wx',mode:0o600})
      if(await read(file)!==before)throw Error('Kilo config changed. Retry Connect Kilo Code.')
      await fs.rename(scratch,file)
    }finally{await fs.rm(scratch,{force:true})}
  }}
}
module.exports={edit,plan}
