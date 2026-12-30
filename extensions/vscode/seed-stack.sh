#!/bin/sh
# Only run on the disposable test-stack.yml project with a fresh testdb.
set -eu
"$@" exec -T testdb psql -v ON_ERROR_STOP=1 -U dt -d postgres <<'SQL'
CREATE TABLE refunds(order_id integer, cents integer);
INSERT INTO refunds VALUES(1042,5000),(1043,3600);
SQL
for order in 1042 1043; do
  cents=4200
  if [ "$order" = 1043 ]; then cents=3600; fi
  "$@" exec -T broker /opt/kafka/bin/kafka-topics.sh --bootstrap-server broker:9092 --create --topic "refunds-$order" --partitions 1 --replication-factor 1
  printf '{"order":%s,"cents":%s}\n' "$order" "$cents" | "$@" exec -T broker /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server broker:9092 --topic "refunds-$order"
done
"$@" exec -T dt node - <<'JS'
(async()=>{
  for (const [url,body] of [
    ['http://consul:8500/v1/agent/service/register',{Name:'refund-api',Address:'refund-api',Port:8080}],
    ['http://elasticsearch:9200/refund-events/_doc/1042?refresh=true',{order:1042,cents:4200}]
  ]){
    for(let i=0;i<60;i++){
      const res=await fetch(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).catch(()=>null)
      if(res?.ok)break
      if(i===59)throw Error('Could not seed '+url)
      await new Promise(resolve=>setTimeout(resolve,1000))
    }
  }
})()
JS
