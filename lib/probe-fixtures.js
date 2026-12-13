// Treat repository SQL as data. Reconstruct only recognized identifiers, types
// and constraints. Never run migration scripts on the scratch control cluster.
const fs=require('node:fs'),path=require('node:path');
const {splitTop}=require('./passport/extract');
const ident=/^[a-z_]\w{0,62}$/;
function resources(root,modules){
  const files=[];
  for(const module of new Set(modules)){
    const dir=path.join(root,module,'src/main/resources');
    const migrations=path.join(dir,'db/migration');
    if(fs.existsSync(migrations))for(const name of fs.readdirSync(migrations).sort())
      if(/^V[\d._]+__.*\.sql$/i.test(name))files.push(path.join(migrations,name));
    for(const name of ['schema.sql','data.sql'])if(fs.existsSync(path.join(dir,name)))files.push(path.join(dir,name));
  }
  if(files.reduce((n,f)=>n+fs.statSync(f).size,0)>4194304)throw Error('SQL fixture discovery exceeds 4 MiB');
  return files.map(f=>fs.readFileSync(f,'utf8')).join('\n');
}
function literal(s){
  if(/^null$/i.test(s))return null;
  if(/^'(?:[^']|'')*'$/.test(s))return s.slice(1,-1).replaceAll("''","'");
  if(/^(?:-?\d+(?:\.\d+)?|true|false)$/i.test(s))return s;
  throw Error('Expected literal SQL fixture values');
}
function fixture(table,sql,columns,where){
  if(!table.split('.').every(x=>ident.test(x))||table.split('.').length>2)throw Error('Unsupported table identifier');
  const types=new Map();
  const invalid=()=>{throw Error('Unsupported or ambiguous SQL fixture for '+table);};
  for(const m of sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w.]+)\s*\(([^;]*)\)\s*(?:;|$)/gi)){
    if(m[1].toLowerCase()!==table)continue;
    if(types.size)invalid();
    for(const definition of splitTop(m[2].toLowerCase())){
      const col=/^([a-z_]\w*)\s+(text|varchar(?:\(\d+\))?|uuid|int|integer|bigint|smallint|boolean|numeric(?:\(\d+,\s*\d+\))?|date|timestamp|timestamptz|jsonb)((?:\s+(?:primary key|not null|unique))*)$/.exec(definition);
      if(!col||!ident.test(col[1])||types.has(col[1]))invalid();
      types.set(col[1],col[2]+col[3]);
    }
  }
  if(!types.size)for(const col of columns)types.set(col,'text');
  if(!types.size||[...types.keys()].some(k=>!ident.test(k)))invalid();
  const seeds=[];
  function seed(names,values){
    if(names.length!==values.length||!names.length||names.some(k=>!types.has(k))||seeds.length>=100)invalid();
    const params=names.map(k=>'?::'+types.get(k).split(/\s+(?:primary|not|unique)/)[0]);
    seeds.push({sql:'insert into '+table+' ('+names.join(',')+') values ('+params.join(',')+')',values});
  }
  for(const m of sql.matchAll(/\binsert\s+into\s+([\w.]+)\s*\(([\w,\s]+)\)\s*values\s*([^;]+)/gi)){
    if(m[1].toLowerCase()!==table)continue;
    for(const row of splitTop(m[3])){
      if(!/^\([\s\S]*\)$/.test(row))invalid();
      seed(splitTop(m[2].toLowerCase()),splitTop(row.slice(1,-1)).map(literal));
    }
  }
  if(!seeds.length&&where){
    if(!types.has(where))invalid();
    const names=[...types.keys()];
    seed(names,names.map(k=>{
      const type=types.get(k);
      if(/^(bigint|int|smallint|numeric)/.test(type))return k===where?'42':'0';
      if(type.startsWith('boolean'))return 'false';
      if(type.startsWith('uuid'))return '00000000-0000-0000-0000-00000000002a';
      if(/^(date|timestamp)/.test(type))return '2000-01-01';
      if(type.startsWith('jsonb'))return '{}';
      return k===where?'dt-order-42':'pending';
    }));
  }
  return {ddl:'create table '+table+' ('+[...types].map(([k,v])=>k+' '+v).join(',')+')',seeds};
}
module.exports={resources,fixture};
