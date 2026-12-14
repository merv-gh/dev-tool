// Source declarations supplement CPG IDs. A topic or path alone cannot identify
// a remote deployment, so these rows never supply a cluster, host or base_path.
const {annotations}=require('./passport/extract');
const verbs={GetMapping:'GET',PostMapping:'POST',PutMapping:'PUT',PatchMapping:'PATCH',DeleteMapping:'DELETE',RequestMapping:null};
const names=['KafkaListener',...Object.keys(verbs)];
const kafka=/^(?:KafkaTemplate|KafkaOperations|ReactiveKafkaProducerTemplate|RoutingKafkaTemplate|ReplyingKafkaTemplate)$/;
const rest=/^(?:RestTemplate|RestOperations|RestClient|WebClient)$/;
const literal=x=>typeof x==='string'&&!/[#$]\{/.test(x)?x:undefined;
const expression=x=>x?.expr||x;
const route=(base,path)=>('/'+base+'/'+path).replace(/\/{2,}/g,'/').replace(/\/$/,'')||'/';
function annotated(code){
  return annotations(code.replace(/@(?:[\w$]+\.)+/g,'@'),names);
}
function entries(a,bases=['']){
  const args=a.args;
  if(a.name==='KafkaListener'){
    const topics=args.topics||args.value||[undefined];
    return topics.slice(0,64).map(t=>({portType:'kafka-consume',boundary:{topic:literal(t),topicExpression:literal(t)?undefined:expression(t),
      pattern:expression(args.topicPattern?.[0]),group:expression(args.groupId?.[0])}}));
  }
  const methods=verbs[a.name]?[verbs[a.name]]:args.method?.map(x=>expression(x).split('.').pop())||['ANY'];
  const paths=args.path||args.value||[''];
  const out=[];
  for(const base of bases)for(const path of paths)for(const method of methods){
    if(out.length>=64)return out;
    const known=literal(base)!=null&&literal(path)!=null;
    out.push({portType:'http-ingress',boundary:{method,path:known?route(base,path):undefined,
      pathExpression:known?undefined:[expression(base),expression(path)].filter(Boolean).join('/')}});
  }
  return out;
}
function collect(facts,file,bytes){
  if(!file.endsWith('.java'))return;
  const text=bytes.toString();
  if(!/KafkaListener|KafkaTemplate|KafkaOperations|ReactiveKafkaProducerTemplate|Mapping\b|RestTemplate|RestOperations|WebClient|RestClient/.test(text))return;
  const f=require('./codegraph').parseFile(file,text,{headers:true});
  for(const c of f.classes){
    const prefix=annotated(c.header||'').find(a=>a.name==='RequestMapping')?.args;
    const bases=prefix?.path||prefix?.value||[''];
    const feign=c.annos.includes('FeignClient');
    const fields=c.fields.map(v=>[v.name,v.type?.split('<')[0].split('.').pop()]).filter(([,type])=>kafka.test(type)||rest.test(type));
    const methods=[];
    for(const m of c.methods){
      const params=m.params.map(v=>[v.name,v.type?.split('<')[0].split('.').pop()]);
      const ports=annotated(m.header||'').filter(a=>m.annos.includes(a.name)).flatMap(a=>entries(a,bases));
      if(ports.length||fields.length||params.some(([,type])=>kafka.test(type)||rest.test(type)))
        methods.push({name:m.name,start:m.startLine,line:m.line,params,ports});
    }
    if(methods.length||fields.length||feign)facts.push({file,owner:c.id,fields,methods,feign});
  }
}
function outgoing(call,type){
  const first=call.arguments?.find(a=>a.index===1)?.code?.trim();
  const quoted=first?.match(/^"([^"\\]*)"$/)?.[1];
  if(kafka.test(type)){
    const send=['send','sendDefault','sendAndReceive'].includes(call.name);
    const record=first?.match(/^new\s+[\w.]*ProducerRecord\s*(?:<[^>]*>)?\s*\(\s*"([^"]+)"/)?.[1];
    const topic=send&&call.name!=='sendDefault'?literal(quoted??record):undefined;
    return {portType:send?'kafka-produce':'kafka-operation',boundary:{operation:call.name,topic,
      topicExpression:send&&!topic&&call.name!=='sendDefault'?first:undefined,defaultTopic:call.name==='sendDefault'||undefined}};
  }
  if(rest.test(type)){
    const method=call.name.match(/^(get|post|put|delete|patch|head|options)(?:For\w+)?$/i)?.[1]?.toUpperCase();
    if(method||['exchange','execute','retrieve'].includes(call.name)){
      const verb=call.arguments?.find(a=>a.index===2)?.code?.match(/\bHttpMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/)?.[1];
      return {portType:'http-egress',boundary:{method:method||verb,path:literal(quoted)}};
    }
  }
}
// Build derived ports after all target declarations are available. The file
// includes the composite prefix, so equal class names in two libraries stay apart.
function enrich(db,put,facts){
  const classes=new Map(facts.map(c=>[c.file+'#'+c.owner,c])),methods=new Map();
  const native=new Map();
  const key=p=>[p.portType,p.call?'c'+p.call:'m'+p.method].join(':');
  for(const row of db.prepare("select raw from records where type='port'").iterate()){
    const p=JSON.parse(row.raw);
    if(!/^(kafka|http)-/.test(p.portType)||p.boundary)continue;
    const k=key(p);
    if(!native.has(k))native.set(k,[]);
    native.get(k).push(p);
  }
  const remove=db.prepare("delete from records where type='port' and id=?");
  function replace(k,ports,source){
    const old=native.get(k)||[];
    for(const p of old)remove.run(String(p.id));
    native.delete(k);
    const seen=new Set();
    for(const port of ports){
      const signature=JSON.stringify(port);
      if(seen.has(signature))continue;
      seen.add(signature);
      const id=old[seen.size-1]?.id||'transport:'+k+':'+seen.size;
      const p={...old[0],...source,...port,type:'port',id,gaps:old[0]?.gaps||['Static endpoint only. Deployment and payload binding are unverified.']};
      put.run('port',String(id),'','','',p.file,p.line||0,String(p.method),JSON.stringify(p));
    }
  }
  if(classes.size)for(const row of db.prepare("select raw from records where type='symbol'").iterate()){
    const m=JSON.parse(row.raw),c=classes.get(m.file+'#'+m.owner);
    if(!c)continue;
    const candidates=c.methods.filter(v=>v.name===m.name&&v.start<=m.line&&m.line<=v.line);
    const decl=candidates.length===1?candidates[0]:null;
    methods.set(String(m.id),{c,decl});
    if(c.feign){replace('http-ingress:m'+m.id,[],{});continue;}
    for(const type of ['kafka-consume','http-ingress']){
      const ports=decl?.ports.filter(p=>p.portType===type);
      if(ports?.length)replace(type+':m'+m.id,ports,{file:m.file,line:m.line,method:m.id,code:m.name});
    }
  }
  // Avoid decoding the entire call graph when only resolved framework calls
  // can match (including older analyses without a declaration snapshot).
  const calls=classes.size
    ? "select raw from records where type='call' and name not like '<%'"
    : "select raw from records where type='call' and (full_name like '%Kafka%' or full_name like '%Rest%' or full_name like '%WebClient%')";
  for(const row of db.prepare(calls).iterate()){
    const call=JSON.parse(row.raw),owner=call.methodFullName?.split(':')[0].split('.').at(-2);
    const receiver=(call.arguments?.find(a=>a.index===0)?.code||call.code?.split('(')[0].split('.').slice(0,-1).join('.'))?.trim();
    const local=methods.get(String(call.caller));
    let type=owner;
    if(local&&/^(?:this\.)?[\w$]+$/.test(receiver||'')&&(!owner||/<|unknown/i.test(owner))){
      const field=receiver.split('.').pop();
      type=new Map([...local.c.fields,...(receiver.startsWith('this.')?[]:local.decl?.params||[])]).get(field);
    }
    const target=call.targets?.length===1?methods.get(String(call.targets[0])):null;
    const out=outgoing(call,type);
    const ports=target?.c.feign?target.decl?.ports.filter(p=>p.portType==='http-ingress').map(p=>({...p,portType:'http-egress'})):out?[out]:[];
    if(ports?.length)replace(ports[0].portType+':c'+call.id,ports,{method:call.caller,call:call.id,file:call.file,line:call.line,code:call.code});
  }
  // Old retained exports may have annotation text but no declaration snapshot.
  for(const [k,old] of native){
    if(old[0].call)continue;
    const ports=old.flatMap(p=>annotated(p.code||'').flatMap(a=>entries(a))).filter(p=>p.portType===old[0].portType);
    if(ports.length)replace(k,ports,{});
  }
}
module.exports={collect,enrich};
