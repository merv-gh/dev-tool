const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
function mount(data,options={}){
 class Element{constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.style={};this.dataset={};this.textContent='';this.namespaceURI='http://www.w3.org/2000/svg';}append(...nodes){this.children.push(...nodes);for(const n of nodes)n.parent=this;}replaceChildren(...nodes){this.children=[];this.append(...nodes);}setAttribute(k,v){this.attrs[k]=v;}remove(){this.parent.children=this.parent.children.filter(n=>n!==this);}}
 const root=new Element('root'),tables=[],json=[],document={createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t)},context=vm.createContext({document,URL,dt:{table:(el,rows,options)=>tables.push({el,rows,options}),json:(el,data)=>json.push(data)}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/notebook-snapshot.js'),'utf8')+'\nDTNotebook.mount(root,data,options);',Object.assign(context,{root,data,options}));
 const nodes=()=>{const all=[];const walk=n=>{all.push(n);n.children.forEach(walk);};walk(root);return all;};return {root,tables,json,nodes,text:()=>nodes().map(n=>n.textContent).join('\n')};
}
test('inline notebook has interactive full-row disclosure, numeric charts and explicit source coverage',()=>{
 const rows=Array.from({length:250},(_,i)=>({id:i,total:i-125}));const r=mount({title:'Orders',revision:'abc',url:'https://dt.example/notebooks?id=orders',sourceView:'https://dt.example/show/raw',cells:[{id:'orders',rows,total:800,complete:false}]});
 assert.match(r.text(),/250 retained rows.*partial \/ truncated.*upstream total 800/);assert.equal(r.tables[0].options.limit,200);assert.match(r.text(),/50 of 250 retained rows/);assert.equal(r.nodes().filter(n=>n.tag==='rect').length,50);
 const select=r.nodes().find(n=>n.tag==='select');select.value='total';select.onchange();assert.match(r.text(),/Bar chart · total/);const rect=r.nodes().find(n=>n.tag==='rect');assert.ok(Number(rect.attrs.width)>0);assert.ok(Number(rect.attrs.x)<320);
 r.nodes().find(n=>n.tag==='button').onclick();assert.equal(r.tables.at(-1).options.limit,250);assert.equal(r.nodes().filter(n=>n.tag==='button').length,0);assert.equal(r.nodes().filter(n=>n.tag==='a').length,2);
});
test('saved definitions never pretend to be executed and untrusted strings remain text',()=>{
 const r=mount({notRun:true,url:'javascript:alert(1)',definition:{title:'<img onerror=alert(1)>',cells:[{id:'query',sql:'select 1',params:[]}]}});assert.match(r.text(),/not run/);assert.match(r.text(),/<img onerror/);assert.equal(r.nodes().filter(n=>n.tag==='a').length,0);assert.equal(r.tables.length,0);
});
test('API and UI evidence, checks and assumptions are visible without replay controls',()=>{
 const r=mount({checks:[{id:'bug',status:'pass'}],gaps:['Independent observations; no causal proof.'],cells:[{id:'api',kind:'api',data:{response:{status:200,body:{value:{status:'open'}}}}},{id:'ui',kind:'ui',data:{state:{url:'https://app.test',completed:2}}}]});assert.match(r.text(),/HTTP 200/);assert.match(r.text(),/upstream coverage unknown/);assert.match(r.text(),/no causal proof/);assert.equal(r.tables[0].rows[0].status,'pass');assert.ok(r.json.some(x=>x?.completed===2));assert.equal(r.nodes().filter(n=>n.tag==='button').length,0);
});

test('replay controls dispatch edited cells and typed inputs only after an explicit run click',async()=>{
 const calls=[],r=mount({id:'book',definition:{title:'Queries',db:'lab',inputs:{minimum:{type:'number',default:50}},cells:[{id:'one',title:'First query',sql:'select 1',params:[]},{id:'two',title:'Second query',sql:'select 2',params:[]}]},cells:[{id:'one',rows:[{value:1}]}]}, {onRun:async args=>calls.push(args)});
 assert.equal(calls.length,0);assert.equal(r.nodes().filter(n=>n.textContent==='Run cell').length,2);const editor=r.nodes().find(n=>n.dataset.cellId==='two');editor.value='select 3';await r.nodes().filter(n=>n.textContent==='Run from here')[1].onclick();assert.equal(calls.length,1);assert.equal(calls[0].mode,'from');assert.equal(calls[0].cell,'two');assert.equal(calls[0].params.minimum,50);assert.equal(calls[0].definition.cells[1].sql,'select 3');
});
