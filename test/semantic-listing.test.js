const test=require('node:test'),assert=require('node:assert/strict');
const {model,render}=require('../web/semantic-listing');
const {diffLines}=require('../lib/diff');
const opts={diffLines,links:r=>[['src','https://example.test/'+r.sha+'#'+r.line]],escape:s=>String(s).replaceAll('<','&lt;'),literals:()=>''};
function version(value){
 const base={repo:'P/orders',sha:value,file:'Api.java',line:10,ports:[],calls:[{target:'save',line:11}]};
 const methods=['http','listen'].map(id=>({...base,id,name:'Api.'+id,entry:true,lines:['void '+id+'() {','  save();','  return;','}']}));
 methods.push({...base,id:'save',name:'Common.save',lines:['void save() {','  save();','  repository.save(row);','}'],ports:[0]});
 return model({methods},[{after:{line:12,type:'db-write'}}],[{refs:[0],target:'orders',flows:[{field:'state',index:0,after:[{value},{value:'row.state'}]}]}]);
}
test('interleaves shared calls once, links recursion and shows changed values on identical save lines',()=>{
 const after=version('ready'),before=version('<old>');
 const html=render({...opts,before,after});
 assert.equal((html.match(/class="cl-method"/g)||[]).length,3);
 assert.equal((html.match(/data-jump="cl-method-1"/g)||[]).length,2);
 assert(html.indexOf('Common.save')<html.indexOf('return;'));
 assert.match(html,/cl-total minus.*&lt;old> → row.state/);
 assert.match(html,/cl-total plus.*ready → row.state/);
 assert(!html.includes('<old>'));
 assert.match(html,/ready#12/);
 const single=render({...opts,after});
 assert(!/cl-total (minus|plus)|old>/.test(single));
 assert.match(single,/WRITE · orders · state/);
});
test('older retained frames are visibly partial',()=>{
 const after=model(null,[{category:'port',handler:'send',after:{file:'Publisher.java',line:10,type:'kafka-produce',boundary:{topic:'order.created'}}}],[]);
 assert.match(render({...opts,after}),/Partial graph.*KAFKA · order.created · value unresolved/s);
});
