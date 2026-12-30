// Both transports use the registry for execution. Browsing only reads cached data.
const path = require('node:path');
const {readJson,safeName,CACHE} = require('./util');
const config = require('./config');
const results = require('./results');
const indexed = new Set(['pg','pgfn','kafka','consul','es','api','svc','docs','site','repo']);
const scoped = new Set(['catalog_sync','pg_table','pg_function','pg_usage','pg_query','kafka_topic',
  'kafka_last','kafka_lag','es_search','es_health','health','consul_service','who_uses',
  'semantic_index','semantic_query','semantic_search','semantic_trace','which_analyses_exist','entry_exits','tla_path']);
const globalTools = new Set(['api_routes','api_request_replay','passport','files_stores','files_list',
  'semantic_capabilities','joern_service','joern_compare']);

function environment(env) {
  if (!env || !config.envNames().includes(env)) throw Error('Select a configured environment');
  return env;
}

function resource(line) {
  const [kind,first,second,third] = line.split(' ',4);
  const base={kind,line};
  if(kind==='pg'||kind==='pgfn'){
    const name=kind==='pgfn'?second.split('(')[0]:second;
    return {...base,db:first,name,key:first+':'+name,type:kind==='pgfn'?'Functions':/\[.*view\]/i.test(line.split(' ~')[0])?'Views':'Tables'};
  }
  if(kind==='api')return {...base,service:first,method:second,name:third,key:[first,second,third].join(' ')};
  if(kind==='docs')return {...base,name:[first,second].join(' '),key:[first,second].join(' ')};
  return {...base,name:first,key:first};
}

async function catalog({env,kind,q='',cursor,generation},tool,signal){
  environment(env);
  if(kind && !indexed.has(kind))throw Error('Unknown catalog kind');
  if(typeof q!=='string')throw Error('Expected catalog search text');
  const query=kind?q+' '+kind+':':q;
  const page=await tool('catalog_search',{env,q:query.trim(),limit:100,
    ...(cursor?{cursor,generation}: {})},signal);
  return {generation:page.generation,cursor:page.nextCursor,gaps:page.gaps,
    items:page.results.map(r=>resource(r.line))};
}

function storage(env){
  const indexer=require('./indexer');
  const {pg,kafka,es,consul,index,confluence}=indexer.status(environment(env));
  return {sources:indexer.WHAT,stats:{index,pg:pg.map(({host,...db})=>db),kafka,es,consul,confluence},
    disk:results.storage()};
}

function cached(item){
  const root=path.join(CACHE,environment(item.env));
  // These snapshots contain the mappings and registration details omitted by the one-line index.
  if(item.kind==='es'){
    const index=readJson(path.join(root,'es',safeName(item.name)+'.json'));
    if(index?.index===item.name)return index;
  }
  if(item.kind==='consul'){
    const snapshot=readJson(path.join(root,'consul.json'));
    if(snapshot?.services && Object.hasOwn(snapshot.services,item.name))
      return {service:item.name,syncedAt:snapshot.syncedAt,...snapshot.services[item.name]};
  }
  if(item.kind==='svc' && /^[a-zA-Z0-9_@-][\w.@-]*$/.test(item.name)){
    const passport=require('./passport').load(item.name);
    if(passport)return require('./redact').clean(passport);
  }
  return item;
}

function output(value,title,render){
  const id=results.referenceId(value?.view || value?.analysisView || value?.traceView);
  const saved=id && results.load(id);
  const view=saved?.kind==='view'?saved.view:Array.isArray(saved?.rows)?'table':'json';
  const data=saved?.kind==='view'?saved.data:view==='table'?{rows:saved.rows}:value;
  if(saved?.truncated)title+=' · truncated';
  return {title,view,html:render(view,data,title)};
}

async function request(input,tool,render,signal){
  const {action,env,name,args={}}=input;
  switch(action){
    case 'environments': return config.envNames();
    case 'storage': return storage(env);
    case 'catalog': return catalog(input,tool,signal);
    case 'inspect': {
      const title=input.title||'Catalog';
      return {title,html:render('json',input.item?cached(input.item):input.data,title)};
    }
    case 'compare': {
      const {item,other}=input;
      if(!indexed.has(item.kind))throw Error('Choose a catalog object');
      const read=async target=>{
        const lines=[];
        let cursor,generation;
        do {
          const page=await catalog({env:target,kind:item.kind,q:item.name,cursor,generation},tool,signal);
          lines.push(...page.items.filter(r=>r.key===item.key).map(r=>r.line));
          cursor=page.cursor;generation=page.generation;
          if(page.gaps?.length && cursor==null && page.items.length>=100)throw Error('Rebuild the index for a complete comparison');
        } while(cursor);
        return lines;
      };
      const title=item.key+' · '+env+' ↔ '+other;
      const [first,last]=await Promise.all([read(env),read(other)]);
      return {title,html:render('list-diff',{first,last,labels:[env,other]},title)};
    }
    case 'panelTool': {
      if(!scoped.has(name)&&!globalTools.has(name))throw Error('Unknown sidebar tool');
      if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Expected tool arguments');
      const params={...args};
      delete params.env;
      if(scoped.has(name))params.env=environment(env);
      const value=await tool(name,params,signal);
      const title=name+(scoped.has(name)?' · '+env:'');
      if(value?.job && ['running','queued'].includes(value.state)){
        // Poll the existing job by ID. Never resubmit the original operation.
        const poll={job:value.job};
        if(name==='passport')poll.service=params.service;
        else if(name!=='catalog_sync')poll.waitMs=10000;
        if(name==='tla_path')Object.assign(poll,value.next?.arguments);
        return {running:true,poll};
      }
      return output(value,title,render);
    }
    default:throw Error('Unknown panel operation');
  }
}
module.exports={request,resource};
