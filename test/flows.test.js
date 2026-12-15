// The hard case: libraries in a repo named "commons" whose folders hold the real artifacts (one folder
// even named differently from its artifactId), a controller of a library calling a handler interface the
// service implements, and the service going out over HTTP, Kafka (through a library publisher), JPA and
// JDBC (a library audit trail); plus a @Scheduled job and a Kafka listener. Against a fake Bitbucket:
// the repo index finds every library and module, the passport has the flows, impact crosses repos, and
// the flow test context imports the chain's beans and mocks exactly its edge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-flows-'));
process.env.DT_HOME = home;
process.env.DT_RATE_PER_SEC = '0';
process.env.DT_GIT_DIR = path.join(home, 'git');
delete process.env.DT_TOOLS;
for (const k of ['DT_CONFIG_DIR', 'DT_CACHE_DIR', 'DT_PASSPORTS_DIR']) delete process.env[k];

const FIX = path.join(__dirname, 'fixtures', 'bitbucket');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).toString().trim();
const repos = {};
for (const key of ['LIB/commons', 'SHOP/orders-service', 'PLAT/starter']) {
  const dir = path.join(home, 'remote', key);
  fs.cpSync(path.join(FIX, key), dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  if (key === 'LIB/commons') git(dir, 'tag', 'v1.2.0');
  repos[key] = dir;
}
// many other repos, some with misleading names
const noise = [
  { key: 'LIB/commons-legacy', dirs: ['old-utils'] }, { key: 'LIB/acme-web', dirs: ['src'], files: ['pom.xml'] },
  ...Array.from({ length: 40 }, (_, i) => ({ key: `P${i % 5}/service-${i}`, dirs: ['src', 'docs'] })),
];
const realGit = require('../lib/git');
const gitImpl = {
  fetchRef: (p, r, ref, o = {}) => realGit.fetchRef(p, r, ref, { ...o, url: `file://${repos[`${p}/${r}`]}` }),
  fetchFirst: (p, r, refs, o = {}) => realGit.fetchFirst(p, r, refs, { ...o, url: `file://${repos[`${p}/${r}`]}` }),
};

let bb;
test.before(async () => {
  bb = await require('./fake-bitbucket').start({ repos, noise });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    envs: { dev: {} }, bitbucket: { url: bb.url, token: bb.token }, passports: { internalGroups: ['com.acme'], indexRatePerSec:1000 },
  }));
});
test.after(async () => { bb.close(); await require('../lib/isolate').stop(); await require('../lib/state-store').close(); fs.rmSync(home, { recursive: true, force: true }); });

test('bitbucket index: every repo, root build files, first-level folders, module artifactIds', async () => {
  const B = require('../lib/bbindex');
  const r = await B.build({ perSec: 1000 });
  assert.equal(r.repos, 45);
  const commons = B.load().repos.find(x => x.repo === 'commons');
  assert.deepEqual(commons.self, { groupId: 'com.acme.libs', artifactId: 'commons-parent' });
  assert.deepEqual(commons.modules.map(m => `${m.dir}=${m.artifactId}`), ['audit=acme-audit-core', 'kafka=acme-kafka-support', 'acme-web-starter=acme-web-starter']);
  assert.deepEqual(B.load().repos.find(x => x.repo === 'starter').modules.map(m => m.dir), ['acme-web', 'metrics'], 'gradle includes');
  // folder name differs from the artifact; repo name says nothing
  assert.deepEqual(B.lookup({ groupId: 'com.acme.libs', artifactId: 'acme-audit-core' })[0], { project: 'LIB', repo: 'commons', module: 'audit', score: 105, why: 'module audit declares acme-audit-core' });
  assert.equal(B.lookup({ artifactId: 'acme-kafka-support' })[0].module, 'kafka');
  assert.notEqual(B.lookup({ groupId: 'com.acme.libs', artifactId: 'acme-web-starter' })[0].repo, 'acme-web', 'a declared module beats a look-alike repo');
  // a second run keeps what is fresh: only the repo list is asked again
  const before = bb.requests.length;
  await B.build({ perSec: 1000 });
  assert.ok(bb.requests.length - before <= 3, 'fresh repos are not indexed again');
  require('../lib/catalog').build('dev');
  assert.match(require('../lib/catalog').find('dev', 'repo: acme-audit-core')[0], /^repo LIB\/commons .*audit \(acme-audit-core\)/);
});

test('passport: libraries found through the index, read per module; flows through library and service', async () => {
  const p = await require('../lib/passport').build('orders-service', { repo: 'SHOP/orders-service', gitImpl });
  const libs = Object.fromEntries(p.libraries.map(l => [l.artifactId, l]));
  assert.deepEqual(Object.keys(libs).sort(), ['acme-audit-core', 'acme-kafka-support', 'acme-web-starter'], 'acme-audit-core comes through acme-web-starter');
  assert.deepEqual([libs['acme-web-starter'].module, libs['acme-kafka-support'].module, libs['acme-audit-core'].module], ['acme-web-starter', 'kafka', 'audit']);
  assert.ok(Object.values(libs).every(l => l.ref === 'v1.2.0' && !l.error), JSON.stringify(p.libraries));
  assert.ok(p.effective.endpoints.some(e => e.path === '/process/{type}' && e.source === 'acme-web-starter'));

  const flow = (entry) => p.flows.find(f => f.entry === entry);
  const web = flow('POST /process/{}');
  assert.ok(web, JSON.stringify(p.flows.map(f => f.entry)));
  assert.deepEqual(web.via.map(v => v.split(' ')[0]), ['ProcessController', 'ProcessHandler', 'AuditTrail', 'OrderProcessHandler', 'OrderService', 'Order', 'OrderRepository', 'PaymentGateway', 'EventPublisher']);
  assert.deepEqual(web.out.produces.map(x => x.topic), ['orders.placed'], 'the library publisher\'s topic, from the service config');
  assert.deepEqual(web.out.tables.map(t => `${t.table}:${t.access}`).sort(), ['audit.events:write', 'shop.orders:write']);
  assert.deepEqual(web.out.external.map(x => `${x.kind} ${x.type}.${x.call}`).sort(), ['db JdbcTemplate.update', 'http RestTemplate.postForObject', 'kafka KafkaTemplate.send']);
  assert.deepEqual(web.beans, ['ProcessController', 'AuditTrail', 'OrderProcessHandler', 'OrderService', 'PaymentGateway', 'EventPublisher']);
  assert.deepEqual(web.mocks.map(m => m.split(':')[0]).sort(), ['JdbcTemplate jdbc', 'KafkaTemplate<String, String> kafkaTemplate', 'OrderRepository orders', 'RestTemplate restTemplate']);
  const job = flow('scheduled ReconcileJob#run');
  assert.deepEqual(job.out.external.map(x => x.call), ['getForObject']);
  assert.deepEqual(job.out.tables.map(t => `${t.table}:${t.access}`).sort(), ['shop.orders:read', 'shop.orders:write']);
  assert.ok(flow('kafka payments.settled'), 'the listener topic resolved from the config');
});

test('service-name tools pin the passport commit and search its code and library independently', async () => {
  const T = require('../lib/tools'), p = require('../lib/passport').load('orders-service');
  const indexed = await T.call('code_index', { service: 'orders-service', ref: p.repo.sha });
  assert.equal(indexed.reused, true); assert.equal(indexed.revisionKey, p.codeIndex);
  const code = await T.call('code_search', { repos: indexed.revisionKey, pattern: 'EventPublisher' });
  assert.ok(code.rows.some(r => r.file.includes('OrderService.java')));
  const lib = p.libraries.find(l => l.artifactId === 'acme-kafka-support');
  const library = await T.call('code_search', { repos: lib.index, pattern: 'kafkaTemplate.send' });
  assert.ok(library.rows.some(r => r.file.includes('EventPublisher.java')));
});

test('impact crosses repos: a service method reaches the library endpoint through the handler interface', () => {
  const I = require('../lib/impact');
  const r = I.impact('OrderService#place', { repos: 'SHOP/*,LIB/*' });
  assert.deepEqual(r.endpoints, ['POST /process/{}']);
  const pinned = require('../lib/passport').load('orders-service').libraries.find(l => l.artifactId === 'acme-web-starter').index;
  assert.ok(r.items.some(i => i.name === 'ProcessController#process' && i.repo === pinned));
  const lib = I.impact('com.acme.libs.kafka.EventPublisher#publish', { repos: 'SHOP/*,LIB/*' });
  assert.ok(lib.items.some(i => i.name === 'OrderService#place'), 'who in the service uses the library method');
});

test('service-scoped impact follows its pinned library after a newer library is indexed', () => {
  const CI = require('../lib/codeindex'), p = require('../lib/passport').load('orders-service');
  const pinned = p.libraries.find(l => l.artifactId === 'acme-kafka-support').index;
  const previous = CI.load(pinned), next = path.join(home, 'newer-library');
  fs.cpSync(previous.root, next, { recursive: true });
  const publisher = CI.walk(next).find(f => f.path.endsWith('EventPublisher.java'));
  const file = path.join(next, publisher.path);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/publish\(/g, 'replacement('));
  CI.build(next, previous.baseKey, { project: 'LIB', repo: 'commons', sha: '9'.repeat(40), library: 'acme-kafka-support' });
  const result = require('../lib/impact').impact('com.acme.libs.kafka.EventPublisher#publish', { repos: 'SHOP/orders-service' });
  assert.ok(result.items.some(i => i.name === 'OrderService#place'));
  assert.equal(CI.load(pinned).sha, previous.sha);
  assert.match(CI.read(pinned, publisher.path).text, /publish\(/);
});

test('flow test context: the chain\'s beans imported, the edge mocked, properties, what to verify', async () => {
  const W = require('../lib/workspace');
  const ws = await W.open({ project: 'SHOP', repo: 'orders-service', ref: 'main', url: `file://${repos['SHOP/orders-service']}`, git: gitImpl });
  assert.deepEqual(ws.libs.map(l => `${l.artifactId}@${l.repo}/${l.module}`).sort(), ['acme-audit-core@LIB/commons/audit', 'acme-kafka-support@LIB/commons/kafka', 'acme-web-starter@LIB/commons/acme-web-starter']);
  assert.ok(ws.libs.every(l => /the passport of orders-service/.test(l.found)), 'library code from the passport: nothing fetched for running tests');
  const investigation=await require('../lib/tools').call('change_investigate',{workspace:ws.id,target:'OrderService#place'});
  assert.ok(investigation.effects.some(e=>e.target==='orders.placed'),JSON.stringify(investigation.effects));
  const suggestions=await require('../lib/tools').call('test_suggest',{workspace:ws.id,target:'POST /process/{}'});
  assert.deepEqual(suggestions.entries.map(e=>e.kind).sort(),['http','kafka','scheduled']);
  assert.ok(suggestions.entry.repo.startsWith('LIB/commons/acme-web-starter'));
  assert.deepEqual(suggestions.plan.checks.map(c=>c.method).sort(),['postForObject','save','send','update']);
  assert.match(suggestions.files.at(-1).content,/orders.placed/);
  assert.match(suggestions.files.at(-1).content,/customer.*amount/);
  assert.match(suggestions.files.at(-1).content,/"order"\)/);

  const c = require('../lib/testgen').context(ws.id, 'POST /process/order');
  assert.equal(c.style, 'flow');
  assert.equal(c.test.path, 'src/test/java/com/acme/orders/ProcessControllerProcessFlowTest.java');
  const sk = c.skeleton;
  assert.match(sk, /@WebMvcTest\(controllers = ProcessController\.class\)\n@Import\(\{ProcessController\.class, AuditTrail\.class, OrderProcessHandler\.class, OrderService\.class, PaymentGateway\.class, EventPublisher\.class\}\)/);
  assert.match(sk, /@TestPropertySource\(properties = \{"acme\.events\.topic=orders\.placed", "orders\.payments-url=http:\/\/payments-service\/api"\}\)/);
  for (const m of ['@MockBean\n    JdbcTemplate jdbc;', '@MockBean\n    KafkaTemplate<String, String> kafkaTemplate;', '@MockBean\n    OrderRepository orders;', '@MockBean\n    RestTemplate restTemplate;']) assert.ok(sk.includes(m), m);
  assert.match(sk, /import com\.acme\.libs\.web\.ProcessController;/);
  assert.match(sk, /import org\.springframework\.kafka\.core\.KafkaTemplate;/);
  assert.match(sk, /mvc\.perform\(post\("\/process\/\{p1\}", "1"\)/);
  assert.match(sk, /\/\/ verify\(kafkaTemplate\)\.send\(eq\("orders\.placed"\), any\(\), any\(\)\);/);
  assert.match(sk, /\/\/ verify\(restTemplate\)\.postForObject\(any\(\), any\(\), any\(\)\);/);
  assert.match(sk, /\/\/ verify\(orders\)\.save\(any\(\)\);/);
  const job = require('../lib/testgen').context(ws.id, 'ReconcileJob#run');
  assert.equal(job.style, 'flow', 'a class of the service, asked as a flow from an entry point');
  assert.match(job.skeleton, /@SpringJUnitConfig\n@Import\(\{ReconcileJob\.class, OrderService\.class, PaymentGateway\.class\}\)/);
  assert.match(job.skeleton, /entry\.run\(\);/);
  assert.ok(!/KafkaTemplate/.test(job.skeleton), 'only the edge of this flow');
});

test('default class requests prefer public entry callers; explicit unit isolation remains available',async()=>{
 const W=require('../lib/workspace'),T=require('../lib/testgen'),ws=await W.open({project:'SHOP',repo:'orders-service',ref:'main',url:`file://${repos['SHOP/orders-service']}`,git:gitImpl});
 const plan=T.context(ws.id,'OrderService');assert.equal(plan.style,'integration-plan');assert.ok(plan.candidates.some(c=>c.kind==='http'));assert.equal(plan.skeleton,undefined);assert.equal(plan.integrationPlan.currentSkeleton,'none');
 const flow=T.context(ws.id,'POST /process/order');assert.equal(flow.style,'flow');assert.equal(flow.integrationPlan.approach,'outside-in');assert.equal(flow.integrationPlan.provesDatabaseIntegration,false);assert.ok(flow.flow.beans.some(b=>b.id.endsWith('.OrderService')));assert.match(flow.integrationPlan.boundaries.database,/real PostgreSQL/);
 const unit=T.context(ws.id,'OrderService',{strategy:'unit'});assert.equal(unit.style,'mockito');assert.match(unit.testScope,/Isolated class/);
 const r=require('../lib/project-context').save({id:'orders-understanding',expected_revision:null,reason:'Retain source pin',document:{title:'Orders',repositories:['SHOP/orders-service'],services:[{service:'orders-service',repo:'SHOP/orders-service',revision:ws.sha,entries:[],exits:[],flows:[],assumptions:[],gaps:[]}]}});
 const next=T.context(ws.id,'POST /process/order');assert.equal(next.integrationPlan.knowledge[0].revision,r.revision);assert.equal(next.integrationPlan.knowledge[0].services[0].sourceMatches,true);
 const file='src/main/java/com/acme/orders/OrderService.java',before=fs.readFileSync(path.join(W.checkId(ws.id).path,file),'utf8');W.write(ws.id,file,{content:before+'\n// Local investigation edit\n'});const edited=T.context(ws.id,'POST /process/order');assert.equal(edited.integrationPlan.knowledge[0].services[0].sourceMatches,false);assert.equal(edited.integrationPlan.knowledge[0].services[0].workspaceDirty,true);
});

test('change investigation walks a pinned starter through interface dispatch to a service and outbound adapters',async()=>{
  const T=require('../lib/tools');
  const r=await T.call('change_investigate',{target:'ProcessController#process',repos:'SHOP/orders-service',env:'dev'});
  assert.ok(r.effects?.some(e=>e.target==='orders.placed'&&e.via.includes('OrderProcessHandler')),JSON.stringify(r.effects));
  assert.ok(r.effects.some(e=>e.target==='audit.events'&&e.access==='write'));
  assert.ok(r.effects.some(e=>e.target==='shop.orders'&&e.access==='write'));
  assert.ok(r.effects.some(e=>e.kind==='http'&&e.target==='RestTemplate.postForObject'));
  assert.ok(r.sources.length>=4);
});
test('cold workspace waits for exact starter, publisher and transitive audit pins, rejects fallback',async()=>{
  const W=require('../lib/workspace'),{prepare}=require('../lib/workspace-analysis');
  const ws=await W.open({project:'SHOP',repo:'orders-service',ref:'main',fresh:true,libraries:false,url:'file://'+repos['SHOP/orders-service'],git:gitImpl});
  W.reindex(ws.id,[]);
  fs.unlinkSync(path.join(home,'cache','bitbucket','_index.json'));
  const ready=await prepare(ws.id,{git:gitImpl});
  assert.equal(ready.libraries.length,3);
  assert.ok(W.checkId(ws.id).libs.every(l=>l.exactVersion));
  assert.deepEqual((await prepare(ws.id,{git:{}})).libraries,ready.libraries);
  const lib=require('../lib/codeindex').load(ready.libraries[0]);
  fs.unlinkSync(path.join(lib.dir,'graph.json'));
  assert.deepEqual((await prepare(ws.id,{git:gitImpl})).libraries,ready.libraries);
  assert.ok(fs.existsSync(path.join(lib.dir,'graph.json')));
  const pom=path.join(W.checkId(ws.id).path,'pom.xml');
  fs.writeFileSync(pom,fs.readFileSync(pom,'utf8').replaceAll('1.2.0','73.9.9'));
  const partial=await prepare(ws.id,{git:gitImpl});
  assert.equal(partial.libraryGraphComplete,false);
  assert.match(partial.warnings.join(' '),/73.9.9.*version not verified/);
  assert.deepEqual(W.keys(ws.id).slice(1),partial.libraries);
  assert.equal(partial.libraries.length,0);
  fs.writeFileSync(pom,fs.readFileSync(pom,'utf8').replace('${acme.libs.version}','1.2.0'));
  const mixed=await prepare(ws.id,{git:gitImpl});
  assert.ok(mixed.libraries.length>0 && mixed.libraries.length<ready.libraries.length);
  assert.ok(mixed.warnings.length);
  assert.ok(W.checkId(ws.id).libs.every(l=>l.exactVersion && l.version==='1.2.0'));
});

test('nested Gradle builds publish coordinates independent of repository and directory names',async()=>{
  const B=require('../lib/bbindex');
  const files={
    'settings.gradle.kts':`include(
      ":shared:outbound",
      ":alias"
    )
    project(":alias").projectDir = file("libs/hidden")`,
    'build.gradle.kts':'group = "com.acme"',
    'shared/outbound/build.gradle.kts':'base { archivesName.set("acme-audit-events") }',
    'libs/hidden/build.gradle':"publishing { publications { mavenJava(MavenPublication) { artifactId = 'acme-payment-http' } } }",
    'extras/platform/db/build.gradle.kts':'archiveBaseName.set("acme-postgres-starter")',
  };
  const entry=await B.indexRepo({project:'LIB',repo:'misc'},{
    browse:async()=>[{type:'DIRECTORY',name:'shared'},...Object.keys(files).filter(f=>!f.includes('/')).map(name=>({type:'FILE',name}))],
    files:async()=>Object.keys(files),file:async(p,r,f)=>files[f],
  },async()=>{});
  for(const [artifactId,dir] of [['acme-audit-events','shared/outbound'],['acme-payment-http','libs/hidden'],['acme_postgres_starter','extras/platform/db']]){
    const [hit]=B.lookup({artifactId,groupId:'com.acme'},{repos:[entry]});
    assert.equal(hit.module,dir);
    assert.ok(hit.score>=90);
  }
});

test('different repositories resolve concurrently, shared checkouts serialize and order is stable',async()=>{
  const B=require('../lib/bbindex'), lookup=B.lookup;
  B.lookup=({artifactId})=>[{project:'LIB',repo:artifactId.split('-')[0],score:100,why:'test'}];
  let peak=0;
  const active=new Set(), overlapping=[];
  try {
    const ids=['alpha-a','alpha-b','beta-c','gamma','delta','epsilon'];
    const result=await require('../lib/passport').fetchLibraries(ids.map(artifactId=>({groupId:'com.acme',artifactId,version:'1'})),{
      async fetchFirst(p,r){
        if(active.has(r))overlapping.push(r);
        active.add(r);peak=Math.max(peak,active.size);
        await new Promise(resolve=>setTimeout(resolve,20));
        active.delete(r);throw Error('offline');
      },
      async fetchRef(){throw Error('offline');}
    });
    assert.ok(peak>=2 && peak<=4);
    assert.deepEqual(overlapping,[]);
    assert.deepEqual(result.map(l=>l.artifactId),ids);
    assert.ok(result.every(l=>l.error==='offline'));
  }finally{B.lookup=lookup;}
});

test('cold module search pins a nested Gradle publication and warns about a missing sibling',async()=>{
  const root=repos['PLAT/starter'], module='adapters/legacy/bridge';
  fs.mkdirSync(path.join(root,module),{recursive:true});
  fs.writeFileSync(path.join(root,module,'build.gradle.kts'),'group = "com.acme.libs"\nbase.archivesName.set("acme-payment-http")');
  fs.writeFileSync(path.join(root,module,'Payment.java'),'class Payment { void submit(){} }');
  git(root,'add','.');git(root,'commit','-qm','nested publication');git(root,'tag','v1.2.0');
  const W=require('../lib/workspace'),{prepare}=require('../lib/workspace-analysis');
  const ws=await W.open({project:'SHOP',repo:'orders-service',ref:'main',fresh:true,libraries:false,url:'file://'+repos['SHOP/orders-service'],git:gitImpl});
  const pom=path.join(W.checkId(ws.id).path,'pom.xml');
  fs.writeFileSync(pom,fs.readFileSync(pom,'utf8').replace('acme-web-starter','acme-payment-http').replace('acme-kafka-support','acme-missing-custom'));
  W.reindex(ws.id,[]);
  fs.unlinkSync(require('../lib/bbindex').FILE);
  const partial=await prepare(ws.id,{git:gitImpl});
  assert.equal(partial.libraryGraphComplete,false);
  assert.match(partial.warnings.join(' '),/acme-missing-custom/);
  assert.equal(partial.libraries.length,1);
  const [pin]=W.checkId(ws.id).libs;
  assert.equal(pin.module,module);
  assert.equal(pin.sha,git(root,'rev-parse','v1.2.0'));
  assert.ok(require('../lib/codeindex').load(pin.index).list.some(f=>f.path==='Payment.java'));
  assert.deepEqual((await prepare(ws.id,{git:{}})).libraries,partial.libraries);
});

test('model can inspect a Git submodule hint, resolve a nested Maven artifact and pin only the requesting workspace',async()=>{
  const W=require('../lib/workspace'),T=require('../lib/tools'),A=require('../lib/workspace-analysis');
  const ws=await W.open({project:'SHOP',repo:'orders-service',ref:'main',fresh:true,libraries:false,url:'file://'+repos['SHOP/orders-service'],git:gitImpl});
  const pom=path.join(W.checkId(ws.id).path,'pom.xml');
  fs.writeFileSync(pom,fs.readFileSync(pom,'utf8').replace('acme-web-starter','hidden-invoice-model'));
  const partial=await A.prepare(ws.id,{git:gitImpl});
  const request=partial.libraryRequests.find(d=>d.artifact==='hidden-invoice-model');
  assert.equal(request.next.tool,'library_search');
  assert.match(request.ask,/PROJECT\/repo/);
  fs.writeFileSync(path.join(path.dirname(pom),'.gitmodules'),'[submodule "models"]\n path = libs/models\n url = ../remote-types.git\n');
  const local=await T.call(request.next.tool,request.next.arguments);
  assert.ok(local.submodules.some(s=>s.repositoryHint==='SHOP/remote-types'));
  const list=await T.call('bitbucket_repos',{filter:'commons'});
  const selected=list.rows.find(r=>r.repo==='commons');
  const fromSearch=await T.call('library_search',{workspace:ws.id,artifact:'acme-audit-core',repo:selected.project+'/'+selected.repo});
  assert.equal(fromSearch.candidates[0].module,'audit');
  const parent=repos['HUB/umbrella']=path.join(home,'remote/HUB/umbrella');
  fs.mkdirSync(parent,{recursive:true});
  fs.writeFileSync(path.join(parent,'.gitmodules'),'[submodule "bills"]\n path = libs/bills\n url = ssh://git@bb:7999/HUB/remote-types.git\n');
  const root=repos['HUB/remote-types']=path.join(home,'remote/HUB/remote-types');
  const module='services/invoices/model';
  fs.mkdirSync(path.join(root,module),{recursive:true});
  fs.writeFileSync(path.join(root,'pom.xml'),'<project><artifactId>parent</artifactId></project>');
  fs.writeFileSync(path.join(root,module,'pom.xml'),'<project><groupId>com.acme.libs</groupId><artifactId>hidden-invoice-model</artifactId><version>1.2.0</version></project>');
  fs.writeFileSync(path.join(root,module,'Invoice.java'),'public record Invoice(int id) {}');
  git(root,'init','-q','-b','main');git(root,'add','.');git(root,'commit','-qm','modules');git(root,'tag','v1.2.0');
  const hints=await T.call(request.next.tool,{...request.next.arguments,repo:'HUB/umbrella'});
  assert.equal(hints.submodules[0].repositoryHint,'HUB/remote-types');
  const result=await T.call('library_search',{...request.next.arguments,repo:hints.submodules[0].repositoryHint});
  const match=result.candidates[0];
  const answer='HUB/remote-types/'+module;
  const supplied=await T.call('library_search',{...request.next.arguments,repo:answer});
  assert.deepEqual(supplied.next,match.next);
  const conflict=await T.call('library_search',{...request.next.arguments,group:'other.group',repo:answer});
  assert.ok(conflict.ask&&!conflict.candidates[0].next);
  assert.equal(match.module,module);assert.equal(match.next.tool,'library_bind');
  repos['OTHER/remote-types']=root;
  await T.call('library_search',{...request.next.arguments,repo:'OTHER/remote-types'});
  const ambiguous=await T.call(request.next.tool,request.next.arguments);
  assert.equal(ambiguous.next,undefined);
  assert.match(ambiguous.ask,/PROJECT\/repo/);
  assert.equal(ambiguous.search.tool,'bitbucket_repos');
  const G=require('../lib/git'),old={remoteRefs:G.remoteRefs,fetchRef:G.fetchRef};
  G.remoteRefs=(p,r,o)=>old.remoteRefs(p,r,{...o,url:'file://'+repos[p+'/'+r]});
  G.fetchRef=(p,r,ref,o)=>old.fetchRef(p,r,ref,{...o,url:'file://'+repos[p+'/'+r]});
  try{
    await assert.rejects(T.call('library_bind',{...match.next.arguments,module:'../escape'}),/Invalid module/);
    const wrong=await T.call('library_bind',{...match.next.arguments,module:'services'});
    assert.equal(wrong.bound,false);
    assert.match(wrong.libraryRequests[0].reason,/does not declare/);
    await assert.rejects(T.call('library_bind',{...match.next.arguments,repo:answer,module:'wrong'}),/Conflicting module/);
    const bound=await T.call(match.next.tool,{...request.next.arguments,repo:answer});
    assert.equal(bound.bound,true,JSON.stringify(bound));
    assert.equal(bound.sha,git(root,'rev-parse','v1.2.0'));
    assert.equal(bound.module,module);
    assert.equal((await A.prepare(ws.id,{git:{}})).libraryGraphComplete,true);
    assert.deepEqual(require('../lib/config').getPersonal().libraryRepos,{});
  }finally{Object.assign(G,old);}
});
