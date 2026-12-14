// Interleave callees at their invocation, retaining file-relative source lines.
// Shared targets and cycles link to the first expansion instead of recursing.
(function(root){
  'use strict';
  const identity=m=>JSON.stringify([m.repo,m.file,m.name]);
  function fallback(rows){
    const map=new Map();
    for(const [index,row] of rows.entries()){
      const site=row.after;
      if(row.category!=='port'||!site)continue;
      let previous;
      const path=site.frames?.length?site.frames:[{...site,name:row.handler}];
      for(const f of path){
        const id=identity(f);
        if(!map.has(id))map.set(id,{...f,id,entry:!!f.entry,ports:[],calls:[],fragments:[]});
        const m=map.get(id);
        if(previous)previous.method.calls.push({line:previous.line,target:id});
        if(f.call)m.fragments.push({line:f.line,code:f.call});
        if(f.site)m.fragments.push({line:f.site.line,code:f.site.guard||f.site.code,kind:f.site.category});
        m.fragments.push(...f.excerpts||[]);
        previous={method:m,line:f.line};
      }
      previous.method.ports.push(index);
    }
    return {methods:[...map.values()],limited:true,excerpts:true};
  }
  function model(listing,rows,groups){
    const info=listing||fallback(rows);
    const methods=new Map(),ids=new Map(),incoming=new Set();
    const flows=new Map(),totals=new Set();
    for(const g of groups)for(const flow of g.flows||[]){
      if(flow.index==null||!flow.after)continue;
      if(!flows.has(flow.index))flows.set(flow.index,[]);
      flows.get(flow.index).push({field:flow.field,steps:flow.after.map(s=>s.value)});
    }
    for(const m of info.methods){
      let key=identity(m);
      if(methods.has(key))key+='@'+m.line;
      ids.set(m.id,key);
      methods.set(key,{...m,linesByNumber:new Map(),key});
    }
    function line(m,n){
      if(!m.linesByNumber.has(n))m.linesByNumber.set(n,{n,text:'',effects:[],targets:new Map()});
      return m.linesByNumber.get(n);
    }
    for(const m of methods.values()){
      for(const [i,s] of (m.lines||[]).entries())line(m,m.line+i).text=s;
      for(const f of m.fragments||[]){
        const l=line(m,f.line);
        if(f.code&&l.text.length<f.code.length)l.text=f.code;
        if(f.kind==='guard'||f.category==='guard')l.tag='IF';
      }
      for(const c of m.calls){
        const target=ids.get(c.target);
        if(!target)continue;
        incoming.add(target);
        line(m,c.line).targets.set(target,c.callback);
      }
      for(const i of m.ports){
        const site=rows[i]?.after;
        if(!site)continue;
        const b=site.boundary||{},group=groups.find(g=>g.refs.includes(i));
        const tag=({'db-read':'READ','db-write':'WRITE','kafka-produce':'KAFKA','http-egress':'REST','kafka-consume':'IN','http-ingress':'IN',scheduled:'IN'})[site.type]||'PORT';
        const destination=group?.target||[b.method,b.path||b.topic||b.pattern||b.operation].filter(Boolean).join(' ')||site.type;
        const l=line(m,site.line);
        if(!l.text)l.text=site.code||site.sql||destination;
        const values=flows.get(i)||[];
        l.effects.push({tag,destination,values,site});
        for(const w of site.writes||[]){
          const setter=line(m,w.line);
          if(!setter.text)setter.text=w.code||w.value||'';
          setter.tag='SET';
        }
        if(['WRITE','REST','KAFKA'].includes(tag)){
          if(values.length)for(const v of values)totals.add(tag+' · '+destination+' · '+v.field+' ← '+v.steps.join(' → '));
          else totals.add(tag+' · '+destination+' · value unresolved');
        }
      }
      m.body=[...m.linesByNumber.values()].sort((a,b)=>a.n-b.n);
    }
    const keys=[...methods.keys()];
    return {methods,roots:[...keys.filter(k=>methods.get(k).entry),...keys.filter(k=>!incoming.has(k))],totals,excerpts:info.excerpts,limited:info.limited};
  }
  function render({before,after,escape:E,diffLines,links,meta,literals}){
    const seen=new Map(),single=!before,all=[before,after].filter(Boolean);
    const keys=new Set([...all.flatMap(m=>m.roots),...all.flatMap(m=>[...m.methods.keys()])]);
    const unique=(a,b)=>[...new Set([...a,...b])];
    const short=m=>m.name?.split(':')[0].split('.').slice(-2).join('.')||m.file;
    function anchor(m,l){
      if(!l)return '<span></span>';
      const url=links({...m,line:l.n},meta)[0]?.[1];
      return url?'<a target="_blank" rel="noopener noreferrer" href="'+E(url)+'">'+E(l.n)+'</a>':'<span>'+E(l.n)+'</span>';
    }
    const statement=l=>l.text;
    const label=e=>e.tag+' · '+e.destination;
    const value=e=>e.values.map(v=>v.steps.join(' → ')+' → '+v.field);
    const effectKey=l=>JSON.stringify([l.effects.map(e=>[label(e),value(e),e.site.sql]),[...l.targets].sort()]);
    function emit(a,b,x,y){
      const l=y||x,op=single?'':!x?'+':!y?'−':'';
      const tag=l.effects[0]?.tag||l.tag||(/^\s*(return|throw)\b/.test(l.text)?'EXIT':/^\s*if\s*\(/.test(l.text)?'IF':l.targets.size?'CALL':'');
      const color=op==='+'?'plus':op?'minus':l.effects.length?'effect':'';
      let html='<div class="cl-row '+color+'"><span class="cl-tag">'+E(tag)+'</span>'+(single?'':anchor(a,x))+anchor(b,y)+'<span>'+op+'</span><code>'+E(l.text)+'</code></div>';
      for(const [i,e] of l.effects.entries()){
        const match=x&&y?x.effects[i]:null;
        const item={before:match?.site||(!y?e.site:null),after:y?e.site:null};
        html+='<div class="cl-note '+color+'"><strong>'+E(label(e))+'</strong>'+
          value(e).map(s=>'<code>'+E(s)+'</code>').join('')+literals(item)+'</div>';
      }
      return html;
    }
    function walk(key,depth){
      const a=before?.methods.get(key),b=after.methods.get(key),m=b||a;
      if(!m)return '';
      if(seen.has(key))return '<button class="cl-ref" data-jump="'+seen.get(key)+'">↳ '+E(short(m))+' · jump to listing</button>';
      if(depth>32)return '<div class="key">Depth limit · '+E(short(m))+' appears separately</div>';
      const id='cl-method-'+seen.size;seen.set(key,id);
      const old=a?.body||[],now=b?.body||[];
      const ops=single?now.map((_,i)=>({b:i+1})):diffLines(old.length?old.map(statement).join('\n'):null,now.length?now.map(statement).join('\n'):null).ops;
      let body='';
      for(const op of ops){
        const x=old[op.a-1],y=now[op.b-1];
        if(!x&&!y)continue;
        if(x&&y&&effectKey(x)!==effectKey(y)){
          body+=emit(a,b,x,null)+emit(a,b,null,y);
        }else body+=emit(a,b,x,y);
        for(const t of unique(x?[...x.targets.keys()]:[],y?[...y.targets.keys()]:[])){
          if(!y&&b&&b.body.some(l=>l.targets.has(t)))continue;
          if(x?.targets.get(t)||y?.targets.get(t))body+='<div class="key">Possible callback</div>';
          body+=walk(t,depth+1);
        }
      }
      const badge=single?'':!a?' +':!b?' −':'';
      return '<details class="cl-method" id="'+id+'" open style="--level:'+Math.min(8,depth)+'"><summary><b>'+E(badge+' '+short(m))+'</b> <span>'+E(m.repo+' / '+m.file)+'</span></summary>'+body+'</details>';
    }
    const body=[...keys].map(k=>seen.has(k)?'':walk(k,0)).join('');
    const totals=unique(before?.totals||[],after.totals);
    const footer=totals.map(s=>{
      const op=single?'':!before.totals.has(s)?'+':!after.totals.has(s)?'−':'';
      return '<div class="cl-total '+(op==='+'?'plus':op?'minus':'')+'"><code>'+E(op+' '+s)+'</code></div>';
    }).join('');
    const limits=[all.some(x=>x.excerpts)?'Some methods use retained excerpts.':'',all.some(x=>x.limited)?'Partial graph. Some paths are omitted.':''].filter(Boolean).join(' ');
    return '<p class="key">Static calls in source order. Shared methods appear once. '+E(limits)+'</p>'+
      '<div class="cl-code'+(single?' single':'')+'">'+body+'</div><h2 id="cl-outputs">Output destinations and values</h2>'+
      '<p class="key">Candidate writes, sends and requests. Execution requires replay evidence.</p>'+(footer||'<p>No retained outbound effects.</p>');
  }
  if(typeof module!=='undefined')module.exports={model,render};
  else root.DTListing={model,render};
})(globalThis);
