// Replay syntax in one completed alternative. Each frame has its own locals.
// Object references survive attachment to a parent, but a rebinding of the
// local name must not redirect an already attached child.
const {balanced,splitTop}=require('./passport/extract');
const key=s=>s.replace(/^this\./,'').trim();
const bean=s=>/^[A-Z]{2}/.test(s)?s:s[0].toLowerCase()+s.slice(1);
const fresh=()=>new Map();
function location(text){
  const chain=text.replace(/\.get([A-Z][\w$]*)\(\)/g,(_,s)=>'.'+bean(s))
    .replace(/\.get\((\d+)\)/g,'[$1]');
  if(!/^[\w$]+(?:\.[\w$]+|\[\d+\])*$/.test(chain))return;
  return chain.match(/[\w$]+|\[\d+\]/g);
}
function outputWrites(rows,sites,limit,gaps){
  const frames=new Map(),output=[],active=new Set();
  function lookup(scope,names,create){
    let object=scope.locals;
    for(const name of names){
      if(!object.has(name)){
        if(!create)return;
        object.set(name,{value:fresh()});
      }
      object=object.get(name).value;
    }
    return object;
  }
  function evaluate(scope,text,i,depth=0){
    if(depth>16){limit('field-depth');return fresh();}
    const expr=text.trim(),object=fresh();
    function set(field,arg,via){
      object.set(field,{value:evaluate(scope,arg,i,depth+1),i,expr:arg,via});
    }
    const names=location(expr);
    if(names&&!/^(?:null|true|false|\d+)$/.test(expr))return lookup(scope,names,true);
    const wrapper=/^(?:ResponseEntity\.ok|Optional\.of(?:Nullable)?)\(/.exec(expr);
    if(wrapper){
      const arg=balanced(expr,wrapper[0].length-1);
      if(arg.end===expr.length)return evaluate(scope,arg.inner,i,depth+1);
    }
    if(scope.results.has(key(expr)))return scope.results.get(key(expr));
    const start=/^[\w$.]+\.builder\(\s*\)/.exec(expr);
    if(start&&/\.build\(\s*\)$/.test(expr)){
      let rest=expr.slice(start[0].length).trim();
      while(rest){
        const part=/^\.([\w$]+)\s*\(/.exec(rest);
        if(!part)break;
        const arg=balanced(rest,part[0].length-1);
        if(part[1]!=='build'&&splitTop(arg.inner).length===1)set(part[1],arg.inner,'builder');
        rest=rest.slice(arg.end).trim();
      }
      return object;
    }
    const list=/^(?:List\.of|Arrays\.asList|Collections\.singletonList)\(/.test(expr);
    if(list||/^new\s+[\w$.]+\s*\(/.test(expr)){
      const args=balanced(expr,expr.indexOf('('));
      if(args.end===expr.length)splitTop(args.inner).forEach((arg,k)=>set(list?'['+k+']':'Argument '+(k+1),arg,list?'element':'constructor position'));
    }
    return object;
  }
  let root,visits=0;
  rows.forEach(({node:n,frame},i)=>{
    if(!frames.has(frame)){
      const scope={locals:new Map(),results:new Map()};
      frames.set(frame,scope);
      if(frame.parent)for(const b of sites[rows[frame.at].id].bindings||[]){
        if(b.expression)scope.locals.set(b.parameter,{value:evaluate(frames.get(frame.parent),b.expression,frame.at)});
      }
    }
    const scope=frames.get(frame);
    if(n.textTruncated){gaps.add('field-excerpt');return;}
    function write(names,expr,via){
      const parent=lookup(scope,names.slice(0,-1),true);
      parent.set(names.at(-1),{value:evaluate(scope,expr,i),i,expr,via});
    }
    for(const change of n.changes||[]){
      const names=location(change.target||'');
      if(names&&change.expression)write(names,change.expression,'assignment');
    }
    if(n.kind==='call'){
      const code=n.receiver&&/^set[A-Z]/.test(n.code)?n.receiver+'.'+n.code:n.code;
      const setter=/^(.+?)\.set([A-Z][\w$]*)\s*\(/.exec(code);
      if(setter){
        const receiver=location(setter[1]),arg=balanced(code,setter[0].length-1);
        if(receiver&&splitTop(arg.inner).length===1)write([...receiver,bean(setter[2])],arg.inner,'setter');
        else gaps.add('unresolved-setter');
      }
    }
    if(n.kind==='return'){
      const value=evaluate(scope,n.code.replace(/^return\s+/,'').replace(/;\s*$/,''),i);
      if(!frame.parent)root=value;
      else frames.get(frame.parent).results.set(key(rows[frame.at].node.code),value);
    }
  });
  function walk(object,prefix,depth){
    if(active.has(object)){gaps.add('field-cycle');return;}
    if(depth>16){limit('field-depth');return;}
    active.add(object);
    for(const [field,item] of object){
      if(++visits>2048||output.length>=512){limit('field-budget');break;}
      const name=prefix&&!field.startsWith('[')?prefix+'.'+field:prefix+field;
      if(item.i!==undefined){
        const id=rows[item.i].id,fields=sites[id].fields||=[];
        let index=fields.findIndex(f=>f.name===name&&f.expression===item.expr);
        if(index<0)index=fields.push({name,expression:item.expr,via:item.via})-1;
        output.push([id,index,item.i]);
      }
      walk(item.value,name,depth+1);
    }
    active.delete(object);
  }
  if(root)walk(root,'',0);
  return output;
}
module.exports={outputWrites};
