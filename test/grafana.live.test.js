// Opt-in against a disposable Grafana with Infinity and dev/grafana/demo.cjs running.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const enabled=!!process.env.DT_TEST_GRAFANA_URL;
test('real GCX / Grafana dashboard CRUD, version conflict, code mode and Infinity dt rows',{skip:!enabled,timeout:180000},async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-grafana-live-'));process.env.DT_HOME=home;process.env.DT_LOG='quiet';process.env.DT_NO_DOCTOR='1';process.env.DT_RATE_PER_SEC='0';
 process.env.DT_GRAFANA_URL=process.env.DT_TEST_GRAFANA_URL;process.env.DT_GRAFANA_TOKEN=process.env.DT_TEST_GRAFANA_TOKEN||'';process.env.DT_GRAFANA_PASSWORD=process.env.DT_TEST_GRAFANA_PASSWORD||'';process.env.DT_GCX=process.env.DT_TEST_GCX||'gcx';
 fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{demo:{}},grafana:{embed:true}}));
 const T=require('../lib/tools'),G=require('../lib/grafana'),uid='dt-live-'+crypto.randomBytes(6).toString('hex');let created=false;
 try{
  const status=await T.call('grafana_status',{});assert.equal(status.database,'ok');
  const example=await T.call('grafana_example',{uid,env:'demo',dtUrl:process.env.DT_TEST_GRAFANA_DT_URL||'http://host.docker.internal:24121',dtPublicUrl:'http://127.0.0.1:24121'});
  await T.call('grafana_dashboard',{action:'save',dashboard:example.dashboard});created=true;
  const found=await T.call('grafana_dashboards',{q:example.dashboard.title});assert.ok(found.rows.some(r=>r.uid===uid));
  const first=await T.call('grafana_dashboard',{uid,all:true});assert.ok(first.dashboard.version>0);assert.equal(first.dashboard.panels.length,6);
  const cell=await T.call('code',{code:'return (await tools.grafana_dashboard({uid:'+JSON.stringify(uid)+',all:true})).dashboard.panels.length;'});assert.equal(cell.returned,6);
  const queries=first.dashboard.panels.find(p=>p.id===5).targets.map(t=>({...t,datasource:{type:'yesoreyeram-infinity-datasource',uid:'dev-tool-json'},intervalMs:30000,maxDataPoints:1000}));
  const data=await T.call('grafana_query',{queries,all:true});assert.equal(data.results.A.error,undefined,JSON.stringify(data.results.A));
  const frame=data.results.A.frames[0];assert.equal(frame.data.values[0].length,3);const services=frame.data.values[frame.schema.fields.findIndex(f=>f.name==='service')];assert.deepEqual([...services].sort(),['inventory','orders','payments']);
  const stale=structuredClone(first.dashboard);first.dashboard.title+=' updated';await T.call('grafana_dashboard',{action:'save',dashboard:first.dashboard});
  await assert.rejects(T.call('grafana_dashboard',{action:'save',dashboard:stale}),/GCX .* failed/);
  const current=await T.call('grafana_dashboard',{uid});assert.ok(current.version>first.version);await T.call('grafana_dashboard',{action:'delete',uid,expectedVersion:current.version});created=false;
  await assert.rejects(T.call('grafana_dashboard',{uid}),/GCX .* failed/);
 }finally{
  if(created){const current=await G.dashboard({uid});await G.dashboard({action:'delete',uid,expectedVersion:current.version});}
  await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});
 }
});
