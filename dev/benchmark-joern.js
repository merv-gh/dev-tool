// JOERN_HOME points at the extracted joern-cli folder. All samples use fresh
// JVMs. No runtime cache or network dependency after installing Joern.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {parseArgs} = require('node:util');
const {values} = parseArgs({options:{
  runs:{type:'string',default:'3'}, classes:{type:'string',default:'100'}, out:{type:'string'},
}});
const runs=Number(values.runs), extra=Number(values.classes);
assert.ok(Number.isInteger(runs)&&runs>=1&&runs<=20 && Number.isInteger(extra)&&extra>=0&&extra<=1000);
assert.ok(process.env.JOERN_HOME,'Set JOERN_HOME to the pinned joern-cli directory');
const cli=path.resolve(process.env.JOERN_HOME), dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-joern-bench-'));
process.env.DT_HOME=dir;
const worker=require('../lib/semantic-worker'), {compile}=require('./compile-joern');
const root=path.join(dir,'source'), classes=path.join(dir,'classes'), raw=path.join(dir,'raw.bin');
const heap=3072, samples={};
function measure(label,fn){
  const start=performance.now();
  fn();
  const ms=Math.round(performance.now()-start);
  (samples[label]??=[]).push(ms);
  console.error(label,ms+'ms');
}
function exec(cmd,args){
  execFileSync(cmd,args,{cwd:dir,stdio:['ignore',2,2],timeout:300000});
}
function records(file){
  const rows=fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.at(-1).type,'summary');
  assert.ok(!rows.some(r=>r.truncated),'benchmark output truncated');
  return rows;
}
function benchmark(){
  for(const name of ['orders','ledger','storage'])
    fs.cpSync(path.join(__dirname,'../test/fixtures/semantic-e2e',name),path.join(root,name),{recursive:true});
  for(let i=0;i<extra;i++){
    fs.writeFileSync(path.join(root,'Example'+i+'.java'),
      `package synthetic; class Example${i} {
         int validate(int id) { if (id <= 0) throw new IllegalArgumentException(); return id; }
         int transform(int id) { int value=validate(id); return value > 100 ? value - 5 : value + 1; }
       }`);
  }
  const jar=fs.readdirSync(path.join(cli,'lib')).find(f=>/^io\.joern\.joern-cli-.*\.jar$/.test(f));
  assert.ok(jar,'Missing Joern CLI library');
  measure('compileOnce',()=>compile(cli,worker.scriptDirectory(),classes));
  measure('parse',()=>exec(path.join(cli,'javasrc2cpg'),[`-J-Xmx${heap}m`,root,'--output',raw,'--delombok-mode','no-delombok']));
  const retained=path.join(dir,'retained.bin'), requests={}, expected={};
  const order=['script','compiled'];
  for(let round=0;round<runs;round++){
    for(const mode of round%2?[...order].reverse():order){
      const config={joern:path.join(cli,'joern'),classes:mode==='compiled'?classes:null};
      for(const task of ['enrich','dataflow','controlflow','flowmap']){
        const name=task==='enrich'?'enrich-project':task==='flowmap'?'flow-map':'query';
        const out=path.join(dir,'result.jsonl'), request=path.join(dir,'request.json');
        const enrichedPath=path.join(dir,mode+round+'.bin');
        if(task!=='enrich') fs.writeFileSync(request,JSON.stringify(requests[task]));
        const [cmd,args]=worker.program(config,name,{root,request,out,cpgPath:task==='enrich'?raw:retained,enrichedPath},heap);
        assert.equal(cmd==='java',mode==='compiled','unexpected launcher');
        fs.rmSync(out,{force:true});
        measure(mode+'.'+task,()=>exec(cmd,args));
        const rows=records(out);
        if(task==='enrich'&&!expected.enrich){
          fs.copyFileSync(enrichedPath,retained);
          const method=rows.find(r=>r.type==='symbol'&&r.name==='onOrder');
          const call=name=>rows.find(r=>r.type==='call'&&r.name===name);
          requests.dataflow={operation:'slice',mode:'dataflow',fromNodeIds:[method.parameters.find(p=>p.name==='id').id],toNodeIds:[call('write').arguments.find(a=>a.index===1).id]};
          requests.controlflow={operation:'paths',mode:'controlflow',fromNodeIds:[method.id],toNodeIds:[call('persist').id]};
          requests.flowmap={operation:'flowmap',methodNodeIds:[method.id]};
        }
        if(task==='dataflow') assert.ok(rows.some(r=>r.kind==='data-flow'&&r.nodes.length>=2));
        if(task==='controlflow') assert.ok(rows.some(r=>r.conditions?.some(c=>c.expression.includes('id <= 0')&&c.polarity==='false')));
        if(task==='flowmap') assert.ok(rows.some(r=>r.type==='state'));
        // Ignore record emission order, retain node IDs, paths, guards and proof status.
        const canonical=rows.map(r=>JSON.stringify(r)).sort();
        if(expected[task]) {
          assert.equal(canonical.length,expected[task].length);
          canonical.forEach((v,i)=>assert.equal(v,expected[task][i],task+' record '+i));
        }else expected[task]=canonical;
      }
    }
  }
  const median=arr=>{const a=[...arr].sort((a,b)=>a-b);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;};
  const medianMs=Object.fromEntries(Object.entries(samples).map(([k,a])=>[k,median(a)]));
  return {joern:jar.slice("io.joern.joern-cli-".length,-4),runs,javaFiles:extra+3,os:os.platform(),cpu:os.cpus()[0].model,heapMb:heap,
    java:execFileSync('java',['--version'],{encoding:'utf8'}).split('\n')[0],
    records:Object.fromEntries(Object.entries(expected).map(([k,v])=>[k,v.length])),equivalent:true,medianMs,samplesMs:samples};
}
try{
  const result=JSON.stringify(benchmark(),null,2)+'\n';
  if(values.out)fs.writeFileSync(values.out,result);
  process.stdout.write(result);
}finally{fs.rmSync(dir,{recursive:true,force:true});}
