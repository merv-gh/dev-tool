import {request,RequestOptions} from 'node:http'
import {randomUUID} from 'node:crypto'
import {realpath} from 'node:fs/promises'

export type TaskContext = {id:string; title:string}
export type Workspace = {id:string; folder:string; ref:string; repo:string; contexts:TaskContext[]}
export type Action = (action:string, args?:Record<string,unknown>)=>Promise<any>

// Never retry a dropped call. Its effects may already have been committed.
function post(target:RequestOptions, body:object, session?:string):Promise<{data:any;session?:string}> {
  return new Promise((resolve,reject)=>{
    const req=request({...target,method:'POST',headers:{
      'content-type':'application/json',accept:'application/json, text/event-stream',
      ...(session && {'mcp-session-id':session,'mcp-protocol-version':'2025-03-26'})
    }},res=>{
      const chunks:Buffer[]=[]
      let size=0
      res.on('error',reject)
      res.on('data',(chunk:Buffer)=>{
        size+=chunk.length
        if(size>32*1024*1024)res.destroy(Error('Result exceeds 32 MiB.'))
        else chunks.push(chunk)
      })
      res.on('end',()=>{
        try{
          if(res.statusCode===202)return resolve({data:null})
          if(!target.socketPath&&(body as any).method==='initialize'&&(res.statusCode===401||res.statusCode===403))
            throw Error('A server on port '+target.port+' requires authentication. Local dt needs its own port. Change devTool.mcpPort in User Settings and reload the window.')
          const data=JSON.parse(Buffer.concat(chunks).toString())
          if(res.statusCode!==200 || data.error)throw Error(data.error?.message||data.error||'dev-tool request failed')
          resolve({data,session:res.headers['mcp-session-id'] as string|undefined})
        }catch(e){reject(e)}
      })
    })
    req.on('error',reject)
    req.setTimeout((body as any).method==='initialize'?5000:155000,()=>req.destroy(Error('dev-tool timed out. Check run history before retrying.')))
    req.end(JSON.stringify(body))
  })
}

export function client(port:number, socketPath=process.env.DT_IDE_SOCKET,expectedHome?:string):Action {
  // The code-server container shares only this private socket with dt.
  if(socketPath)return async(action,args={})=>
    (await post({socketPath,path:'/ide'},{...args,action})).data.value

  const target={host:'127.0.0.1',port,path:'/mcp'}
  let connected:Promise<string|undefined>|undefined
  async function connect(){
    const id=randomUUID()
    const {data,session}=await post(target,{jsonrpc:'2.0',id,method:'initialize',params:{
      protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'dev-tool.workspaces',version:'0.3.4'}
    }})
    if(data?.id!==id || data.result?.serverInfo?.name!=='dt' ||
       data.result.capabilities?.experimental?.['dev-tool/ide']?.version!==1)
      throw Error('Start a desktop-compatible version of dt with --config on port '+port+'.')
    await post(target,{jsonrpc:'2.0',method:'notifications/initialized'},session)
    if(expectedHome){
      const current=await call(session,'configHome')
      if(typeof current!=='string'||await realpath(current)!==expectedHome)
        throw Error('A different dt config is running on port '+port+'. Stop it or change the MCP port.')
    }
    return session
  }
  async function call(session:string|undefined,action:string,args={}){
    const id=randomUUID()
    const {data}=await post(target,{jsonrpc:'2.0',id,method:'dev-tool/ide',params:{...args,action}},session)
    if(data?.id!==id || !data.result)throw Error('Invalid dev-tool reply')
    return data.result.value
  }
  return async(action,args={})=>{
    const connection=connected??=connect()
    try{
      const session=await connection
      return await call(session,action,args)
    }catch(error){
      if(connection===connected)connected=undefined
      if((error as NodeJS.ErrnoException).code==='ECONNREFUSED')
        throw Object.assign(Error('No local dt on port '+port+'. Run Dev-tool: Set Up Local dt… or start dt --config /path/to/folder.'),{code:'ECONNREFUSED'})
      throw error
    }
  }
}
