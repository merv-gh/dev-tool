import * as vscode from 'vscode'
import {Action} from './client'
const {sections,sources,tools,visualizations,focus,command,toolCommand}=require('./panels.cjs') as {
  sections:Record<string,string>; sources:Record<string,string>
  tools:Record<string,[string,string,Record<string,any>?,boolean?]>
  visualizations:string[];focus:(id:string)=>string;command:(id:string)=>string;toolCommand:(id:string)=>string
}
type Resource={env:string;kind:string;name:string;key:string;line:string;db?:string;type?:string;method?:string}
type Step={tool:string;args:Record<string,any>}
type Row={label:string;icon?:string;detail?:string;action?:string;arg?:any;resource?:Resource;children?:()=>Promise<Row[]>}
type Page={items:Resource[];cursor?:string;generation?:string;gaps?:string[]}
const icons:Record<string,string>={pg:'table',pgfn:'symbol-method',kafka:'radio-tower',es:'search',svc:'package',consul:'server',api:'globe'}
const w=vscode.window
const input=async(title:string,args:Record<string,any>)=>{
  const text=await w.showInputBox({title,prompt:'Tool arguments as JSON',value:JSON.stringify(args),ignoreFocusOut:true,
    validateInput(value){try{const obj=JSON.parse(value);if(obj && typeof obj==='object'&&!Array.isArray(obj))return null}catch{}
      return 'Enter a JSON object'}})
  return text?JSON.parse(text):undefined
}

function draft(item:Resource):Step{
  const {name,env,db}=item
  const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"'
  switch(item.kind){
    case 'pg':return {tool:'pg_query',args:{env,db,sql:'select * from '+name.split('.').map(quote).join('.')+' limit 20'}}
    case 'pgfn':return {tool:'pg_function',args:{env,name:item.key}}
    case 'kafka':return {tool:'kafka_last',args:{env,topic:name,n:10}}
    case 'es':return {tool:'es_search',args:{env,index:name,query:'',size:20}}
    case 'consul':return {tool:'consul_service',args:{env,name,exact:true}}
    case 'api':return {tool:'api_request_replay',args:{request:{method:item.method,url:'https://<host>'+name.split('?')[0]}}}
    case 'svc':return {tool:'passport',args:{service:name}}
    default:return {tool:'find',args:{env,q:item.kind+': '+name}}
  }
}

export function panels(context:vscode.ExtensionContext,invoke:Action,
  show:(key:string,title:string,html:string)=>void,workspace:()=>string|undefined,
  attach:(ref:Resource)=>Promise<void>,addStep:(step:Step)=>Promise<void>,setEnvironment:(env:string)=>void){
  let env=context.workspaceState.get<string>('environment','')
  const views=new Map<string,vscode.TreeView<Row>>()
  const changed=new vscode.EventEmitter<void>()
  context.subscriptions.push(changed)
  function register(id:string,fn:(arg?:any)=>Promise<any>){
    context.subscriptions.push(vscode.commands.registerCommand(id,async arg=>{
      try{await fn(arg)}catch(error){void w.showErrorMessage((error as Error).message)}
    }))
  }
  async function environments(){
    const names:string[]=await invoke('environments')
    if(!names.includes(env))env=names[0]||''
    setEnvironment(env)
    for(const view of views.values())view.description=env
    return names
  }
  let loading=environments()
  loading.catch(()=>{})
  const reload=async()=>{loading=environments();await loading;changed.fire()}
  register(command('reload'),reload)
  register(command('environment'),async()=>{
    const names=await environments()
    if(!names.length)throw Error('No environments defined in config.json')
    const selected=await w.showQuickPick(names,{title:'Select Environment · current '+env})
    if(!selected)return
    env=selected
    await context.workspaceState.update('environment',env)
    await reload()
  })
  async function page(kind:string,q='',previous?:Page):Promise<Page>{
    await loading
    const target=env
    const data:Page=await invoke('catalog',{env:target,kind,q,cursor:previous?.cursor,generation:previous?.generation})
    if(env!==target)throw Error('Environment changed. Search again.')
    data.items.forEach(item=>item.env=target)
    return data
  }
  const leaf=(resource:Resource):Row=>({resource,label:resource.kind==='api'?resource.key:resource.name,
    icon:icons[resource.kind]||'symbol-field',detail:resource.line,action:command('openResource')})
  async function browse(kind:string,previous?:Page):Promise<Row[]>{
    const data=await page(kind,'',previous)
    let rows:Row[]=data.items.map(leaf)
    if(kind==='pg'||kind==='pgfn'){
      const groups=new Map<string,Row[]>()
      for(const item of data.items){
        const label=item.db+' / '+item.name.split('.')[0]+' / '+item.type
        if(!groups.has(label))groups.set(label,[])
        groups.get(label)!.push(leaf(item))
      }
      rows=[...groups].map(([label,children])=>({label,icon:'database',children:async()=>children}))
    }
    if(data.cursor)rows.push({label:'Next page…',icon:'ellipsis',children:()=>browse(kind,data)})
    if(!rows.length)rows.push({label:'No cached entries',icon:'info'})
    for(const gap of data.gaps||[])rows.push({label:gap,icon:'warning'})
    return rows
  }
  async function pick(row?:Row):Promise<Resource|undefined>{
    await loading
    if(row?.resource){
      if(row.resource.env!==env)throw Error('Environment changed. Select the resource again.')
      return row.resource
    }
    const target=env
    const q=await w.showInputBox({title:'Search Cached Catalog · '+target,prompt:'Search words or a prefix like pg: or kafka: · empty lists everything'})
    if(q===undefined || target!==env)return
    let data:Page|undefined
    do{
      data=await page('',q,data)
      const choices:vscode.QuickPickItem[]=data.items.map(r=>({label:r.key,description:r.kind,detail:r.line.slice(0,200)}))
      if(data.cursor)choices.push({label:'Next page…'})
      if(!choices.length){void w.showInformationMessage('No cached matches in '+env);return}
      const choice=await w.showQuickPick(choices,{title:'Cached resources · '+target,matchOnDetail:true})
      if(!choice||target!==env)return
      const item=data.items[choices.indexOf(choice)]
      if(item)return item
    }while(data.cursor)
  }
  function display(reply:any){show('panel/'+reply.title,reply.title,reply.html)}
  async function execute(name:string,args:Record<string,unknown>,target=env){
    await w.withProgress({location:vscode.ProgressLocation.Window,title:name+' · '+target},async()=>{
      let result=await invoke('panelTool',{env:target,name,args})
      while(result.running && result.poll){
        await new Promise(resolve=>setTimeout(resolve,1000))
        result=await invoke('panelTool',{env:target,name,args:result.poll})
      }
      if(name==='catalog_sync')changed.fire()
      display(result)
    })
  }
  const launch=async(row?:Row)=>{
    const item=await pick(row)
    if(!item)return
    if(item.kind==='pg'||item.kind==='pgfn')return execute(item.kind==='pg'?'pg_table':'pg_function',{name:item.key},item.env)
    if(item.kind==='kafka')return execute('kafka_topic',{topic:item.name},item.env)
    if(item.kind==='api')return execute('api_routes',{q:item.method+' '+item.name.split('?')[0]},item.env)
    display(await invoke('inspect',{title:item.key+' · '+item.env,item}))
  }
  register(command('search'),launch)
  register(command('openResource'),launch)
  register(command('dependencies'),async row=>{
    const item=await pick(row)
    if(!item)return
    const pg=item.kind==='pg'||item.kind==='pgfn'
    await execute(pg?'pg_usage':'who_uses',{name:pg?item.key:item.name},item.env)
  })
  register(command('copyReference'),async row=>{
    const item=await pick(row)
    if(item)await vscode.env.clipboard.writeText(JSON.stringify({env:item.env,kind:item.kind,key:item.key}))
  })
  register(command('compare'),async row=>{
    const item=await pick(row)
    if(!item)return
    const choices=(await environments()).filter(n=>n!==item.env)
    if(!choices.length)throw Error('Comparison requires a second configured environment.')
    const other=await w.showQuickPick(choices,{title:'Compare '+item.key+' in '+item.env+' with…'})
    if(other)display(await invoke('compare',{env:item.env,item,other}))
  })
  register(command('attach'),async row=>{const item=await pick(row);if(item)await attach(item)})
  register(command('addStep'),async row=>{
    const item=await pick(row)
    if(!item)return
    const step=draft(item)
    const args=await input('Add '+step.tool+' to playbook',step.args)
    if(args)await addStep({...step,args})
  })
  register(command('status'),async()=>{
    await loading
    const target=env
    display(await invoke('inspect',{title:'Storage · '+target,data:await invoke('storage',{env:target})}))
  })
  register(command('sync'),async row=>{
    await loading
    const target=env
    const sources:string[]=(await invoke('storage',{env:target})).sources
    const what=typeof row?.arg==='string'?row.arg:await w.showQuickPick(sources,{title:'Refresh Index · '+target,placeHolder:'index rebuilds cached data only. Other sources may contact live systems.'})
    if(!what)return
    const detail=what==='index'?'Rebuild the catalog and usage index from cached data.':'Fetch from configured systems and update the cache. Some sources are shared across environments.'
    if(await w.showWarningMessage('Refresh '+what+' · '+target+'?',{modal:true,detail},'Refresh'))await execute('catalog_sync',{what},target)
  })
  for(const [name,[,title,template,confirm]] of Object.entries(tools)){
    register(toolCommand(name),async row=>{
      await loading
      const target=env
      const item:Resource|undefined=row?.resource
      if(item && target!==item.env)throw Error('Select the resource again.')
      const step=item && draft(item)
      const defaults=step?.tool===name?{...step.args}:{...template}
      delete defaults.env
      if(name==='semantic_index'&&workspace())defaults.repo='work/'+workspace()
      const args=template?await input(title+' · '+target,defaults):{}
      if(!args || target!==env)return
      if(Object.hasOwn(args,'env'))throw Error('Use Select Environment to change the active environment.')
      if(name==='api_request_replay' && args.request && /[<>]/.test(args.request.url))throw Error('Replace path and host placeholders before sending.')
      if(confirm&&!await w.showWarningMessage('Run '+name+' · '+target+'?',{modal:true,
        detail:JSON.stringify(args,null,2)+(name==='api_request_replay'?'\nThis sends a real HTTP request.':'')},'Run'))return
      await execute(name,args,target)
    })
  }
  async function actions(id:string):Promise<Row[]>{
    const rows:Row[]=Object.entries(tools).filter(([,v])=>v[0]===id).map(([name,[,label]])=>({
      label,icon:'play',action:toolCommand(name)
    }))
    if(id==='analysis'){
      const commands=context.extension.packageJSON.contributes.commands
      rows.unshift({label:'Open retained visualization',icon:'graph',children:async()=>visualizations.map(view=>{
        const action='devTool.view.'+view
        return {label:commands.find((c:any)=>c.command===action).title,action,icon:'graph'}
      })})
    }
    if(id==='storage'){
      const {sources,stats}=await invoke('storage',{env})
      rows.unshift({label:'Index and storage status',icon:'database',action:command('status')},
        {label:'Entire catalog',icon:'library',children:()=>browse('')},
        {label:'Refresh sources',icon:'sync',children:async()=>sources.map((key:string)=>({
          label:key,icon:'sync',action:command('sync'),arg:key,detail:JSON.stringify(stats[key]||{})
        }))})
    }
    return rows
  }
  for(const id of Object.keys(sections)){
    const view=vscode.window.createTreeView<Row>(command(id),{treeDataProvider:{
      onDidChangeTreeData:changed.event,
      async getChildren(parent){
        try{
          await loading
          if(parent)return await parent.children?.()||[]
          const rows=await actions(id)
          if(sources[id]){
            if(id==='pg')rows.push({label:'Functions',icon:'symbol-method',children:()=>browse('pgfn')})
            rows.push(...await browse(id))
          }
          return rows
        }catch(error){return [{label:(error as Error).message,icon:'warning',action:command('reload')}]}
      },
      getTreeItem(row){
        const tree=new vscode.TreeItem(row.label,row.children?vscode.TreeItemCollapsibleState.Collapsed:vscode.TreeItemCollapsibleState.None)
        tree.tooltip=row.detail||row.label
        if(row.icon)tree.iconPath=new vscode.ThemeIcon(row.icon)
        if(row.resource)tree.contextValue='dtResource'
        if(row.action)tree.command={command:row.action,title:row.label,arguments:[row]}
        return tree
      }
    }})
    views.set(id,view)
    context.subscriptions.push(view)
    register(focus(id),async()=>vscode.commands.executeCommand(command(id)+'.focus'))
  }
}
