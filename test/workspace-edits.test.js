const test = require('node:test');
const assert = require('node:assert/strict');
const {applyEdit} = require('../lib/workspace-edits');
const edit = (text,find,replace,exact) => applyEdit(text,{find,replace,exact},0,'src/App.java');

test('multiline edits translate offsets and line breaks without rewriting surrounding bytes', () => {
  for (const eol of ['\n','\r\n','\r','\u2028','\u2029']) {
    const source = ['🔧','start','a','b','last'].join(eol);
    for (const br of ['\n','\r\n','\r','\u2028','\u2029','\\n','\\r\\n']) {
      const result = edit(source,'a'+br+'b','x'+br+'$&$1');
      assert.equal(result.line,3);
      assert.equal(result.text,['🔧','start','x','$&$1','last'].join(eol));
    }
  }
  assert.equal(edit('a\r\nb\r\nc\n','\nb','\nx').text,'a\r\nx\r\nc\n');
  assert.equal(edit('a\r\nb\r\nc\n','b','b\nb2').text,'a\r\nb\r\nb2\r\nc\n');
  assert.equal(edit('a\r\nb\r\nc\n','b\nc','b').text,'a\r\nb\n');
  assert.equal(edit('a\r\nb','a\r','').text,'b');
});

test('literal source escapes win and double-encoded blocks preserve quoted escapes', () => {
  assert.equal(edit('a\\nb\na\nb','a\\nb','x\\ny').text,'x\\ny\na\nb');
  assert.equal(edit('log("\\n");\nnext();','log("\\n");\\nnext();','log("\\n");\\nreturn;').text,'log("\\n");\nreturn;');
  assert.throws(()=>edit('a\nb','a\\\\nb','x'),/matched 0/);
  assert.throws(()=>edit('a\r\nb','a\nb','x',true),/matched 0/);
  assert.equal(edit('a\r\nb','a','a\nz',true).text,'a\nz\r\nb');
});

test('whole blocks tolerate consistent margins and trailing spaces only', () => {
  const block = 'if (ok) {\n  send();\n}';
  const before = 'top\r\n\tif (ok) {  \r\n\t  send();\r\n\t}\r\nend';
  const result = edit(before,block,block.replace('send();','send();\n  save();'));
  assert.equal(result.mode,'indentation');
  assert.equal(result.text,'top\r\n\tif (ok) {\r\n\t  send();\r\n\t  save();\r\n\t}\r\nend');
  assert.equal(edit('  x\n  y\nz','x\ny\n','').text,'z');
  assert.throws(()=>edit('  x\n    y','x\ny','z'),/matched 0/);
  assert.throws(()=>edit('  x\n  a  b','x\na b','z'),/matched 0/);
  assert.throws(()=>edit('  x\n  y','    x\n    y','z'),/indentation is inconsistent/);
});

test('ambiguity, stale snippets and copied display numbers give bounded guidance', () => {
  assert.throws(()=>edit('aaa','aa','x'),/matched 2 times.*Lines 1, 1/);
  assert.throws(()=>edit('a\r\nb\ra\r\nb','a\nb','x'),/Lines 1, 3/);
  assert.throws(()=>edit('  x\n  y\n\tx\n\ty','x\ny','z'),/Lines 1, 3/);
  assert.throws(()=>edit('start\nanchor\nnew','anchor\nold longer','replacement'),/line 2.*workspace_read.*from=1.*to=6/);
  assert.throws(()=>edit('updated','old','updated'),/already present/);
  assert.throws(()=>edit('start\nend','    1  start\n    2  end','x'),/line_numbers=false/);
  assert.throws(()=>edit('a','','b'),/non-empty/);
  assert.throws(()=>edit('a','a',undefined),/string replace/);
});

test('missing final newline stays absent and single-line spacing differences are hints only',()=>{
  assert.equal(edit('a\r\nb','a\nb\n','a\nc\n').text,'a\r\nc');
  assert.throws(()=>edit('other\nsum(a, b);','sum(a,b);','result();'),/spacing differs at line 2/);
});
