// Build the live extension. Only the isolated smoke harness passes a preview manifest.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const esbuild = require('esbuild')
const labels = {
  'tla-path': 'TLA+ Path',
  'semantic-flow-map': 'Flow Map',
  'semantic-path-trace': 'Path Trace',
  'semantic-snapshot': 'Semantic Comparison',
  'entry-exits': 'Entry and Exit Paths',
  impact: 'Change Impact',
  tests: 'Test Results',
  'workspace-coverage': 'Workspace Coverage',
}
async function build(target) {
  // Never package personal views, connection settings or real task results.
  const views = require('../../lib/views')
  const preview=process.argv[3] && JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))
  const samples = path.join(target, 'samples')
  fs.mkdirSync(preview?samples:target, { recursive: true })
  const commands = []
  for (const {name, builtin, hasSample} of views.list()) {
    if (!builtin) continue
    if (preview) {
      if (!hasSample && name !== 'capabilities') throw Error('Missing visualization fixture for '+name)
      const definition = views.get(name)
      const sample = name === 'capabilities'
        ? await require('../../lib/capability-map').graph()
        : definition.sample
      const html = views.render(name, sample, {}, {embed: true, metaCsp: true, definition})
      fs.writeFileSync(path.join(samples, name + '.html'), html)
    }
    const title = labels[name] || name.split('-').map(word =>
      ['api','ci','ui','tla','xml','json'].includes(word) ? word.toUpperCase() : word[0].toUpperCase()+word.slice(1)
    ).join(' ')
    commands.push({command:'devTool.view.'+name, category:'Dev-tool', title})
  }
  const manifest = {
    name: preview?'view-preview':'workspaces', displayName: preview?'Dev-tool Visualization Preview':'Dev-tool Workspaces',
    publisher: 'dev-tool', version: preview?'0.0.1':require('../../package.json').version, engines: {vscode: '^1.85.0'},
    capabilities: { untrustedWorkspaces: { supported: false } },
    main: './extension.js', extensionKind: ['workspace'], contributes: {commands}
  }
  if (preview) manifest.devToolPreview = preview
  else commands.push(
    {command:'devTool.setup',category:'Dev-tool',title:'Set Up Local dt…'},
    {command:'devTool.deployWorker',category:'Dev-tool',title:'Deploy Worker over SSH…'},
    {command:'devTool.connectKilo',category:'Dev-tool',title:'Connect Kilo Code…'},
    {command:'devTool.stop',category:'Dev-tool',title:'Stop Local dt'},
    {command:'devTool.selectContext',category:'Dev-tool',title:'Select Task Context…'},
    {command:'devTool.refresh',category:'Dev-tool',title:'Refresh Task Context',icon:'$(refresh)'},
    {command:'devTool.browseScripts',category:'Dev-tool',title:'Open Saved Playbook…'}
  )
  if(!preview) manifest.contributes.configuration={
    title:'Dev-tool',properties:{
      'devTool.mcpPort':{type:'integer',scope:'application',default:4000,minimum:1,maximum:65535,
        description:'Local dt --config MCP port. Reload the window after changing it. Ignored when using the code-server socket.'}
    }
  }
  manifest.activationEvents = ['onStartupFinished','onFileSystem:dt-context']
  fs.copyFileSync(path.join(__dirname,'context.svg'),path.join(target,'context.svg'))
  Object.assign(manifest.contributes,{
    viewsContainers:{activitybar:[{id:'devTool',title:'Dev-tool',icon:'context.svg'}]},
    views:{devTool:[{id:'devTool.context',name:'Task Context'}]},
    menus:{
      'view/item/context':[{command:'devTool.runPlaybook',when:'view == devTool.context && viewItem == playbook',group:'inline'}],
      'view/title':[{command:'devTool.switchWorkspace',when:'view == devTool.context',group:'navigation'},
        ...(preview?[]:[{command:'devTool.refresh',when:'view == devTool.context',group:'navigation'}])]
    }
  })
  commands.push(
    {command:'devTool.switchWorkspace',category:'Dev-tool',title:'Switch Workspace…',icon:'$(arrow-swap)'},
    {command:'devTool.runPlaybook',category:'Dev-tool',title:'Run Playbook…',icon:'$(play)'}
  )
  if(!preview){
    require('./panels.cjs').contribute(manifest)
    manifest.contributes.menus.commandPalette=['devTool.setup','devTool.stop','devTool.connectKilo','devTool.deployWorker'].map(command=>({command,when:'devTool.desktop'}))
  }
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(manifest,null,2))
  esbuild.buildSync({entryPoints:[path.join(__dirname,'extension.ts')], bundle:true, define:{__PREVIEW__:String(!!preview)},
    // jsonc-parser's UMD entry hides its relative requires from the bundler.
    mainFields:['module','main'],
    outfile:path.join(target,'extension.js'), platform:'node', external:['vscode']})
}
if (!process.argv[2]) throw Error('Pass the output extension directory')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-views-'))
for (const key of Object.keys(process.env)) if (key.startsWith('DT_')) delete process.env[key]
process.env.DT_HOME = home
build(path.resolve(process.argv[2])).finally(() => fs.rmSync(home, {recursive:true, force:true}))
