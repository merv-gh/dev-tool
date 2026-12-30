import * as vscode from 'vscode'
import {execFile} from 'node:child_process'
import {realpathSync} from 'node:fs'
import {panels} from './panels'
import {desktop} from './local'
import {client,Action,Workspace,TaskContext} from './client'
import {isDeepStrictEqual} from 'node:util'
import {createHash} from 'node:crypto'

type Task = {id:string; title:string; folder:string}
type Preview = {node:string; adapter:string; home:string; tasks:Task[]}
type Entry = {label:string; kind:string; file?:string; children?:Entry[]}
const scheme='dt-context'

// Only the current task's virtual files are visible to the native editor.
// The expected revision belongs to the last read, never to a later stat.
class Files implements vscode.FileSystemProvider {
  private changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>()
  readonly onDidChangeFile = this.changes.event
  readonly revisions = new Map<string,string>()
  private timestamps = new Map<string,number>()
  task=''
  constructor(readonly call:Action, private ready:()=>Promise<void>) {}
  uri(file:string){return vscode.Uri.from({scheme,authority:this.task,path:'/'+file})}
  private async file(uri:vscode.Uri){
    await this.ready()
    if(uri.authority!==this.task) throw vscode.FileSystemError.FileNotFound(uri)
    return uri.path.slice(1)
  }
  async stat(uri:vscode.Uri) {
    const file=await this.file(uri)
    if(!file || file==='notes' || file==='playbooks' || (file.startsWith('playbooks/') && !file.endsWith('.json'))) return {type:vscode.FileType.Directory,ctime:0,mtime:0,size:0}
    try {
      const {content}=await this.call('read',{file})
      return {type:vscode.FileType.File,ctime:0,mtime:this.timestamps.get(uri.toString())||1,size:Buffer.byteLength(content)}
    } catch(error) {
      // A context note can have any extension or be nested several levels deep.
      const {notes}=await this.call('list')
      if(notes.some((name:string)=>name.startsWith(file+'/')))
        return {type:vscode.FileType.Directory,ctime:0,mtime:0,size:0}
      throw error
    }
  }
  async readFile(uri:vscode.Uri) {
    const file=await this.file(uri)
    const {revision,content}=await this.call('read',{file})
    const key=uri.toString()
    // A background read for a diff must never give an old editor buffer a newer revision.
    const open=vscode.workspace.textDocuments.find(doc=>doc.uri.toString()===key)
    if(!open || !this.revisions.has(key) || (!open.isDirty && open.getText()===content))
      this.revisions.set(key,revision)
    return Buffer.from(content)
  }
  async writeFile(uri:vscode.Uri, bytes:Uint8Array) {
    const file=await this.file(uri)
    const revision=this.revisions.get(uri.toString())
    if(!revision) throw vscode.FileSystemError.Unavailable('Open this file before saving')
    const result=await this.call('save',{file,revision,content:Buffer.from(bytes).toString('utf8')})
    this.revisions.set(uri.toString(),result.revision)
    this.timestamps.set(uri.toString(),Date.now())
    this.changes.fire([{type:vscode.FileChangeType.Changed,uri}])
  }
  watch(){return new vscode.Disposable(()=>{})}
  async readDirectory(uri:vscode.Uri):Promise<[string,vscode.FileType][]>{
    const dir=await this.file(uri)
    const prefix=dir?dir+'/':''
    const {notes,playbooks}=await this.call('list')
    const children=new Map<string,vscode.FileType>()
    for(const path of [...notes,...playbooks]){
      if(!path.startsWith(prefix))continue
      const [name,child]=path.slice(prefix.length).split('/')
      children.set(name,child?vscode.FileType.Directory:vscode.FileType.File)
    }
    return [...children]
  }
  createDirectory(){throw vscode.FileSystemError.NoPermissions()}
  delete(){throw vscode.FileSystemError.NoPermissions()}
  rename(){throw vscode.FileSystemError.NoPermissions()}
  dispose(){this.changes.dispose()}
}

export function workspaces(context:vscode.ExtensionContext, preview:Preview|undefined,
  show:(key:string,title:string,html:string)=>void) {
  const port=vscode.workspace.getConfiguration('devTool').get<number>('mcpPort',4000)
  const local=!preview&&!process.env.DT_IDE_SOCKET
  const invoke=local?desktop(context,port):client(port)
  if(local)void vscode.commands.executeCommand('setContext','devTool.desktop',true)
  let active: Workspace|undefined, selected: TaskContext|undefined
  const discover=async ():Promise<Workspace[]>=>preview?preview.tasks.map(t=>({...t,contexts:[t],repo:'payments',ref:'main'})):invoke('workspaces')
  const call:Action=async(action,args={})=>{
    if(!active || !selected)throw Error('Select a workspace and task context first.')
    if(!preview)return invoke(action,{...args,workspace:active.id,context:selected.id})
    const id=active.id
    return new Promise((resolve,reject)=>{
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
      proc.stdin?.end(JSON.stringify({...args,id,action}))
    })
  }
  const files=new Files(call,()=>loading)
  const refresh=new vscode.EventEmitter<void>()
  let listing:Promise<any>|undefined
  function redraw(){listing=undefined;refresh.fire()}
  async function load(){
    const root=vscode.workspace.workspaceFolders?.[0]?.uri
    const list=await discover()
    const path=root && vscode.workspace.workspaceFolders?.length===1 && root.scheme==='file'?realpathSync(root.fsPath):null
    active=list.find(t=>{try{return realpathSync(t.folder)===path}catch{return false}})
    const saved=context.workspaceState.get<string>('context')
    selected=active?.contexts.find(c=>c.id===saved) || (active?.contexts.length===1?active.contexts[0]:undefined)
    files.task=createHash('sha256').update(JSON.stringify([active?.id,selected?.id])).digest('hex')
    redraw()
  }
  let loading:Promise<void>=load()
  loading.catch(()=>{})
  const reload=()=>{loading=load();return loading}
  const createView=(section:string)=>vscode.window.createTreeView<Entry>('devTool.'+section,{
    treeDataProvider:{
      onDidChangeTreeData:refresh.event,
      async getChildren(parent) {
        if(parent)return parent.children||[]
        try{await loading}catch(error){
          const retry={label:(error as Error).message,kind:'retry'}
          return local&&section==='context'?[{label:'Set Up Local dt…',kind:'setup'},retry]:[retry]
        }
        if(section!=='context' && (!active||!selected))return []
        if(!active)return [{label:'Switch Workspace…',kind:'switch'}]
        if(!selected)return [{label:'Select or create task context…',kind:'select'}]
        const {notes,playbooks,runs}=await (listing??=call('list'))
        const group=(label:string,kind:string,names:string[])=>({label,kind:'group',
          children:names.map(file=>({label:preview?file:file.slice(file.indexOf('/')+1),kind,file}))})
        const groups:Entry[]=[
          {label:preview?selected.id.toUpperCase():selected.id,kind:'task'},
          group('Context files','note',notes),
          {...group('Playbooks','playbook',playbooks),children:[
            ...group('Playbooks','playbook',playbooks).children,
            ...preview?[]:[{label:'All saved playbooks…',kind:'browse'}]
          ]},
          {label:'Run results',kind:'group',children:runs.length ?
            runs.map(({file,label}:any,i:number)=>({file,label:'#'+(runs.length-i)+'  '+label,kind:'run'})) :
            [{kind:'empty',label:'No runs yet'}]}
        ]
        if(preview)return groups
        if(section==='playbooks')return groups[2].children!
        if(section==='runs')return groups[3].children!
        return [groups[0],...groups[1].children!]
      },
      getTreeItem(row) {
        const item=new vscode.TreeItem(row.label,row.children?vscode.TreeItemCollapsibleState.Expanded:vscode.TreeItemCollapsibleState.None)
        item.contextValue=row.kind
        const action=(command:string,title:string)=>({command,title,arguments:[row.file]})
        if(row.kind==='setup')item.command=action('devTool.setup','Set Up Local dt')
        else if(row.kind==='retry')item.command=action('devTool.refresh','Retry')
        else if(row.kind==='switch')item.command=action('devTool.switchWorkspace','Switch Workspace')
        else if(row.kind==='select')item.command=action('devTool.selectContext','Select Task Context')
        else if(row.kind==='browse')item.command=action('devTool.browseScripts','Open Saved Playbook')
        else if(row.kind==='task'){
          item.iconPath=new vscode.ThemeIcon('repo')
          item.description=selected?.title
          item.command=preview?action('devTool.switchWorkspace','Switch Workspace'):action('devTool.selectContext','Select Task Context')
        }else if(row.file){
          const result=row.kind==='run'
          item.iconPath=new vscode.ThemeIcon(result&&!preview?'history':result?(row.label.includes('Failed')?'error':'pass'):
            row.kind==='playbook'?'file-code':'markdown',result&&preview?new vscode.ThemeColor(row.label.includes('Failed')?'testing.iconFailed':'testing.iconPassed'):undefined)
          item.command=action(result?'devTool.openResult':'devTool.openContext',result?'Open Result':'Open File')
        }
        item.tooltip=item.description?row.label+' · '+item.description:row.label
        return item
      }
    }
  })
  const tree=createView('context')
  if(!preview)context.subscriptions.push(createView('playbooks'),createView('runs'))
  tree.description=preview?'Offline fixtures':'Live'
  const register=(id:string,fn:(arg?:any)=>Promise<any>)=>context.subscriptions.push(
    vscode.commands.registerCommand('devTool.'+id,async arg=>{
      try{if(id!=='refresh' && id!=='switchWorkspace')await loading;await fn(arg)}catch(error){void vscode.window.showErrorMessage((error as Error).message)}
    }))
  context.subscriptions.push(files,refresh,tree,vscode.workspace.registerFileSystemProvider(scheme,files,{isCaseSensitive:true}))
  const requireClean=()=>{
    if(vscode.workspace.textDocuments.some(d=>d.isDirty))
      throw Error('Save or discard open edits before switching workspaces or contexts.')
  }
  register('switchWorkspace',async ()=>{
    const options=(await discover()).map(task=>({
      label:preview?task.id.toUpperCase()+' · '+task.contexts[0].title:task.repo+' · '+task.id,
      description:task.id===active?.id?'Current workspace':task.ref,
      detail:task.contexts.map(c=>c.title).join(', '),task
    }))
    if(!options.length)throw Error('No checkouts. Create or open a workspace in dev-tool first.')
    const target=await vscode.window.showQuickPick(options,{title:'Switch Workspace',placeHolder:'Choose a task workspace',matchOnDetail:true})
    if(!target)return
    if(target.task.id===active?.id)return reload()
    requireClean()
    await vscode.commands.executeCommand('vscode.openFolder',vscode.Uri.file(target.task.folder),{forceReuseWindow:true})
  })
  if(!preview){
    register('refresh',async()=>{
      await reload()
      await vscode.commands.executeCommand('devTool.reload')
    })
    register('openNote',async()=>{
      const file=await vscode.window.showQuickPick((await call('list')).notes as string[],{title:'Open Context File'})
      if(file)await vscode.commands.executeCommand('devTool.openContext',file)
    })
    register('history',async()=>{
      const runs=(await call('list')).runs as {label:string;file:string}[]
      const entry=await vscode.window.showQuickPick(runs.map(r=>({...r,description:r.file})),{title:'Open Run Result'})
      if(entry)await vscode.commands.executeCommand('devTool.openResult',entry.file)
    })
    type Step={tool:string;args:Record<string,unknown>}
    const create=async(step:Step)=>{
      const task=files.task
      if(!selected)throw Error('Select a task context first.')
      const name=await vscode.window.showInputBox({title:'New Playbook · '+selected.id,prompt:'Name using letters, numbers, dashes or underscores'})
      if(!name||files.task!==task)return
      const {file}=await call('newPlaybook',{name,step})
      if(task!==files.task)return
      redraw()
      await vscode.commands.executeCommand('devTool.openContext',file)
    }
    register('createScript',async()=>create({tool:'find',args:{q:'orders'}}))
    panels(context,invoke,show,()=>active?.id,async reference=>{
      const task=files.task
      const {path}=await call('attach',{reference})
      if(task!==files.task)return
      redraw()
      await vscode.commands.executeCommand('devTool.openContext','notes/'+path)
    },async step=>{
      const task=files.task
      const {playbooks}=await call('list',{all:true})
      const createLabel='Create new playbook…'
      const file=await vscode.window.showQuickPick([createLabel,...playbooks] as string[],{title:'Add '+step.tool+' to playbook'})
      if(!file || task!==files.task)return
      if(file===createLabel)return create(step)
      const doc=await vscode.workspace.openTextDocument(files.uri(file))
      const editor=await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.One,preview:false})
      if(vscode.workspace.getConfiguration('files',doc).get('autoSave','off')!=='off'){
        const answer=await vscode.window.showWarningMessage('Add '+step.tool+' to '+file+'?',{
          modal:true,detail:'Auto Save is enabled. This can update the shared playbook immediately.\n'+JSON.stringify(step.args,null,2)
        },'Add step')
        if(!answer)return
      }
      if(files.task!==task||doc.isDirty)throw Error('Save your current playbook edits first.')
      const definition=JSON.parse(doc.getText())
      definition.steps.push(step)
      if(!await editor.edit(edit=>edit.replace(new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),
        JSON.stringify(definition,null,2)+'\n')))throw Error('Could not insert step')
    },env=>{tree.description=env||'Live'})
    register('selectContext',async()=>{
      await reload()
      if(!active)throw Error('Switch to a registered workspace first.')
      const choice=await vscode.window.showQuickPick([
        ...active.contexts.map(c=>({label:c.title,description:c.id,id:c.id})),
        {label:'Create linked task context…',description:'',id:''}
      ],{title:'Select Task Context'})
      if(!choice)return
      requireClean()
      let id=choice.id
      if(!id){
        const title=await vscode.window.showInputBox({title:'New task context',prompt:active.repo})
        if(!title)return
        id=(await invoke('createContext',{workspace:active.id,title})).id
      }
      await context.workspaceState.update('context',id)
      await reload()
    })
    register('browseScripts',async()=>{
      const file=await vscode.window.showQuickPick((await call('list',{all:true})).playbooks as string[],
        {title:'All saved playbooks · shared scripts'})
      if(file)await vscode.commands.executeCommand('devTool.openContext',file)
    })
  }
  register('openContext',async file=>vscode.window.showTextDocument(files.uri(file),{preview:false,viewColumn:vscode.ViewColumn.One}))
  const result=async(file:string)=>{
    const task=files.task
    const {html,title,ok,stale}=await call('result',{file})
    if(task===files.task)show(task+'/'+file,(title||'Refund check')+' · '+(ok?'Passed':'Failed')+(stale?' · Historical':''),html)
  }
  register('openResult',result)
  register('runPlaybook',async (row?:Entry)=>{
    const task=files.task
    const {playbooks}=await call('list',{all:true})
    let file=row?.file
    if(!file){
      const current=vscode.window.activeTextEditor?.document.uri
      if(!preview && current?.scheme===scheme && current.authority===task && playbooks.includes(current.path.slice(1)))
        file=current.path.slice(1)
      else file=await vscode.window.showQuickPick(playbooks as string[],{title:'Run Playbook · '+selected?.id})
    }
    if(!file||!playbooks.includes(file)||files.task!==task)return
    const doc=await vscode.workspace.openTextDocument(files.uri(file))
    if(doc.isDirty)throw Error('Save the playbook before running it.')
    const revision=files.revisions.get(doc.uri.toString())
    if(!revision)throw Error('Reopen the playbook before running it.')
    const params:Record<string,unknown>={}
    if(!preview){
      const saved=await call('read',{file})
      const definition=JSON.parse(doc.getText())
      if(saved.revision!==revision || !isDeepStrictEqual(definition,JSON.parse(saved.content)))
        throw Error('The saved playbook differs from this tab. Close it and reopen before running.')
      await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.One,preview:false})
      for(const [key,p] of Object.entries<any>(definition.params||{})){
        const value=await vscode.window.showInputBox({title:'Run '+file,prompt:key+' · '+(p.description||p.type||'JSON or text'),
          value:p.default===undefined?'':JSON.stringify(p.default),ignoreFocusOut:true})
        if(value===undefined)return
        if(value===''){if(p.required)throw Error(key+' is required');continue}
        try{params[key]=JSON.parse(value)}catch{params[key]=value}
      }
      const steps=definition.steps.map((s:any)=>s.tool||s.http?.split(' ')[0]||s.script||Object.keys(s)[0])
      const ok=await vscode.window.showWarningMessage('Run '+file+' in '+selected?.id+'?',{
        modal:true,detail:steps.join(' → ')+'\nRuns the saved definition and inherited hooks against configured services. Changes may be permanent.'
      },'Run saved playbook')
      if(!ok)return
    }
    if(task!==files.task || doc.isDirty || files.revisions.get(doc.uri.toString())!==revision)throw Error('Selection or document changed. Review again.')
    await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'Running '+file},async()=>{
      const record=await call('run',{file,revision,params})
      if(task!==files.task)return
      redraw()
      await result(record.file)
    })
  })
  return async(view:string,label:string)=>{
    try{
      const input=await vscode.window.showInputBox({title:label,prompt:'Retained '+view+' result ID or /show/ URL'})
      if(!input)return
      const result=input.trim().split(/[?#]/)[0].split('/').pop()
      const response=await invoke('view',{view,result})
      show(view+'/'+result,response.title,response.html)
    }catch(error){void vscode.window.showErrorMessage((error as Error).message)}
  }
}
