// Disposable pairing only. Exercise a real isolated Joern container or
// verify that a missing sidecar reports an actionable status.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
function configure(config,home){
  assert(config.server.accessTokens[0].tools.includes('semantic_index'));
  config.server.accessTokens[0].tools.push('workspace_write'); // fixture writer only
  if (process.env.DT_TEST_SEMANTIC_SOCKET_HOME) {
    fs.mkdirSync(home,{mode:0o700});
    fs.symlinkSync(process.env.DT_TEST_SEMANTIC_SOCKET_HOME,path.join(home,'semantic'),'dir');
  }
}
async function check(tool){
  const firstBatch=await tool('tla_path',{steps:Array(402).fill('postgres: read account')});
  assert.equal(firstBatch.steps,402);
  const combined=await tool('tla_path',{append_to:firstBatch.appendId,steps:['x'.repeat(4096)]});
  assert.equal(combined.steps,403);
  const status=await tool('semantic_capabilities',{});
  assert.equal(status.transport,'paired worker over SSH');
  if (!process.env.DT_TEST_SEMANTIC_SOCKET_HOME){
    assert.equal(status.ready,false);
    assert.match(status.note,/executor semantic/);
    return;
  }
  assert.equal(status.ready,true,JSON.stringify(status));
  const {id:workspace}=await tool('workspace_create',{name:'semanticprobe'});
  const write=(path,content)=>tool('workspace_write',{workspace,path,content,check:false,expected_revision:null});
  await write('src/main/java/example/Shipping.java','package example; public class Shipping { public int quote(int units) { return total(units); } private int total(int units) { return units * 5; } }');
  await write('gradle.properties','nexusPassword=do-not-transfer');
  const repo='work/'+workspace;
  async function settle(name,args){
    for(let i=0;i<16;i++){
      const r=await tool(name,{...args,waitMs:15000});
      if(!['running','queued'].includes(r.state))return r;
      assert(r.job);args={job:r.job};
    }
    throw Error('Joern timeout');
  }
  const first=await settle('semantic_index',{repo,language:'java'});
  assert.equal(first.ready,true,JSON.stringify(first).slice(0,1200));
  const analysis=first.analyses[0].id;
  assert.equal((await settle('semantic_index',{repo,language:'java'})).reused,true);
  const hits=await tool('semantic_search',{analysis,query:'quote',format:'full'});
  assert.match(JSON.stringify(hits),/Shipping/);
  const denied=await tool('semantic_index',{},'other-story');
  assert.equal(denied.analyses.length,0);
  const diagram=await settle('tla_path',{analysis,entry:'quote'});
  assert.ok(diagram.actions>0 && diagram.view,JSON.stringify(diagram).slice(0,640));
  await write('src/tax.js','function computeShippingTax(amount) { return amount * 0.1; }');
  const js=await settle('semantic_index',{repo,language:'js'});
  assert.equal(js.ready,true,JSON.stringify(js).slice(0,1200));
  const result=await tool('semantic_search',{analysis:js.analyses[0].id,query:'computeShippingTax',format:'full'});
  assert.match(JSON.stringify(result),/tax.js/);
  console.log('Joern Java and JS indexing, reuse, scoped discovery, symbol search and static TLA+ path passed');
}
module.exports={configure,check};
