const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DT_TEST_MAVEN:maven,DT_TEST_PG_URL:pgUrl}=process.env;
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-boot-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{maven,pgUrl}}),{mode:0o600});
test.after(async()=>{
  await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
  fs.rmSync(home,{recursive:true,force:true});
});

for(const engine of ['flyway','liquibase'])test('Boot starts with '+engine+' and Confluent Avro in a production-only reactor',{
  skip:!maven||!pgUrl,timeout:600000
},async t=>{
  const W=require('../lib/workspace'),G=require('../lib/git');
  const {id}=await W.create({name:engine}),dir=W.checkId(id).path;
  fs.cpSync(path.join(__dirname,'fixtures/spring-reactor'),dir,{recursive:true});
  const edit=(file,fn)=>fs.writeFileSync(file,fn(fs.readFileSync(file,'utf8')));
  const res=path.join(dir,'app/src/main/resources');
  const dependency=engine==='flyway'?['org.flywaydb','flyway-database-postgresql']:['org.liquibase','liquibase-core'];
  edit(path.join(dir,'app/pom.xml'),s=>s.replace('</dependencies>',`
    <dependency><groupId>${dependency[0]}</groupId><artifactId>${dependency[1]}</artifactId></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-jdbc</artifactId></dependency>
    <dependency><groupId>org.apache.avro</groupId><artifactId>avro</artifactId><version>1.11.4</version></dependency>
    <dependency><groupId>io.confluent</groupId><artifactId>kafka-avro-serializer</artifactId><version>7.7.1</version></dependency>
  </dependencies>
  <repositories>
    <repository><id>central</id><url>https://repo.maven.apache.org/maven2</url></repository>
    <repository><id>confluent</id><url>https://packages.confluent.io/maven/</url></repository>
  </repositories>`));
  edit(path.join(res,'application.yml'),s=>s.replace('shared.BinarySerializer','io.confluent.kafka.serializers.KafkaAvroSerializer')+
    '      properties:\n        schema.registry.url: https://registry.invalid\n');
  edit(path.join(dir,'common/src/main/java/shared/Audit.java'),s=>s.replaceAll('String, Event','String, String').replace('new Event(order)','order'));
  edit(path.join(dir,'starter/src/main/java/starter/AuditConfiguration.java'),s=>s.replace('String,Event','String,String'));
  for(const name of ['schema.sql','data.sql'])fs.unlinkSync(path.join(res,name));
  const folder=path.join(res,engine==='flyway'?'db/migration':'db/changelog');
  fs.mkdirSync(folder,{recursive:true});
  const schema=`create table approvals (order_id text primary key, permitted boolean not null);
create table orders (order_id text primary key references approvals(order_id), status text not null);
alter table orders add constraint valid_status check (status in ('approved','sent'));
create index active_orders on orders (lower(status)) where status='approved';`;
  const seed=`insert into approvals values ('dt-order-42',true);
insert into orders select order_id,'approved' from approvals where permitted;`;
  if(engine==='flyway'){
    fs.writeFileSync(path.join(folder,'V1__schema.sql'),schema);
    fs.writeFileSync(path.join(folder,'V2__seed.sql'),seed);
  }else{
    fs.writeFileSync(path.join(folder,'db.changelog-master.yaml'),'databaseChangeLog:\n  - include:\n      file: db/changelog/orders.sql\n');
    fs.writeFileSync(path.join(folder,'orders.sql'),'--liquibase formatted sql\n--changeset shop:1\n'+schema+'\n--changeset shop:2\n'+seed);
  }
  await G.git(['add','.'],dir);
  await G.git(['commit','-qm','Initial production sources'],dir,['-c','user.name=dt','-c','user.email=dt@example.org']);
  W.reindex(id);
  const run=await require('../lib/testrun').run(id,{mode:'build',behavior:{}});
  assert.equal(run.outcome,'passed',JSON.stringify(run.behavior));
  assert.equal(run.behavior.runtime,'spring-boot');
  for(const phase of Object.values(run.behavior.timings)){
    assert.equal(phase.cases.length,4);
    assert.ok(phase.cases.every(c=>c[engine]&&c.setupMs>0&&c.observeMs>=500&&c.actionUs>=0));
    assert.ok(phase.cases[0].subjects>0);
  }
  t.diagnostic(JSON.stringify(run.behavior.timings));
  assert.equal(await G.git(['status','--porcelain'],dir),'');
});
