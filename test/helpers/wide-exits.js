// Synthetic retained control flow. Six independent decisions produce 64 paths.
module.exports=function wideExits(nested=false){
  const source={file:'src/CheckoutService.java',repo:'DEMO/checkout',line:15};
  const m={nodes:[],edges:[],ports:[],entries:['start'],methods:[
    {...source,id:'m',name:'checkout',returnType:'CheckoutResponse',parameters:[]}
  ]};
  let last=[];
  function step(id,kind,code,extra={}){
    m.nodes.push({...source,id,method:'m',kind,code,...extra});
    source.line++;
    for(const [from,polarity] of last)m.edges.push({kind:'control',from,to:id,polarity});
    last=[[id]];return id;
  }
  function setter(field,expr,reads=[]){
    const object=!nested?'result':['amount','currency','tax','subtotal','taxRate','balance','invoiceId','paymentStatus'].includes(field)?'billing':
      ['country','city','region','postalCode','address'].includes(field)?'address':
      ['deliveryDate','carrier','shippingCost','trackingCode'].includes(field)?'shipping':'customer';
    step('s'+source.line,'call',object+'.set'+field[0].toUpperCase()+field.slice(1)+'('+expr+')',{reads:[object,...reads]});
  }
  step('start','entry','checkout');
  step('read','call','prices.current(orderId)',{ports:['price']});
  m.ports.push({id:'price',portType:'db-read',boundary:{schema:'sales',table:'prices'},callId:'read',evidence:{sql:'select amount from sales.prices where order_id = :orderId'}});
  for(const [name,guard,yes,no] of [
    ['amount','customer.isMember()','price - memberDiscount','price + serviceFee'],
    ['deliveryDate','priority','today.plusDays(1)','today.plusDays(4)'],
    ['currency','international','destination.currency()','store.currency()'],
    ['invoiceId','billingEnabled','invoice.id()',null],
    ['paymentStatus','paid','Payment.CAPTURED','Payment.PENDING'],
    ['shippingCost','freeShipping','BigDecimal.ZERO','rates.forZone(zone)']
  ]){
    const id=step('guard'+name,'decision',guard);
    function branch(expr){
      if(name==='amount')step('value'+source.line,'change','total = '+expr,{changes:[{target:'total',expression:expr}]});
      else setter(name,expr);
    }
    last=[[id,'true']];
    if(name==='invoiceId'){
      step('publish','call','events.send("invoices", invoice)',{ports:['topic']});
      m.ports.push({id:'topic',portType:'kafka-produce',boundary:{topic:'invoices'},callId:'publish'});
    }
    branch(yes);const positive=last;
    last=[[id,'false']];if(no)branch(no);
    last.push(...positive);
    if(name==='amount')setter(name,'total',['total']);
  }
  for(const name of ['orderId','customerId','email','country','region','storeId','cartId','createdAt','updatedAt','channel','language','locale','items','subtotal','tax','city','postalCode','phone','address','carrier','shipmentId','notes','gift','giftMessage','promotion','balance','billingAddress','billingName','coupon','taxRate','cardBrand','cardSuffix','refundPolicy','trackingCode','reference','version'])
    setter(name,'order.'+name+'()');
  if(nested){
    step('address','call','shipping.setAddress(address)',{reads:['shipping','address']});
    for(const key of ['billing','shipping','customer'])
      step('attach'+key,'call','result.set'+key[0].toUpperCase()+key.slice(1)+'('+key+')',{reads:['result',key]});
    step('update','call','orders.updateTotal(orderId, total)',{ports:['write'],reads:['orderId','total']});
    m.ports.push({id:'write',portType:'db-write',boundary:{schema:'sales',table:'orders'},callId:'update',evidence:{sql:'update sales.orders set total = :total where id = :orderId'}});
  }
  step('done','return','return result;',{reads:['result']});
  return require('../../lib/entry-exits').report({flowMap:m});
};
