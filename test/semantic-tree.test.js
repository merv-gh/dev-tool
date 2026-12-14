const test=require('node:test'),assert=require('node:assert/strict');
const {build,render}=require('../web/semantic-tree');
const {summarize}=require('../lib/semantic-effects');
const f=(name,line,repo='P/app')=>({name,line,repo,file:name.split('.')[0]+'.java'});
const port=(topic,line,path)=>({type:'kafka-produce',boundary:{topic},inputs:{Value:'body'},frames:path,line});
test('common frames nest sibling methods in invocation order, preserving overloads and repeated repo crossings',()=>{
 const rows=[['last',78,'Lib.send:void(String)'],['first',23,'Lib.send:void(int)'],['again',40,'Lib.send:void(int)']].map(([topic,line,method])=>({
   category:'port',change:'added',after:port(topic,line,[f('Controller.submit',10),f('Service.save',line),f(method,9,'P/lib'),f('App.callback',22)])}));
 const groups=summarize({rows}),{nodes}=build(groups,rows);
 assert.equal(nodes.length,1);assert.equal(nodes[0].refs.size,3);
 const siblings=nodes[0].items[0].items;
 assert.equal(siblings.length,2);
 assert.equal(siblings[0].after.name,'Lib.send:void(int)');
 assert.equal(siblings[0].items[0].items.length,2);
 assert.equal(siblings[0].items[0].after.repo,'P/app');
});
test('a renamed topic and a changed chain are kept on their respective sides',()=>{
 const rows=[{category:'port',change:'changed',before:port('old',12,[f('Controller.post',9),f('Lib.old',5)]),after:port('new',17,[f('Controller.post',12),f('Lib.new',8)])}];
 const groups=summarize({rows}),{nodes}=build(groups,rows);
 assert.equal(nodes.length,1);
 assert.deepEqual(nodes[0].items.map(c=>c.items.map(x=>[x.group.target,!!x.before,!!x.after])),[[['old',true,false]],[['new',false,true]]]);
});
test('long paths, dangerous excerpts and replay-only destinations stay readable without attributing a unique sender',()=>{
 const path=Array.from({length:24},(_,i)=>({...f('Class.method'+i,i+1),call:'send("<img>")'}));
 const rows=[{category:'port',change:'added',after:port('<orders>',55,path)}];
 const events=[{key:'table sales.orders',id:'ok',index:1,beforeCount:0,afterCount:1,before:{},after:{'/after/state':'"OK"'}}];
 const groups=summarize({rows,observations:{events}});
 globalThis.DTSourceFlow=require('../web/source-flow');
 const html=render(groups,rows,groups,x=>String(x).replaceAll('<','&lt;'),{});
 assert.match(html,/method23/);assert.match(html,/ft-deep/);assert.match(html,/without a retained call path/);
 assert(!html.includes('<img>'));assert(!html.includes('<orders>'));
});
test('separate invocations and changed higher-order expressions appear in source order',()=>{
 const rows=[24,32].map(line=>({category:'port',change:'added',after:port('t',50,[{...f('A.submit',line),call:'store.write(input)'},f('B.write',45)])}));
 rows.push({category:'fact',handler:'A.submit',before:{...f('A.submit',12),code:'items.map(Order::raw)'},after:{...f('A.submit',12),code:'items.map(Order::normalized)'}});
 const groups=summarize({rows}),{nodes}=build(groups,rows);
 assert.equal(nodes[0].items.length,2);
 globalThis.DTSourceFlow=require('../web/source-flow');
 const html=render(groups,rows,groups,String,{});
 assert.ok(html.includes('items.map(Order::raw)'));
 assert.ok(html.indexOf('items.map(Order::normalized)')<html.indexOf('store.write(input)'));
});
