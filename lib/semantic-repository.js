// Extract declarations from exactly the bytes sent to Joern. Never read a
// mutable checkout while navigating an older analysis.
const {parseFile,snake,annoArgsOf}=require('./codegraph');
const {balanced,annoArgs,sqlRefs,sqlCalls,stringLiterals,splitTop}=require('./passport/extract');
const spring=/^(?:Jpa|Crud|ListCrud|PagingAndSorting|ListPagingAndSorting|ReactiveCrud|R2dbc)Repository$/;
function collect(facts,file,bytes){
  if(!file.endsWith('.java'))return;
  const text=bytes.toString();
  if(!/(?:String\s+\w+\s*=\s*"|Repository\b|@(?:[\w.]+\.)?(?:Entity|Table|Query|NativeQuery|Procedure)\b)/.test(text))return;
  const f=parseFile(file,text),lines=f.clean.split('\n');
  for(const c of f.classes){
    const base={owner:c.id,file,line:c.line};
    const body=lines.slice(c.line-1,c.endLine).join('\n');
    for(const m of body.matchAll(/\b((?:(?:public|private|protected|static|final)\s+)*)String\s+(\w+)\s*=\s*(?=")/g)){
      if(c.kind!=='interface'&&(!m[1].includes('static')||!m[1].includes('final')))continue;
      const start=m.index+m[0].length;
      const literal=stringLiterals(body.slice(start,start+16000))[0];
      if(!literal||literal.index||!/^\s*;/.test(body.slice(start+literal.end))||!/^\s*(?:select|insert|update|delete|with|call|merge)\b/i.test(literal.value))continue;
      facts.push({...base,constant:m[2],sql:literal.value.trim(),line:c.line+body.slice(0,m.index).split('\n').length-1});
    }
    if(c.annos.includes('Table')||c.annos.includes('Entity')){
      base.fields=c.fields.filter(x=>!x.static).slice(0,128).map(field=>{
        const column=field.annos.includes('Column')?annoArgsOf(f.clean,field.line,'Column').name:undefined;
        return {name:field.name,column,line:field.line,transient:field.annos.includes('Transient')};
      });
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
      const match=/@(?:[\w.]+\.)?(NativeQuery|Query|Procedure)\s*\(/.exec(decl);
      const inner=match&&balanced(decl,match.index+match[0].length-1)?.inner;
      const options=splitTop(inner||'');
      const value=(options.find(x=>/^value\s*=/.test(x))||options[0]||'').replace(/^value\s*=\s*/,'').trim();
      const literal=stringLiterals(value)[0];
      // Never fall back to name-based access for unresolved custom queries.
      const query={name:m.name,start:m.startLine,end:m.endLine};
      query.native=match?.[1]==='NativeQuery'||/\bnativeQuery\s*=\s*true\b/.test(inner);
      if(literal&&literal.index===0&&literal.end===value.length&&literal.value.length<=12000)query.sql=literal.value.trim();
      else if(/^[\w$]+(?:\.[\w$]+)*$/.test(value)){
        const parts=value.split('.');
        query.constant=parts.pop();
        const owner=parts.join('.');
        query.constantOwner=owner?(f.imports[owner]||(owner.includes('.')?owner:[c.pkg,owner].filter(Boolean).join('.'))):c.id;
      }
      if(match?.[1]==='Procedure'){
        // 'name' refers to a JPA mapping, not necessarily a PostgreSQL name.
        const proc=options.find(x=>/^(?:value|procedureName)\s*=/.test(x))||options[0]||'';
        query.procedure=/^(?:(?:value|procedureName)\s*=\s*)?"([\w$]+(?:\.[\w$]+)?)"$/.exec(proc.trim())?.[1];
        delete query.sql;
      }
      const signature=decl.slice(decl.lastIndexOf(m.name+'('));
      const params=splitTop(balanced(signature,signature.indexOf('('))?.inner||'');
      if(params.length===m.params.length)query.params=m.params.map((p,i)=>/@(?:[\w.]+\.)?Param\s*\(\s*(?:value\s*=\s*)?"(\w+)"/.exec(params[i])?.[1]||p.name);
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
    let query=matches[0];
    const entity=r.mapping;
    if(query?.constant){
      const declarations=facts.filter(f=>f.owner===query.constantOwner&&f.constant===query.constant);
      if(declarations.length===1)query={...query,sql:declarations[0].sql,source:declarations[0]};
    }
    let refs=[],origin='spring-data-derived';
    if(query?.procedure&&target&&matches.length===1){
      origin='spring-data-procedure';
      refs=[{access:'function',table:query.procedure}];
    }else if(named.length){
      if(matches.length!==1||!query.sql||!target)return [];
      origin=query.native?'native-query':'declared-query';
      const sql=query.sql.replace(/\bupdate\s+([\w.]+)\s+(?:as\s+)?\w+\s+set\b/i,'update $1 set');
      refs=sqlRefs(sql).filter(ref=>ref.access!=='function').flatMap(ref=>{
        if(!query.native&&entity&&ref.table===entity.entity.toLowerCase())return [{...ref,table:[entity.schema,entity.table].filter(Boolean).join('.')}];
        if(!query.native&&/\b(?:from|join|update)\s+[A-Z]/.test(sql))return [];
        return [ref];
      });
      if(query.native)refs.push(...sqlCalls(sql).map(table=>({table,access:'function'})));
    }else if(entity){
      const access=/^(save|delete|remove|insert|update)(?:[A-Z]|$)/.test(call.name)?'write':/^(find|read|get|query|search|stream|count|exists)(?:[A-Z]|$)/.test(call.name)?'read':null;
      if(access)refs=[{access,table:[entity.schema,entity.table].filter(Boolean).join('.')}];
    }
    return refs.slice(0,16).map(({table,access},index)=>{
      const parts=table.split('.');
      return {type:'port',id:'repository:'+call.id+':'+index,portType:'db-'+access,method:call.caller,call:call.id,file:call.file,line:call.line,
        boundary:{[access==='function'?'function':'table']:parts.pop(),schema:parts.pop()},repository:{origin,owner,method:call.name,file:r.file,line:query?.start||target?.line||r.line,sql:query?.sql,params:query?.params||target?.parameters?.filter(p=>p.index>0).sort((a,b)=>a.index-b.index).map(p=>p.name),source:query?.source,mapping:query?.native?undefined:entity||undefined}};
    });
  };
}
module.exports={collect,resolver};
