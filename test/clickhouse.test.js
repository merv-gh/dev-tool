const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'dt-clickhouse-'));
Object.assign(process.env,{DT_HOME:home,DT_RATE_PER_SEC:'0',DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_STATE_BACKEND:'legacy'});
for (const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_TOOLS','DT_TOOL_PROFILE','DT_CLICKHOUSE_QUERY_TIMEOUT_MS']) delete process.env[key];
const calls = [];
let server, tools, origin;

test.before(async()=>{
  server = http.createServer(async(req,res)=>{
    let sql = '';
    for await (const chunk of req) sql+=chunk;
    calls.push({sql,method:req.method,auth:req.headers.authorization,url:new URL(req.url,origin)});
    if (sql.includes('system.columns')) {
      const row = table => JSON.stringify({database:'sales',table,columns:[['id','UInt64']],column_count:1});
      return res.end(row('a"b')+'\n'+row('second')+'\n');
    }
    if (sql.includes('fail')) {res.writeHead(401,{'x-clickhouse-exception-code':'516'});return res.end('secret-password');}
    if (sql.includes('redirect')) {res.writeHead(307,{location:'/other'});return res.end();}
    if (sql.includes('broken')) return res.end('{"ok":1}\nCode: 123 secret-password');
    if (sql.includes('wait')) return;
    if (sql.includes('big')) return res.end('{"v":1}\n'+JSON.stringify({v:'z'.repeat(1048576)}));
    res.write('{"amount":"9007199254740993"}\n{"amount"');
    res.end(':"2"}\n{"amount":"3"}\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin = 'http://127.0.0.1:'+server.address().port;
  fs.writeFileSync(path.join(home,'.env'),`CH_URL=${origin}\nCH_USER=reader\nCH_PASS=secret-password\nCH_OTHER=${origin.replace('://','://foo:p%40ss@')}/archive\n`);
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{
    dev:{postgres:{onlypg:'postgres://unused'},clickhouse:{other:'${CH_OTHER}',missing:'${DT_MISSING_URL}',events:{url:'${CH_URL}',user:'${CH_USER}',password:'${CH_PASS}',database:'sales'}},defaultClickhouseDb:'events'},
    uat:{clickhouse:{events:'${CH_OTHER}'}},
  }}));
  tools = require('../lib/tools');
});
test.after(async()=>{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await require('../lib/isolate').stop();
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});

test('database pickers and discovery use ClickHouse keys only, offline',async()=>{
  const listing=await tools.call('clickhouse_databases');
  assert.deepEqual(listing,{env:'dev',databases:['other','events'],defaultDb:'events'});
  const catalog=await tools.call('api_client_catalog',{resources_only:true});
  assert.deepEqual(catalog.resources.clickhouse,listing.databases);
  assert.deepEqual(catalog.resources.databases,['onlypg']);
  const picker=await require('../lib/workbench').choices({tool:'clickhouse_query',field:'db',arguments:{env:'dev'}});
  assert.deepEqual(picker.choices.map(c=>c.value).sort(),['events','other']);
  assert.doesNotMatch(JSON.stringify({listing,catalog,picker}),/secret-password|reader|127\.0\.0\.1|p%40ss/);
  const defs=await tools.schemas({profile:'api'});
  assert.equal(defs.filter(t=>t.name.startsWith('clickhouse_')).length,3);
  assert.equal(calls.length,0);
});

test('bound SQL, environment routing, authenticated POST, bounded preview and retained inline table',async()=>{
  const sql="/* check */ SELECT {text:String} AS label, ';' AS separator;";
  const params={text:"a'&b\nc"};
  const r=await tools.call('clickhouse_query',{sql,params,max_rows:2,limit:1});
  assert.deepEqual(r.rows,[{amount:'9007199254740993'}]);
  assert.equal(r.db,'events');assert.equal(r.total,2);assert.equal(r.truncated,true);
  const req=calls.at(-1),q=req.url.searchParams;
  assert.equal(req.method,'POST');assert.equal(req.sql,sql);
  assert.equal(req.auth,'Basic '+Buffer.from('reader:secret-password').toString('base64'));
  assert.equal(q.get('database'),'sales');assert.equal(q.get('param_text'),"a'&b\\nc");
  assert.equal(q.get('readonly'),'1');assert.equal(q.get('max_result_rows'),'3');
  assert.equal(q.get('default_format'),'JSONEachRow');assert.equal(q.get('max_execution_time'),'60');
  assert.doesNotMatch(req.url.href,/reader|secret-password/);
  const saved=require('../lib/results').load(r.view.split('/').pop());
  assert.equal(saved.kind,'clickhouse');assert.equal(saved.rows.length,2);
  assert.equal(saved.query,sql);assert.deepEqual(saved.params,params);
  assert.doesNotMatch(JSON.stringify(saved),/secret-password|reader/);
  const other=await tools.call('clickhouse_query',{env:'uat',db:'events',sql:'SELECT 1',all:true,max_rows:3});
  assert.equal(other.rows.length,3);assert.equal(other.truncated,false);
  assert.equal(calls.at(-1).url.searchParams.get('database'),'archive');
  assert.equal(calls.at(-1).auth,'Basic '+Buffer.from('foo:p@ss').toString('base64'));
  const big=await tools.call('clickhouse_query',{sql:'SELECT big'});
  assert.equal(big.truncated,true);assert.deepEqual(big.rows,[{v:1}]);
});

test('schema binds filter and pagination, quotes drafts and executes no draft',async()=>{
  const before=calls.length;
  const r=await tools.call('clickhouse_schema',{q:"'abc",limit:1,offset:2});
  assert.equal(r.nextOffset,3);assert.equal(r.objects[0].sql,'SELECT * FROM "sales"."a""b" LIMIT 20');
  assert.equal(calls.at(-1).url.searchParams.get('param_filter'),"'abc");
  assert.equal(calls.length,before+1);
});

test('refuse writes, settings overrides, unknown targets, bad parameters and unauthorized scopes before traffic',async()=>{
  const before=calls.length, sql='SELECT 1';
  for (const bad of ['DROP TABLE t','SELECT 1; DELETE FROM t','SELECT 1 SETTINGS readonly=0','SELECT 1 FORMAT CSV','SELECT 1 INTO OUTFILE \'a\''])
    await assert.rejects(tools.call('clickhouse_query',{sql:bad}),/read-only/);
  for (const args of [{db:'missing'},{db:'constructor'},{url:origin},{params:[42]},{params:{x:{}}},{max_rows:10001},{params:{'a&b':1}}])
    await assert.rejects(tools.call('clickhouse_query',{sql,...args}));
  await require('../lib/access').run({principalId:'reader',storyId:'one',role:'user',multiUser:true,envs:['uat']},
    ()=>assert.rejects(tools.call('clickhouse_query',{env:'dev',sql})));
  assert.equal(calls.length,before);
});

test('failures are sanitized, redirects blocked, and client timeout interrupts the request',async()=>{
  const before=calls.length;
  for(const sql of ['SELECT fail','SELECT redirect','SELECT broken'])
    await assert.rejects(tools.call('clickhouse_query',{sql}),e=>/ClickHouse/.test(e.message)&&!/secret-password|127\.0\.0\.1/.test(e.message));
  assert.equal(calls.length,before+3);
  process.env.DT_CLICKHOUSE_QUERY_TIMEOUT_MS='30';
  try {await assert.rejects(tools.call('clickhouse_query',{sql:'SELECT wait'}),/timeout/);}
  finally {delete process.env.DT_CLICKHOUSE_QUERY_TIMEOUT_MS;}
});

test('automatic investigation capture pins the selected key, then replays named bindings',async()=>{
  await require('../lib/access').run({principalId:'user',storyId:'capture',multiUser:true,role:'admin'},async()=>{
    await tools.call('clickhouse_query',{sql:'SELECT {value:UInt32}',params:{value:42}});
    const before=calls.length;
    const saved=await tools.call('save_investigation',{title:'ClickHouse report'});
    assert.equal(saved.cells[0].kind,'clickhouse');assert.equal(calls.length,before);
    const read=await tools.call('read_investigation',{id:saved.id});
    assert.equal(read.definition.cells[0].arguments.db,'events');
    const run=await tools.call('reproduce_issue',{id:saved.id,all:true});
    assert.equal(run.cells[0].status,'done');
    assert.equal(calls.at(-1).url.searchParams.get('param_value'),'42');
  });
});
