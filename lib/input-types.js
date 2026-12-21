// Use the pinned Joern type index to locate Java declarations. Only read
// uploaded bytes, never fall back to a checkout (which may have changed).
function declarations(a, db, method, params, warnings) {
  const files = new Map();
  function read(file) {
    if (!files.has(file)) {
      if (files.size >= 12) return;
      let parsed;
      try {
        const bytes = require('./semantic-listing').readSource(a.dir, file);
        if (bytes.length <= 512 * 1024) parsed = require('./codegraph').parseFile(file, bytes.toString());
      } catch { /* Older projections may have no source. */ }
      files.set(file, parsed);
      if (!parsed) warnings.add('Java declaration unavailable for ' + file + '. Supply types for missing fields or erased generics.');
    }
    return files.get(file);
  }
  const main = read(method.file);
  const matching = main?.classes.flatMap(c => c.methods).filter(m =>
    m.name === method.name && method.line >= m.startLine && method.line <= m.line &&
    m.params.length === params.length && m.params.every((p,i) => p.name === params[i].name));
  const signature = matching?.length === 1 ? matching[0].params : [];
  function lookup(type, context = main) {
    const name = type.split(/[.$]/).pop();
    const qualified = type.includes('.') ? type : context?.imports[name];
    const matches = c => qualified ? c.id === qualified.replaceAll('$','.') : c.name === name;
    const local = context?.classes.filter(matches) || [];
    if (local.length === 1) return { declaration: local[0], context };
    const types = db.prepare("select raw from records where type='type' and name=? limit 33").all(name)
      .map(row => JSON.parse(row.raw));
    if (types.length > 32) return;
    const exact = types.filter(t => t.fullName === (qualified || [context?.pkg,name].filter(Boolean).join('.')));
    const candidates = exact.length || qualified ? exact : types;
    if (candidates.length !== 1) return;
    const source = read(candidates[0].file);
    const found = source?.classes.filter(matches);
    if (found?.length === 1) return { declaration: found[0], context: source };
  }
  return { signature, lookup };
}

const literal = /^(?:"([^"\\]{0,128})"|'([^'\\]{0,128})'|(-?\d+(?:\.\d+)?)[LlFfDd]?|(\btrue\b|\bfalse\b))/;
function guardHints(guards, params) {
  const hints = new Map();
  function add(path, type, value) {
    if (!hints.has(path)) hints.set(path, { type, values: new Set() });
    const h = hints.get(path);
    if (value !== undefined && h.values.size < 12) h.values.add(value);
  }
  for (const {expression} of guards) {
    // Normalize simple Java getters, record accessors and indexed reads.
    const text = expression.slice(0,2000)
      .replace(/\.get([A-Z])(\w*)\(\)/g, (_,ch,rest) => '.' + ch.toLowerCase() + rest)
      .replace(/\.get\(\d+\)|\[\d+\]/g,'[]').replace(/\(\)/g,'').replaceAll('?.','.');
    for (const m of text.matchAll(/[A-Za-z_$][\w$]*(?:\[\]|\.[\w$]+)*/g)) {
      let path = m[0];
      const root = path.split(/[.\[]/,1)[0];
      if (!params.some(p => root === p.name)) continue;
      const tail = text.slice(m.index + path.length);
      const member = path.match(/\.(contains|includes|has|equals)$/)?.[1];
      const size = path.match(/\.(size|length|isEmpty)$/)?.[1];
      if (size) {
        add(path.slice(0,-size.length-1), size === 'size' ? 'Set' : 'List');
        continue;
      }
      const op = tail.match(member ? /^\s*\(\s*/ : /^\s*(===?|!==?|<=?|>=?)\s*/);
      if (!op) {
        // Truthiness is a hint only. A typed declaration or caller hint wins.
        if (!member && /(?:^|&&|\|\||\()\s*!?\s*$/.test(text.slice(0,m.index)) &&
            /^\s*(?:$|&&|\|\||\))/.test(tail)) add(path,'boolean');
        continue;
      }
      if (member) path = path.slice(0,-member.length-1);
      if (member && member !== 'equals') {
        add(path, member === 'has' ? 'Set' : 'List');
        path += '[]';
      }
      const match = tail.slice(op[0].length).match(literal);
      if (!match) continue;
      if (match[3]) add(path, 'Number', Number(match[3]));
      else if (match[4]) add(path, 'boolean', match[4] === 'true');
      else add(path, 'String', match[1] ?? match[2]);
    }
  }
  return hints;
}

const integers = new Map([
  ['byte',128],['short',32768],['int',2147483648],['integer',2147483648],['long',2 ** 53]
]);
function scalarValues(path, kind, hints, override) {
  let defaults, valid;
  if (kind === 'boolean') {
    defaults = [false,true];
    valid = v => typeof v === 'boolean';
  } else if (['string','char','character','charsequence'].includes(kind)) {
    const char = kind === 'char' || kind === 'character';
    defaults = char ? ['a',' ','0'] : ['','a',' ','é'];
    valid = v => typeof v === 'string' && (!char || v.length === 1);
  } else if (integers.has(kind) || ['float','double','number','bigdecimal'].includes(kind)) {
    const bound = integers.get(kind);
    defaults = bound ? [0,1,-1,bound-1,Math.max(-bound,Number.MIN_SAFE_INTEGER)] : [0,1,-1,0.5,-0.5];
    valid = v => Number.isFinite(v) && (!bound || (Number.isSafeInteger(v) && v >= -bound && v < bound)) &&
      (kind !== 'float' || Number.isFinite(Math.fround(v)));
    hints = hints.flatMap(v => typeof v === 'number' ? [v,v-1,v+1] : []);
  } else return;
  if (override && !override.every(valid)) throw Error('Invalid value for ' + path + ' (' + kind + ')');
  return [...new Set(override || [...defaults,...hints].filter(valid))];
}
module.exports = { declarations, guardHints, scalarValues };
