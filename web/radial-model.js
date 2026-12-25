'use strict';
window.radialModel = function ({
  $,
  root,
  element,
  button,
  call,
  tools,
  guard,
  link,
  switchMode,
  selectTool,
  runs,
  conf,
}) {
  const blank = () => ({ title: 'Untitled feature', nodes: [], edges: [] });
  let model = blank(),
    undo = [],
    active = 0,
    expanded = 0,
    id,
    revision = null,
    latest = null,
    history = [],
    saved = '',
    busy = false;
  const dirty = () => saved !== JSON.stringify(model);
  saved = JSON.stringify(model);
  const discard = () => !busy && (!dirty() || confirm('Discard changes to this draft?'));
  const enabled = (name) => tools.has('feature_' + name);
  function serialize() {
    return {
      title: model.title,
      entities: model.nodes,
      relations: model.edges.map(({ a, b, ...rest }) => ({
        ...rest,
        sourceId: model.nodes[a].id,
        targetId: model.nodes[b].id,
      })),
    };
  }
  function install(record) {
    const m = record?.model;
    model = m
      ? {
          title: m.title,
          nodes: m.entities,
          edges: m.relations.map(({ sourceId, targetId, ...rest }) => ({
            ...rest,
            a: m.entities.findIndex((n) => n.id === sourceId),
            b: m.entities.findIndex((n) => n.id === targetId),
            steps: rest.steps || [],
          })),
        }
      : blank();
    id = record?.id;
    revision = record?.revision ?? null;
    latest = record?.latest ?? null;
    history = record?.history || [];
    saved = JSON.stringify(model);
    undo = [];
    active = expanded = 0;
    const url = new URL(location.href);
    if (id) url.searchParams.set('feature', id);
    else url.searchParams.delete('feature');
    window.history.replaceState(null, '', url);
    panel();
    library();
  }
  async function load(key, rev) {
    if (!discard()) return state();
    busy = true;
    try {
      install(await call('feature_get', { id: key, revision: rev }));
    } finally {
      busy = false;
      state();
    }
  }
  const library = guard(async () => {
    if (!enabled('list') || !enabled('get')) {
      $('#fm-library').hidden = true;
      return;
    }
    const out = await call('feature_list', {});
    $('#fm-library').replaceChildren(
      new Option('Open draft…', ''),
      ...out.features.map((v) => new Option(v.title + ' · r' + v.revision, v.id)),
    );
  });
  function state() {
    $('#fm-state').textContent = [
      conf.identity.storyId,
      id,
      revision ? 'r' + revision : 'New draft',
      dirty() ? 'Unsaved changes' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    $('#fm-history').replaceChildren(
      ...history.map((r) => new Option('r' + r + (r === latest ? ' · latest' : ''), r)),
    );
    $('#fm-history').value = revision;
    $('#fm-history').hidden = history.length < 2;
    $('#fm-save').disabled = busy || !enabled('save');
    $('#fm-publish').disabled = busy || !id || dirty();
  }
  async function persist(key) {
    if (busy) return;
    const payload = serialize(),
      snapshot = JSON.stringify(model);
    busy = true;
    state();
    try {
      const r = await call('feature_save', { id: key, expected_revision: latest, model: payload });
      saved = snapshot;
      id = key;
      revision = latest = r.revision;
      history.unshift(revision);
      const url = new URL(location.href);
      url.searchParams.set('feature', id);
      window.history.replaceState(null, '', url);
      library();
      status.textContent = 'Saved revision ' + revision + '.';
    } finally {
      busy = false;
      state();
    }
  }
  function save() {
    if (detail.querySelector('form')) {
      status.textContent = 'Apply or cancel the open edit first.';
      return;
    }
    if (id) {
      if (revision !== latest && !confirm('Restore this version as a new revision?')) return;
      return persist(id);
    }
    form(
      'Save a new draft',
      [
        ['title', 'Feature name', model.title, null, true],
        [
          'id',
          'Stable ID · lowercase letters, digits, _ or -',
          model.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 90),
          null,
          true,
        ],
      ],
      (o) => {
        if (!/^[a-z0-9][a-z0-9_-]{0,89}$/.test(o.id)) return 'Choose a valid ID starting with a letter or digit.';
        if (o.title !== model.title) remember();
        model.title = o.title;
        panel();
        guard(persist)(o.id);
      },
      null,
      'Save draft',
    );
  }
  function capture({ value, run, ref }, step) {
    panel();
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const origin = [run.env, run.arguments?.repo, ref, run.recordView?.split('/').pop()]
      .filter(Boolean)
      .join(' · ');
    if (step) {
      if (!model.edges[active]) {
        status.textContent = 'Create a relationship before capturing a code step.';
        return;
      }
      editStep(-1, {
        name: value?.name || run.tool,
        loc: origin + ' ' + (value?.file || run.arguments?.path || ''),
        body: (value?.text || text).toString().slice(0, 8000),
      });
    } else {
      const kind = run.tool.startsWith('kafka')
        ? 'Event'
        : run.tool === 'bitbucket_repos'
          ? 'Repository'
          : 'Entity';
      editNode(-1, {
        name: String(value?.name || value?.repo || run.arguments?.topic || run.tool),
        kind,
        fields: value && typeof value === 'object' ? Object.keys(value).join(', ').slice(0, 1000) : '',
        ref: String(
          value?.file || run.arguments?.index || run.arguments?.topic || (typeof value === 'string' ? text : ''),
        ).slice(0, 1000),
        source: origin,
      });
    }
  }
  const kinds = ['Entity', 'Event', 'Projection', 'Service', 'Repository', 'Method', 'Topic', 'Table'];
  const color = (kind) =>
    'var(--' +
    ['blue', 'violet', 'link', 'rust', 'blue', 'pink', 'violet', 'link'][Math.max(0, kinds.indexOf(kind))] +
    ')';
  const detail = $('#fm-detail'),
    status = $('#fm-status'),
    nodeName = (i) => model.nodes[i]?.name || '';
  function remember() {
    undo.push(structuredClone({ model, active, expanded }));
    if (undo.length > 24) undo.shift();
  }
  function finish(msg) {
    panel();
    status.textContent = msg;
    state();
  }
  function header(target, title, actions = []) {
    const top = element('div', null, 'strip spread');
    top.append(element('strong', title));
    const buttons = element('div', null, 'strip');
    buttons.append(...actions);
    top.append(buttons);
    target.append(top);
  }
  function item(label, sub, kind, fn, icon) {
    const b = button('', fn, 'item'),
      s = element('span'),
      tag = element('span', icon || kind[0], 'kind');
    tag.style.setProperty('--kind', color(kind));
    s.append(element('b', label), element('small', sub));
    b.append(tag, s);
    return b;
  }
  function panel() {
    switchMode(true);
    state();
    $('#fm-name').textContent = model.title;
    $('#fm-undo').disabled = !undo.length;
    status.textContent = '';
    const nodes = $('#fm-entities'),
      edges = $('#fm-links'),
      results = $('#fm-results');
    nodes.replaceChildren();
    edges.replaceChildren();
    results.replaceChildren();
    detail.replaceChildren();
    model.nodes.forEach((v, i) =>
      nodes.append(item(v.name, v.kind + (v.ref ? ' · ' + v.ref : ''), v.kind, () => editNode(i))),
    );
    model.edges.forEach((r, i) => {
      const b = item(
        nodeName(r.a) + ' → ' + nodeName(r.b),
        [r.label, r.card].filter(Boolean).join(' · '),
        'Projection',
        () => {
          active = i;
          expanded = 0;
          finish('');
        },
        '↗',
      );
      b.setAttribute('aria-pressed', String(i === active));
      edges.append(b);
    });
    runs.forEach((run, i) => {
      if (!run.ok || run.result === undefined) return;
      const value = run.result?.rows?.[0] ?? run.result;
      results.append(
        item(
          run.tool,
          '#' + (i + 1) + (run.result?.rows?.length ? ' · first row' : ' · result'),
          'Entity',
          () => capture({ run, value, ref: '#' + (i + 1) + ' ' + run.tool }, false),
          '+',
        ),
      );
    });
    if (!results.childElementCount)
      results.append(element('small', 'Run a tool, then choose a result or code step.'));
    const r = model.edges[active];
    if (!r) {
      detail.append(
        element('p', 'Add entities, then connect them to describe a feature.'),
        model.nodes.length < 2
          ? button('+ Add entity', () => editNode(), 'primary')
          : button('+ Connect two entities', () => editEdge(), 'primary'),
      );
      return;
    }
    header(detail, 'Relationship', [button('Edit link', () => editEdge(active))]);
    const map = element('div', null, 'fm-map');
    const end = (i) => {
      const n = model.nodes[i],
        b = button('', () => editNode(i), 'end');
      b.style.setProperty('--kind', color(n.kind));
      b.append(element('strong', n.name), element('small', n.ref || n.kind));
      return b;
    };
    const edge = button('', () => editEdge(active), 'edge');
    edge.append(element('b', r.label), element('span', null, 'shaft'), element('small', r.card));
    map.append(end(r.a), edge, end(r.b));
    detail.append(map);
    if (r.from && r.to)
      detail.append(
        element('div', nodeName(r.a) + '.' + r.from + '  →  ' + nodeName(r.b) + '.' + r.to, 'mapping'),
      );
    const h = element('div', null, 'fm-walktitle');
    const add = button('+ Step  W', () => editStep());
    add.id = 'fm-step';
    header(h, 'Code walk', [add]);
    detail.append(h);
    const effect = (name, action) => {
      const div = element('div', null, 'fm-effect'),
        text = element('span');
      const colon = action.indexOf(':');
      text.append(element('strong', colon < 0 ? action : action.slice(colon + 1).trim()));
      if (colon > 0) text.append(element('small', action.slice(0, colon)));
      div.append(element('span', name, 'badge'), text);
      return div;
    };
    const lines = element('div', null, 'fm-lines');
    detail.append(effect('FROM', r.start || nodeName(r.a)), lines);
    if (!r.steps.length)
      lines.append(element('div', 'No code attached. Add a step or capture a search hit.', 'fm-sub'));
    r.steps.forEach((s, i) => {
      const line = element('div', null, 'fm-line'),
        toggle = button(
          '',
          () => {
            expanded = expanded === i ? -1 : i;
            finish('');
          },
          'fm-toggle',
        );
      const desc = element('span');
      desc.append(
        element('b', (expanded === i ? '▾ ' : '▸ ') + s.name),
        element('small', s.loc || s.guard || 'Manual step'),
      );
      toggle.append(desc, element('span', s.kind || 'Proposed', 'tag'));
      toggle.setAttribute('aria-expanded', String(i === expanded));
      line.append(toggle);
      if (i === expanded) {
        const body = element('div', null, 'fm-code');
        if (s.guard) body.append(element('div', s.guard));
        if (s.body) body.append(element('pre', s.body));
        const move = (delta) => {
          remember();
          r.steps.splice(i + delta, 0, r.steps.splice(i, 1)[0]);
          expanded = i + delta;
          finish('Step moved.');
        };
        const bar = element('div', null, 'strip'),
          up = button('↑', () => move(-1)),
          down = button('↓', () => move(1));
        up.setAttribute('aria-label', 'Move step earlier');
        down.setAttribute('aria-label', 'Move step later');
        up.disabled = i === 0;
        down.disabled = i === r.steps.length - 1;
        bar.append(
          button('Edit step', () => editStep(i)),
          up,
          down,
        );
        body.append(bar);
        line.append(body);
      }
      lines.append(line);
    });
    detail.append(
      effect('TO', r.end || nodeName(r.b)),
      element('div', r.source || 'User-defined relationship', 'fm-sub'),
    );
    detail.append(element('div', 'Design path · Runtime delivery unverified', 'fm-sub'));
    const preview = element('details', null, 'fm-bound'),
      steps = [
        r.start || nodeName(r.a),
        ...r.steps.map((s) => s.name + (s.guard ? ' | ' + s.guard : '')),
        r.end || nodeName(r.b),
      ];
    preview.append(
      element('summary', 'Code Mode · Preview tla_path'),
      element(
        'pre',
        'return await tools.tla_path(' +
          JSON.stringify(
            { title: (nodeName(r.a) + ' → ' + nodeName(r.b)).slice(0, 160), steps, lens: 'effects' },
            null,
            2,
          ) +
          ')',
        'draft',
      ),
    );
    if (tools.has('tla_path'))
      preview.append(
        button('Open in tool map', () => {
          selectTool('tla_path', {
            title: (nodeName(r.a) + ' → ' + nodeName(r.b)).slice(0, 160),
            steps,
            lens: 'effects',
          });
          switchMode(false);
        }),
      );
    detail.append(preview);
  }
  function form(title, items, apply, remove, submitLabel = 'Apply changes') {
    detail.replaceChildren();
    status.textContent = '';
    header(detail, title);
    const form = element('form'),
      controls = {},
      error = element('div');
    error.setAttribute('role', 'alert');
    for (const [key, label, value, options, required] of items) {
      const line = element('label', label),
        input = element(Array.isArray(options) ? 'select' : options === 'long' ? 'textarea' : 'input');
      if (Array.isArray(options))
        options.forEach((v, i) => input.append(new Option(v, ['a', 'b'].includes(key) ? String(i) : v)));
      if (options === 'long') input.rows = 4;
      input.name = key;
      input.required = !!required;
      input.maxLength =
        options === 'long' ? 8000 : key === 'source' ? 2000 : ['name', 'title'].includes(key) ? 250 : 1000;
      input.value = String(value ?? '');
      line.append(input);
      form.append(line);
      controls[key] = input;
    }
    const bar = element('div', null, 'strip'),
      ok = element('button', submitLabel, 'primary');
    ok.type = 'submit';
    bar.append(ok, button('Cancel', panel));
    if (remove)
      bar.append(
        button(
          'Remove',
          () => {
            const reason = remove();
            if (reason) error.textContent = reason;
          },
          'danger',
        ),
      );
    form.append(error, bar);
    detail.append(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      const o = Object.fromEntries(Object.entries(controls).map(([k, c]) => [k, c.value.trim()]));
      for (const [key, c] of Object.entries(controls))
        if (c.required && !o[key]) {
          error.textContent = 'Complete all required fields.';
          c.focus();
          return;
        }
      const reason = apply(o);
      if (reason) error.textContent = reason;
    };
    Object.values(controls)[0]?.focus({ preventScroll: true });
    if (root.clientWidth < 630) detail.scrollIntoView({ block: 'nearest' });
  }
  function editNode(i = -1, from = null) {
    const v = model.nodes[i] || from || { kind: 'Entity' };
    form(
      i < 0 ? 'Add entity' : 'Edit entity',
      [
        ['name', 'Name', v.name, null, true],
        ['kind', 'Type', v.kind, kinds, true],
        ['fields', 'Fields · comma separated', v.fields],
        ['ref', 'Table, topic or code location', v.ref],
        ['source', 'Source or assumption', v.source],
      ],
      (o) => {
        if (model.nodes.some((n, k) => i !== k && n.name.toLowerCase() === o.name.toLowerCase()))
          return 'Choose a unique name.';
        remember();
        const n = i < 0 ? model.nodes.length : i;
        model.nodes[n] = {
          ...o,
          id:
            v.id || 'n-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16)).join(''),
        };
        finish(o.name + ' saved in this draft.');
        if (i < 0)
          status.append(
            ' ',
            button('Connect ' + o.name + ' →', () => editEdge(-1, n)),
          );
      },
      i < 0
        ? null
        : () => {
            if (model.edges.some((r) => r.a === i || r.b === i))
              return 'Remove or redirect this entity’s links first.';

            remember();
            model.nodes.splice(i, 1);
            for (const r of model.edges) {
              if (r.a > i) r.a--;
              if (r.b > i) r.b--;
            }
            finish('Entity removed.');
          },
      i < 0 ? 'Add entity' : 'Apply changes',
    );
  }
  function editEdge(i = -1, b = 1) {
    if (!model.nodes.length) {
      editNode();
      return;
    }
    const original = model.edges[i],
      r = original || { a: model.edges[active]?.a ?? 0, b: Math.min(b, model.nodes.length - 1), card: '1 → many' };
    const names = model.nodes.map((n) => n.name);
    form(
      i < 0 ? 'Add relationship' : 'Edit relationship',
      [
        ['a', 'From entity', r.a, names, true],
        ['label', 'Relationship', r.label, null, true],
        ['b', 'To entity', r.b, names, true],
        ['card', 'Cardinality', r.card, ['', '1 → 1', '1 → many', 'many → 1', 'many → many', '0..1 → 1']],
        ['from', 'Source field', r.from],
        ['to', 'Destination field', r.to],
        ['start', 'First effect', r.start],
        ['end', 'Next effect', r.end],
        ['source', 'Evidence or assumption', r.source],
      ],
      (o) => {
        if (!!o.from !== !!o.to) return 'Map both fields or leave both empty.';
        o.a = +o.a;
        o.b = +o.b;
        if (original?.steps.length && (o.a !== r.a || o.b !== r.b))
          return 'This path has code steps. Create a separate link for new endpoints.';
        remember();
        active = i < 0 ? model.edges.length : i;
        if (!o.card) delete o.card;
        model.edges[active] = { ...o, steps: r.steps || [] };
        expanded = 0;
        finish('Relationship saved in this draft.');
      },
      i < 0
        ? null
        : () => {
            remember();
            model.edges.splice(i, 1);
            active = 0;
            expanded = 0;
            finish('Link and attached steps removed. Undo restores them.');
          },
      i < 0 ? 'Add link' : 'Apply changes',
    );
  }
  function editStep(i = -1, captured = null) {
    const r = model.edges[active];
    if (!r) {
      editEdge();
      return;
    }
    const v = r.steps[i] || captured || {};
    form(
      i < 0 ? 'Add code step' : 'Edit code step',
      [
        ['name', 'Method or operation', v.name, null, true],
        ['loc', 'Repository, revision and file:line', v.loc],
        ['guard', 'Condition or field transformation', v.guard],
        ['body', 'Source excerpt or pseudocode', v.body, 'long'],
        [
          'kind',
          'Basis',
          v.kind || (captured ? 'Tool sample' : 'Proposed'),
          ['Proposed', 'Tool sample', 'Manual note'],
        ],
      ],
      (o) => {
        remember();
        expanded = i < 0 ? r.steps.length : i;
        r.steps[expanded] = o;
        finish('Code walk updated.');
      },
      i < 0
        ? null
        : () => {
            remember();
            r.steps.splice(i, 1);
            expanded = Math.min(i, r.steps.length - 1);
            finish('Step removed.');
          },
      i < 0 ? 'Add step' : 'Apply changes',
    );
  }
  $('#fm-new').onclick = () => {
    if (discard()) install();
  };
  $('#fm-rename').onclick = () =>
    form('Rename feature', [['title', 'Feature name', model.title, null, true]], (o) => {
      remember();
      model.title = o.title;
      finish('Feature renamed.');
    });
  $('#fm-add').onclick = () => editNode();
  $('#fm-link').onclick = () => editEdge();
  $('#fm-undo').onclick = () => {
    if (!undo.length) return;
    ({ model, active, expanded } = undo.pop());
    finish('Undone.');
  };
  $('#fm-save').onclick = guard(save);
  $('#fm-library').onchange = guard(async (e) => {
    const key = e.target.value;
    e.target.value = '';
    if (key) await load(key);
  });
  $('#fm-history').onchange = guard((e) => load(id, Number(e.target.value)));
  $('#fm-publish').hidden =
    conf.identity.role !== 'admin' || !enabled('prepare') || !tools.has('architecture_save');
  $('#fm-publish').onclick = guard(async () => {
    const draft = await call('feature_prepare', { id, revision });
    selectTool(draft.tool, draft.arguments);
    switchMode(false);
  });
  $('#fm-view').disabled = !enabled('view');
  $('#fm-view').onclick = guard(async () => {
    const out = await call('feature_view', id && !dirty() ? { id, revision } : { model: serialize() });
    status.replaceChildren(link(out.view, 'Open inline snapshot ↗'));
    const frame = element('iframe');
    frame.title = 'Feature snapshot';
    const url = new URL(out.view, location.href);
    if (/^\/show\/[a-z0-9]+$/i.test(url.pathname)) {
      frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
      frame.src = url.pathname + '?embed=1';
      status.append(frame);
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty()) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  return {
    load,
    capture,
    open() {
      panel();
      library();
    },
    panelIfVisible() {
      if (!$('#fm-board').hidden && !detail.querySelector('form')) panel();
    },
  };
};
