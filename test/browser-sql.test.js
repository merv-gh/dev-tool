const test=require('node:test');
const assert=require('node:assert/strict');
const {recorder}=require('../demo/browser-sql/evidence');

test('only completed PostgreSQL statements with matching HTTP request, bind and deployment count',()=>{
  const log=recorder(),origin='http://127.0.0.1:8080';
  const observer=log.observer({origin,sha:'a',line:23});
  const uuid='bcdf3bea-df2f-44f9-acc6-0f2a50dc0004';
  const statement='/*dt:'+uuid+'*/ SELECT status, carrier, destination FROM sales.orders WHERE id = $1';
  const execute='71 LOG:  duration: 1.024 ms  execute <unnamed>: '+statement;
  const detail="71 DETAIL:  parameters: $1 = '42'";
  const exchange={request:{url:origin+'/api/orders/42',method:'GET'},response:{headers:{'x-request-id':uuid}}};
  const lookup=(extra={})=>observer({exchange,responsePointer:'/status',env:'demo',repo:'DEMO/orders',service:'orders',sha:'a',...extra});
  for(const line of [execute.replace('execute','parse'),execute.replace('execute','bind'),execute.replace('orders','payments')]){
    log.accept(line);log.accept(detail);
    assert.equal(lookup(),undefined);
  }
  log.accept(execute);
  log.accept(detail.replace('71','72'));
  assert.equal(lookup(),undefined);
  log.accept(detail);
  assert.equal(lookup().statement,statement);
  assert.equal(lookup().parameters,"$1 = '42'");
  assert.equal(lookup({responsePointer:'/carrier'}).readCall,'row.getString("carrier")');
  for(const changed of [{sha:'b'},{service:'other'},{env:'other'},{repo:'P/orders'},{responsePointer:'/id'}])assert.equal(lookup(changed),undefined);
  exchange.request.url=origin+'/api/orders/73';
  assert.equal(lookup(),undefined);
  exchange.request.url=origin+'/api/orders/42';
  exchange.response.headers['x-request-id']='other';
  assert.equal(lookup(),undefined);
});
