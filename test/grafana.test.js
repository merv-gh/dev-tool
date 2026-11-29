const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-grafana-test-'));process.env.DT_HOME=home;process.env.DT_LOG='quiet';process.env.DT_RATE_PER_SEC='0';
for(const k of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_TOOLS','DT_GRAFANA_URL','DT_GRAFANA_TOKEN','DT_GCX'])delete process.env[k];
const fake=path.join(home,'gcx');fs.writeFileSync(fake,`#!/usr/bin/env node
const fs=require('fs');let body='';process.stdin.on('data',b=>body+=b);process.stdin.on('end',()=>{const args=process.argv.slice(2),cfg=args[args.indexOf('--config')+1];fs.writeFileSync(${JSON.stringify(path.join(home,'invocation.json'))},JSON.stringify({args,config:JSON.parse(fs.readFileSync(cfg)),mode:fs.statSync(cfg).mode&511,body:body?JSON.parse(body):undefined,env:process.env}));if(args[1]==='/api/health')console.log(JSON.stringify({database:'ok',version:'13.3.0'}));else if(args[1].startsWith('/api/search'))console.log(JSON.stringify([{uid:'sample',title:'Sample'}]));else if(args[1]==='/api/datasources')console.log(JSON.stringify([{uid:'dev-tool-json',name:'dt',type:'yesoreyeram-infinity-datasource',jsonData:{parser:'backend'}}]));else if(args[1]==='/api/ds/query')console.log(JSON.stringify({results:{A:{status:200,frames:[{schema:{fields:[]},data:{values:[[1,2]]}}]}}}));else if(args[args.indexOf('--method')+1]==='GET')console.log(JSON.stringify({dashboard:{uid:'sample',title:'Sample',version:3,panels:[]},meta:{}}));else console.log(JSON.stringify({status:'success'}));});
`,{mode:0o755});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},grafana:{url:'http://grafana:3000',publicUrl:'http://localhost:3300',token:'private-grafana-token',gcx:fake,embed:true}}));
const G=require('../lib/grafana'),A=require('../lib/access');
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
test('GCX is isolated, authenticated from a private config and receives body through stdin',async()=>{
 process.env.GRAFANA_TOKEN='ambient-secret';const r=await G.api('/api/health');assert.equal(r.database,'ok');const call=JSON.parse(fs.readFileSync(path.join(home,'invocation.json')));assert.equal(call.mode,0o600);assert.equal(call.config.stacks.dt.grafana.token,'private-grafana-token');assert.equal(call.env.GRAFANA_TOKEN,undefined);assert.ok(!call.args.join(' ').includes('private-grafana-token'));assert.equal(fs.existsSync(call.args[call.args.indexOf('--config')+1]),false);
 await G.dashboard({action:'save',dashboard:{uid:'sample',title:'Changed',version:3}});const saved=JSON.parse(fs.readFileSync(path.join(home,'invocation.json')));assert.equal(saved.body.overwrite,false);assert.equal(saved.body.dashboard.version,3);
});
test('compact dashboard output retains exact JSON and supports code mode',async()=>{
 const T=require('../lib/tools'),r=await T.call('grafana_dashboard',{uid:'sample'});assert.equal(r.view,'http://localhost:3300/d/sample?kiosk');assert.equal(r.dashboard,undefined);
 assert.equal((await T.call(r.read.tool,r.read.arguments)).value.dashboard.version,3);
 const cell=await T.call('code',{code:'return (await tools.grafana_dashboard({uid:"sample",all:true})).dashboard.title;'});assert.equal(cell.returned,'Sample');assert.deepEqual(cell.views,['http://localhost:3300/d/sample?kiosk']);assert.equal(require('../lib/results').load(cell.view.split('/').pop()).data.views[0].view,cell.views[0]);
 const compact=await G.datasources({}),full=await G.datasources({all:true});assert.equal(compact.output.status,'part');assert.equal(compact.rows[0].jsonData,undefined);assert.equal(full.output.status,'all');assert.equal(full.rows[0].jsonData.parser,'backend');
 assert.equal((await T.schemas({profile:'grafana'})).filter(t=>t.name.startsWith('grafana_')).length,6);
});
test('shared Grafana writes require admin and stale deletes fail before DELETE',async()=>{
 const user={multiUser:true,principalId:'reader',storyId:'one',role:'user'};
 await assert.rejects(A.run(user,()=>G.dashboard({action:'save',dashboard:{title:'No'}})),/Administrator/);
 await assert.rejects(A.run(user,()=>G.datasources({action:'delete',uid:'sample'})),/Administrator/);
 await assert.rejects(G.dashboard({action:'delete',uid:'sample',expectedVersion:2}),/version changed/);
 const call=JSON.parse(fs.readFileSync(path.join(home,'invocation.json')));assert.equal(call.args[call.args.indexOf('--method')+1],'GET');
 await assert.rejects(G.api('https://evil.test/api/health'),/Unsupported/);assert.throws(()=>G.uid('../other'),/uid/);assert.throws(()=>G.url('http://user:secret@host'),/without credentials/);
});
test('example uses native widgets, fixed read-only health action and the existing API explorer',async()=>{
 const r=await G.example();assert.equal(r.dashboard.panels.length,6);assert.ok(r.dashboard.links.some(l=>l.url.endsWith('/api-client')));assert.ok(!JSON.stringify(r.dashboard).includes('private-grafana-token'));assert.ok(r.dashboard.panels.every(p=>!p.targets||p.targets.every(t=>t.root_selector==='rows')));
});
test('Grafana dataset bridge preserves tool grants and retained-result ownership',async()=>{
 await assert.rejects(A.run({multiUser:true,principalId:'reader',storyId:'one',role:'user',tools:['grafana_query']},()=>G.data('health',{env:'dev'})),/available/);
 const view=require('../lib/results').save('pg',[{n:1}],{truncated:true}),id=view.split('/').pop();assert.equal((await G.data('result',{id})).rows.length,1);
 await assert.rejects(A.run({multiUser:true,principalId:'other',storyId:'two',role:'user'},()=>G.data('result',{id})),/available|expired|found/i);
});

test('explicit embedding false overrides config and never advertises an iframe',async()=>{
 process.env.DT_GRAFANA_EMBED='false';try{const r=await G.dashboard({uid:'sample'});assert.equal(r.embeddingEnabled,false);assert.equal(r.view,undefined);assert.ok(r.url);}finally{delete process.env.DT_GRAFANA_EMBED;}
});
test('HTTP datasource routes require authentication and preserve the underlying tool grant',async()=>{
 const file=path.join(home,'config.json'),previous=fs.readFileSync(file,'utf8'),cfg=JSON.parse(previous);cfg.server={accessTokens:[{id:'grafana-reader',token:'grafana-dt-reader-token-12345',role:'user',tools:['api_routes']}]};fs.writeFileSync(file,JSON.stringify(cfg));require('../lib/config').reload();process.env.DT_NO_DOCTOR='1';
 const server=require('../server').start({port:0,host:'127.0.0.1'});await new Promise(r=>server.listening?r():server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{assert.equal((await fetch(base+'/api/grafana/data/routes')).status,403);const headers={authorization:'Bearer grafana-dt-reader-token-12345'};const allowed=await fetch(base+'/api/grafana/data/routes',{headers});assert.equal(allowed.status,200);assert.ok(Array.isArray((await allowed.json()).rows));assert.equal((await fetch(base+'/api/grafana/data/health?env=dev',{headers})).status,403);}finally{await new Promise(r=>server.close(r));fs.writeFileSync(file,previous);require('../lib/config').reload();}
});
