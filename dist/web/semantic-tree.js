// Merge retained call chains only within their common ancestry. The line on
// frame N points to the invocation of N+1, not the declaration of N+1.
(function(root){
  'use strict';
  function build(groups,rows){
    const tree={children:new Map()},unplaced=[];
    function child(parent,key,props){
      if(!parent.children.has(key))parent.children.set(key,{...props,children:new Map(),refs:new Set()});
      return parent.children.get(key);
    }
    for(const g of groups){
      if(!g.refs.length)unplaced.push(g);
      for(const index of g.refs){
        const row=rows[index];
        for(const side of ['before','after']){
          const sink=row[side];
          if(!sink)continue;
          // A topic or table rename has two destination groups. Attach each
          // only to its own side, even when both share one port record.
          const lines=g.lines.filter(l=>l.index===index);
          if(lines.length&&lines.every(l=>l.level===(side==='before'?'Added':'Removed')))continue;
          const path=sink.frames?.length?sink.frames:[{name:row.handler,repo:sink.repo,file:sink.file}];
          let node=tree,parent;
          for(const f of path){
            const key=JSON.stringify([f.repo,f.file,f.name,f.entry]);
            // Distinct invocations in one caller must not overwrite each
            // other. Ordinals are local to the parent and revision.
            let occurrence=0;
            if(parent?.call){
              node.calls??=new Map();
              const k=side+key;
              if(!node.calls.has(k))node.calls.set(k,new Map());
              const calls=node.calls.get(k),where=JSON.stringify([parent.line,parent.column,parent.call]);
              if(!calls.has(where))calls.set(where,calls.size);
              occurrence=calls.get(where);
            }
            node=child(node,key+':'+occurrence,{kind:'method'});
            node[side]=f;
            if(parent)node[side+'Call']=parent;
            node.refs.add(index);
            parent=f;
          }
          const leaf=child(node,'port:'+index+':'+g.kind+':'+g.target,{kind:'effect',group:g,index});
          leaf[side]=sink;
        }
      }
    }
    const position=n=>n.afterCall||n.after||n.beforeCall||n.before;
    function sort(node){
      node.items=[...node.children.values()].sort((a,b)=>{
        const x=position(a),y=position(b);
        return (x.file||'').localeCompare(y.file||'')||(x.line||0)-(y.line||0)||(x.column||0)-(y.column||0);
      });
      for(const item of node.items)sort(item);
      delete node.children;delete node.calls;
    }
    sort(tree);
    return {nodes:tree.items,unplaced};
  }
  function render(groups,rows,all,E,meta,single=false,literals=()=>''){
    const {nodes,unplaced}=build(groups,rows);
    const compact=name=>(name||'Unknown handler').split(':')[0].split('.').slice(-2).join('.');
    const target=g=>'<button class="ft-destination" data-destination="'+all.indexOf(g)+'">'+E(g.kind)+' · '+E(g.target)+' ↗</button>';
    function source(r,line=r?.line){
      if(!line)return '';
      const url=root.DTSourceFlow.links({...r,line},meta)[0]?.[1];
      const title=E(r.repo+' / '+r.file+':'+line);
      return url?'<a href="'+E(url)+'" target="_blank" rel="noopener noreferrer" title="'+title+'">L'+Number(line)+'</a>':'<span title="'+title+'">L'+Number(line)+'</span>';
    }
    function excerpt(x,y,get,paired){
      const a=get(x),b=get(y);
      function row(loc,code,sign){
        if(!code)return '';
        return '<div class="ft-line '+(sign==='+'?'plus':sign?'minus':'')+'">'+source(loc)+'<code>'+E((sign?sign+' ':'')+code)+'</code></div>';
      }
      if(single||a===b||!paired)return row(b?y:x,b||a,'');
      return row(x,a,'−')+row(y,b,'+');
    }
    function effect(n){
      const g=n.group,x=n.before,y=n.after,r=rows[n.index];
      const status=single?'':!r.before?'Added':!r.after?'Removed':!x?'After only':!y?'Before only':r.change==='potential'?'Possible impact':'Changed';
      const changes=g.lines.filter(l=>(!single||l.b!=null)&&l.index===n.index&&!/caller condition$/i.test(l.field)&&l.field!=='Call');
      const observed=g.lines.filter(l=>l.level==='Observed');
      const value=v=>v==null?'—':E(String(v));
      const delta=l=>single?'<div class="ft-delta ft-neutral"><b>'+E(l.field)+'</b> <code>'+value(l.b)+'</code></div>':'<div class="ft-delta"><b>'+E(l.field)+'</b> <code>'+value(l.a)+'</code> → <code>'+value(l.b)+'</code></div>';
      return '<div class="ft-leaf"><div class="ft-effect">'+target(g)+'<small>'+E(status)+'</small></div>'+
        excerpt(x,y,v=>v?.code||v?.sql,!!(x&&y)||!r.before||!r.after)+
        (changes.length?changes.slice(0,3).map(delta).join(''):'')+
        (observed.length?'<div class="ft-replay">Observed at destination'+observed.slice(0,2).map(delta).join('')+'</div>':'')+
        (changes.length>3||observed.length>2?'<small>More fields in destination view</small>':'')+literals(r)+'</div>';
    }
    const snippets=new Map();
    const id=(v,name)=>JSON.stringify([v.repo,v.file,name]);
    for(const row of rows){
      if(!['fact','guard'].includes(row.category))continue;
      const key=id(row.after||row.before,row.handler);
      if(!snippets.has(key))snippets.set(key,[]);
      snippets.get(key).push(row);
    }
    function method(n,depth,repo){
      const x=n.before,y=n.after,f=y||x,entry=f.entry||{},route=[entry.method,entry.path||entry.topic||entry.pattern||entry.topicExpression].filter(Boolean).join(' ');
      const line=f.declarationLine||f.line;
      const owner=f.repo!==repo?'<span class="ft-repo">'+E(f.repo)+'</span>':'';
      const site=v=>v?.guard||v?.code;
      const call=excerpt(n.beforeCall,n.afterCall,v=>v?.call,!!(x&&y));
      const signature=f.name?.split(':').slice(1).join(':')||'';
      const title=compact(f.name)+(f.params!==undefined?'('+f.params+')':signature.includes('(')?signature.slice(signature.indexOf('(')):'');
      const label=f.callback?'Possible callback':single?'':!x?'After path':!y?'Before path':'';
      const parts=n.items.map(c=>({line:(c.afterCall||c.after||c.beforeCall||c.before).line,html:c.kind==='effect'?effect(c):method(c,depth+1,f.repo)}));
      const used=new Set();
      for(const c of n.items){
        for(const v of [c.beforeCall,c.afterCall,c.before,c.after]){
          if(v?.code||v?.call)used.add(v.line+' '+(v.code||v.call));
        }
      }
      const changes=single?(f.excerpts||[]).map(s=>({after:{...f,...s}})):snippets.get(id(f,f.name))||[];
      let count=0;
      for(const r of [...changes,{before:x?.site,after:y?.site}]){
        const loc=r.after||r.before,code=site(loc);
        if(!code||used.has(loc.line+' '+code))continue;
        if(count++===5){
          parts.push({line:Infinity,html:'<small>More expressions in source records below</small>'});
          break;
        }
        used.add(loc.line+' '+code);
        const change=excerpt(r.before,r.after,site,!!r.category||!!(x&&y));
        const tag=loc.guard||loc.category==='guard'?'Condition':loc.kind==='transformation'?'Assignment':loc.kind||loc.category||'Expression';
        parts.push({line:loc.line,html:'<div class="ft-change"><small>'+E(tag)+'</small>'+change+'</div>'});
      }
      parts.sort((a,b)=>a.line-b.line);
      return call+'<details class="ft-method'+(depth>5?' ft-deep':'')+'"'+(depth<5?' open':'')+'><summary>'+
        (route?'<b>'+E(route)+'</b> ':'')+'<code title="'+E(f.name)+'">'+E(title)+'</code> '+source(f,line)+' '+owner+
        (label?' <small>'+label+'</small>':'')+'<span class="ft-count">'+n.refs.size+' '+(n.refs.size===1?'site':'sites')+'</span></summary>'+
        '<div class="ft-body">'+parts.map(p=>p.html).join('')+'</div></details>';
    }
    return nodes.map(n=>method(n,0)).join('')+(unplaced.length?'<p>Replay differences without a retained call path</p>'+unplaced.map(target).join(' '):'');
  }
  if(typeof module!=='undefined')module.exports={build,render};
  else root.DTSemanticTree={build,render};
})(globalThis);
