const D = require('./input-domains');
const { declarations, guardHints, scalarValues } = require('./input-types');

function generate(a, db, origin, args) {
  const { method, nodeId, types = {}, values = {}, seed = 42, limit = 128, maxSize = 2, includeNulls = false } = args;
  const coverage = JSON.parse(db.prepare("select value from metadata where key='coverage'").get().value);
  const base = { analysis:a.id, language:a.language, projectionTruncated:!!coverage.summary.truncated, gaps:[] };
  const rows = db.prepare("select raw from records where type='symbol' and (name=? or full_name=?) and (? is null or id=?) order by file,line,id limit 21")
    .all(method,method,nodeId ?? null,nodeId ?? null).map(row => JSON.parse(row.raw));
  function identify(m) {
    const {repo,sha,file} = origin(a,m.file);
    return {nodeId:String(m.id),name:m.name,fullName:m.fullName,signature:m.signature,repo,sha,file,line:m.line};
  }
  if (rows.length !== 1) return {
    ...base, ready:false, candidates:rows.slice(0,20).map(identify), candidatesTruncated:rows.length > 20,
    hint: rows.length ? 'Repeat with the nodeId of one candidate.' : 'Check the exact name and analysis with semantic_search.'
  };
  const m = rows[0];
  const params = (m.parameters || []).filter(p => p.index > 0).sort((x,y) => x.index-y.index);
  if (!m.parameters || m.parameters.length >= 100 || params.some((p,i) => !p.name || p.index !== i+1) ||
      new Set(params.map(p => p.name)).size !== params.length)
    throw Error('Joern parameter list missing, ambiguous or potentially truncated. Check the retained symbol.');
  const guards = db.prepare("select raw from records where type='guard' and method=? order by line,id limit 65")
    .all(String(m.id)).map(row => JSON.parse(row.raw));
  const warnings = new Set(), unresolved = new Set();
  if (guards.length > 64) warnings.add('Used the first 64 Joern guards.');
  if (base.projectionTruncated) warnings.add('Joern projection truncated. Some guards or types may be missing.');
  const hints = guardHints(guards.slice(0,64),params);
  const java = a.language === 'java';
  if (java && !args.listingSource) warnings.add('Source access unavailable. Using Joern types and hints only.');
  const source = java && args.listingSource ? declarations(a,db,m,params,warnings) : null;
  const usedTypes = new Set(), usedValues = new Set();
  const paths = [...new Set([...Object.keys(types), ...Object.keys(values), ...hints.keys()])];
  let nodes = 0, expanded = 0;
  function build(path, declared, context, stack = [], weight = 1) {
    if (++nodes > 128 || (expanded += weight) > 1024 || path.length > 512)
      throw Error('Input shape exceeds the field budget. Reduce maxSize or simplify types.');
    const hint = hints.get(path);
    let type = declared, from = 'declaration';
    if (Object.hasOwn(types,path)) {
      usedTypes.add(path);
      type = types[path];
      from = 'types';
    } else if (!type || /^(?:any|unknown|object|java.lang.Object|<unknown>|<empty>|<unresolvedNamespace>.*)$/i.test(type)) {
      type = hint?.type;
      from = 'guard';
      if (paths.some(p => p.startsWith(path + '[]'))) type = hint?.type === 'Set' ? 'Set' : 'List';
      else if (paths.some(p => p.startsWith(path + '.'))) type = 'Object';
      if (!type && Object.hasOwn(values,path)) {
        type = typeof values[path][0];
        from = 'values';
      }
      if (!type && !java) {
        type = 'any';
        from = 'fallback';
        warnings.add('Unknown JS type at ' + path + '. Supply types to replace mixed scalar examples.');
      }
    }
    type = (type || 'unknown').trim();
    const meta = { path, type, from };
    const nullable = includeNulls && !(java && /^(boolean|byte|short|int|long|float|double|char)$/.test(type));
    const override = Object.hasOwn(values,path) ? values[path] : undefined;
    const simple = type.split('.').pop().toLowerCase();
    const array = type.endsWith('[]');
    const collection = type.match(/^(?:[\w$.]+\.)?(List|ArrayList|Collection|Iterable|Set|HashSet|LinkedHashSet|Array)(?:<(.+)>)?$/i);
    const scalars = !collection && !array && scalarValues(path,simple,[...(hint?.values || [])],override);
    let domain;
    if (scalars || (!java && simple === 'any')) {
      if (override) usedValues.add(path);
      meta.kind = 'scalar';
      meta.values = scalars || [...new Set(override || [0,1,-1,'','a',false,true])];
      domain = D.scalar(meta.values);
    } else if (stack.length >= 6 || (java && stack.includes(type))) {
      warnings.add('Stopped recursive or deep input at ' + path + ' with null.');
      meta.kind = 'cutoff';
      domain = D.scalar([null]);
    } else if (array || collection) {
      const set = !array && /set$/i.test(collection[1]);
      const child = build(path+'[]', array ? type.slice(0,-2) : collection[2], context, [...stack,type], weight * Math.max(1,maxSize));
      meta.kind = set ? 'set' : 'list';
      meta.element = child.meta;
      domain = D.collection(child.domain,set,maxSize);
    } else {
      const found = source?.lookup(type,context);
      let fields = found?.declaration.fields.filter(f => !f.static);
      if (found) {
        meta.className = found.declaration.id;
        if (found.declaration.ext.length) warnings.add('Only declared fields included at ' + path + '.');
      } else {
        const names = paths.filter(p => p.startsWith(path+'.')).map(p => p.slice(path.length+1).split(/[.\[]/,1)[0]);
        fields = [...new Set(names)].filter(n => /^[a-zA-Z_$][\w$]*$/.test(n)).map(name => ({name}));
        if (fields.length) warnings.add('Inferred object shape at ' + path + ' from guards or hints. Check missing fields.');
      }
      if (!fields.length) unresolved.add(path);
      const ancestors = [...stack,found?.declaration.name || type];
      const children = fields.map(f => build(path+'.'+f.name,f.type,found?.context,ancestors,weight));
      meta.kind = 'object';
      meta.fields = children.map(c => c.meta);
      domain = D.product(children.map(c => c.domain),items => Object.fromEntries(items.map((v,i) => [fields[i].name,v])));
    }
    if (nullable && meta.kind !== 'cutoff') {
      meta.nullable = true;
      domain = D.union([domain,D.scalar([null])]);
    }
    return {domain,meta};
  }
  const inputs = params.map((p,i) => {
    const declaration = source?.signature[i]?.type;
    const input = build(p.name,declaration || p.type);
    if (!declaration && input.meta.from === 'declaration') input.meta.from = 'joern';
    Object.assign(input.meta,{name:p.name,joernType:p.type,index:p.index});
    return input;
  });
  for (const [options,used,name] of [[types,usedTypes,'types'],[values,usedValues,'values']]) {
    for (const path of Object.keys(options)) if (!used.has(path)) throw Error('Unused ' + name + ' path: ' + path + '. Check parameter names and use [] for elements.');
  }
  const result = {
    ...base, method:identify(m), parameters:inputs.map(i => i.meta), seed, limit, maxSize, includeNulls,
    guards:guards.slice(0,64).map(({line,expression}) => ({line,expression})), warnings:[...warnings],
    unresolved:[...unresolved], ready:!unresolved.size
  };
  if (unresolved.size) return {...result, hint:'Supply types for unresolved paths or their fields, e.g. {"order.qty":"int"}. Check source access and the retained revision.'};
  const sampled = D.sample(D.product(inputs.map(i => i.domain),items => items),limit,seed,args.offset);
  return {...result,...sampled,
    hints:[
      'Each case is one argument array in parameter order. Convert set arrays to sets and objects to your DTOs before calling the method.',
      'Assert a property for each case. Save failing tuples, then simplify fields or shorten collections to isolate the failure.',
      sampled.exhaustive ? 'All tuples in these finite domains were generated. Measure branch coverage separately.' :
        sampled.strategy === 'sample' ? 'Sample only. Change seed or pass offset "0" to enumerate all pages.' :
        sampled.nextOffset ? 'Continue with nextOffset as offset and keep the same domains.' : 'Final page of the enumeration.'
    ]};
}
module.exports = {generate};
