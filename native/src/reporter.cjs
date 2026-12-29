module.exports = async function* nodeReporter(source) {
  const display = v => typeof v === 'string' ? v.slice(0, 5000) : require('util').inspect(v, { depth: 5, maxArrayLength: 50, maxStringLength: 5000, customInspect: false });
  const error = (e, depth = 0) => e ? { name: e.name, message: String(e.message || '').slice(0, 16000), stack: String(e.stack || '').slice(0, 30000), code: e.code, failureType: e.failureType, ...(Object.hasOwn(e, 'expected') ? { expected: display(e.expected), actual: display(e.actual) } : {}), ...(depth < 3 && e.cause ? { cause: error(e.cause, depth + 1) } : {}) } : null;
  for await (const event of source) {
    if (!['test:pass', 'test:fail'].includes(event.type)) continue;
    const d = event.data;
    yield JSON.stringify({ type: event.type, data: { name: String(d.name).slice(0, 4096), file: d.file, line: d.line, nesting: d.nesting, testNumber: d.testNumber, skip: !!d.skip, todo: !!d.todo, details: { type: d.details?.type, duration_ms: d.details?.duration_ms, error: error(d.details?.error) } } }) + '\n';
  }
};
