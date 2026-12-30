import * as vscode from 'vscode'
import {execFile} from 'node:child_process'
import {realpathSync} from 'node:fs'

type Task = {id:string; title:string; folder:string}
type Preview = {node:string; adapter:string; home:string; tasks:Task[]}
type Action = (action:string, args?:Record<string,string>) => Promise<any>
type Entry = {label:string; kind:string; file?:string; children?:Entry[]}
const scheme='dt-context'

// Only the current task's virtual files are visible to the native editor.
// The expected revision belongs to the last read, never to a later stat.
class Files implements vscode.FileSystemProvider {
  private changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>()
  readonly onDidChangeFile = this.changes.event
  readonly revisions = new Map<string,string>()
  private timestamps = new Map<string,number>()
  constructor(readonly task:string, readonly call:Action) {}
  uri(file:string){return vscode.Uri.from({scheme,authority:this.task,path:'/'+file})}
  private file(uri:vscode.Uri){
    if(uri.authority!==this.task) throw vscode.FileSystemError.FileNotFound(uri)
    return uri.path.slice(1)
  }
  async stat(uri:vscode.Uri) {
    const file=this.file(uri)
    if(!file) return {type:vscode.FileType.Directory,ctime:0,mtime:0,size:0}
    const {content}=await this.call('read',{file})
    return {type:vscode.FileType.File,ctime:0,mtime:this.timestamps.get(file)||1,size:Buffer.byteLength(content)}
  }
  async readFile(uri:vscode.Uri) {
    const file=this.file(uri)
    const {revision,content}=await this.call('read',{file})
    this.revisions.set(file,revision)
    return Buffer.from(content)
  }
  async writeFile(uri:vscode.Uri, bytes:Uint8Array) {
    const file=this.file(uri)
    const revision=this.revisions.get(file)
    if(!revision) throw vscode.FileSystemError.Unavailable('Open this file before saving')
    const result=await this.call('save',{file,revision,content:Buffer.from(bytes).toString('utf8')})
    this.revisions.set(file,result.revision)
    this.timestamps.set(file,Date.now())
    this.changes.fire([{type:vscode.FileChangeType.Changed,uri}])
  }
  watch(){return new vscode.Disposable(()=>{})}
  async readDirectory(uri:vscode.Uri):Promise<[string,vscode.FileType][]>{
    if(this.file(uri))throw vscode.FileSystemError.FileNotADirectory(uri)
    const {notes,playbooks}=await this.call('list')
    return [...notes,...playbooks].map(name=>[name,vscode.FileType.File])
  }
  createDirectory(){throw vscode.FileSystemError.NoPermissions()}
  delete(){throw vscode.FileSystemError.NoPermissions()}
  rename(){throw vscode.FileSystemError.NoPermissions()}
  dispose(){this.changes.dispose()}
}

export function workspaces(context:vscode.ExtensionContext, preview:Preview,
  show:(key:string,title:string,html:string)=>void) {
  const root=vscode.workspace.workspaceFolders?.[0]?.uri
  if(!root || vscode.workspace.workspaceFolders?.length!==1) return
  const active=preview.tasks.find(t=>realpathSync(t.folder)===realpathSync(root.fsPath))
  if(!active)return
  const call:Action=(action,args={})=>new Promise((resolve,reject)=>{
    const proc=execFile(preview.node,[preview.adapter],{
      env:{DT_HOME:preview.home,DT_PREVIEW:'1'},cwd:preview.home,timeout:10000,maxBuffer:4*1024*1024
    },(error,stdout)=>{
      if(error)return reject(error)
      try{
        const reply=JSON.parse(stdout)
        if(reply.error)reject(Error(reply.error))
        else resolve(reply.value)
      }catch(e){reject(e)}
    })
    proc.stdin?.end(JSON.stringify({...args,id:active.id,action}))
  })
  const files=new Files(active.id,call)
  const refresh=new vscode.EventEmitter<void>()
  const tree=vscode.window.createTreeView<Entry>('devTool.context',{
    treeDataProvider:{
      onDidChangeTreeData:refresh.event,
      async getChildren(parent) {
        if(parent)return parent.children||[]
        const {notes,playbooks,runs}=await call('list')
        const group=(label:string,kind:string,names:string[])=>({label,kind:'group',
          children:names.map(file=>({label:file,kind,file}))})
        return [
          {label:active.id.toUpperCase(),kind:'task'},
          group('Context files','note',notes),
          group('Playbooks','playbook',playbooks),
          {label:'Run results',kind:'group',children:runs.length ?
            runs.map(({file,label}:any,i:number)=>({file,label:'#'+(runs.length-i)+'  '+label,kind:'run'})) :
            [{kind:'empty',label:'No runs yet'}]}
        ]
      },
      getTreeItem(row) {
        const item=new vscode.TreeItem(row.label,row.children?vscode.TreeItemCollapsibleState.Expanded:vscode.TreeItemCollapsibleState.None)
        item.contextValue=row.kind
        const action=(command:string,title:string)=>({command,title,arguments:[row.file]})
        if(row.kind==='task'){
          item.iconPath=new vscode.ThemeIcon('repo')
          item.description=active.title
          item.command=action('devTool.switchWorkspace','Switch Workspace')
        }else if(row.file){
          const result=row.kind==='run'
          item.iconPath=new vscode.ThemeIcon(result?(row.label.includes('Failed')?'error':'pass'):
            row.kind==='playbook'?'file-code':'markdown',result?new vscode.ThemeColor(row.label.includes('Failed')?'testing.iconFailed':'testing.iconPassed'):undefined)
          item.command=action(result?'devTool.openResult':'devTool.openContext',result?'Open Result':'Open File')
        }
        item.tooltip=item.description?row.label+' · '+item.description:row.label
        return item
      }
    }
  })
  tree.description='Offline fixtures'
  const register=(id:string,fn:(arg?:any)=>Promise<any>)=>context.subscriptions.push(
    vscode.commands.registerCommand('devTool.'+id,async arg=>{
      try{await fn(arg)}catch(error){void vscode.window.showErrorMessage((error as Error).message)}
    }))
  context.subscriptions.push(files,refresh,tree,vscode.workspace.registerFileSystemProvider(scheme,files,{isCaseSensitive:true}))
  register('switchWorkspace',async ()=>{
    const target=await vscode.window.showQuickPick(preview.tasks.map(task=>({
      label:task.id.toUpperCase()+' · '+task.title,description:task===active?'Current workspace':'payments',task
    })),{title:'Switch Workspace',placeHolder:'Choose a task workspace'})
    if(!target||target.task===active)return
    if(vscode.workspace.textDocuments.some(d=>d.isDirty))
      throw Error('Save or discard open edits before switching workspaces.')
    await vscode.commands.executeCommand('vscode.openFolder',vscode.Uri.file(target.task.folder),{forceReuseWindow:true})
  })
  register('openContext',async file=>vscode.window.showTextDocument(files.uri(file),{preview:false,viewColumn:vscode.ViewColumn.One}))
  const result=async(file:string)=>{
    const {html,ok,stale}=await call('result',{file})
    show(active.id+'/'+file,'Refund check · '+(ok?'Passed':'Failed')+(stale?' · Historical':''),html)
  }
  register('openResult',result)
  register('runPlaybook',async (row?:Entry)=>{
    const {playbooks}=await call('list')
    const file=row?.file||await vscode.window.showQuickPick(playbooks,{title:'Run Playbook · '+active.id.toUpperCase()+' · Offline fixtures'})
    if(!file||!playbooks.includes(file))return
    const doc=await vscode.workspace.openTextDocument(files.uri(file))
    if(doc.isDirty)throw Error('Save the playbook before running it.')
    const revision=files.revisions.get(file)
    if(!revision)throw Error('Reopen the playbook before running it.')
    await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'Running fixture playbook'},async()=>{
      const record=await call('run',{file,revision})
      refresh.fire()
      await result(record.file)
    })
  })
}
