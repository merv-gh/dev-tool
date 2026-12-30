const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {parse}=require('jsonc-parser');
const {edit,plan}=require('../extensions/vscode/kilo.cjs');
function folder(t){
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'Kilo config '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('Kilo keeps JSONC comments, providers, permissions and other servers across reconnects',()=>{
  const text='\ufeff{\r\n  // retain\r\n  "provider": {"a":{}}, "permission":{"edit":"ask"}, "mcp":{"existing":{"type":"local","command":["external"]},},\r\n}';
  const next=edit(text,4000);
  assert.ok(next.startsWith('\ufeff')&&next.includes('// retain'));
  const config=parse(next.slice(1),[],{allowTrailingComma:true});
  assert.deepEqual(config.provider,{a:{}});
  assert.deepEqual(config.permission,{edit:'ask'});
  assert.deepEqual(config.mcp.existing.command,['external']);
  assert.deepEqual(config.mcp.devtool,{type:'remote',url:'http://127.0.0.1:4000/mcp',enabled:true,oauth:false,timeout:150000});
  assert.equal(edit(next,4000),next);
  assert.equal(edit(next,24400),next.replace(':4000/',':24400/'));
});
test('Kilo refuses malformed files, duplicate settings and collisions',()=>{
  for(const s of ['{','[]','{"mcp":[]}','{"mcp":{},"mcp":{}}','{"mcp":{"devtool":{},"devtool":{}}}',
    '{"mcp":{"devtool":{"type":"local"}}}','{"mcp":{"devtool":{"type":"remote","url":"http://127.0.0.1:4000/mcp","enabled":false}}}'])
    assert.throws(()=>edit(s,4000));
  assert.throws(()=>edit('',65536));
});
test('connecting creates only a user config and detects concurrent edits',async t=>{
  const dir=path.join(folder(t),'kilo');
  const first=await plan(dir,4000);
  assert.equal(fs.existsSync(dir),false);
  await first.save();
  assert.equal(path.basename(first.file),'kilo.jsonc');
  assert.equal((await plan(dir,4000)).changed,false);
  const next=await plan(dir,4040);
  fs.writeFileSync(first.file,'{"model":"changed"}');
  await assert.rejects(next.save(),/changed/);
  assert.deepEqual(JSON.parse(fs.readFileSync(first.file)),{model:'changed'});
  assert.deepEqual(fs.readdirSync(dir),['kilo.jsonc']);
  fs.writeFileSync(path.join(dir,'kilo.json'),'{}');
  await assert.rejects(plan(dir,4000),/Both/);
  fs.unlinkSync(first.file);
  const existing=await plan(dir,4000);
  assert.equal(path.basename(existing.file),'kilo.json');
  await existing.save();
  assert.equal(JSON.parse(fs.readFileSync(existing.file)).mcp.devtool.oauth,false);
});
