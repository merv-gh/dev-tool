const test = require('node:test');
const assert = require('node:assert/strict');
const {validate,resolve,build} = require('../lib/placement');
const settings = {workers:{pc:{ssh:'me@pc'},box:{ssh:'box'}}};
test('placement defaults, overrides and all machine pairs',()=>{
  assert.deepEqual(build(),{runOn:'local',networkVia:'direct',id:'local'});
  const defaults = validate({...settings,runOn:'pc',networkVia:'local'});
  assert.equal(build(defaults).networkVia,'local');
  for(const runOn of ['local','pc','box']) for(const networkVia of ['local','pc','box','direct','offline']) {
    assert.deepEqual(resolve(defaults,{runOn,networkVia,env:'data'}),{runOn,networkVia:runOn===networkVia?'direct':networkVia});
  }
  assert.equal(build(defaults,{runOn:'local'}).id,'local');
  assert.throws(()=>build(settings,{networkVia:'pc'}),/Native laptop/);
});
test('reject ambiguous configuration and unknown peers',()=>{
  for(const id of ['direct','offline','local','a--via--b','-o','pc.test'])
    assert.throws(()=>validate({workers:{[id]:{ssh:'me@pc'}}}));
  for(const ssh of ['-x','x y','user@-host','a;foo','user@user@host'])
    assert.throws(()=>validate({workers:{pc:{ssh}}}));
  for(const runOn of ['unknown','offline','constructor',null,{},''])
    assert.throws(()=>resolve(settings,{runOn}));
  assert.throws(()=>resolve(settings,{networkVia:'missing'}));
  assert.throws(()=>validate({workers:{},routes:{}}));
});
test('config remains independent of the registry',()=>{
  const graph=require('./independent/structure.cjs')(require('node:path').resolve(__dirname,'..'),true);
  assert.ok(graph.javascript.mutuallyReachableWithConfig<=3);
});
