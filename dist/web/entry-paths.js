// Use positions within each concrete path. Site IDs alone conflate repeated
// calls to a helper, including calls with different argument bindings.
(function(root){
  function analyze(p,sites){
    const parents=p.steps.map(()=>[]);
    const positions=new Map();
    p.steps.forEach((id,i)=>positions.set(id,positions.has(id)?-1:i));
    for(const [k,[a,b]] of p.links.entries()){
      const [from,to]=p.linkOffsets?.[k]||[positions.get(a),positions.get(b)];
      if(from>=0&&to>=0&&p.steps[from]===a&&p.steps[to]===b)parents[to].push(from);
    }
    function chain(offset,expr){
      const seen=new Set([offset]),out=[];
      function visit(i){
        for(const j of parents[i]||[]){
          if(seen.has(j))continue;
          if(expr&&i===offset){
            const code=sites[p.steps[j]].code||'',name=code.match(/([\w$]+)\s*=(?!=)/)?.[1];
            if(!(name&&expr.split(/[^\w$]+/).includes(name))&&!expr.includes(code))continue;
          }
          seen.add(j);visit(j);out.push(j);
        }
      }
      visit(offset);return out;
    }
    const ids=offsets=>offsets.map(i=>p.steps[i]);
    const effects=[],fields=[];
    p.steps.forEach((id,i)=>{
      if(!sites[id].effects?.length)return;
      const upstream=chain(i);
      effects.push({id,i,from:ids(upstream),upstream:new Set(upstream)});
    });
    if(p.outcome==='return')for(const [id,index,i=positions.get(id)] of p.output||[]){
      const f=sites[id].fields[index];
      const upstream=chain(i,['builder','constructor position','element'].includes(f.via)?f.expression:null);
      fields.push({id,i,f,from:ids(upstream),upstream:new Set(upstream)});
    }
    // An optional write may vary even if the value expression does not.
    // Index links by occurrence, so unrelated calls on the path cannot
    // cause every output field to be marked varying.
    const uses=new Map();
    for(const fx of effects){
      if(sites[fx.id].effects.every(e=>e.scope==='method'))continue;
      for(const j of [fx.i,...fx.upstream]){
        if(!uses.has(j))uses.set(j,new Set());
        uses.get(j).add(fx);
      }
    }
    for(const field of fields){
      const linked=new Set();
      for(const j of [field.i,...field.upstream])for(const fx of uses.get(j)||[])linked.add(fx);
      field.linkKey=JSON.stringify([...linked].sort((a,b)=>a.i-b.i).map(fx=>[fx.id,relation(field,fx)]));
    }
    return {effects,fields};
  }
  function relation(field,fx){
    if(!field)return 'same path';
    if(field.upstream.has(fx.i))return 'input link';
    if(fx.upstream.has(field.i))return 'output link';
    for(const j of field.upstream)if(fx.upstream.has(j))return 'shared source';
    return 'same path';
  }
  // Factor identical ordered effect sequences. Absence, repetitions,
  // method-scoped hints and distinct producer lists remain distinguishable.
  function profiles(paths,fieldName,sites){
    const groups=new Map();
    for(const p of paths){
      const field=p.evidence.fields.find(x=>x.f.name===fieldName);
      const sequence=p.evidence.effects.flatMap(fx=>sites[fx.id].effects.map((e,index)=>({
        id:fx.id,index,from:fx.from,relation:e.scope==='method'?'method scope':relation(field,fx)
      })));
      const key=JSON.stringify(sequence);
      if(!groups.has(key))groups.set(key,{sequence,paths:[]});
      groups.get(key).paths.push(p);
    }
    return [...groups.values()];
  }
  // Only fold contiguous runs present in the same order in every peer.
  // Never align repeated sites by guessing an occurrence.
  function blocks(path,peers){
    const offsets=peers.map(p=>{
      const at=new Map();
      p.steps.forEach((id,i)=>at.set(id,at.has(id)?-1:i));
      return at;
    });
    const chunks=[];
    for(const [i,id] of path.steps.entries()){
      const shared=peers.length>1&&offsets.every(at=>at.get(id)>=0);
      const last=chunks.at(-1);
      if(last&&last.shared===shared&&(!shared||offsets.every(at=>at.get(id)===at.get(path.steps[i-1])+1)))last.steps.push(id);
      else chunks.push({shared,steps:[id],start:i});
    }
    return chunks;
  }
  const api={analyze,profiles,blocks};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.DTEntryPaths=api;
})(globalThis);
