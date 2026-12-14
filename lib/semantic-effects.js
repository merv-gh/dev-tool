// Recompute the display from saved comparison data, without reading a checkout.
const {tokens}=require('./column-lineage');
const identifier=t=>t&&(t.quoted||/^[a-z_][\w$]*$/i.test(t.text));
const name=t=>t.quoted?t.text.slice(1,-1).replaceAll('""','"'):t.word;
function statement(site){
  const sql=site.sql;
  if(!sql||sql.length>12000||sql.endsWith('…'))return;
  const ts=tokens(sql);
  // Merge Spring :name and ?1 placeholders only outside SQL strings/comments.
  // Leave casts (::type), JSON operators and unresolved parameters intact.
  if(site.queryKind)for(let n=0;n<ts.length;n++){
    const t=ts[n],next=ts[n+1];
    if(!next||next.at!==t.at+1)continue;
    let index;
    if(t.text===':'&&identifier(next)){
      const names=site.paramNames||[];
      if(names.includes(next.text)&&names.indexOf(next.text)===names.lastIndexOf(next.text))index=names.indexOf(next.text)+1;
    }else if(t.text==='?'&&/^\d$/.test(next.text)){
      const digits=/^\d+/.exec(sql.slice(next.at))[0];
      index=Number(digits);
      ts.splice(n+1,digits.length);t.text+=digits;
    }else continue;
    if(t.text===':'){t.text+=next.text;ts.splice(n+1,1);}
    if(index)t.argument=site.inputs?.['Argument '+index];
  }
  if(ts.at(-1)?.text===';')ts.pop();
  if(!ts.length||ts.some(t=>t.text===';'||t.text==='$' || t.text==='['))return;
  const op=ts[0].word;
  let i=op==='update'?1:op==='insert'&&ts[1]?.word==='into'?2:op==='delete'&&ts[1]?.word==='from'?2:op==='select'?ts.findIndex(t=>t.word==='from')+1:0;
  if(!i||!identifier(ts[i]))return;
  let table=name(ts[i++]);
  if(ts[i]?.text==='.'&&identifier(ts[i+1])){table+='.'+name(ts[i+1]);i+=2;}
  if(ts[i]?.text==='('&&op!=='insert')return;
  const args=site.inputs||{},out={op,table,fields:new Map(),bindings:new Map(),mentions:new Set(),functions:new Set()};
  let depth=0,parameter=0;
  for(let n=0;n<ts.length;n++){
    const t=ts[n];
    if(t.text===')')depth--;
    if(depth<0)return;
    t.depth=depth;
    if(t.text==='(')depth++;
    if(identifier(t)){
      out.mentions.add(name(t));
      if(ts[n+1]?.text==='('&&n!==i-1&&!['values','in','where','and','or','not','as','select','returning','set','on','case','when','then','else','exists'].includes(t.word))
        out.functions.add((ts[n-1]?.text==='.'&&identifier(ts[n-2])?name(ts[n-2])+'.':'')+name(t));
    }
    if(t.text==='?')t.bind=++parameter;
  }
  if(depth)return;
  // Do not substitute JSON operators, array/vararg containers or unknown binds.
  const positional=parameter===Object.keys(args).filter(k=>/^Parameter \d+$/.test(k)).length;
  const bound=t=>t.argument??(t.bind&&positional?args['Parameter '+t.bind]:undefined);
  function text(list){
    if(!list.length)return;
    let s='',at=list[0].at;
    for(const t of list){
      s+=sql.slice(at,t.at)+(bound(t)??t.text);
      at=t.at+t.text.length;
    }
    return s;
  }
  function write(field,list){
    out.fields.set(field,text(list));
    out.bindings.set(field,list.map(bound).filter(Boolean));
  }
  const split=(a,b,d)=>{
    const parts=[];
    for(let n=a;n<=b;n++)if(n===b||ts[n].depth===d&&ts[n].text===','){parts.push(ts.slice(a,n));a=n+1;}
    return parts;
  };
  const top=(word,start=i)=>ts.findIndex((t,n)=>n>=start&&!t.depth&&!t.quoted&&t.word===word);
  const where=top('where'),end=top('returning');
  if(where>=0)out.condition=text(ts.slice(where+1,end<0?undefined:end));
  if(op==='update'){
    const set=top('set');
    if(set<0||top('from')>=0)return out;
    for(const part of split(set+1,where>=0?where:end>=0?end:ts.length,0)){
      const eq=part.findIndex(t=>!t.depth&&t.text==='=');
      if((eq===1||eq===3&&part[1].text==='.')&&identifier(part[eq-1])&&part.length>eq+1)
        write(name(part[eq-1]),part.slice(eq+1));
    }
  }else if(op==='insert'&&ts[i]?.text==='('){
    const close=top(')'),values=top('values');
    if(close<i||values!==close+1||ts[values+1]?.text!=='(')return out;
    const last=top(')',values+2);
    if(last<0||last+1<ts.length&&last+1!==end)return out;
    const cols=split(i+1,close,1),vals=split(values+2,last,1);
    if(cols.length===vals.length&&cols.every(c=>c.length===1&&identifier(c[0])))
      cols.forEach(([col],n)=>write(name(col),vals[n]));
  }
  return out;
}
const kinds={'db-write':'Postgres','db-read':'Postgres','kafka-produce':'Kafka','http-egress':'REST'};
function destination(v,stmt){
  if(!v||!kinds[v.type])return;
  const b=v.boundary||{},kind=kinds[v.type];
  const target=kind==='Postgres'?(v.queryKind?[b.schema,b.table].filter(Boolean).join('.'):stmt?.table)||b.table&&[b.schema,b.table].filter(Boolean).join('.'):
    kind==='Kafka'?b.topic||b.topicExpression||v.inputs?.Topic:
    b.path||b.pathExpression?[b.method,(b.host||'')+(b.path||b.pathExpression)].filter(Boolean).join(' '):v.inputs?.URL;
  return {kind,target:target||'Unresolved · '+v.file+':'+v.line};
}
const keys=(a,b)=>new Set([...Object.keys(a||{}),...Object.keys(b||{})]);
// Final outputs exclude ingress, readers, changed predicates and incidental
// method edits. Keep replay deltas separate from static assignment candidates.
function outputs(site,parsed){
  const result=new Map();
  if(!site)return result;
  const inputs=site.inputs||{};
  function add(field,expression,variables=[expression]){
    if(expression==null)return;
    const steps=[],args=[...new Set(variables)];
    if(args.length>1){
      // Independent inputs to one expression are peers, never sequential hops.
      steps.push({kind:'Arguments',value:args.map(v=>{
        const item=Object.hasOwn(site.sources||{},v)&&site.sources[v];
        return item?.expression?v+' = '+item.expression:v;
      }).join(', ')});
    }else for(const variable of args){
      const origin=Object.hasOwn(site.sources||{},variable)&&site.sources[variable];
      if(origin?.expression&&origin.expression!==variable)
        steps.push({value:origin.expression,variable,kind:origin.caller?'Caller':'Assignment'});
      if(variable!==expression)steps.push({value:variable,kind:'Argument'});
    }
    steps.push({value:expression,kind:'Output'});
    result.set(field,steps);
  }
  if(site.type==='db-write'&&parsed&&['insert','update'].includes(parsed.op)){
    for(const [field,expr] of parsed.fields)add(field,expr,parsed.bindings.get(field));
  }
  if(!site.incompleteWrites)for(const w of site.writes||[]){
    const key=w.columnName||w.field;
    if(site.writes.filter(v=>(v.columnName||v.field)===key).length!==1)continue;
    const steps=[];
    if(w.source?.expression)steps.push({value:w.source.expression,kind:'Assignment',write:w.field});
    steps.push({value:w.value,kind:'Setter',write:w.field});
    result.set(key,steps);
  }
  if(site.type==='kafka-produce'||site.type==='http-egress'){
    for(const [key,expr] of Object.entries(inputs)){
      if(site.type==='kafka-produce'?['Key','Value','Record / message','Partition','Timestamp'].includes(key):['Body','Entity','Request / URL','URL'].includes(key))
        add(key,expr);
    }
  }
  return result;
}
function finalFlows(g,index,a,b,left,right){
  const old=outputs(a,left),now=outputs(b,right);
  const start=g.flows.length;
  for(const field of new Set([...old.keys(),...now.keys()])){
    const before=old.get(field),after=now.get(field);
    if(JSON.stringify(before)!==JSON.stringify(after))g.flows.push({field,index,before,after});
  }
  // An endpoint can be introduced or removed without a known payload.
  const site=a||b;
  if(g.flows.length===start&&(!a||!b)&&site.type!=='db-read'&&(left||right)?.op!=='select'){
    const value=site.sql||site.code||site.type;
    const step=[{value,kind:'Site'}];
    g.flows.push({field:site.type==='db-write'?'Write':site.type==='kafka-produce'?'Message':'Request',index,before:a?step:undefined,after:b?step:undefined});
  }
}
function summarize(data){
  const groups=new Map(),evidence=[...data.rows,...data.impacted||[]];
  const group=({kind,target})=>{
    const id=kind+' '+target;
    if(!groups.has(id))groups.set(id,{kind,target,lines:[],refs:[],events:[],queries:[],flows:[]});
    return groups.get(id);
  };
  for(const [index,e] of (data.observations?.events||[]).entries()){
    const [prefix,...rest]=e.key.split(' '),kind={table:'Postgres',kafka:'Kafka',http:'REST'}[prefix];
    if(!kind)continue;
    const g=group({kind,target:rest.join(' ')});
    g.events.push(index);
    const context=e.id+' · event '+e.index;
    const put=(field,a,b,column,final=true)=>{
      g.lines.push({field,a,b,column,context,level:'Observed'});
      if(final)g.flows.push({field,event:index,before:a,after:b,context});
    };
    const prior=g.lines.length;
    if(e.beforeCount!==e.afterCount)put(kind==='Kafka'?'Messages':kind==='REST'?'Requests':'Row changes',String(e.beforeCount),String(e.afterCount));
    for(const k of keys(e.before,e.after)){
      if(e.before[k]===e.after[k])continue;
      const path=k.slice(1).split('/').map(x=>x.replaceAll('~1','/').replaceAll('~0','~'));
      let column;
      if(kind==='Postgres'&&path[0]==='after'&&path.length>1){path.shift();column=path[0];}
      put(path.join('.'),e.before[k],e.after[k],column,kind!=='Postgres'||!k.startsWith('/before/')&&k!=='/before');
    }
    if(prior===g.lines.length)put('Event','Captured','Changed outside visible fields',undefined,false);
  }
  for(const [index,r] of evidence.entries()){
    if(r.category!=='port')continue;
    const sides=[r.before,r.after],sql=sides.map(v=>v?.sql&&statement(v)),dest=sides.map((v,i)=>destination(v,sql[i]));
    for(const key of new Set(dest.filter(Boolean).map(x=>JSON.stringify(x)))){
      const g=group(JSON.parse(key)),[a,b]=sides.map((v,i)=>JSON.stringify(dest[i])===key?v:null);
      const left=a&&sql[0],right=b&&sql[1];
      const level=r.change==='potential'?'Possible':!a?'Added':!b?'Removed':'Source';
      const context=(r.handler||'').split(':')[0].split('.').slice(-2).join('.');
      const prior=g.lines.length;
      g.refs.push(index);
      finalFlows(g,index,a,b,left,right);
      function add(field,x,y,column){
        if((x??undefined)!==(y??undefined))g.lines.push({field,a:x,b:y,level,context,index,column});
      }
      if(g.kind==='Postgres'){
        for(const column of new Set([...(a?.writes||[]),...(b?.writes||[])].map(w=>w.columnName||w.field))){
          const values=v=>v?.writes?.filter(w=>(w.columnName||w.field)===column).map(w=>w.source?.expression||w.value).join(' | ')||undefined;
          const n=g.lines.length;
          add(column+' · entity',values(a),values(b),column);
          if(g.lines.length!==n)g.lines.at(-1).level='Possible';
        }
        add('Statement',left?.op?.toUpperCase(),right?.op?.toUpperCase());
        for(const field of new Set([...left?.fields?.keys()||[],...right?.fields?.keys()||[]])){
          const x=left?.fields.get(field),y=right?.fields.get(field);
          add(field,x,y,field);
          const first=a?.sources?.[x],last=b?.sources?.[y];
          add(field+(first?.caller||last?.caller?' · caller input':' · assignment'),first?.expression,last?.expression,field);
        }
        add('WHERE',left?.condition,right?.condition);
        if(g.lines.length===prior)add('SQL',a?.sql,b?.sql);
      }
      if(g.kind!=='Postgres'||g.lines.length===prior){
        for(const k of keys(a?.inputs,b?.inputs)){
          if(k==='Statement'&&a?.sql&&b?.sql)continue;
          const x=a?.inputs?.[k],y=b?.inputs?.[k];
          add(k,x,y);
          if(g.kind!=='Postgres')add(k+' · source',a?.sources?.[x]?.expression,b?.sources?.[y]?.expression);
        }
      }
      const guards=v=>(v?.frames||[]).flatMap(f=>f.site?.guard?[f.site.guard]:[]).join(' · ')||undefined;
      if(a&&b){
        const owner=v=>v.frames?.find(f=>f.site?.guard)?.name?.split(':')[0].split('.').slice(-2).join('.');
        const n=g.lines.length;
        add('Caller condition',guards(a),guards(b));
        if(g.lines.length!==n){
          const line=g.lines.at(-1);
          line.context=owner(b)||owner(a)||context;
          line.level='Possible';
          if(prior===n&&right?.fields?.size===1){
            line.column=[...right.fields.keys()][0];line.field=line.column+' · caller condition';
          }
        }
      }
      if(prior===g.lines.length)add('Call',a?.code,b?.code);
      if(prior===g.lines.length)add('Order',a?.sourceOrder,b?.sourceOrder);
      if(prior===g.lines.length){
        const code=v=>v?.frames?.find(f=>f.site?.code)?.site.code;
        add('Upstream code',code(a),code(b));
      }
      if(prior===g.lines.length)g.lines.push({field:g.kind==='Postgres'?(a||b).type==='db-read'?'Read':'Write':'Call',a:a&&(a.queryKind||context),b:b&&(b.queryKind||context),level,context,index});
    }
  }
  const order=['Postgres','Kafka','REST'];
  const result=[...groups.values()];
  for(const g of result){
    g.columns=[...new Set(g.lines.map(l=>l.column).filter(Boolean))];
    g.lines.sort((x,y)=>Number(y.level==='Observed')-Number(x.level==='Observed')||
      Number(x.field==='Caller condition')-Number(y.field==='Caller condition'));
    const seen=new Set();
    g.lines=g.lines.filter(line=>{
      if(!/caller condition$/i.test(line.field))return true;
      const key=JSON.stringify([line.field,line.a,line.b,line.context]);
      if(seen.has(key))return false;
      seen.add(key);return true;
    });
    g.related=[];
    const references=side=>{
      const functions=new Set(),handlers=new Set();
      for(const index of g.refs){
        const v=evidence[index][side];
        if(!v)continue;
        const parsed=v.sql&&statement(v);
        if(destination(v,parsed)?.target!==g.target)continue;
        if(parsed)g.queries.push({index,side,op:parsed.op,columns:g.columns.filter(c=>parsed.mentions.has(c)),writes:[...parsed.fields.keys()],functions:[...parsed.functions]});
        for(const fn of parsed?.functions||[])functions.add(fn);
        for(const frame of v.frames||[])if(frame.name)handlers.add(frame.name.split(':')[0].split('.').slice(-2).join('.'));
      }
      return {functions:[...functions].sort(),handlers:[...handlers]};
    };
    g.before=references('before');g.after=references('after');
    if(g.kind!=='Postgres')continue;
    for(const [i,v] of (data.sqlContext||[]).entries()){
      if(v.target!==g.target||!g.columns.some(c=>v.columns.includes(c)))continue;
      const parsed=statement(v);
      g.related.push(i);
      if(parsed)for(const side of ['before','after']){
        if(g.refs.some(j=>evidence[j][side]?.sql===v.sql&&evidence[j][side]?.file===v[side]?.file&&evidence[j][side]?.line===v[side]?.line))continue;
        g.queries.push({related:i,side,op:parsed.op,columns:g.columns.filter(c=>v.columns.includes(c)),writes:[...parsed.fields.keys()],functions:[...parsed.functions]});
      }
    }
  }
  return result.sort((a,b)=>order.indexOf(a.kind)-order.indexOf(b.kind)||Number(!!b.events.length)-Number(!!a.events.length)||a.target.localeCompare(b.target));
}
function branches(data){
  if(data.snapshots.length!==2)return [];
  return ['before','after'].map((side,i)=>{
    const saved=data.versions?.[i];
    // Views saved before branch inventories can only show their retained sites.
    const rows=saved?.rows||[...data.rows,...data.impacted||[]].filter(r=>r.category==='port'&&r[side])
      .map(r=>({category:'port',handler:r.handler,change:'detected',after:r[side]}));
    return {groups:summarize({rows}),...(!saved?{rows,partial:true}:{})};
  });
}
module.exports={summarize,statement,destination,branches};
