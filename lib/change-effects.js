// Forward projection of the SAME canonical graph as impact. Direction matters:
// publishers are reverse edges. HTTP routes are boundaries, not proof that
// some other service exposing a similar path is the destination.
const CI=require('./codeindex');
const X=require('./passport/extract');

const types=[
  [/KafkaTemplate|KafkaProducer|StreamBridge/,'kafka'],
  [/RestTemplate|RestClient|WebClient|HttpClient|OkHttpClient/,'http'],
  [/JdbcTemplate|JdbcClient|JdbcOperations|EntityManager|DataSource/,'sql']
];
const clip=s=>String(s||'').slice(0,200);
const indexedText=(idx,file,from,to)=>CI.read(idx.key,file,{from,to,expected_source_digest:idx.sourceDigest}).text.replace(/^ *\d+  /gm,'');

// Display the literal portion only. Never copy credentials, query strings,
// request bodies or arbitrary configuration values into model context.
function httpHint(node,e,method){
  const verb=/^(get|post|put|delete|patch|head)(?:For\w+)?$/.exec(method)?.[1];
  const line=Number(e.where?.split(':').pop());
  if(!verb||!line)return;
  let source;
  try {source=indexedText(CI.load(node.repo),node.file,line,line);} catch {return;}
  const calls=source.split('.'+method+'(');
  if(calls.length!==2)return;
  const literal=calls[1].match(/^\s*(?:[\w.]+\s*\+\s*)?"(?:https?:\/\/([\w.:-]+))?(\/[\w./{}-]*)["?#]/);
  if(literal)return clip(verb.toUpperCase()+' '+(literal[1]||'')+literal[2]);
}

function project(G,roots) {
  const effects=[],gaps=[],visited=new Set(),queue=[],repos=new Set(),reported=new Set();
  const gap=(kind,detail)=>{const key=kind+'|'+detail;if(!reported.has(key)){reported.add(key);if(gaps.length<12)gaps.push({kind,detail:clip(detail)});}};
  const enqueue=(id,via=[],advice)=>{
    const node=G.nodes.get(id);
    if(node?.kind!=='method' || node.test) return;
    if(node.known===false){gap('unknown-method',node.legacyId);return;}
    const key=id+'|'+(advice?.method||'');
    if(visited.has(key))return;
    if(visited.size>=500||via.length>=16){gap('forward-search-cut',node.name);return;}
    visited.add(key);repos.add(node.repo);
    queue.push({node,via:[...via,node.name],advice});
  };
  const entryRepos=new Set();
  for(const id of roots){
    const n=G.nodes.get(id);
    if(n?.repo)entryRepos.add(n.repo);
    if(n?.kind==='class')for(const e of G.rev.get(id)||[])if(e.kind==='member')enqueue(e.from);
    if(id.startsWith('endpoint:'))for(const e of G.fwd.get(id)||[])if(e.kind==='handler'){enqueue(e.to);entryRepos.add(e.repo);}
    enqueue(id);
  }
  if(!queue.length)return;
  const hosts=entryRepos.size?G.keys.map(k=>CI.load(k)).filter(i=>i?.libs?.some(l=>entryRepos.has(l.index))):[];
  const root=hosts.length===1 ? hosts[0] : !hosts.length && entryRepos.size===1 ? CI.load([...entryRepos][0]) : null;
  if(hosts.length>1)gap('ambiguous-library-host','Scope to one consuming service before resolving configuration.');
  if(root)repos.add(root.key);
  const pinned=new Set(root?CI.withLibraries([root.key]):[]);
  for(const l of root?.libs||[])if(!G.keys.includes(l.index))gap('missing-library',l.artifactId||l.index);
  for(const g of G.gaps)if(['unsupported-pointcut','advice-search-cut','ambiguous-library-revision','ambiguous-overload-edge','ambiguous-code-database'].includes(g.kind))
    gap(g.kind,g.where||g.target||g.repo);
  let resolve;
  function topic(raw){
    if(!raw.includes('${'))return raw;
    if(!root){gap('unresolved-topic',raw);return raw;}
    if(!/^\$\{[\w.-]*topic[\w.-]*\}$/i.test(raw)||/password|token|secret|credential/i.test(raw)){
      gap('unresolved-topic',raw);return raw;
    }
    if(!resolve){
      const files=[];
      for(const f of root.list||[]){
        if(!/(^|\/)(application|bootstrap)\.(properties|ya?ml)$/.test(f.path))continue;
        try{files.push({path:f.path,text:indexedText(root,f.path,1,10000)});}
        catch{gap('unavailable-config',f.path);}
      }
      const props=X.loadConfig(files).merged;
      resolve=value=>props[value.slice(2,-1)]||value;
    }
    const value=resolve(raw);
    if(!/^[a-zA-Z0-9._-]{1,249}$/.test(value)){gap('unresolved-topic',raw);return raw;}
    return value;
  }
  function emit(item,e,kind,target,access,route){
    const {node,via,advice}=item;
    if(effects.length>=40){gap('effect-preview','More than 40 possible effects');return;}
    effects.push({kind,target:clip(target),access,repo:node.repo,where:clip(e.where),
      via:via.map(clip).join(' → '),...(route?{route}:{}),...(advice?{advice}:{})});
  }
  for(const item of queue){
    const {node,via,advice}=item;
    const forwards=G.fwd.get(node.id)||[];
    const publishers=(G.rev.get(node.id)||[]).filter(e=>e.kind==='produced-by'&&e.from.startsWith('topic:'));
    for(const e of publishers)emit(item,e,'kafka',topic(e.from.slice(6)),'produces');
    for(const e of forwards){
      if(e.ambiguous){gap('ambiguous-call',e.where);continue;}
      if(/^(table|pgfn|es|endpoint):/.test(e.to)) {
        const [type,...rest]=e.to.split(':');
        emit(item,e,({endpoint:'http',pgfn:'function'})[type]||type,rest.join(':'),e.kind);
        continue;
      }
      if(!['calls','dispatch','possible-advice'].includes(e.kind))continue;
      if(e.to.startsWith('ext:')){
        const [type,method]=e.to.slice(4).split('#');
        const kind=types.find(([re])=>re.test(type))?.[1];
        // Reading a field on an already parsed tree does not cross a service boundary.
        if(type==='com.fasterxml.jackson.databind.JsonNode' && method==='path')continue;
        if(!kind){if(!/^(java|javax|kotlin|org\.springframework|org\.aspectj)\./.test(type))gap('unindexed-call',e.to.slice(4));continue;}
        if(kind==='kafka' && publishers.some(p=>p.where===e.where) ||
           kind==='sql' && forwards.some(f=>f.where===e.where && /^(table|pgfn):/.test(f.to)))continue;
        const client=type.split('.').pop()+'.'+method;
        emit(item,e,kind,client,'client-call',kind==='http'?httpHint(node,e,method):undefined);
        gap('unverified-'+kind+'-destination',client);
        continue;
      }
      const next=G.nodes.get(e.to);
      if(!next)continue;
      if(next.repo!==node.repo && root && !pinned.has(next.repo)){
        gap('unverified-library',next.repo);
        if(root.libs?.length)continue;
      }
      if(e.kind==='possible-advice'){
        gap('proxy-activation-unverified','Check bean registration, proxy crossing, pointcut, phase and proceed() with a Spring test.');
        enqueue(e.to,via,{method:next.name,matchedMethod:node.name,phase:e.phase,pointcut:clip(e.pointcut),where:clip(e.where)});
        continue;
      }
      if(next.known===false && next.legacyId?.includes('#')){
        const [className,op]=next.legacyId.split('#');
        const owner=[...(G.aliases.get(className)||[])].find(id=>G.nodes.get(id)?.repo===next.repo);
        const entities=(G.fwd.get(owner)||[]).filter(x=>x.kind==='repository').map(x=>G.classes.get(x.to)).filter(c=>c?.table);
        if(entities.length===1){
          emit(item,e,'table',entities[0].table,/^(save|delete|update|insert|persist|remove)/i.test(op)?'write':'read');
          gap('inferred-repository-access',next.legacyId);continue;
        }
      }
      enqueue(e.to,via,advice);
    }
  }
  const sources=[...repos].slice(0,12).map(repo=>({repo,sha:CI.load(repo)?.sha}));
  if(repos.size>sources.length)gap('source-preview',repos.size);
  return {methods:visited.size,sources,effects,gaps,staticOnly:true};
}
module.exports={project,httpHint};
