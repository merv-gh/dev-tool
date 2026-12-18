// The demo postgres process writes completed statements and bind parameters
// to stderr. Accept only the demo's exact query. Do not retain other SQL.
const pattern=/^(\d+) LOG:\s+duration: [\d.]+ ms\s+execute [^:]+: (\/\*dt:([0-9a-f-]{36})\*\/ SELECT status, carrier, destination FROM sales\.orders WHERE id = \$1)$/;
function recorder() {
  const pending=new Map(),completed=new Map();
  return {
    accept(line){
      const match=line.match(pattern);
      if(match){
        const [,pid,statement,requestId]=match;
        pending.set(pid,{statement,requestId});
        if(pending.size>100)pending.delete(pending.keys().next().value);
        return;
      }
      const pid=line.split(' ',1)[0],row=pending.get(pid);
      if(!row)return;
      pending.delete(pid);
      const detail=line.match(/^\d+ DETAIL:\s+parameters: (\$1 = '(42|73)')$/);
      if(!detail)return;
      completed.set(row.requestId,{...row,parameters:detail[1],order:detail[2]});
      if(completed.size>500)completed.delete(completed.keys().next().value);
    },
    observer({origin,sha:revision,line}){
      return ({exchange,service,repo,sha,env,responsePointer})=>{
        if(env!=='demo'||service!=='orders'||repo!=='DEMO/orders'||sha!==revision)return;
        if(!/^\/(status|carrier|destination)$/.test(responsePointer))return;
        const hit=completed.get(exchange.response.headers['x-request-id']);
        if(!hit||exchange.request.method!=='GET'||exchange.request.url!==origin+'/api/orders/'+hit.order)return;
        return {...hit,db:'orders',table:'sales.orders',column:responsePointer.slice(1),file:'Orders.java',line,call:'statement.executeQuery()',readCall:'row.getString("'+responsePointer.slice(1)+'")'};
      };
    }
  };
}
module.exports={recorder};
