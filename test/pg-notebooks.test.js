const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-pg-notebook-'));Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_RATE_PER_SEC:'0',DT_NO_DOCTOR:'1'});for(const k of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_TOOLS'])delete process.env[k];fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{postgres:{lab:'postgres://fixture:fixture@127.0.0.1:1/lab'}}},server:{publicUrl:'http://localhost:4000'},grafana:{url:'http://grafana:3000',publicUrl:'http://localhost:3300'}}));
const N=require('../lib/pg-notebooks'),A=require('../lib/access'),T=require('../lib/tools'),G=require('../lib/grafana');const query=require('../lib/pg').query;let calls=[];require('../lib/pg').query=async(env,sql,options)=>{calls.push({env,sql,options});return {db:options.db,rows:[{value:options.params?.[0]??1}],ms:1,truncated:false,maxRows:options.maxRows};};const api=G.api,dashboard=G.dashboard;G.dashboard=async a=>({status:'success',uid:a.dashboard.uid,version:a.dashboard.version+1});
test.after(async()=>{require('../lib/pg').query=query;G.api=api;G.dashboard=dashboard;await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
const admin={multiUser:true,principalId:'author',storyId:'one',role:'admin'},reader={multiUser:true,principalId:'reader',storyId:'two',role:'user',envs:['dev'],tools:['pg_query','pg_notebook']};
let saved;
test('examples save without executing, private revisions use CAS and SQL values remain bound',async()=>A.run(admin,async()=>{
 const d=N.example({env:'dev',db:'lab'}).definition;assert.equal(d.cells.length,3);saved=await T.call('pg_notebook',{action:'save',id:'orders',definition:d,expected_revision:null});assert.equal(calls.length,0);assert.match(saved.url,/notebooks/);
 await assert.rejects(T.call('pg_notebook',{action:'save',id:'orders',definition:d,expected_revision:null}),/changed/);
 const r=await T.call('pg_notebook',{action:'run',id:'orders',cell:'orders',params:{minimum:75,status:'paid'},all:true});assert.equal(calls.length,1);assert.deepEqual(calls[0].options.params,[75,'paid']);assert.ok(calls[0].sql.includes('$1'));assert.equal(calls[0].options.maxRows,1000);assert.equal(r.cells[0].complete,true);assert.equal((await T.call('result_read',r.read.arguments)).value.revision,saved.revision);
 await assert.rejects(N.run({id:'orders',params:{status:"paid'; drop table orders;--"}}),/Invalid value/);assert.equal(calls.length,1);
}));
test('private notebooks and publishing obey owner, environment and explicit admin sharing',async()=>{
 await assert.rejects(A.run(reader,()=>T.call('pg_notebook',{action:'get',id:'orders'})),/unavailable/);
 await assert.rejects(A.run(reader,()=>N.publish({id:'orders',share:true})),/Administrator/);
 await assert.rejects(A.run(admin,()=>N.publish({id:'orders'})),/share=true/);
 await assert.rejects(A.run({...admin,envs:['other']},()=>T.call('pg_notebook',{action:'get',id:'orders'})),/Environment/);
});
test('publishing pins the SQL definition, variables are encoded, short URLs forward only declared values',async()=>A.run(admin,async()=>{
 const r=await N.publish({id:'orders',share:true,dtUrl:'http://dt:4000'});assert.equal(r.shortUrl,'http://localhost:4000/n/orders');const source=N.get({id:'orders'}),d=N.dashboard(source,{dtUrl:'http://dt:4000'});assert.equal(d.templating.list[0].name,'minimum');assert.ok(d.panels[2].targets[0].url.includes('${status:percentencode}'));assert.ok(!d.panels[2].targets[0].url.includes('select '));
 const u=new URL(N.redirect('orders',new URLSearchParams({minimum:'100',status:'open',url:'https://evil.test',token:'secret'})));assert.equal(u.origin,'http://localhost:3300');assert.equal(u.searchParams.get('var-minimum'),'100');assert.equal(u.searchParams.has('token'),false);
 const updated=structuredClone(source.definition);updated.cells[1].sql='select 999 as value';await T.call('pg_notebook',{action:'save',id:'orders',definition:updated,expected_revision:saved.revision});
 const rows=await A.run(reader,()=>N.data({revision:saved.revision,cell:'orders',minimum:'90',status:'paid'}));assert.equal(rows.rows[0].value,90);assert.ok(calls.at(-1).sql.includes('with orders'));assert.deepEqual(calls.at(-1).options.params,[90,'paid']);
 await assert.rejects(A.run({...reader,tools:['pg_notebook']},()=>N.data({revision:saved.revision,cell:'orders'})),/not available/);
 await assert.rejects(N.data({revision:saved.revision,cell:'orders',minimum:'nonsense'}),/Invalid value/);await assert.rejects(N.data({revision:saved.revision,cell:'orders',sql:'select secret'}),/Unknown notebook parameter/);
 await assert.rejects(N.publish({id:'orders',share:true}),/expectedVersion/);
}));
test('unpublished revisions, unknown cells and unsafe cell shapes cannot execute',async()=>A.run(admin,async()=>{
 await assert.rejects(N.data({revision:'a'.repeat(64),cell:'orders'}),/not found/);await assert.rejects(N.run({id:'orders',cell:'missing'}),/known.*notebook cell/i);const d=N.example({env:'dev',db:'lab'}).definition;d.cells[0].evil=true;assert.throws(()=>N.normalize(d),/Invalid SQL cell/);
}));
test('HTTP notebook data and short links require authentication and preserve parameter-only redirects',async()=>{
 const file=path.join(home,'config.json'),cfg=JSON.parse(fs.readFileSync(file));cfg.server.accessTokens=[{id:'notebook-reader',token:'notebook-reader-fixture-token-12345',role:'user',principal:'reader',story:'two',envs:['dev'],tools:['pg_query']}];fs.writeFileSync(file,JSON.stringify(cfg));require('../lib/config').reload();const server=require('../server').start({host:'127.0.0.1',port:0});await new Promise(r=>server.listening?r():server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{assert.equal((await fetch(base+'/api/grafana/notebook?revision='+saved.revision+'&cell=orders')).status,403);const headers={authorization:'Bearer notebook-reader-fixture-token-12345'},r=await fetch(base+'/api/grafana/notebook?revision='+saved.revision+'&cell=orders&minimum=80&status=paid',{headers});assert.equal(r.status,200);assert.equal((await r.json()).rows[0].value,80);const short=await fetch(base+'/n/orders?minimum=99&redirect=https://evil.test',{headers,redirect:'manual'});assert.equal(short.status,302);assert.equal(new URL(short.headers.get('location')).searchParams.get('var-minimum'),'99');assert.equal(new URL(short.headers.get('location')).searchParams.has('redirect'),false);assert.equal((await fetch(base+'/notebooks?id=orders&grafana=1',{headers,redirect:'manual'})).status,302);}finally{await new Promise(r=>server.close(r));}
});
test('notebooks expose frozen inline/direct views via Open WebUI, wrappers and code without rerunning queries',async()=>A.run(admin,async()=>{
 const R=require('../lib/results'),V=require('../lib/views'),n=calls.length;
 const opened=await T.call('pg_notebook',{action:'get',id:saved.id});const def=R.load(R.referenceId(opened.view));assert.equal(def.view,'notebook');assert.equal(def.data.notRun,true);assert.equal(calls.length,n);
 const result=await T.call('pg_notebook',{action:'run',id:saved.id,all:true});assert.equal(result.definition,undefined,'all keeps the tool contract, not the presentation wrapper');assert.ok(result.cells[0].rows);const snap=R.load(R.referenceId(result.view));assert.deepEqual(snap.data.cells,result.cells);assert.ok(result.sourceView);const after=calls.length;
 const code=await T.call('code',{code:'return await tools.pg_notebook({action:"get",id:'+JSON.stringify(saved.id)+'});'});assert.equal(R.load(R.referenceId(code.view)).data.notebook.notRun,true);assert.equal(calls.length,after);
 const file=path.join(home,'config.json'),cfg=JSON.parse(fs.readFileSync(file));cfg.server.accessTokens.push({id:'inline-admin',token:'notebook-inline-admin-fixture-12345',role:'admin'});fs.writeFileSync(file,JSON.stringify(cfg));
 const headers={authorization:'Bearer notebook-inline-admin-fixture-12345','content-type':'application/json'};
 const server=require('../server').start({port:0});await new Promise(r=>server.listening?r():server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{const res=await fetch(base+'/oapi/pg_notebook',{method:'POST',headers,body:JSON.stringify({action:'example'})});assert.equal(res.status,200);
 // Owner-scoped HTTP calls use their own default scope; create a definition there first.
 const post=(name,args)=>fetch(base+'/oapi/'+name,{method:'POST',headers,body:JSON.stringify(args)});
 const savedHttp=await post('pg_notebook',{action:'save',id:'inline-http',expected_revision:null,definition:N.example().definition});assert.equal(savedHttp.status,200, savedHttp.status===200?'':await savedHttp.text());assert.equal(savedHttp.headers.get('content-disposition'),'inline');const [marker,body]=await savedHttp.json();assert.equal(marker,'embed');assert.equal(calls.length,after);
 for(const suffix of ['', '?embed=1']){const page=await fetch(base+new URL(body.view).pathname+suffix,{headers});assert.equal(page.status,200);const html=await page.text();assert.match(html,/notebook-player.js/);assert.match(html,/notebook-snapshot/);assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);}
 const runHttp=await post('tool_execute',{name:'pg_notebook',arguments:{action:'run',id:'inline-http'}});assert.equal(runHttp.headers.get('content-disposition'),'inline');assert.match(runHttp.headers.get('location'),/embed=1/);assert.equal((await runHttp.json())[0],'embed');
 assert.match(V.render('notebook',snap.data),/Chart numeric field/);assert.match(V.policy(V.get('notebook')),/allow-popups-to-escape-sandbox/);
 }finally{await new Promise(r=>server.close(r));}
}));
test('Postgres player runs ordered subsets, preserves labelled earlier cells, and edited SQL clears previous outputs',async()=>A.run(admin,async()=>{
 const Player=require('../lib/notebook-player'),R=require('../lib/results'),s=await N.tool({action:'save',id:'player-pg',expected_revision:null,definition:N.example().definition}),key=R.referenceId(s.view),before=calls.length;
 const all=await Player.replay(key,{mode:'all',params:{minimum:50,status:'paid'}});assert.equal(calls.length,before+3);assert.equal(all.snapshot.cells.length,3);
 const one=await Player.replay(R.referenceId(all.result.view),{mode:'cell',cell:'orders',params:{minimum:50,status:'paid'}});assert.equal(calls.length,before+4);assert.deepEqual(one.result.reusedCells,['connection']);assert.deepEqual(one.result.omittedCells,['totals']);assert.equal(one.snapshot.cells[0].reused,true);
 const definition=all.snapshot.definition;definition.cells[1].sql='select $1 as value';const edit=await Player.replay(R.referenceId(one.result.view),{mode:'cell',cell:'orders',params:{minimum:50,status:'paid'},definition});assert.notEqual(edit.result.revision,s.revision);assert.deepEqual(edit.result.selectedCells,['orders']);assert.equal(edit.result.cells.length,1);assert.equal(edit.result.reusedCells,undefined);
}));
test('HTTP player permits keyed snapshot reads but requires current identity and grants to replay',async()=>A.run(admin,async()=>{
 const R=require('../lib/results'),book=N.get({id:saved.id}),key=R.referenceId(book.view),file=path.join(home,'config.json'),cfg=JSON.parse(fs.readFileSync(file));
 cfg.server.accessTokens.push({id:'author',token:'notebook-player-author-fixture-12345',role:'user',tools:['pg_notebook']},{id:'author-bound',principal:'author',token:'notebook-player-bound-fixture-12345',role:'user',story:'another',tools:['pg_notebook','pg_query']});fs.writeFileSync(file,JSON.stringify(cfg));
 const server=require('../server').start({port:0});await new Promise(r=>server.listening?r():server.once('listening',r));const base='http://127.0.0.1:'+server.address().port,body=JSON.stringify({mode:'cell',cell:'orders',params:{minimum:50,status:'paid'}}),post=token=>fetch(base+'/api/notebook-replay/'+key,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body}),n=calls.length;
 try{assert.equal((await fetch(base+'/api/notebook-player/'+key)).status,200);assert.equal((await post()).status,403);assert.equal((await post('notebook-reader-fixture-token-12345')).status,403);assert.equal((await post('notebook-player-bound-fixture-12345')).status,403);assert.equal((await post('notebook-player-author-fixture-12345')).status,403);assert.equal(calls.length,n);
 cfg.server.accessTokens.find(t=>t.token==='notebook-player-author-fixture-12345').tools.push('pg_query');fs.writeFileSync(file,JSON.stringify(cfg));require('../lib/config').reload();const result=await post('notebook-player-author-fixture-12345');assert.equal(result.status,200,result.status===200?'':await result.text());assert.equal((await result.json()).snapshot.cells.length,1);assert.equal(calls.length,n+1);
 for(const file of ['notebook-player.js','notebook-snapshot.js','views/_helpers.js'])assert.equal((await fetch(base+'/static/'+file)).status,200);
 }finally{await new Promise(r=>server.close(r));}
}));
