// Plan against one workspace revision. No generated file is installed or run.
const fs=require('node:fs'),path=require('node:path');
const W=require('./workspace'),F=require('./flows'),CI=require('./codeindex'),TD=require('./testdata');
const simple=t=>t?.split('.').pop();
const compact=s=>String(s).replace(/[\r\n\u2028\u2029]+/g,' ').replace(/\\u/g,'/u');
const key=m=>m.name.split(':')[0].replace(/\.([^.]+)$/,'#$1');
const ref=m=>({repo:m.repo,file:m.file,line:m.line});
const unique=items=>[...new Set(items)];
async function projection(revisionSet,entries,warnings,selected){
  const [a,...others]=require('./semantic-code').resolve({revisionSet});
  if(!a||others.length)throw Error('Expected one composite Java graph');
  const methods=new Map();
  let offset=0;
  do{
    const page=await require('./semantic-query').query({operation:'snapshot',testSuggestions:true,offset},[{...a,ports:[]}]);
    const listing=page.listings[0];
    if(listing.limited||page.truncated)warnings.push('Joern projection or method traversal limited');
    for(const m of listing.methods){
      const sites=m.ports.map(i=>{
        const {frames,...site}=page.rows[i].after;
        return site;
      });
      for(const s of sites){
        const kind=({'http-ingress':'http','kafka-consume':'kafka',scheduled:'scheduled'})[s.type];
        if(!kind)continue;
        const b=s.boundary||{},method=key(m);
        const entry=kind==='http'?[b.method,b.path].filter(Boolean).join(' '):kind+' '+(b.topic||b.pattern||method);
        const found=entries.filter(e=>e.method===method&&e.file===m.file);
        if(found.length)for(const e of found)e.joern=true;
        else entries.push({...ref(m),entry,kind,method,joern:true,projectionOnly:true});
      }
      if(selected){
        const old=methods.get(m.id);
        methods.set(m.id,{...m,sites:[...old?.sites||[],...sites]});
      }
    }
    offset=page.nextOffset;
  }while(offset!=null);
  return methods;
}
// Map only directly forwarded arguments. Never equate two parameters just
// because their names coincide in distant methods.
function trace(methods,entry){
  const roots=[...methods.values()].filter(m=>key(m)===entry.method&&m.file===entry.file);
  if(roots.length!==1)return null;
  const root=roots[0],queue=[{m:root,bindings:Object.fromEntries((root.params||[]).map(p=>[p.name,p.name]))}];
  const seen=new Set(),guards=[],effects=[],chain=[];
  let limited=false;
  for(const {m,bindings} of queue){
    if(seen.has(m.id))continue;
    seen.add(m.id);
    chain.push({...ref(m),method:key(m)});
    for(const f of m.fragments)if(f.kind==='guard')guards.push({...ref(m),line:f.line,method:key(m),condition:f.code,control:f.control,bindings,source:'joern'});
    for(const site of m.sites)if(['kafka-produce','db-write','http-egress','db-read'].includes(site.type)){
      const [group]=require('./semantic-effects').summarize({rows:[{category:'port',after:site,change:'detected',handler:key(m)}]});
      effects.push({...ref(site),type:site.type,destination:group?.target,sql:site.sql,values:group?.flows.map(f=>({field:f.field,steps:f.after?.map(s=>s.value)}))});
    }
    for(const c of m.calls){
      const child=methods.get(c.target);
      if(!child){limited=true;continue;}
      const next={};
      for(const p of child.params||[]){
        const arg=c.args?.find(a=>a.index===p.index)?.code;
        if(!c.callback&&Object.hasOwn(bindings,arg))next[p.name]=bindings[arg];
      }
      queue.push({m:child,bindings:next});
    }
  }
  return {chain,guards,effects,limited};
}
function sourceGuards(workspace,flow){
  const guards=[],classes=require('./impact').loadLegacy({repos:W.keys(workspace)}).classes;
  for(const node of flow.chain){
    const [owner,name]=node.method.split('#'),cls=classes.get(owner),method=cls?.methods.find(m=>m.name===name);
    if(!method||!cls.repo)continue;
    const source=fs.readFileSync(path.join(CI.load(cls.repo).root,cls.file),'utf8');
    const body=TD.noComments(source.split('\n').slice(method.startLine-1,method.endLine).join('\n'));
    for(const match of body.matchAll(/\b(if|while|switch)\s*\(/g)){
      let d=1,i=match.index+match[0].length,end=i;
      while(end<body.length&&d){if(body[end]==='(')d++;if(body[end]===')')d--;end++;}
      if(d)continue;
      guards.push({method:node.method,repo:cls.repo,file:cls.file,line:method.startLine+body.slice(0,i).split('\n').length-1,
        condition:body.slice(i,end-1),control:match[1],source:'source heuristic',bindings:node.method===flow.method?Object.fromEntries(method.params.map(p=>[p.name,p.name])):{}});
    }
  }
  return guards;
}
function fieldType(workspace,type,field){
  const matches=[];
  for(const k of W.keys(workspace)){
    const ix=CI.load(k);
    for(const c of ix.graph_().classes)if(!c.test&&c.name===simple(type)){
      const shape=TD.shape(fs.readFileSync(path.join(ix.root,c.file),'utf8'),c);
      const f=[...shape?.components||[],...shape?.fields||[]].find(f=>f.name===field);
      if(f)matches.push(f.type);
    }
  }
  return matches.length===1?matches[0]:null;
}
function candidates(type,op,rhs){
  type=simple(type);
  if(!op&&/^(boolean|Boolean)$/.test(type))return ['true','false'];
  if(['==','!='].includes(op)&&rhs==='null'&&!/^(byte|int|long|double|short|char|boolean|float)$/.test(type||'')&&type)return ['null',null];
  if(type==='String'&&op==='equals'&&/^"[^"\\]*"$/.test(rhs))return [rhs,rhs==='"other"'?'"different"':'"other"'];
  if(!/^(Integer|int|Long|long)$/.test(type)||!/^[-+]?\d+[Ll]?$/.test(rhs))return;
  const n=BigInt(rhs.replace(/[Ll]$/,'')),long=/long/i.test(type);
  const values=({'<':[n-1n,n],'<=':[n,n+1n],'>':[n+1n,n],'>=':[n,n-1n],'==':[n,n+1n],'!=':[n+1n,n]})[op];
  if(values?.every(v=>BigInt.asIntN(long?64:32,v)===v))return values.map(x=>String(x)+(long?'L':''));
}
function solve(guard,inputs,lookup){
  let s=guard.condition.trim().replace(/^if\s*\((.*)\)$/s,'$1');
  const equals=s.match(/^("[^"]*")\.equals\((.+)\)$/);
  if(equals)s=equals[2]+' equals '+equals[1];
  const match=s.match(/^(!?)(\w+)(?:\.(\w+)(?:\(\))?)?(?:\s*(==|!=|<=|>=|<|>|equals)\s*(.+))?$/);
  if(!match)return;
  const [,neg,name,prop,op,rhs]=match;
  const index=inputs.findIndex(i=>i.name===guard.bindings[name]);
  if(index<0||neg&&op)return;
  const input=inputs[index],field=prop?.replace(/^(?:get|is)([A-Z])/,(_,c)=>c.toLowerCase());
  if(field&&!/^TestData\.\w+\(\)$/.test(input.expr))return;
  const values=candidates(field?lookup(input.type,field):input.type,op,rhs);
  if(!values)return;
  if(neg)values.reverse();
  return values.map((value,i)=>({outcome:i===0,index,field,value,expression:value===null?input.expr:field?'TestData.with('+input.expr+', "'+field+'", '+value+')':value}));
}

function interactions(draft){
  const checks=[];
  for(const comment of draft.then){
    const hit=comment.match(/^\/\/ verify\((\w+)\)\.(\w+)\(/);
    if(!hit)continue;
    const [,mock,method]=hit;
    if(!/^(?:save|insert|delete|update|execute|persist|send|publish|post|put|patch|exchange|request|emit|remove)/.test(method))continue;
    const topic=comment.match(/\.send\(eq\("([\w.-]+)"\)/)?.[1];
    const invoked='i.getMethod().getName().equals("'+method+'")';
    const predicate=invoked+(topic?' && "'+topic+'".equals(i.getArgument(0))':'');
    const condition=p=>'mockingDetails('+mock+').getInvocations().stream().anyMatch(i -> '+p+')';
    checks.push({mock,method,topic,positive:'org.junit.jupiter.api.Assertions.assertTrue('+condition(predicate)+', "'+mock+'.'+method+'");',
      negative:'org.junit.jupiter.api.Assertions.assertFalse('+condition(invoked)+', "Unexpected '+mock+'.'+method+'");'});
  }
  return checks;
}
// An untransformed accessor on a locally constructed event can be checked
// against the same object. Avoid evaluating arbitrary source expressions.
function payloadChecks(body,draft,checks){
  if(draft.web)return;
  for(const match of body.matchAll(/\b(\w+)\.send\(\s*"([\w.-]+)"\s*,\s*(\w+)\.(\w+)\(\)\s*\)/g)){
    const [,mock,topic,variable,accessor]=match;
    const i=draft.inputs.findIndex(p=>p.name===variable);
    const check=checks.find(c=>c.mock===mock&&c.method==='send'&&c.topic===topic);
    if(!check||i<0||!/^TestData\.\w+\(\)$/.test(draft.inputs[i].expr))continue;
    if(check.payload!==undefined){check.payload=null;continue;}
    check.payload={index:i,accessor};
  }
}
// For consecutive early exits, reaching decision N requires falsifying
// decisions 1..N-1. Do not combine assignments to the same field.
function earlyReturns(body,draft,guards,lookup){
  if(!guards.length)return;
  const normalized=s=>s.replace(/\s/g,'');
  let remaining=body.slice(body.indexOf('{')+1);
  const cases=[],pass=[],keys=new Set();
  for(const [index,g] of guards.entries()){
    const match=draft.web
      ? remaining.match(/^\s*if\s*\(([^;{}]+?)\)\s*\{?\s*return\s+ResponseEntity\.badRequest\(\)\.build\(\);\s*\}?/)
      : remaining.match(/^\s*if\s*\(([^;{}]+)\)\s*(?:\{\s*return\s*;\s*\}|return\s*;)/);
    if(!match||g.method!==draft.flow.method||normalized(match[1])!==normalized(g.condition))return;
    const pair=solve(g,draft.inputs,lookup);
    if(!pair)return;
    const [yes,no]=pair,key=yes.index+'.'+(yes.field||'');
    if(keys.has(key))return;
    keys.add(key);
    cases.push({name:'guard'+(index+1)+'True',guard:index,outcome:true,overrides:[...pass,yes],
      negative:true,assumption:'Earlier guards pass and '+g.condition+' returns without side effects'});
    pass.push(no);
    remaining=remaining.slice(match[0].length);
  }
  cases.push({name:'allGuardsPass',negative:false,overrides:pass,assumption:'All early return conditions are false. Expect the outbound interactions.'});
  return cases;
}
function outcomes(draft,guards,checks,lookup,body){
  const solved=earlyReturns(body,draft,guards,lookup);
  const cases=solved||[{name:'baseline',assumption:'A valid input reaches the expected outputs. Review each interaction against the business contract.'}];
  if(!solved)for(const [index,g] of guards.entries()){
    const pair=solve(g,draft.inputs,lookup);
    for(const outcome of [true,false]){
      const value=pair?.find(c=>c.outcome===outcome);
      cases.push({name:'guard'+(index+1)+(outcome?'True':'False'),guard:index,outcome,
        assumption:g.condition+' is '+outcome,overrides:value?[value]:[],
        todo:value?'Confirm the expected effects and response on this branch':'Construct an input and preconditions for this branch'});
    }
  }
  for(const c of cases){
    if(!checks.length&&!draft.web)c.todo ||= 'Specify a response or boundary assertion';
    if(draft.inputs.some(x=>/^null\b/.test(x.expr))||draft.call.includes('.content("{}")'))c.todo ||= 'Supply missing request values';
    if(c.overrides?.some(x=>x.value===null))c.todo ||= 'Confirm the default value is non-null';
  }
  return cases;
}
function render(draft,cases,checks,effects){
  const blocks=[];
  for(const c of cases){
    const locals=[];
    const call=draft.call.replace(/__dtArg(\d+)__/g,(_,n)=>{
      let expr=draft.inputs[n-1].expr;
      for(const x of c.overrides||[])if(x.index===+n-1&&x.value!==null)
        expr=x.field?'TestData.with('+expr+', "'+x.field+'", '+x.value+')':x.expression;
      if(c.negative||c.todo||!checks.some(check=>check.payload?.index===+n-1))return expr;
      locals.push('var input'+n+' = '+expr+';');
      return 'input'+n;
    });
    const lines=['// Assumption: '+compact(c.assumption)];
    if(c.todo)lines.push('// TODO '+c.todo,'@org.junit.jupiter.api.Disabled("Review branch assumptions")');
    lines.push('@Test','void '+draft.entryMethod.name+'_'+c.name+'() throws Exception {');
    const body=[...draft.given,...locals,c.negative&&draft.web?call.replace('status().is2xxSuccessful()', 'status().isBadRequest()'):call];
    for(const check of checks){
      if(c.todo)body.push('// TODO confirm presence or absence: '+check.positive);
      else {
        body.push(c.negative?check.negative:check.positive);
        if(!c.negative&&check.payload)body.push('verify('+check.mock+').send("'+check.topic+'", input'+(check.payload.index+1)+'.'+check.payload.accessor+'());');
      }
    }
    if(!checks.length)body.push(...draft.then);
    if(c===(cases.find(k=>!k.negative)||cases[0]))for(const effect of effects)body.push('// TODO verify '+compact(effect));
    if(c.negative)body.push('// TODO verify no outbound records, requests or persisted changes for this input.');
    if(c.todo)body.push('org.junit.jupiter.api.Assertions.fail("Complete the branch assertions before enabling");');
    lines.push(...body.join('\n').split('\n').map(l=>'    '+l),'}');
    blocks.push(lines.map(l=>'    '+l).join('\n'));
  }
  return blocks.join('\n\n');
}
function effectNotes(flow,graph){
  const out=flow.out;
  return unique([
    ...graph?.effects.filter(e=>e.type!=='db-read').map(e=>[e.type,e.destination,...e.values?.map(v=>v.field+' from '+v.steps?.join(' -> '))||[]].join(' '))||[],
    ...out.tables.filter(t=>t.access!=='read').map(t=>'persisted row and column values in '+t.table),
    ...out.produces.map(p=>'serialized key and payload on Kafka '+p.topic),
    ...out.http.map(h=>'HTTP method, URL and request body for '+h.call),
    ...(out.possibleAdvice||[]).map(a=>'possible '+a.phase+' advice '+a.advice+' in the full Spring context'),
    ...out.external.map(e=>e.type+'.'+e.call+' arguments and invocation count')
  ]);
}
async function suggest({workspace,target,env,db}){
  const meta=W.checkId(workspace);
  const warnings=[];
  let prepared;
  try{prepared=await require('./workspace-analysis').prepare(workspace);}
  catch(e){
    require('./execution').check();
    warnings.push('Graph preparation incomplete: '+e.message);
    prepared={sourceDigest:W.reindex(workspace).sourceDigest,warnings:[]};
  }
  warnings.push(...prepared.warnings);
  const keys=W.keys(workspace);
  const options={config:F.serviceConfig(meta.path),inventory:true};
  let entries;
  try{entries=F.flows(keys,options);}
  catch(e){
    if(!e.message.startsWith('Ambiguous legacy class'))throw e;
    warnings.push(e.message+' Listing each repository separately.');
    entries=keys.flatMap(key=>F.flows([key],options));
  }
  let methods;
  if(prepared.revisionSet){
    try{
      require('./access').checkTool('semantic_query');
      if(!require('./tools').enabled(require('./config').getTools())({name:'semantic_query',group:'semantic'}))throw Error('semantic_query disabled');
      methods=await projection(prepared.revisionSet,entries,warnings,!!target);
    }catch(e){require('./execution').check();warnings.push('Joern inventory unavailable: '+e.message);}
  }else warnings.push('Joern unavailable. Source heuristics may miss dispatch, advice and control flow.');
  const result={workspace,libraryRequests:prepared.libraryRequests,sourceDigest:prepared.sourceDigest,revisionSet:prepared.revisionSet,entries,warnings:unique(warnings),
    next:entries.length?{tool:'test_suggest',arguments:{workspace,target:entries[0].entry}}:undefined};
  const finish=()=>{
    if(W.reindex(workspace).sourceDigest!==prepared.sourceDigest||JSON.stringify(W.keys(workspace))!==JSON.stringify(keys))throw Error('Workspace changed during suggestions. Retry on the current revision.');
    return result;
  };
  if(!target)return finish();
  const matches=entries.filter(e=>[e.entry,e.method,e.method.split('.').pop(),e.entry+' @ '+e.method].includes(target));
  if(matches.length!==1||matches[0].overloaded||matches[0].projectionOnly){
    result.warnings.push(!matches.length?'No matching entry. Choose an exact entry.':'Ambiguous or Joern-only handler. Supply a signature-specific adapter before generating Java.');
    result.candidates=matches.map(e=>({...e,target:e.entry+' @ '+e.method}));
    if(matches.length)delete result.next;
    return finish();
  }
  const entry=matches[0],graph=methods&&trace(methods,entry);
  result.entry=entry;
  if(!graph&&methods)result.warnings.push('No unique Joern entry match. Using source graph.');
  if(graph?.limited)result.warnings.push('Some Joern targets were unavailable.');
  let preview,context;
  try{
    if(!W.index(workspace).graph_().classes.some(c=>c.test&&c.name==='TestData'))preview=await TD.generate(workspace,{env,db,write:false});
  }catch(e){require('./execution').check();result.warnings.push('Builder preview unavailable: '+e.message);}
  const draft={preview,entry};
  try{context=require('./testgen').flowContext(workspace,entry.entry,draft);}
  catch(e){require('./execution').check();result.warnings.push(e.message);}
  if(!context||entry.file?.endsWith('.kt')){
    result.warnings.push('No safe Java skeleton. Implement the invocation and assertions manually.');
    result.graph=graph;
    return finish();
  }
  if(draft.inferredBody)result.warnings.push('Request map values are samples inferred from key reads. Check routing, required fields and types.');
  const guards=graph?.guards||sourceGuards(workspace,draft.flow);
  if(draft.flow.out.possibleAdvice?.length)result.warnings.push('Advice may run in a complete application context. Check these effects using isolated replay.');
  const checks=interactions(draft),notes=effectNotes(draft.flow,graph);
  const cls=require('./impact').loadLegacy({repos:keys}).classes.get(entry.method.split('#')[0]);
  const body=TD.noComments(fs.readFileSync(path.join(CI.load(cls.repo).root,cls.file),'utf8').split('\n').slice(draft.entryMethod.startLine-1,draft.entryMethod.endLine).join('\n'));
  payloadChecks(body,draft,checks);
  const cases=outcomes(draft,guards,checks,(type,name)=>fieldType(workspace,type,name),body);
  const content=context.skeleton.replace('    __DT_CASES__',()=>render(draft,cases,checks,notes));
  result.plan={chain:graph?.chain||draft.flow.chain,guards,cases,inputs:draft.inputs,checks,effects:graph?.effects||[],boundaries:draft.flow.out,assertions:notes,
    fixtures:preview?.rows,builders:draft.td?.path,scope:'MockMvc or direct listener/job invocation with mocked edges. Assumptions only. No measured coverage or delivery proof.'};
  result.files=[];
  if(preview?.source&&!preview.kept&&content.includes('TestData.'))result.files.push({path:preview.path,content:preview.source,expected_revision:null});
  result.files.push({path:context.test.path,content,expected_revision:null});
  if(context.test.exists)result.warnings.push('Test file exists. Merge the suggested methods into it manually.');
  result.next={tool:'test_run',after:'Review and save the proposed files',arguments:{workspace,tests:context.test.class,coverage:true}};
  return finish();
}
module.exports={suggest,trace,solve};
