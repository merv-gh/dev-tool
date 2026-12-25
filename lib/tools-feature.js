// A feature draft lives in one story. Revisions are immutable, including when
// two CLI/server processes edit the same draft concurrently.
const fs = require('node:fs'),
  path = require('node:path');
const A = require('./access'),
  R = require('./results');
const text = (description, maxLength = 1000) => ({ type: 'string', description, maxLength });
const key = { ...text('Stable lowercase identifier', 90), pattern: '^[a-z0-9][a-z0-9_-]{0,89}$' };
const revision = { type: 'integer', minimum: 1, description: 'Exact draft revision. Omit for latest.' };
const list = (properties, required, maxItems = 200) => ({
  type: 'array',
  maxItems,
  items: { type: 'object', additionalProperties: false, properties, required },
});
const name = text('Display name', 250),
  source = text('Cite the evidence or identify the assumption', 2000);
const model = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'entities', 'relations'],
  properties: {
    title: text('Feature or business action', 250),
    entities: list(
      {
        id: key,
        name,
        kind: {
          enum: ['Entity', 'Event', 'Projection', 'Service', 'Repository', 'Method', 'Topic', 'Table'],
          type: 'string',
        },
        fields: text('Comma separated fields'),
        ref: text('Table, topic or code location'),
        source,
      },
      ['id', 'name', 'kind'],
    ),
    relations: list(
      {
        sourceId: key,
        targetId: key,
        label: text('Directional verb', 400),
        card: { type: 'string', enum: ['1 → 1', '1 → many', 'many → 1', 'many → many', '0..1 → 1'] },
        from: text('Source field', 500),
        to: text('Destination field', 500),
        start: text('First side effect'),
        end: text('Next side effect'),
        source,
        steps: list(
          {
            name,
            loc: text('Repository, revision, file:line'),
            guard: text('Condition or mapping'),
            body: text('Source excerpt or pseudocode, never executed', 8000),
            kind: { type: 'string', enum: ['Proposed', 'Tool sample', 'Manual note'] },
          },
          ['name'],
          100,
        ),
      },
      ['sourceId', 'targetId', 'label'],
    ),
  },
};
function fail(message, code = 'DT_ARGUMENT_INVALID', statusCode = 400) {
  throw Object.assign(Error(message), { code, statusCode });
}
function validate(m) {
  require('./schema').assert(m, model);
  if (!m.title.trim() || Buffer.byteLength(JSON.stringify(m)) > 512000)
    fail('Provide a title and keep the feature under 512 KB');
  const ids = new Set(),
    names = new Set();
  for (const n of m.entities) {
    const label = n.name.trim().toLowerCase();
    if (!label || names.has(label) || ids.has(n.id)) fail('Entities need unique IDs and names');
    ids.add(n.id);
    names.add(label);
  }
  for (const r of m.relations) {
    if (!ids.has(r.sourceId) || !ids.has(r.targetId)) fail('Both relationship endpoints must exist');
    if (!r.label.trim() || r.steps?.some((s) => !s.name.trim())) fail('Name each relationship and step');
    if (!!r.from?.trim() !== !!r.to?.trim()) fail('Map both fields or neither');
  }
  return m;
}
const root = () =>
  require('./durable-private-store').create(A.scopedDirectory(path.join(require('./config').HOME, 'features')));
const valid = new RegExp(key.pattern);
function folder(id) {
  if (typeof id !== 'string' || !valid.test(id)) fail('Invalid feature id');
  return root().safe(id);
}
function entries(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return [];
  }
}
const versions = (id) =>
  entries(folder(id))
    .filter((n) => /^[1-9]\d*\.json$/.test(n))
    .map((n) => parseInt(n, 10))
    .sort((a, b) => b - a);
function editor(id) {
  const { storyId } = A.current();
  return (
    R.publicUrl() +
    '/workbench?' +
    new URLSearchParams({ radial: '1', story: storyId, ...(id ? { feature: id } : {}) })
  );
}
function read(id, revision) {
  return JSON.parse(fs.readFileSync(root().safe(id, revision + '.json'), 'utf8'));
}
function get({ id, revision }) {
  const history = versions(id);
  revision ??= history[0];
  if (!history.includes(revision)) fail('Feature or revision unavailable in this story', 'DT_NOT_FOUND', 404);
  const record = read(id, revision);
  return { ...record, latest: history[0], history, editor: editor(id) };
}
function save({ id, expected_revision, model, reason }) {
  const dir = folder(id),
    latest = versions(id)[0] ?? null;
  const conflict = () => fail('Feature changed. Reload the latest revision before saving.', 'STATE_CONFLICT', 409);
  validate(model);
  if (expected_revision !== latest) conflict();
  const revision = (latest || 0) + 1,
    at = new Date().toISOString();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, require('node:crypto').randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify({ id, revision, at, reason, model }), { flag: 'wx', mode: 0o600 });
    // An exclusive link publishes the entire revision or loses the race.
    fs.linkSync(tmp, path.join(dir, revision + '.json'));
  } catch (e) {
    if (e.code === 'EEXIST') conflict();
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { id, revision, at, editor: editor(id) };
}
function browse({ query = '' }) {
  const features = [];
  for (const id of entries(root().safe()).filter((n) => valid.test(n))) {
    const history = versions(id);
    if (!history.length) continue;
    const { model, revision, at } = read(id, history[0]);
    if ((id + ' ' + model.title).toLowerCase().includes(query.toLowerCase()))
      features.push({ id, title: model.title, revision, at });
  }
  return { features: features.sort((a, b) => b.at.localeCompare(a.at)), editor: editor() };
}
function view(a) {
  if (!a.id && !a.model) fail('Provide a saved feature id or an unsaved model');
  if (a.model && (a.id || a.revision)) fail('Choose either a model or a saved draft');
  const record = a.model ? { model: validate(a.model) } : get(a);
  const { model, id, revision } = record;
  return {
    id,
    revision,
    editor: editor(id),
    view: R.saveView('feature-model', { model, id, revision, story: A.current().storyId }, { title: model.title }),
  };
}
function prepare(a) {
  A.requireAdmin();
  const { id, revision, model: m } = get(a);
  const kinds = new Map([
    ['Table', 'table'],
    ['Topic', 'topic'],
    ['Service', 'service'],
    ['Repository', 'library'],
  ]);
  const nodes = m.entities.map((n) => ({
    id: n.id,
    name: n.name,
    kind: kinds.get(n.kind) || 'component',
    description: [n.kind, n.ref, n.fields].filter(Boolean).join(' · '),
    evidence: n.source ? [n.source] : [],
  }));
  const relations = m.relations.map((r) => {
    if (!r.source?.trim()) fail('Provide a source for every relationship before preparing publication');
    return {
      from: r.sourceId,
      to: r.targetId,
      label: [r.label, r.card].filter(Boolean).join(' '),
      fields: r.from ? [{ from: r.from, to: r.to }] : [],
      evidence: [r.source],
    };
  });
  const body = m.relations
    .map((r) =>
      [
        r.sourceId + ' → ' + r.targetId,
        r.start,
        ...(r.steps || []).map((s) => [s.kind || 'Proposed', s.name, s.loc, s.guard].filter(Boolean).join(' · ')),
        r.end,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
  const document = { title: m.title, nodes, relations, body, flows: [{ id, title: m.title, steps: relations }] };
  require('./architecture-store').normalize(document);
  return {
    tool: 'architecture_save',
    arguments: {
      id,
      expected_revision: null,
      reason: 'Reviewed feature ' + id + ' revision ' + revision,
      document,
    },
  };
}
module.exports = () =>
  [
    {
      name: 'feature_list',
      description: 'Search story-local feature drafts. Returns a link to the radial tool map.',
      input: { query: text('Title or ID') },
      run: browse,
    },
    {
      name: 'feature_get',
      description: 'Read an editable feature domain model, ordered code walks and revision history in this story.',
      input: { id: key, revision },
      required: ['id'],
      run: get,
    },
    {
      name: 'feature_save',
      description:
        'Save the complete feature draft with entities, relationships and ordered code steps between side effects. Use expected_revision null for new or feature_get.latest to edit. Story only. Use feature_view to visualize.',
      input: { id: key, expected_revision: { type: ['integer', 'null'] }, model, reason: text('Edit summary') },
      required: ['id', 'expected_revision', 'model'],
      run: save,
    },
    {
      name: 'feature_view',
      description:
        'Render an interactive inline domain model and expandable code walks. Supply a draft id (optional revision) OR an unsaved model. Return the view to chat.',
      input: { id: key, revision, model },
      run: view,
    },
    {
      name: 'feature_prepare',
      description:
        'ADMIN: prepare, without publishing, architecture_save arguments for a saved feature. Check all citations and field mappings before sharing. Omits source excerpts.',
      input: { id: key, revision },
      required: ['id'],
      run: prepare,
    },
  ].map((t) => ({
    ...t,
    group: 'architecture',
    origin: 'built-in',
    strictInput: true,
    logArgs: ['id', 'revision'],
  }));
