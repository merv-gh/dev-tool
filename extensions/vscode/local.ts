import * as vscode from 'vscode'
import {promisify} from 'node:util'
import {spawn,ChildProcess,execFile} from 'node:child_process'
import {homedir} from 'node:os'
import {basename,dirname,isAbsolute,join} from 'node:path'
import {realpath,stat} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {client,Action} from './client'
const {install}=require('./runtime.cjs')
const {startupFailure}=require('./startup.cjs')
const key='localConfigFolder'
const w=vscode.window

async function folder(value:string) {
  const name=value.trim().replace(/^~(?=[/\\])/,()=>homedir())
  if(!isAbsolute(name))throw Error('Choose an absolute path to a folder or config.json.')
  const dir=(await stat(name)).isDirectory()?name:basename(name)==='config.json'?dirname(name):''
  if(!dir||!(await stat(join(dir,'config.json')).catch(()=>undefined))?.isFile())
    throw Error('Choose a folder containing config.json or the file itself.')
  return realpath(dir)
}

function choose(saved?:string):Promise<string|undefined>{
  return new Promise(resolve=>{
    const box=w.createInputBox()
    box.title='Set Up Local dt'
    box.prompt='Enter a trusted config folder or config.json. Press Enter to install and start dt automatically.'
    box.value=saved||''
    box.placeholder=join(homedir(),'dev-tool')
    box.buttons=[{iconPath:new vscode.ThemeIcon('folder-opened'),tooltip:'Browse for config folder'}]
    box.ignoreFocusOut=true
    box.onDidTriggerButton(async()=>{
      const picked=await w.showOpenDialog({canSelectFiles:false,canSelectFolders:true,canSelectMany:false,openLabel:'Use config folder'})
      if(picked)box.value=picked[0].fsPath
    })
    box.onDidAccept(async()=>{
      try{resolve(await folder(box.value));box.hide()}
      catch(e){box.validationMessage=(e as Error).message}
    })
    box.onDidHide(()=>{resolve(undefined);box.dispose()})
    box.show()
  })
}

// Own only children launched by this extension host. Never signal a PID from disk.
export function desktop(context:vscode.ExtensionContext,port:number):Action {
  let child:ChildProcess|undefined
  let abort:AbortController|undefined
  let closed=false
  const stop=async()=>{
    abort?.abort()
    const proc=child
    if(!proc)return
    child=undefined
    const ended=new Promise<void>(resolve=>proc.once('close',()=>resolve()))
    proc.kill()
    await Promise.race([ended,delay(2500)])
  }
  context.subscriptions.push({dispose(){closed=true;void stop()}})
  async function prepare(controller:AbortController):Promise<string>{
    return w.withProgress({location:vscode.ProgressLocation.Notification,title:'Preparing local dt',cancellable:true},async(progress,token)=>{
      token.onCancellationRequested(()=>controller.abort())
      let last=0
      return install({manifest:context.extension.packageJSON.devToolRuntime,
        extension:context.extensionPath,storage:context.globalStorageUri.fsPath,signal:controller.signal,
        progress:(n:number,total:number)=>{
          const percent=Math.floor(100*n/total)
          if(percent>last){progress.report({increment:percent-last,message:percent+'%'});last=percent}
        }})
    })
  }
  async function start(home:string):Promise<Action>{
    home=await folder(home)
    const invoke=client(port,'',home)
    async function listening(){
      try{await invoke('configHome');return true}
      catch(e){
        if((e as NodeJS.ErrnoException).code==='ECONNREFUSED')return false
        throw e
      }
    }
    if(await listening())return invoke
    if(closed)throw Error('Extension closed')
    const controller=abort=new AbortController()
    try{
      const exe=await prepare(controller)
      controller.signal.throwIfAborted()
      // Keep inherited storage overrides from splitting this home across installations.
      const env={...process.env,DT_PORT:String(port)}
      for(const name of ['HOME','CONFIG_DIR','CACHE_DIR','REPOS_DIR','PASSPORTS_DIR','PLUGINS_DIR','SCRIPTS_DIR','VIEWS_DIR','WORK_DIR','BUILD_DIR'])
        delete (env as NodeJS.ProcessEnv)['DT_'+name]
      const proc=child=spawn(exe,['--config',home],{cwd:home,env,stdio:['ignore','ignore','pipe'],windowsHide:true})
      let error:Error|undefined
      proc.once('error',e=>{error=e})
      let log='',ended=false
      const capture=(chunk:string)=>{log=(log+chunk).slice(-8192)}
      proc.stderr.setEncoding('utf8').on('data',capture)
      proc.once('close',()=>{ended=true;if(child===proc)child=undefined})
      try{
        for(let i=0;i<200;i++){
          await delay(150)
          controller.signal.throwIfAborted()
          if(error)throw error
          if(ended)break
          if(await listening())return invoke
        }
        throw Error(startupFailure(log,port,proc.exitCode??proc.signalCode))
      }finally{
        proc.stderr.off('data',capture)
        proc.stderr.resume()
      }
    }catch(e){await stop();throw e}
    finally{abort=undefined}
  }
  const saved=context.globalState.get<string>(key)
  let current=saved?start(saved):Promise.resolve(client(port,''))
  current.catch(()=>{})
  let busy=false
  function register(id:string,fn:()=>Promise<void>){
    context.subscriptions.push(vscode.commands.registerCommand('devTool.'+id,async()=>{
      if(busy)return
      busy=true
      try{await current.catch(()=>{});await fn()}
      catch(e){void w.showErrorMessage((e as Error).message)}
      finally{busy=false}
    }))
  }
  register('setup',async()=>{
    const home=await choose(context.globalState.get<string>(key))
    if(!home)return
    if(child&&home!==context.globalState.get(key))throw Error('Stop Local dt before changing config folders.')
    const next=await start(home)
    current=Promise.resolve(next)
    await context.globalState.update(key,home)
    await vscode.commands.executeCommand('devTool.refresh')
    const buttons=vscode.extensions.getExtension('kilocode.kilo-code')?['Connect Kilo Code…']:[]
    void w.showInformationMessage('Local dt ready on port '+port+' · '+home,...buttons)
      .then(choice=>{if(choice)void vscode.commands.executeCommand('devTool.connectKilo')})
  })
  register('deployWorker',async()=>{
    const home=await folder(await (await current)('configHome'))
    const config=join(home,'config.json')
    const host=await w.showInputBox({title:'Deploy Worker over SSH',prompt:'Trusted Linux x64 SSH destination',placeHolder:'user@host or SSH alias',
      validateInput:value=>/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/.test(value)?undefined:'Enter user@host or an SSH alias.'})
    if(!host)return
    const name=await w.showInputBox({title:'Deploy Worker over SSH',prompt:'Worker name for runOn and networkVia',value:'pc',
      validateInput:value=>/^[a-z][a-z0-9_-]{0,23}$/.test(value)&&!value.includes('--')&&!['local','direct','offline'].includes(value)?undefined:'Use a unique lowercase worker name, up to 24 characters.'})
    if(!name)return
    const proc=child
    const answer=await w.showWarningMessage('Deploy '+name+' to '+host+'?',{modal:true,
      detail:'Install or restart the Linux user service, pull build images if Docker is available and register this host in '+config+'. '+(proc?'Local dt will restart if the config changes.':'Restart your external dt after registration.')},'Deploy')
    if(!answer)return
    if(vscode.workspace.textDocuments.some(doc=>doc.uri.fsPath===config&&doc.isDirty))
      throw Error('Save config.json before deploying a worker.')
    const exe=proc?.spawnfile||await prepare(new AbortController())
    const {stdout,stderr}=await w.withProgress({location:vscode.ProgressLocation.Notification,title:'Deploying '+name+' to '+host},
      ()=>promisify(execFile)(exe,['deploy-worker',host,'--name',name,'--config',home],{windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024}))
    const result=JSON.parse(stdout)
    let message='Worker '+name+' installed on '+host+'.'
    if(stderr.includes('Network proxy only'))message+=' Network proxy only until Docker is available.'
    if(result.restartRequired){
      if(proc&&proc===child){
        await stop()
        current=start(home)
        await current
        await vscode.commands.executeCommand('devTool.refresh')
      }else message+=' Restart your local dt to connect.'
    }
    void w.showInformationMessage(message)
  })
  register('connectKilo',async()=>{
    await (await current)('environments')
    const dir=join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'kilo')
    const change=await require('./kilo.cjs').plan(dir,port)
    if(change.changed){
      const answer=await w.showInformationMessage('Connect Kilo Code to local dt?',{modal:true,
        detail:'Add http://127.0.0.1:'+port+'/mcp to '+change.file+' for all Kilo projects. Kilo can call dt tools and send their results to your selected model. Existing provider and permission settings stay in place.'},'Connect')
      if(!answer)return
      if(vscode.workspace.textDocuments.some(doc=>doc.uri.fsPath===change.file&&doc.isDirty))
        throw Error('Save your Kilo config edits before connecting.')
      await change.save()
    }
    void w.showInformationMessage('Kilo MCP configured. Check devtool in Kilo Code → Settings → Agent Behaviour → MCP Servers. Reload the window if needed.')
  })
  register('stop',async()=>{
    await context.globalState.update(key,undefined)
    const owned=!!child
    await stop()
    current=Promise.resolve(client(port,''))
    void w.showInformationMessage((owned?'Stopped local dt. ':'No process started by this window. ')+'Automatic startup is off.')
  })
  return async(action,args)=>(await current)(action,args)
}
