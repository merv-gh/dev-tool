const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('../lib/probe-fixtures');

test('existing rows use bound literals and deterministic typed fallback keys',()=>{
  const ddl='create table sales.orders (id bigint primary key, status varchar(80) not null);';
  const sql=ddl+"insert into sales.orders (id,status) values (42,'it''s ready'),(43,'hold');";
  const {seeds}=fixture('sales.orders',sql,[],'id');
  assert.deepEqual(seeds.map(s=>s.values),[['42',"it's ready"],['43','hold']]);
  assert.equal(seeds[0].sql,'insert into sales.orders (id,status) values (?::bigint,?::varchar(80))');
  assert.deepEqual(fixture('sales.orders',ddl,[],'id').seeds[0].values,['42','pending']);
  assert.deepEqual(fixture('orders','',['id','status'],'id').seeds[0].values,['dt-order-42','pending']);
});

test('probe fixtures never execute arbitrary SQL from project resources',()=>{
  for(const sql of [
    'create table orders (id text default some_function());',
    'insert into orders (id) values (some_function());',
    'insert into orders (id) values (1) returning id;',
    'create table orders (id bigint); create table orders (name text);'
  ])assert.throws(()=>fixture('orders',sql,['id']));
  assert.throws(()=>fixture('a;drop table b','',['id']));
  assert.equal(fixture('orders','drop database other;',['id']).ddl,'create table orders (id text)');
});
