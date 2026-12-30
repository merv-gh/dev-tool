import {request} from 'node:http'

export type TaskContext = {id:string; title:string}
export type Workspace = {id:string; folder:string; ref:string; repo:string; contexts:TaskContext[]}
export type Action = (action:string, args?:Record<string,unknown>)=>Promise<any>

// File permissions on the private socket are the single-user trust boundary.
// Never retry a dropped call. Its effects may already have been committed.
export const invoke:Action = (action,args={})=>new Promise((resolve,reject)=>{
  const socketPath=process.env.DT_IDE_SOCKET
  if(!socketPath) return reject(Error('Start code-server with DT_IDE_SOCKET pointing to the local dev-tool socket.'))
  const req=request({socketPath,path:'/ide',method:'POST',headers:{'content-type':'application/json'}},res=>{
    const chunks:Buffer[]=[]
    let size=0
    res.on('error',reject)
    res.on('data',(chunk:Buffer)=>{
      size+=chunk.length
      if(size>32*1024*1024)res.destroy(Error('Result exceeds 32 MiB. Open it in Admin.'))
      else chunks.push(chunk)
    })
    res.on('end',()=>{
      try{
        const reply=JSON.parse(Buffer.concat(chunks).toString())
        if(res.statusCode!==200 || reply.error)reject(Error(reply.error||'dev-tool request failed'))
        else resolve(reply.value)
      }catch(e){reject(e)}
    })
  })
  req.on('error',reject)
  req.setTimeout(155000,()=>req.destroy(Error('dev-tool timed out. Check run history before retrying.')))
  req.end(JSON.stringify({...args,action}))
})
