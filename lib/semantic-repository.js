// Extract declarations from exactly the bytes sent to Joern. Never read a
// mutable checkout while navigating an older analysis.
const {parseFile,snake}=require('./codegraph');
const {balanced,annoArgs,sqlRefs,stringLiterals}=require('./passport/extract');
const spring=/^(?:Jpa|Crud|ListCrud|PagingAndSorting|ListPagingAndSorting|ReactiveCrud|R2dbc)Repository$/;
function collect(facts,file,bytes){
  if(!file.endsWith('.java'))return;
  const text=bytes.toString();
  if(!/Repository\b|@(?:[\w.]+\.)?(?:Entity|Table|Query|NativeQuery)\b/.test(text))return;
  const f=parseFile(file,text),lines=f.clean.split('\n');
  for(const c of f.classes){
    const base={owner:c.id,file,line:c.line};
    if(c.annos.includes('Table')||c.annos.includes('Entity')){
      const prefix=lines.slice(0,c.line).join('\n').split(/\bclass\s+/).slice(0,-1).join('class ').split('}').pop();
      const annotation=[...prefix.matchAll(/@(?:[\w.]+\.)?Table\s*\(/g)].pop();
      const args=annotation&&annoArgs(balanced(prefix,annotation.index+annotation[0].length-1)?.inner);
      const table=args?.name?.[0]||args?.value?.[0];
      if(!annotation&&c.annos.includes('Entity'))facts.push({...base,entity:c.name,table:snake(c.name),naming:'assumed-snake-case'});
      if(typeof table==='string'&&/^[\w$]+$/.test(table))facts.push({...base,entity:c.name,table,schema:args.schema?.[0]});
    }
    if(c.kind!=='interface')continue;
    const parent=c.ext.find(e=>(spring.test(e)||e==='Repository')&&(!f.imports[e]||f.imports[e].startsWith('org.springframework.data.')));
    const entity=c.superArgs?.[0];
    const queries=[];
    for(const m of c.methods){
      if(m.body!=null||!m.annos.some(a=>['Query','NativeQuery','Procedure','Modifying'].includes(a)))continue;
      const decl=lines.slice(m.startLine-1,m.endLine).join('\n');
      const match=/@(?:[\w.]+\.)?(NativeQuery|Query)\s*\(/.exec(decl);
      const inner=match&&balanced(decl,match.index+match[0].length-1)?.inner;
      const literal=inner&&stringLiterals(inner)[0];
      // Never fall back to name-based access for unresolved custom queries.
      const query={name:m.name,start:m.startLine,end:m.endLine};
      if(literal&&/^\s*(?:value\s*=\s*)?$/.test(inner.slice(0,literal.index))&&/^\s*(?:,|$)/.test(inner.slice(literal.end))){
        query.sql=literal.value.trim().slice(0,2000);
        query.native=match[1]==='NativeQuery'||/\bnativeQuery\s*=\s*true\b/.test(inner);
      }
      queries.push(query);
    }
    if(parent||queries.length)facts.push({...base,queries,entityType:parent&&entity&&(f.imports[entity]||entity),pkg:c.pkg});
  }
}
function resolver(facts){
  const entities=facts.filter(f=>f.entity);
  const owners=new Map();
  for(const r of facts.filter(f=>f.queries)){
    const candidates=entities.filter(e=>e.owner===r.entityType||e.owner===(r.pkg?r.pkg+'.':'')+r.entityType);
    owners.set(r.owner,owners.has(r.owner)?null:{...r,mapping:candidates.length===1?candidates[0]:null});
  }
  return (call,target)=>{
    const owner=target?.owner||call.methodFullName?.split(':')[0].split('.').slice(0,-1).join('.');
    const r=owners.get(owner);
    if(!r||target&&(!target.abstract||target.file!==r.file))return [];
    const named=r.queries.filter(q=>q.name===call.name);
    const matches=target?named.filter(q=>target.line>=q.start&&target.line<=q.end):named;
    const query=matches[0],entity=r.mapping;
    let refs=[],origin='spring-data-derived';
    if(named.length){
      if(matches.length!==1||!query.sql||!target)return [];
      origin=query.native?'native-query':'declared-query';
      const sql=query.sql.replace(/\bupdate\s+([\w.]+)\s+(?:as\s+)?\w+\s+set\b/i,'update $1 set');
      refs=sqlRefs(sql).filter(ref=>ref.access!=='function').flatMap(ref=>{
        if(!query.native&&entity&&ref.table===entity.entity.toLowerCase())return [{...ref,table:[entity.schema,entity.table].filter(Boolean).join('.')}];
        if(!query.native&&/\b(?:from|join|update)\s+[A-Z]/.test(sql))return [];
        return [ref];
      });
    }else if(entity){
      const access=/^(save|delete|remove|insert|update)(?:[A-Z]|$)/.test(call.name)?'write':/^(find|read|get|query|search|stream|count|exists)(?:[A-Z]|$)/.test(call.name)?'read':null;
      if(access)refs=[{access,table:[entity.schema,entity.table].filter(Boolean).join('.')}];
    }
    return refs.slice(0,16).map(({table,access},index)=>{
      const parts=table.split('.');
      return {type:'port',id:'repository:'+call.id+':'+index,portType:'db-'+access,method:call.caller,call:call.id,file:call.file,line:call.line,
        boundary:{table:parts.pop(),schema:parts.pop()},repository:{origin,owner,method:call.name,file:r.file,line:query?.start||target?.line||r.line,sql:query?.sql,mapping:query?.native?undefined:entity||undefined}};
    });
  };
}
module.exports={collect,resolver};
