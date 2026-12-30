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
  const commands=manifest.contributes.commands.map(c=>c.command);
  const views=fs.readdirSync(path.resolve(__dirname,'../web/views')).filter(n=>n.endsWith('.html')).map(n=>'devTool.view.'+n.slice(0,-5));
  assert.deepEqual(commands.filter(c=>c.startsWith('devTool.view.')).sort(),views.sort());
  for(const name of ['switchWorkspace','selectContext','refresh','browseScripts','runPlaybook'])
    assert.ok(commands.includes('devTool.'+name));
  assert.equal(new Set(commands).size,commands.length);
});
