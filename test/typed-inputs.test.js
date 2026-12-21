const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'dt-typed-'));
process.env.DT_HOME = home;
process.env.DT_STATE_BACKEND = 'legacy';
process.env.DT_LOG = 'quiet';
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const T = require('../lib/tools'), S = require('../lib/semantic-code');
const fixture = path.join(__dirname,'..','demo','typed-inputs');
const score = require('../demo/typed-inputs/score');
test.after(async () => {
  await require('../lib/isolate').stop();
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});

// Projection fixtures exercise the real retained-index reader without a worker.
let next = 0;
function retain(language,records,sources = {},truncated = false) {
  const id = 'a'.repeat(32)+'-'+String(++next).padStart(16,'0');
  const dir = path.join(S.base(),'analyses',id);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id,language,owner:require('../lib/access').owner(),repo:'TEST/inputs',sha:'1'.repeat(40)}));
  for (const [file,text] of Object.entries(sources)) require('../lib/semantic-listing').retain(dir,file,Buffer.from(text));
  const projection = [{type:'meta',protocol:'dt.semantic.projection/v1'},...records,{type:'summary',truncated}];
  fs.writeFileSync(path.join(dir,'projection.jsonl'),projection.map(x=>JSON.stringify(x)).join('\n'));
  return id;
}
function symbol(id,params,extra={}) {
  return {type:'symbol',kind:'method',id,name:'score',fullName:'Score.score:'+id,file:'Score.java',line:15,
    parameters:[{name:'this',index:0},...Object.entries(params).map(([name,type],i)=>({name,type,index:i+1}))].reverse(),...extra};
}
function scoring(language) {
  const java = language === 'java', file = java ? 'Score.java' : 'score.js';
  const text = fs.readFileSync(path.join(fixture,file),'utf8');
  const params = java ? {order:'Score$Order',credits:'java.util.List',tags:'java.util.Set',member:'boolean'} :
    {order:'ANY',credits:'ANY',tags:'ANY',member:'ANY'};
  const guards = text.split('\n').flatMap((line,i) => {
    const condition = line.match(/if \((.*)\) /);
    return condition ? [{type:'guard',method:'1',id:String(i+10),file,line:i+1,expression:condition[1]}] : [];
  });
  const analysis = retain(language,[symbol('1',params,{file,line:java?text.split('\n').findIndex(line => line.includes('static int score('))+1:1}),...guards],{[file]:text});
  return {analysis,method:'score',limit:512,...(!java && {types:{credits:'List<int>'}})};
}
const inputs = args => T.call('test_inputs',args);

test('finite products enumerate every distinct tuple, including empty, repeated and unordered cases',async () => {
  const analysis = retain('java',[symbol('1',{x:'List<boolean>',y:'Set<String>',z:'int[]'})]);
  const args = {analysis,method:'score',values:{'y[]':['x','y','x'],'z[]':[1]}};
  const r = await inputs(args);
  assert.equal(r.exhaustive,true);
  assert.equal(r.combinations,'84');
  assert.equal(new Set(r.cases.map(JSON.stringify)).size,84);
  for (const [xs,ys,zs] of r.cases) {
    assert.equal(new Set(ys).size,ys.length);
    assert.ok(xs.every(x => typeof x === 'boolean'));
    assert.ok(zs.every(z => z === 1));
  }
  assert.ok(r.cases.some(([xs,ys]) => xs.join() === 'true,true' && ys.join() === 'x,y'));
  const limited = await inputs({...args,limit:8});
  assert.equal(limited.exhaustive,false);
  assert.deepEqual((await inputs({...args,limit:8})).cases,limited.cases);
  assert.notDeepEqual((await inputs({...args,limit:8,seed:9})).cases,limited.cases);
  let offset = '0';
  const all = [];
  do {
    const page = await inputs({...args,offset,limit:31});
    assert.equal(page.strategy,'enumerate');
    all.push(...page.cases);
    offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(all,r.cases);
  await assert.rejects(inputs({...args,offset:'84'}),/smaller than combinations/);
  await assert.rejects(inputs({...args,offset:'-1'}),/pattern/);
});

test('very large domains can be resumed exactly beyond safe integer ranks',async () => {
  const analysis = retain('js',[symbol('1',{x:'Set<List<Number>>',y:'List<List<String>>'})]);
  const args = {analysis,method:'score',maxSize:4,limit:2};
  const first = await inputs({...args,offset:'9007199254740993'});
  assert.equal(first.nextOffset,'9007199254740995');
  const last = await inputs({...args,offset:String(BigInt(first.combinations)-1n)});
  assert.equal(last.generated,1);
  assert.equal(last.nextOffset,null);
  assert.equal(new Set(last.cases[0][0].map(JSON.stringify)).size,4);
});

test('overload selection, discovery, validation and story visibility',async () => {
  const analysis = retain('java',[symbol('1',{n:'int'}),symbol('2',{})],{},true);
  const a = {analysis,method:'score'};
  assert.equal((await inputs(a)).candidates.length,2);
  assert.deepEqual((await inputs({...a,nodeId:'2'})).cases,[[]]);
  assert.equal((await inputs({...a,method:'missing'})).ready,false);
  const r = await inputs({...a,method:'Score.score:1',includeNulls:true});
  assert.ok(r.projectionTruncated);
  assert.ok(r.cases.every(([v])=>Number.isInteger(v)));
  await assert.rejects(inputs({...a,nodeId:'1',values:{n:[1.5]}}),/Invalid value/);
  await assert.rejects(inputs({...a,nodeId:'1',types:{typo:'int'}}),/Unused/);
  await assert.rejects(inputs({...a,limit:999999}),/maximum/);
  await assert.rejects(require('../lib/access').run({multiUser:true,storyId:'other'},()=>inputs(a)),/not available/);
  assert.equal((await T.call('tool_search',{query:'property based test inputs'})).tools[0].name,'test_inputs');
});

test('cross-file record fields use retained source, bound recursion and respect source access',async () => {
  const analysis = retain('java',[symbol('1',{head:'demo.Node'}),
    {type:'type',name:'Node',fullName:'demo.Node',file:'Node.java',id:'2'}],
    {'Node.java':'package demo;\nrecord Node(String name, Node next) {}'});
  const args = {analysis,method:'score'};
  const r = await inputs(args);
  assert.deepEqual(r.cases[0],[{name:'',next:null}]);
  assert.ok(r.warnings.some(x=>x.includes('recursive')));
  const denied = await require('../lib/access').run({storyId:'restricted',tools:['test_inputs']}, async () => {
    const id = retain('java',[symbol('1',{head:'Node'})],{'Score.java':'class Node { String secret; }'});
    return inputs({...args,analysis:id});
  });
  assert.deepEqual(denied.unresolved,['head']);
  assert.ok(!JSON.stringify(denied).includes('secret'));
});

test('JS object and set hints, nulls and scalar domain overrides',async () => {
  const analysis = retain('js',[symbol('1',{data:'ANY'})]);
  const r = await inputs({analysis,method:'score',types:{'data.tags':'Set<String>'},values:{'data.tags[]':['vip']},includeNulls:true});
  assert.ok(r.cases.some(([o])=>o === null));
  assert.ok(r.cases.some(([o])=>o?.tags?.includes('vip')));
  assert.ok(r.cases.some(([o])=>o?.tags?.includes(null)));
});

function checkCases(r,t) {
  assert.ok(r.ready,JSON.stringify(r.unresolved));
  assert.equal(r.generated,512);
  assert.equal(r.exhaustive,false);
  const outcomes = new Set();
  for (const [order,credits,labels,member] of r.cases) {
    assert.deepEqual(Object.keys(order).sort(),['buyer','express']);
    const tags = new Set(labels);
    const points = score(order,credits,tags,member);
    const base = Number(member && order.buyer.region === 'EU') * 10 + Number(order.express || tags.has('vip')) * 5;
    const expected = order.buyer.age < 18 ? -1 : tags.has('blocked') ? -2 : Math.min(15,base+credits.filter(c=>c>0).length);
    assert.equal(points,expected);
    outcomes.add(points);
  }
  t.diagnostic(r.language+' score outcomes: '+[...outcomes].sort((a,b)=>a-b).join(', '));
  for (const n of [-2,-1,0,1,5,10,15]) assert.ok(outcomes.has(n),'missing score '+n);
}

test('JS guard-derived boundaries exercise rejection, membership, loops, bonuses and cap',async t => {
  const r = await inputs(scoring('js'));
  checkCases(r,t);
  assert.ok([17,18,19].every(age=>r.cases.some(([o])=>o.buyer.age===age)));
});

test('Java generics and nested fields yield executable cases matching the JS oracle',async t => {
  const r = await inputs(scoring('java'));
  checkCases(r,t);
  assert.equal(r.parameters[1].type,'List<Integer>');
  assert.ok(r.cases.every(([,credits])=>credits.every(Number.isInteger)));
  try { execFileSync('javac',['-version'],{stdio:'pipe'}); } catch { return t.skip('requires JDK 17+'); }
  const lines = r.cases.map(([o,credits,tags,member]) => {
    const buyer = 'new Score.Buyer('+o.buyer.age+','+JSON.stringify(o.buyer.region)+')';
    return 'System.out.println(Score.score(new Score.Order('+buyer+','+o.express+'),List.of('+credits.join()+'),Set.of('+tags.map(x=>JSON.stringify(x)).join()+'),'+member+'));';
  });
  const source = 'import java.util.*; class Run { public static void main(String[] args) {\n'+lines.join('\n')+'\n}}';
  fs.writeFileSync(path.join(home,'Run.java'),source);
  const run = (bin,args) => execFileSync(bin,args,{cwd:home,encoding:'utf8',timeout:30000});
  run('javac',['-encoding','UTF-8','-d',home,path.join(fixture,'Score.java'),'Run.java']);
  const agent = process.env.DT_INPUTS_JACOCO_AGENT, cli = process.env.DT_INPUTS_JACOCO_CLI;
  const output = run('java',[...(agent ? ['-javaagent:'+agent+'=includes=Score'] : []),'-cp',home,'Run']);
  assert.deepEqual(output.trim().split(/\s+/).map(Number),r.cases.map(([o,cs,tags,m])=>score(o,cs,new Set(tags),m)));
  if (agent && cli) {
    run('java',['-jar',cli,'report','jacoco.exec','--classfiles','Score.class','--xml','coverage.xml']);
    const xml = fs.readFileSync(path.join(home,'coverage.xml'),'utf8');
    const branch = xml.match(/<method name="score"[^]*?<counter type="BRANCH" missed="(\d+)" covered="(\d+)"/);
    t.diagnostic('JaCoCo score branches covered '+branch[2]+', missed '+branch[1]);
    assert.equal(branch[1],'0');
  }
});
