const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

test('Qwen chooses production tools for a service inventory, a boundary diff and timed checks',{skip:!process.env.DT_TEST_QWEN,timeout:960000},async t=>{
  const model=process.env.DT_TEST_QWEN;
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-model-ports-'));
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false}}));
  const T=require('../lib/tools'),M=require('../lib/model-tools');
  try{
    const schemas=await T.schemas({profile:'production'});
    t.diagnostic(JSON.stringify(M.pressure(schemas,232000)));
    const system=require('../lib/tool-profiles').instructions('production');
    for(const [question,expected,args] of [
      ['List all inbound and outbound REST, Kafka and database boundaries of repo SHOP/orders.','service_boundaries',{repo:'SHOP/orders'}],
      ['Show changes to the service inventory in workspace orders-dev compared with snapshot abc123.','service_boundaries',{workspace:'orders-dev',compare:'abc123'}],
      ['Run automatic JVM behavior checks and coverage with timings for workspace orders-dev.','scenario_run',{workspace:'orders-dev'}]
    ]){
      const start=performance.now();
      const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(300000),
        body:JSON.stringify({model,stream:false,think:false,tools:M.wire(schemas),options:{temperature:0,seed:42,num_thread:3,num_ctx:12288,num_predict:180},
          messages:[{role:'system',content:system},{role:'user',content:question}]})});
      assert.ok(response.ok);
      const result=await response.json(),call=result.message.tool_calls?.[0]?.function;
      t.diagnostic(JSON.stringify({model,call,ms:Math.round(performance.now()-start),promptTokens:result.prompt_eval_count}));
      assert.equal(call?.name,expected);
      // Every production schema includes the global all flag for full output.
      const {all,...selection}=call.arguments;
      if(all!==undefined){
        assert.equal(schemas.find(s=>s.name===expected).inputSchema.properties.all.type,'boolean');
        assert.equal(typeof all,'boolean');
      }
      assert.deepEqual(selection,args);
      if(selection.repo){
        const dir=path.join(__dirname,'fixtures/spring-reactor');
        require('../lib/codeindex').build(dir,selection.repo,{repo:'orders',sha:'fixture'});
        const inventory=await T.call(call.name,call.arguments);
        assert.ok(inventory.counts['kafka-produce']&&inventory.counts['db-write']&&inventory.counts['http-egress']);
      }
    }
  }finally{await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});}
});
