const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
test('native chat tools keep explicit owned compaction durable and replay-safe',async()=>{
 const r=await promisify(execFile)('python3',[path.join(__dirname,'helpers/webui-context-check.py'),path.resolve(__dirname,'..')],{timeout:15000});assert.match(r.stdout,/cross-worker receipts passed/);
});
test('WebUI overflow recovery is bounded, owner checked and preserves the live tool batch',async()=>{
 const r=await promisify(execFile)('python3',['-B',path.join(__dirname,'helpers/recovery-check.py')],{timeout:15000});
 assert.match(r.stdout,/verified/);
});
test('mounted WebUI launcher accepts CRLF and LF and preserves stock startup when disabled',async t=>{
 const fs=require('node:fs'),os=require('node:os');
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'dt-webui-start-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const source=fs.readFileSync(path.resolve(__dirname,'../dist/webui/start_webui.py'),'utf8');
 fs.writeFileSync(path.join(cwd,'start.sh'),'echo open_webui.main:app "$1"\n');
 for(const ending of ['\n','\r\n']){
  fs.writeFileSync(path.join(cwd,'start_webui.py'),source.replace(/\r?\n/g,ending));
  for(const enabled of [true,false]){
   const {stdout}=await promisify(execFile)('python3',['start_webui.py','test flag'],{
    cwd,env:{...process.env,DT_WEBUI_RECOVERY:String(enabled)}
   });
   assert.equal(stdout.trim(),(enabled?'dt_webui:app':'open_webui.main:app')+' test flag');
  }
 }
});
