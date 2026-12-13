// Candidate Spring proxy edges only. Registration, conditions, proxy type,
// self-invocation, advice order and proceed() are runtime questions.
const X = require('./passport/extract');
const advice = /^(Before|After|Around|AfterReturning|AfterThrowing)$/;
const short = name => name.split('.').pop();

// Segment-aware matching for the common Type.*, pkg..* and prefix* forms.
// No regular expressions compiled from source pointcuts.
function matches(pattern, value) {
  const tokens=pattern.replace(/\.\./g,'.**.').split('.');
  const parts=value.split('.');
  let positions=new Set([0]);
  for(const token of tokens) {
    const next=new Set();
    for(const i of positions) {
      if(token==='**') { for(let j=i;j<=parts.length;j++) next.add(j); continue; }
      if(i===parts.length) continue;
      const [prefix,suffix]=token.split('*');
      if(token===parts[i] || suffix!==undefined && parts[i].startsWith(prefix) && parts[i].endsWith(suffix)
        && parts[i].length>=prefix.length+suffix.length) next.add(i+1);
    }
    positions=next;
  }
  return positions.has(parts.length);
}

function compile(expr,named,seen=new Set()) {
  if(!expr || expr.length>512 || seen.size>=8 || seen.has(expr)) return;
  const ref=expr.match(/^([\w$]+)\s*\(\s*\)$/);
  if(ref) return compile(named.get(ref[1]),named,new Set([...seen,expr]));
  const annotation=expr.match(/^@(annotation|within)\(\s*([\w$.]+)\s*\)$/);
  if(annotation) {
    const [,where,type]=annotation;
    // A lower-case binding variable cannot identify the annotation type.
    if(!/^[A-Z]/.test(short(type))) return;
    return (c,m)=>{
      if(!(where==='within'?c:m).annos?.includes(short(type)))return false;
      if(!type.includes('.'))return true;
      const candidates=c.annotationTypes?.get(short(type));
      return candidates?.has(type) || !candidates && type.slice(0,type.lastIndexOf('.'))===c.legacyId.slice(0,c.legacyId.lastIndexOf('.'));
    };
  }
  const within=expr.match(/^within\(([\w$.*]+)\)$/);
  if(within) return c=>matches(within[1],c.legacyId);
  const exec=expr.match(/^execution\(\s*(public\s+)?\*\s+([\w$.*]+)\.([\w$*]+)\(\s*(\.\.)?\s*\)\s*\)$/);
  if(exec) return (c,m)=> (!exec[1]||m.mods?.includes('public')) && (exec[4]||!m.params.length)
    && matches(exec[2],c.legacyId) && matches(exec[3],m.name);
}

// Use the same comment-stripped source already read by the impact index.
function collect(text,methods,classes) {
  if(!methods?.length || !text.includes('@'))return [];
  const clean=X.stripComments(text),types=new Map();
  for(const entry of clean.matchAll(/(?:^\s*import\s+|@)([\w$]+(?:\.[\w$]+)+)/gm)){
    const name=short(entry[1]);
    if(!types.has(name))types.set(name,new Set());
    types.get(name).add(entry[1]);
  }
  for(const id of new Set(methods.map(m=>m.classId))){
    const c=classes.get(id);
    if(c)Object.defineProperty(c,'annotationTypes',{value:types,configurable:true});
  }
  if(!text.includes('Aspect'))return [];
  const lines=clean.split('\n'), result=[];
  for(const id of new Set(methods.map(m=>m.classId))) {
    const c=classes.get(id);
    if(!c?.annos?.includes('Aspect')||c.test) continue;
    const named=new Map(), declarations=[];
    for(const m of c.methods) {
      const kind=m.annos?.find(a=>advice.test(a)||a==='Pointcut');
      if(!kind) continue;
      const header=lines.slice((m.startLine||m.line)-1,m.line).join('\n').slice(-4096);
      const call=new RegExp('@(?:[\\w$]+\\.)*'+kind+'\\s*\\(\\s*(?:(?:value|pointcut)\\s*=\\s*)?"([^"]+)"\\s*[,)]');
      const expr=header.match(call)?.[1]?.trim();
      if(kind==='Pointcut') named.set(m.name,expr);
      else declarations.push({kind,expr,m});
    }
    for(const {kind,expr,m} of declarations) {
      const node=methods.find(n=>n.classId===id && n.signature===m.signature);
      if(node)result.push({node,kind,expr,match:compile(expr,named)});
    }
  }
  return result;
}

function connect(declarations,classes,info,add,gaps) {
  if(!declarations.length)return;
  const ID=require('./semantic-identity');
  const scopes=info.map(({key})=>new Set(require('./codeindex').withLibraries([key])));
  let budget=250000, remaining=4000;
  for(const {node,kind,expr,match} of declarations) {
    const where=node.file+':'+node.line;
    if(!match) { gaps.push({kind:'unsupported-pointcut',repo:node.repo,where,advice:node.symbol}); continue; }
    const allowed=new Set(scopes.filter(s=>s.has(node.repo)).flatMap(s=>[...s]));
    for(const c of classes.values()) {
      if(c.test||c.kind!=='class'||c.annos?.includes('Aspect')||!allowed.has(c.repo))continue;
      for(const m of c.methods) {
        if(--budget<0||remaining===0) { gaps.push({kind:'advice-search-cut'});return; }
        if(m.ctor||m.abstract||m.mods?.some(x=>x==='private'||x==='static')||!match(c,m))continue;
        add({kind:'possible-advice',from:ID.code(c.repo,c.revision,c.legacyId+'#'+ID.signature(m)),to:node.id,
          where,repo:node.repo,phase:kind,pointcut:expr});
        remaining--;
      }
    }
  }
}
module.exports={collect,connect};
