// Match in stages. Never broaden an ambiguous match or write normalized file text.
const newline = /\r\n|[\r\n\u2028\u2029]/g;
const lf = s => s.replace(newline, '\n');
const margin = s => s.match(/^[ \t]*/)[0];
const lineAt = (text, offset) => 1 + (text.slice(0, offset).match(newline) || []).length;

function occurrences(text, find, literal = false) {
  const starts = [];
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) {
    // A leading LF or trailing CR must not consume just half a CRLF.
    if (!literal && ((find[0] === '\n' && text[at-1] === '\r') ||
        (find.endsWith('\r') && text[at+find.length] === '\n'))) continue;
    starts.push(at);
    if (starts.length === 5) break; // bounded diagnostics, including overlapping matches
  }
  return starts;
}

// Decode only line separators outside quoted source literals. Leave e.g.
// println("\n"), Windows paths in quotes and doubled backslashes alone.
function escapedLines(value) {
  if (/[\r\n\u2028\u2029]/.test(value)) return value;
  return value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\\\\|\\(?:r\\n|n)/g,
    token => token === '\\n' || token === '\\r\\n' ? '\n' : token);
}

// Only CRLF loses a code unit in the normalized view.
function originalOffset(text, offset) {
  for (let i = text.indexOf('\r\n'); i >= 0 && i < offset; i = text.indexOf('\r\n', i + 2)) offset++;
  return offset;
}

// Compare whole blocks, retaining all relative indentation and internal spaces.
// A change to a nested line alone could change Python/YAML semantics.
function blocks(source, find, replace) {
  const terminated = find.endsWith('\n');
  const lines = (terminated ? find.slice(0,-1) : find).split('\n').map(s => s.trimEnd());
  const nonempty = lines.filter(Boolean);
  if (nonempty.length < 2) return [];
  const base = nonempty.map(margin).reduce((a,b) => a.length <= b.length ? a : b);
  if (!nonempty.every(s => s.startsWith(base))) return [];
  const pattern = lines.map(s => s.slice(base.length));
  const anchor = pattern.findIndex(s => s && !margin(s));
  const rows = source.split('\n'), matches = [];
  let offset = 0, budget = 8 * rows.length + 10000;
  for (let i = 0; i + lines.length <= rows.length; offset += rows[i++].length + 1) {
    const row = rows[i + anchor].trimEnd();
    if (row.trimStart() !== pattern[anchor]) continue;
    const indent = margin(row);
    let end = offset;
    for (let j = 0; j < pattern.length; j++) {
      if (--budget < 0) throw new Error('Too many similar blocks. Use a shorter unique find or exact=true. No edits saved.');
      const actual = rows[i+j];
      if (actual.trimEnd() !== (pattern[j] ? indent + pattern[j] : '')) { end = -1; break; }
      end += actual.length + 1;
    }
    if (end < 0) continue;
    const missingBreak = terminated && end > source.length;
    const output = (missingBreak ? replace.replace(/\n$/, '') : replace).split('\n');
    const canShift = indent === base || output.every(s => !s.trim() || s.startsWith(base));
    matches.push({start:offset, end:end - (terminated && !missingBreak ? 0 : 1), missingBreak, replace:canShift
      ? output.map(s => s.trim() ? indent + s.slice(base.length) : s).join('\n') : null});
    if (matches.length === 5) break;
  }
  return matches;
}

function hint(source, find, replace) {
  if (/^ *\d+  /m.test(find)) return 'Remove display line numbers. Use workspace_read with line_numbers=false.';
  if (replace.trim() && source.includes(replace)) return 'Replacement already present. Check workspace_patch before retrying.';
  // Suggest a location, never use a partial anchor to authorize a write.
  const lines = find.split('\n').map(s => s.trim());
  for (const anchor of lines.sort((a,b) => b.length-a.length).slice(0,8)) {
    if (anchor.length < 3) break;
    const at = source.indexOf(anchor);
    if (at < 0) continue;
    const line = lineAt(source, at);
    return `Partial match at line ${line}. Use workspace_read from=${Math.max(1,line-3)} to=${line+4} line_numbers=false and copy the current block.`;
  }
  if (lines[0]?.length >= 4) {
    const key = lines[0].replace(/[ \t]/g,'');
    const index = source.split('\n').findIndex(s => s.replace(/[ \t]/g,'') === key);
    if (index >= 0) return 'Internal spacing differs at line ' + (index+1) + '. Use workspace_read from=' + (index+1) + ' to=' + (index+1) + ' line_numbers=false.';
  }
  return 'Use workspace_read with line_numbers=false and copy a shorter unique fragment. Check spelling, escapes and internal whitespace.';
}

function applyEdit(text, edit, index, path) {
  const prefix = `edit ${index + 1} in ${path}`;
  if (!edit || typeof edit.find !== 'string' || !edit.find || typeof edit.replace !== 'string')
    throw new Error(`${prefix}: provide a non-empty find and a string replace (empty string deletes).`);
  const {find, replace, exact} = edit;
  let mode = 'exact', view = text, needle = find, output = replace;
  let starts = occurrences(text, find, exact), end;
  if (!exact && !starts.length) {
    view = lf(text);
    needle = lf(find);
    output = lf(replace);
    mode = 'line endings';
    starts = occurrences(view, needle);
    // Only reinterpret double-encoded breaks if the literal spelling missed.
    // Do not unescape JSON, tabs, quotes or backslashes in source code.
    const decoded = escapedLines(needle);
    if (!starts.length && decoded !== needle && decoded.trim()) {
      needle = decoded;
      output = escapedLines(output);
      mode = 'escaped newlines';
      starts = occurrences(view, needle);
    }
    if (!starts.length && needle.includes('\n')) {
      const candidates = blocks(view, needle, output);
      starts = candidates.map(c => c.start);
      if (starts.length === 1) {
        ({end,replace:output} = candidates[0]);
        if (output === null) throw new Error(`${prefix}: replacement indentation is inconsistent. Copy the block using workspace_read with line_numbers=false.`);
      }
      const match = candidates[0]?.missingBreak ? 'missing final newline' : 'indentation';
      mode = mode === 'escaped newlines' ? 'escaped newlines and ' + match : match;
    }
  }
  if (starts.length !== 1) {
    const why = starts.length
      ? `Lines ${starts.map(at => lineAt(view,at)).join(', ')}. Include unique surrounding code in find and replace.`
      : hint(lf(text),lf(needle),lf(output));
    throw new Error(`${prefix}: "find" must match exactly once, matched ${starts.length === 5 ? 'at least ' : ''}${starts.length} times. ${why} No edits saved.`);
  }
  let start = starts[0];
  end ??= start + needle.length;
  if (view !== text) {
    start = originalOffset(text,start);
    end = originalOffset(text,end);
  }
  if (!exact && /[\r\n\u2028\u2029]/.test(output)) {
    const firstBreak = /\r\n|[\r\n\u2028\u2029]/;
    const eol = text.slice(start,end).match(firstBreak)?.[0] || text.slice(end).match(firstBreak)?.[0] || text.match(firstBreak)?.[0];
    if (eol) {
      const adjusted = output.replace(newline,eol);
      if (mode === 'exact' && adjusted !== output) mode = 'line endings';
      output = adjusted;
    }
  }
  return {text:text.slice(0,start) + output + text.slice(end), mode, line:lineAt(text,start)};
}

module.exports = {applyEdit};
