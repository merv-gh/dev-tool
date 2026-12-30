declare const __PREVIEW__: boolean
import {workspaces} from './workspaces'
import * as vscode from 'vscode'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface ViewCommand { command: string; title: string; category: string }

export function activate(context: vscode.ExtensionContext) {
  const commands: ViewCommand[] = context.extension.packageJSON.contributes.commands
  const panels = new Map<string, vscode.WebviewPanel>()

  function show(command:string, title:string, html:string) {
      const current = panels.get(command)
      if (current) { current.dispose() }
      const panel = vscode.window.createWebviewPanel(
        'devTool.result', title, vscode.ViewColumn.Two,
        {enableScripts: true, localResourceRoots: [], enableCommandUris: false}
      )
      panels.set(command, panel)
      panel.onDidDispose(() => { if(panels.get(command)===panel)panels.delete(command) })
      // Keep scripts in an opaque sandbox with no editor or tool bridge.
      const src = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
      panel.webview.html = `<!doctype html><html><head>
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:">
        <style>body{padding:0;margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>
        </head><body><iframe title="${context.extension.packageJSON.devToolPreview?'Dev-tool sample':'Dev-tool result'}" sandbox="allow-scripts" srcdoc="${src}"></iframe></body></html>`
  }
  const preview=__PREVIEW__ && context.extension.packageJSON.devToolPreview || undefined
  const openView=workspaces(context,preview,show)
  for(const {command,title} of commands.filter(c=>c.command.startsWith('devTool.view.'))) {
    context.subscriptions.push(vscode.commands.registerCommand(command, async () => {
      const name = command.slice('devTool.view.'.length)
      if(!preview) return openView(name,title)
      const current = panels.get(command)
      if(current)return current.reveal()
      const html = await readFile(join(context.extensionPath, 'samples', name + '.html'), 'utf8')
      show(command,title+' · Sample',html)
    }))
  }
  context.subscriptions.push({dispose() { for (const panel of panels.values()) panel.dispose() }})
}
