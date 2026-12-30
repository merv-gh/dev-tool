const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

test('live extension ships all built-in palette commands and no preview data', t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-ide-extension-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const output=path.join(dir,'extension');
  execFileSync(process.execPath,[path.resolve(__dirname,'../extensions/vscode/build.cjs'),output],{env:{...process.env,DT_HOME:dir}});
  const manifest=JSON.parse(fs.readFileSync(path.join(output,'package.json')));
  assert.equal(manifest.devToolPreview,undefined);
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported,false);
  assert.deepEqual(fs.readdirSync(output).sort(),['context.svg','extension.js','package.json']);
  const bundle=fs.readFileSync(path.join(output,'extension.js'),'utf8');
  assert.doesNotMatch(bundle,/require\(["']\.\/impl\//);
  assert.match(bundle,/jsonc-parser\/lib\/esm\/impl\/edit/);
  const port=manifest.contributes.configuration.properties['devTool.mcpPort'];
  assert.equal(port.default,4000);
  assert.equal(port.scope,'application');
  const commands=manifest.contributes.commands.map(c=>c.command);
  const views=fs.readdirSync(path.resolve(__dirname,'../web/views')).filter(n=>n.endsWith('.html')).map(n=>'devTool.view.'+n.slice(0,-5));
  assert.deepEqual(commands.filter(c=>c.startsWith('devTool.view.')).sort(),views.sort());
  for(const name of ['switchWorkspace','selectContext','refresh','browseScripts','runPlaybook','setup','stop','connectKilo','deployWorker'])
    assert.ok(commands.includes('devTool.'+name));
  assert.deepEqual(manifest.contributes.menus.commandPalette,['setup','stop','connectKilo','deployWorker'].map(name=>({command:'devTool.'+name,when:'devTool.desktop'})));
  assert.equal(new Set(commands).size,commands.length);
});

test('desktop client waits for MCP initialization and never replays a dropped run',async t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-ide-client-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const outfile=path.join(dir,'client.cjs');
  require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../extensions/vscode/client.ts')],
    outfile,platform:'node',bundle:true});
  const calls=[];
  const server=require('node:http').createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const {id,method,params}=JSON.parse(body);
    calls.push([method,params?.action,req.headers['mcp-session-id']]);
    if(method==='notifications/initialized'){res.writeHead(202);return res.end();}
    if(params?.action==='run')return res.destroy();
    res.setHeader('mcp-session-id','local-test');
    const result=method==='initialize'?{serverInfo:{name:'dt'},capabilities:{experimental:{'dev-tool/ide':{version:1}}}}:{value:params.action==='configHome'?dir:[]};
    res.end(JSON.stringify({jsonrpc:'2.0',id,result}));
  });
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await require('node:events').once(server,'listening');
  const desktop=require(outfile).client(server.address().port,'');
  await assert.rejects(desktop('run'),/socket hang up|reset/i);
  assert.deepEqual(await desktop('workspaces'),[]);
  assert.deepEqual(calls.map(c=>c[0]),['initialize','notifications/initialized','dev-tool/ide',
    'initialize','notifications/initialized','dev-tool/ide']);
  assert.deepEqual(calls.filter(c=>c[1]==='run'),[['dev-tool/ide','run','local-test']]);
  const managed=require(outfile).client(server.address().port,'',fs.realpathSync(dir));
  assert.deepEqual(await managed('workspaces'),[]);
  const other=require(outfile).client(server.address().port,'',path.dirname(dir));
  await assert.rejects(other('run'),/different dt config/);
  assert.equal(calls.filter(c=>c[1]==='run').length,1);
});

test('all eleven native views share the same container and expose actions through the palette',()=>{
  const {contribute,sections,tools,focus,command,toolCommand}=require('../extensions/vscode/panels.cjs');
  const manifest={contributes:{views:{devTool:[{id:'devTool.context'}]},menus:{'view/item/context':[{}],'view/title':[]},commands:[]}};
  contribute(manifest);
  const c=manifest.contributes;
  assert.equal(c.views.devTool.length,11);
  const commands=new Set(c.commands.map(item=>item.command));
  for(const id of Object.keys(sections)){
    assert.equal(c.views.devTool.find(v=>v.id===command(id)).visibility,'collapsed');
    assert.ok(commands.has(focus(id)));
  }
  for(const id of Object.keys(tools))assert.ok(commands.has(toolCommand(id)),id);
  for(const entry of Object.values(c.menus).flat().filter(m=>m.command))assert.ok(commands.has(entry.command),entry.command);
  for(const id of ['compare','addStep','createScript','sync','openNote','history','environment','search','attach'])
    assert.ok(commands.has(command(id)),id);
});

test('desktop setup and deployment only pass the chosen dt port and SSH config',()=>{
  const {localEnvironment}=require('../extensions/vscode/startup.cjs');
  const system={Path:'tools',SystemRoot:'windows',HOME:'user',SSH_AUTH_SOCK:'agent',DB_PASS:'fixture'};
  const source=Object.freeze({...system,DT_HOME:'other',dt_Cache_dir:'other',dt_PORT:'4000',DT_API_KEY:'old',
    DT_SECURITY_PROFILE:'team',DT_RUNNER_URL:'old',DT_NATIVE_URL:'old',Dt_SSH_Config:'hosts'});
  assert.deepEqual(localEnvironment(source,4400),{...system,DT_PORT:'4400',DT_SSH_CONFIG:'hosts'});
  assert.deepEqual(localEnvironment(system,4000),{...system,DT_PORT:'4000'});
});

test('desktop startup reports a safe cause, without config contents or raw process output',()=>{
  const {startupFailure}=require('../extensions/vscode/startup.cjs');
  const message=log=>startupFailure('secret=never-show\n'+log+'\nError: MCP server exited',4400,1);
  assert.match(message('Personal mode requires an unprotected local config.json (server.apiKey or DT_API_KEY).'),/DT_API_KEY/);
  assert.match(message('Legacy test targets and runner URLs require the existing launcher'),/tests.targets/);
  assert.match(message('Error: expected value at line 5 column 11'),/config.json at line 5, column 11/);
  assert.match(message('listen EADDRINUSE'),/Port 4400 is already in use/);
  assert.doesNotMatch(message('unknown problem'),/never-show|unknown problem|4400/);
  assert.match(startupFailure('',4400,null),/Timed out/);
});

test('protected MCP on the desktop port is identified before any launch',async t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-ide-probe-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const outfile=path.join(dir,'client.cjs');
  require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../extensions/vscode/client.ts')],outfile,platform:'node',bundle:true});
  const server=require('node:http').createServer((req,res)=>{res.writeHead(403);res.end('secret from another service');});
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await require('node:events').once(server,'listening');
  const port=server.address().port;
  await assert.rejects(require(outfile).client(port,'')('configHome'),err=>
    err.message.includes('server on port '+port+' requires authentication')&&err.message.includes('devTool.mcpPort')&&!err.message.includes('secret'));
});
