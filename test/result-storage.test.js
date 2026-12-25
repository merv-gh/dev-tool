const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-result-storage-'));
for (const key of ['DT_CACHE_DIR', 'DT_CONFIG_DIR', 'DT_RESULTS_MAX_MB', 'DT_RATE_PER_SEC', 'DT_RATE_MAX_WAIT_MS']) delete process.env[key];
Object.assign(process.env, { DT_HOME: home, DT_STATE_BACKEND: 'legacy', DT_LOG: 'quiet' });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
  envs: { dev: {} }, server: { networkBudgets: { 'es:*': { ratePerSec: 2 }, 'es:test': { ratePerSec: 0 } } },
}));
const R = require('../lib/results'), A = require('../lib/access'), trace = require('../lib/trace');
const dir = path.join(home, 'cache', 'results');
const owner = (storyId, role = 'admin') => ({ multiUser: true, principalId: 'one', storyId, role });
const old = new Date(Date.now() - 10 * 86400000);
function save(date = old) {
  const id = R.referenceId(R.saveView('json', { example: true }));
  const file = path.join(dir, id + '.json');
  fs.utimesSync(file, date, date);
  return { id, file, size: fs.statSync(file).size };
}
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('live requests reserve 250 ms intervals by default, with independent targets and overrides', async t => {
  const limit = require('../lib/limit');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const calls = ['pg:dev', 'pg:dev', 'pg:dev', 'pg:test', 'es:dev', 'es:dev', 'es:test', 'es:test'].map(key => limit.take(key));
  t.mock.timers.tick(500);
  assert.deepEqual(await Promise.all(calls), [0, 250, 500, 0, 0, 500, 0, 0]);
});

test('low space adds an actionable trace note without probing on every save', async t => {
  let checks = 0;
  t.mock.method(fs, 'statfsSync', folder => {
    assert.equal(folder, dir);
    checks++;
    return { bavail: 1500, bsize: 1000000 };
  });
  await trace.call('example', {}, {}, () => {
    R.save('pg', [], {});
    R.saveTool('example', '{}');
    assert.match(trace.current().notes.join(' '), /Low result storage .*1.5 GB free.*Runtime.*Result storage/);
  });
  assert.equal(checks, 1);
  assert.deepEqual(R.storage(), { freeBytes: 1500000000, low: true, critical: true });
  fs.statfsSync.mock.mockImplementation(() => { throw Error('unsupported'); });
  assert.equal(R.storage(), null);
});

test('cleanup previews only eligible files and requires confirmation for the same scope, age and contents', async () => {
  const outside = save();
  const other = A.run(owner('other'), () => save());
  await A.run(owner('here'), async () => {
    const first = save(), second = save(), recent = save(new Date());
    const pinned = save();
    R.retain(pinned.id, 'named-view:1');
    const link = path.join(dir, first.id.slice(0, -18) + 'abcdef123456789abc.json');
    fs.symlinkSync(outside.file, link);
    const preview = await R.cleanup({ days: 7 });
    assert.equal(preview.count, 2);
    assert.equal(preview.bytes, first.size + second.size);
    assert.ok(R.load(first.id));
    await assert.rejects(R.cleanup({ days: 1, confirm: preview.revision }), { statusCode: 409 });
    await assert.rejects(A.run(owner('other'), () => R.cleanup({ days: 7, confirm: preview.revision })), { statusCode: 409 });
    R.retain(second.id, 'task:1');
    await assert.rejects(R.cleanup({ days: 7, confirm: preview.revision }), { statusCode: 409 });
    const updated = await R.cleanup({ days: 7 });
    assert.deepEqual(await R.cleanup({ days: 7, confirm: updated.revision }), { removed: 1, removedBytes: first.size, skipped: 0 });
    assert.equal(R.load(first.id), null);
    for (const item of [recent, pinned, second]) assert.ok(R.load(item.id));
    assert.ok(fs.lstatSync(link).isSymbolicLink());
  });
  assert.ok(R.load(outside.id));
  assert.ok(fs.existsSync(other.file));
  assert.equal((await R.cleanup({ days: 7 })).count, 1);
});

test('cleanup denies non-admins, invalid ages and busy results', async () => {
  await assert.rejects(A.run(owner('here', 'user'), () => R.cleanup({ days: 7 })), { statusCode: 403 });
  for (const days of [0, -1, 0.1, '1', null, undefined, 3651])
    await assert.rejects(R.cleanup({ days }), { statusCode: 400 });
  await A.run(owner('busy'), async () => {
    const item = save();
    fs.mkdirSync(item.file + '.lock');
    const { revision } = await R.cleanup({ days: 7 });
    assert.deepEqual(await R.cleanup({ days: 7, confirm: revision }), { removed: 0, removedBytes: 0, skipped: 1 });
    assert.ok(R.load(item.id));
  });
});

test('automatic pruning reuses immutable file sizes and still enforces count and pinning', t => {
  A.run(owner('limit'), () => {
    const pinned = save();
    R.retain(pinned.id, 'named-view:limit');
    const prefix = pinned.id.slice(0, 34);
    for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(dir, prefix + 'aaa00000' + String(i).padStart(18, '0') + '.json'), '{}');
    save();
    const lstat = t.mock.method(fs, 'lstatSync');
    R.saveTool('example', '{}');
    assert.ok(lstat.mock.callCount() < 5);
    assert.equal(fs.readdirSync(dir).filter(name => name.startsWith(prefix)).length, 501);
    assert.ok(R.load(pinned.id));
  });
});
