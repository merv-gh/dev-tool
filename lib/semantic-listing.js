// Source is read only from the exact bytes uploaded for this analysis.
// Projection filenames are untrusted and never used as filesystem paths.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const sourcePath=(dir,file)=>path.join(dir,'listing',crypto.createHash('sha256').update(file).digest('hex')+'.gz');
function retain(dir,file,bytes){
  const target=sourcePath(dir,file);
  fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  fs.writeFileSync(target,zlib.gzipSync(bytes,{level:1}),{mode:0o600});
}
function readSource(dir,name){
  const file=sourcePath(dir,name);
  if(!fs.lstatSync(file).isFile())throw Error("Expected retained source file");
  return zlib.gunzipSync(fs.readFileSync(file),{maxOutputLength:2097152});
}
function listing(a,db,ports,locate,allowSource,testing){
  const get=db.prepare("select raw from records where type='symbol' and id=?");
  const body=db.prepare("select raw from records where method=? and type in ('call','guard','fact') order by line, id limit 501");
  const parents=db.prepare("select c.method from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 65");
  const entries=new Set(),attached=new Map(),pending=new Set(),methods=[],files=new Map();
  let limited=false,size=0,used=0;
  ports.forEach(({method,detail},index)=>{
    if(!attached.has(method))attached.set(method,[]);
    attached.get(method).push(index);
    if(['http-ingress','kafka-consume','scheduled'].includes(detail.type))entries.add(method);
  });
  // Start at every boundary, then collect all its incoming paths up to
  // annotated entry points. Forward traversal below includes helper calls.
  for(const id of attached.keys())pending.add(id);
  for(const id of pending){
    if(entries.has(id))continue;
    const incoming=parents.all(id);
    if(incoming.length>64)limited=true;
    for(const p of incoming.slice(0,64))pending.add(p.method);
    if(pending.size>=512){limited=true;break;}
  }
  function source(m){
    if(!allowSource||!m.file||!Number.isInteger(m.line)||!Number.isInteger(m.endLine)||m.line<1||m.endLine<m.line)return;
    if(!files.has(m.file)){
      if(used>16000000){limited=true;return;}
      try{
        const text=readSource(a.dir,m.file);
        used+=text.length;files.set(m.file,text.toString('utf8').split(/\r?\n/));
      }catch{files.set(m.file,null);}
    }
    const lines=files.get(m.file);
    if(!lines||lines.length<m.endLine)return;
    const slice=lines.slice(m.line-1,m.endLine);
    if(slice.length>600||slice.join('\n').length>64000){limited=true;return;}
    return slice;
  }
  for(const id of pending){
    if(methods.length>=512||size>1800000){limited=true;break;}
    const raw=get.get(id);
    if(!raw){limited=true;continue;}
    const m=JSON.parse(raw.raw),loc=locate(m),lines=source(m),calls=[],fragments=[];
    const records=body.all(id);
    if(records.length>500)limited=true;
    for(const item of records.slice(0,500)){
      const r=JSON.parse(item.raw);
      if(!r.line)continue;
      if(r.type==='call'){
        if(r.targetsTruncated||r.targets?.length>20)limited=true;
        for(const target of (r.targets||[]).slice(0,20)){
          if(pending.size>=1024&&!pending.has(String(target))){limited=true;continue;}
          pending.add(String(target));
          calls.push({target:String(target),line:r.line,args:testing?r.arguments?.filter(a=>a.index>0).map(a=>({index:a.index,code:a.code})):undefined,callback:r.callbackTargets?.includes(target)||undefined});
        }
      }
      const code=r.expression||r.code;
      if((!lines||testing)&&code)fragments.push({line:r.line,code:code.slice(0,1200),kind:r.type==='guard'?'guard':r.kind,control:testing&&r.type==='guard'?r.kind:undefined});
    }
    const method={...loc,id,params:testing?m.parameters?.map(p=>({name:p.name,index:p.index})):undefined,name:m.fullName||m.name,lines,fragments,calls,ports:attached.get(id)||[],entry:entries.has(id)};
    size+=Buffer.byteLength(JSON.stringify(method));
    methods.push(method);
  }
  return {methods,limited,excerpts:methods.some(m=>!m.lines)};
}
module.exports={listing,retain,readSource};
