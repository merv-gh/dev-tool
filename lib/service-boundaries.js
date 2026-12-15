// Service-wide inventory. Enumerate direct sites once, including library
// candidates. A path from a particular entry is a separate investigation.
const path=require('node:path');
const CI=require('./codeindex'),A=require('./access');
const {digest}=require('./scenario-package');
const clock=()=>performance.now();
const elapsed=start=>Math.round((clock()-start)*100)/100;
const store=()=>require('./durable-private-store').create(A.scopedDirectory(path.join(require('./config').HOME,'boundary-snapshots')),32*1024*1024);
const sortKey=r=>JSON.stringify([r.kind,r.target,r.repo,r.where,r.method,r.source,r.db,r.cluster,r.service]);
const clean=v=>String(v||'').replace(/[?#].*$/,'').slice(0,320);
function native(graph,add,gap){
  for(const g of graph.gaps)if(!g.repo||graph.keys.includes(g.repo))gap(g.kind);
  for(const n of graph.nodes.values()){
    if(n.kind!=='method'||n.test||!graph.keys.includes(n.repo))continue;
    const site=(e,kind,target)=>{
      if(!target)gap('unresolved-'+kind);
      add({kind,target:clean(target)||'unresolved',method:n.legacyId,repo:n.repo,where:e.where||n.file+':'+n.line,source:'native'});
    };
    if(n.annos?.includes('Scheduled'))site({},'scheduled',n.legacyId);
    for(const e of graph.rev.get(n.id)||[]){
      if(e.kind==='handler'&&e.from.startsWith('endpoint:'))site(e,'http-ingress',e.from.slice(9));
      if(e.kind==='produced-by'&&e.from.startsWith('topic:'))site(e,'kafka-produce',e.from.slice(6));
    }
    const edges=graph.fwd.get(n.id)||[];
    for(const e of edges){
      const target=graph.nodes.get(e.to)?.legacyId||e.to;
      if(e.kind==='consumes'&&target.startsWith('topic:'))site(e,'kafka-consume',target.slice(6));
      else if(target.startsWith('endpoint:'))site(e,'http-egress',target.slice(9));
      else if(/^(table|pgfn|es):/.test(target))site(e,(target.startsWith('es:')?'es-':'db-')+e.kind,target.split(':').slice(1).join(':'));
      else if(e.kind==='possible-advice')site(e,'possible-advice',target);
      else if(/^ext:.*(RestTemplate|RestOperations|WebClient|RestClient|HttpClient)#/.test(target))
        site(e,'http-egress',require('./change-effects').httpHint(n,e,target.split('#')[1]));
      else if(/^ext:.*(KafkaTemplate|KafkaOperations|KafkaProducer)#send/.test(target)&&
          !(graph.rev.get(n.id)||[]).some(x=>x.kind==='produced-by'&&x.where===e.where))site(e,'kafka-produce',null);
    }
  }
}
// Hash only the indexed source line. A same-destination payload change
// should be visible without exposing code or reading a file per site.
function fingerprints(rows,gap){
  const files=new Map();
  for(const r of rows){
    if(r.source!=='native'||!r.where)continue;
    const match=/^(.+):(\d+)$/.exec(r.where);
    if(!match)continue;
    const [,file,line]=match,key=JSON.stringify([r.repo,file]);
    if(!files.has(key))files.set(key,{repo:r.repo,file,sites:[]});
    files.get(key).sites.push({r,line:Number(line)});
  }
  for(const {repo,file,sites} of files.values()){
    try{
      const lines=CI.read(repo,file,{expected_source_digest:CI.load(repo).sourceDigest,to:Number.MAX_SAFE_INTEGER}).text.split('\n');
      for(const {r,line} of sites){
        if(!lines[line-1])gap('source-line-unavailable');
        else r.siteDigest=digest(lines[line-1].replace(/^ *\d+  /,'').trim());
      }
    }catch(error){
      require('./execution').check();
      if(error.code==='DT_SOURCE_CHANGED')throw error;
      gap('source-line-unavailable');
    }
  }
}
function port(p,source){
  const b=p.boundary||{},where=p.handler||p;
  const table=b.table && (b.schema&&!b.table.includes('.')?b.schema+'.'+b.table:b.table);
  const target=b.topic||table||b.relation||b.destination||b.target||[b.method,b.host,b.path].filter(Boolean).join(' ')||b.target_service||b.name||p.name||p.id;
  return {kind:p.portType||p.type,target:clean(target),...(b.db?{db:clean(b.db)}:{}),...(b.cluster?{cluster:clean(b.cluster)}:{}),
    ...(b.target_service?{service:clean(b.target_service)}:{}),repo:p.repo||where.repo,where:where.file?where.file+':'+(where.line||1):undefined,source,certainty:p.certainty||p.evidence?.origin};
}
async function scan(a,log=()=>{}){
  const start=clock(),timings={};
  if([a.workspace,a.repo,a.service].filter(Boolean).length!==1)throw Error('Choose exactly one workspace, repo or service');
  if(a.env)A.checkEnv(a.env);
  const passport=a.service?require('./passport').load(a.service,{env:a.env}):null;
  // A passport may predate the code index or record a failed fetch. Only join
  // a subsequently indexed checkout when its commit matches the passport.
  let pin=passport?.codeIndex;
  const origin=passport?.repo;
  if(typeof pin!=='string'||pin.startsWith('work/')||!CI.selectMetadata(pin).includes(pin))pin=null;
  if(pin && origin?.sha && CI.metadata(pin)?.sha!==origin.sha)pin=null;
  if(!pin && origin?.project && origin.repo && origin.sha){
    const alias=origin.project+'/'+origin.repo;
    if(!alias.startsWith('work/') && CI.selectMetadata(alias).includes(alias)){
      const index=CI.metadata(alias);
      if(index?.sha===origin.sha)pin=index.revisionKey||alias;
    }
  }
  const passportOnly=!!passport&&!pin;
  const key=a.workspace?'work/'+a.workspace:a.repo||pin||(passportOnly?'passport/'+a.service:null);
  if(!key||!a.workspace&&!passportOnly&&(!CI.select(key).includes(key)||key.startsWith('work/')))throw Error('Expected an indexed service or exact repository key. Use workspace for checkouts.');
  const analysis=a.workspace?await require('./workspace-analysis').prepare(a.workspace,{joern:a.joern,log}):null;
  const keys=passportOnly?[]:CI.withLibraries([key]),indices=keys.map(k=>CI.load(k));
  if(!indices[0]&&!passportOnly)throw Error('Missing source index');
  const revisions=indices.map(i=>({repo:i.key,sha:i.sha,digest:i.sourceDigest}));
  timings.prepareMs=elapsed(start);
  const sem=require('./semantic-code'),revisionSet=analysis?.revisionSet;
  const selected=passportOnly?[]:revisionSet?sem.resolve({revisionSet}):sem.resolve({repo:key}).filter(m=>m.sourceDigest===indices[0].sourceDigest&&m.sha===indices[0].sha);
  if(selected.length)A.checkTool('semantic_query');
  if(a.joern&&!selected.length)throw Error('No matching Joern revision. Use a workspace to prepare it.');
  const signature=digest([3,key,a.service,a.env,revisions,selected.map(m=>m.id),passport?.effective,indices.map(i=>i.builtAt)]);
  const cache=store();
  const prior=a.compare?cache.read(a.compare):null;
  if(a.compare&&(!prior||prior.key!==key||prior.service!==a.service||prior.env!==a.env))throw Error('Comparison snapshot unavailable for this service');
  let snapshot=cache.read(signature);
  const hit=!!snapshot;
  if(!hit){
    const rows=new Map(),gaps=new Set(),gap=kind=>gaps.add(kind);
    const add=r=>rows.set(sortKey(r),r);
    const graphStart=clock();
    if(passportOnly)gap('missing-code-index');
    else native(require('./impact').load({repos:key}),add,gap);
    for(const i of indices){
      const graph=i.impact_();
      for(const d of graph.app?.dependencies?.internal||[]){
        add({kind:'internal-library',target:[d.artifactId,d.version].filter(Boolean).join('@'),repo:i.key,source:'native'});
        if(!i.libs?.some(l=>l.artifactId===d.artifactId))gap('missing-library');
      }
    }
    for(const i of indices)for(const l of i.libs||[]){
      if(!keys.includes(l.index))gap('missing-library');
      add({kind:'internal-library',target:[l.artifactId,l.version].filter(Boolean).join('@'),repo:i.key,source:'native'});
    }
    for(const p of passport?.effective?.ports||[])add(port(p,'passport'));
    fingerprints(rows.values(),gap);
    timings.nativeMs=elapsed(graphStart);
    const semanticStart=clock();
    if(selected.length){
      let cursor;
      do{
        const page=await require('./tools').call('semantic_query',{operation:'ports',analyses:selected.map(m=>m.id),limit:200,...(cursor?{cursor}:{})},{source:'service-boundaries'});
        if(!Array.isArray(page.results))throw Error('Incomplete semantic port analysis');
        if(page.truncated)gap('semantic-truncation');
        for(const p of page.results)add(port(p,p.certainty==='candidate'?'joern':'passport'));
        for(const g of page.gaps||[])gap(g.kind);
        cursor=page.nextCursor;
      }while(cursor);
    }
    timings.joernMs=elapsed(semanticStart);
    snapshot={key,service:a.service,env:a.env,rows:[...rows].sort(([x],[y])=>x.localeCompare(y)).map(([,r])=>r),gaps:[...gaps]};
    cache.write(signature,snapshot);
  }
  const counts={};
  for(const r of snapshot.rows)counts[r.kind]=(counts[r.kind]||0)+1;
  let rows=snapshot.rows;
  if(prior){
    const old=new Map(prior.rows.map(r=>[sortKey(r),r])),now=new Set(rows.map(sortKey));
    rows=[...rows.filter(r=>!old.has(sortKey(r))).map(r=>({...r,change:'added'})),
      ...rows.filter(r=>old.has(sortKey(r))&&old.get(sortKey(r)).siteDigest!==r.siteDigest).map(r=>({...r,change:'modified'})),
      ...prior.rows.filter(r=>!now.has(sortKey(r))).map(r=>({...r,change:'removed'}))];
  }
  if(a.kind)rows=rows.filter(r=>r.kind===a.kind);
  const offset=a.offset||0,limit=a.limit||30;
  if((offset||a.snapshot)&&a.snapshot!==signature)throw Error('Supply the current snapshot to continue paging');
  const end=offset+limit;
  const items=rows.slice(offset,end).map(({siteDigest,...item})=>item);
  return {snapshot:signature,revisions,joern:selected.map(m=>m.id),revisionSet,counts,inventorySize:snapshot.rows.length,
    staticOnly:true,scope:'Indexed sites including possible library effects. Verify reachability with change_investigate.',
    libraryRequests:analysis?.libraryRequests||[],warnings:analysis?.warnings||[],gaps:snapshot.gaps,compare:a.compare,total:rows.length,items,nextOffset:end<rows.length?end:null,
    cacheHit:hit,timings:{...timings,totalMs:elapsed(start)}};
}
module.exports={scan,port};
