const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-feature-'));
Object.assign(process.env, { DT_HOME: home, DT_NO_DOCTOR: '1', DT_LOG: 'quiet', DT_STATE_BACKEND: 'legacy' });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ envs: { dev: {} } }));
const A = require('../lib/access'),
  T = require('../lib/tools'),
  R = require('../lib/results');
const model = {
  title: 'Order placed',
  entities: [
    { id: 'order', name: 'Order', kind: 'Entity' },
    { id: 'created', name: 'Order created', kind: 'Event' },
  ],
  relations: [
    {
      sourceId: 'order',
      targetId: 'created',
      label: 'emits',
      from: 'id',
      to: 'order_id',
      source: 'SHOP/orders @ abc',
      start: 'postgres: insert order',
      end: 'kafka: order_created',
      steps: [
        {
          name: 'map',
          guard: 'New order',
          loc: 'Mapper.java:4',
          body: '</script><script>window.injected=true</script>',
        },
      ],
    },
  ],
};
const run = (storyId, fn, role = 'user') => A.run({ multiUser: true, principalId: 'dev', storyId, role }, fn);
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
test('chat drafts have immutable revisions, compare before write and isolate stories', async () => {
  await run('one', async () => {
    const first = await T.call('feature_save', { id: 'checkout', expected_revision: null, model });
    assert.equal(first.revision, 1);
    const edit = { id: 'checkout', expected_revision: 1, model: { ...model, title: 'Updated' } };
    assert.equal((await T.call('feature_save', edit)).revision, 2);
    await assert.rejects(T.call('feature_save', edit), /changed/);
    const past = await T.call('feature_get', { id: 'checkout', revision: 1 });
    assert.deepEqual(past.model, model);
    assert.deepEqual(past.history, [2, 1]);
    assert.equal((await T.call('feature_list', {})).features[0].title, 'Updated');
    await assert.rejects(T.call('feature_prepare', { id: 'checkout' }), /admin/i);
    const snapshot = await T.call('feature_view', { id: 'checkout', revision: 1 });
    const id = snapshot.view.split('/').pop();
    const record = R.load(id);
    assert.equal(record.view, 'feature-model');
    assert.equal(record.data.model.title, 'Order placed');
    const page = require('../lib/views').render(record.view, record.data, {});
    assert.match(page, /Edit latest draft/);
    assert.doesNotMatch(page, /<script>window.injected/);
    await run('two', async () => {
      assert.deepEqual((await T.call('feature_list', {})).features, []);
      await assert.rejects(T.call('feature_get', { id: 'checkout' }), /unavailable/);
      assert.equal(R.load(id), null);
    });
  });
  await run(
    'one',
    async () => {
      const draft = await T.call('feature_prepare', { id: 'checkout' });
      assert.equal(draft.tool, 'architecture_save');
      assert.equal(draft.arguments.expected_revision, null);
      assert.equal(draft.arguments.document.relations[0].fields[0].to, 'order_id');
      assert.match(draft.arguments.document.body, /Mapper.java/);
      assert.doesNotMatch(draft.arguments.document.body, /injected/);
      assert.equal(require('../lib/architecture-store').list().total, 0);
    },
    'admin',
  );
});
test('ad hoc visualization does not save a draft and enforces shape and references', async () => {
  const result = await T.call('feature_view', { model });
  assert.ok(result.view);
  assert.deepEqual((await T.call('feature_list', {})).features, []);
  for (const id of ['../foo', '_stories', 'a/b'])
    await assert.rejects(T.call('feature_save', { id, expected_revision: null, model }));
  for (const patch of [
    { entities: [] },
    { entities: [...model.entities, model.entities[0]] },
    { relations: [{ ...model.relations[0], to: '' }] },
    { unexpected: true },
  ]) {
    await assert.rejects(T.call('feature_view', { model: { ...model, ...patch } }));
  }
});
test('radial code search descends retained folders and offers a subtree glob', async () => {
  const source = path.join(home, 'source');
  fs.mkdirSync(path.join(source, 'api/core'), { recursive: true });
  fs.writeFileSync(path.join(source, 'api/core/Order.java'), 'class Order {}');
  require('../lib/codeindex').build(source, 'SHOP/orders', {
    sha: 'a'.repeat(40),
    project: 'SHOP',
    repo: 'orders',
  });
  const args = { tool: 'code_search', field: 'glob', tree: true, arguments: { repo: 'SHOP/orders' } };
  const W = require('../lib/workbench');
  assert.equal((await W.choices(args)).choices[0].browse, 'api/');
  const page = await W.choices({ ...args, directory: 'api/core/' });
  assert.deepEqual(
    page.choices.map((c) => c.value),
    ['api/core/**/*', 'api/core/Order.java'],
  );
  assert.equal(
    (await T.call('code_search', { repo: 'SHOP/orders', pattern: 'Order', glob: page.choices[0].value })).rows
      .length,
    1,
  );
});
test('workbench_map hands off an owned redacted draft without running the suggested call', async () => {
  await run('one', async () => {
    const draft = await T.call('workbench_map', {
      tool: 'pg_query',
      arguments: { sql: 'select $1', params: [42] },
      field: 'env',
    });
    const url = new URL(draft.editor);
    assert.equal(url.searchParams.get('story'), 'one');
    assert.ok(!url.href.includes('select'));
    assert.equal(draft.selector.choices[0].value, 'dev');
    const id = url.searchParams.get('draft');
    const W = require('../lib/workbench');
    assert.equal(W.evidence(id).result.result.arguments.params[0], 42);
    await run('two', () => assert.throws(() => W.evidence(id), /unavailable/));
  });
  const granted = A.normalize({
    multiUser: true,
    principalId: 'limited',
    storyId: 'one',
    tools: ['workbench_map'],
  });
  await assert.rejects(
    A.run(granted, () => T.call('workbench_map', { tool: 'pg_query' })),
    /denied|allow|available|permission/i,
  );
});
test('feature access refuses symlinks to other story data', async () => {
  const dir = path.join(home, 'features');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(home, path.join(dir, 'linked'), 'dir');
  await assert.rejects(T.call('feature_save', { id: 'linked', expected_revision: null, model }), /symbolic link/);
  assert.ok(!fs.existsSync(path.join(home, '1.json')));
});
