(() => {
  'use strict';
  const root = document.querySelector('#dt-feature'),
    $ = (s) => root.querySelector(s);
  const field = $('#dtf-value'),
    code = $('.draft'),
    json = $('.advanced textarea'),
    params = new URLSearchParams(location.search);
  const palette = ['link', 'violet', 'blue', 'rust', 'pink'];
  const element = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const button = (text, fn, cls) => {
    const b = element('button', text, cls);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const pretty = (v) => JSON.stringify(v, null, 2);
  const notice = (e) => ($('#notice').textContent = e?.message || e || '');
  const guard =
    (fn) =>
    async (...args) => {
      notice();
      try {
        await fn(...args);
      } catch (e) {
        notice(e);
      }
    };
  async function request(path, data) {
    const headers = { 'content-type': 'application/json' };
    for (const key of ['story', 'principal']) if (params.get(key)) headers['x-dt-' + key] = params.get(key);
    const response = await fetch('/api/' + path, {
      headers,
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
    });
    const out = await response.json();
    if (!response.ok) throw Error(out.error?.message || out.error || out.message || response.statusText);
    return out;
  }
  const call = async (name, args) => (await request('tool/' + name, args)).result;
  const api = (path, data) => request('admin/workbench' + path, data);
  function link(url, label) {
    const u = new URL(url, location.href);
    if (!/^\/(?:show|view|files|architecture|play)\/[a-zA-Z0-9_-]+$/.test(u.pathname))
      return element('span', label);
    const a = element('a', label);
    a.href = u.pathname;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  const pt = (d, r) => [50 + Math.sin((d * Math.PI) / 180) * r, 50 - Math.cos((d * Math.PI) / 180) * r];
  function seg(a, b, r, R) {
    const p = (d, z) => pt(d, z).join(' ');
    return (
      'M ' +
      p(a, r) +
      ' A ' +
      r +
      ' ' +
      r +
      ' 0 0 1 ' +
      p(b, r) +
      ' L ' +
      p(b, R) +
      ' A ' +
      R +
      ' ' +
      R +
      ' 0 0 0 ' +
      p(a, R) +
      ' Z'
    );
  }
  function ring(items) {
    const nodes = $('.options');
    nodes.replaceChildren();
    let svg = '<circle cx="50" cy="50" r="27.8" fill="var(--front)" stroke="var(--line)" stroke-width=".34"/>';
    const span = 360 / Math.max(3, items.length);
    items.forEach((op, i) => {
      const a = i * span,
        lo = a - span / 2 + 0.8,
        hi = a + span / 2 - 0.8,
        col = 'var(--' + palette[op.active ? 0 : i + 1] + ')';
      svg +=
        '<path data-w="' +
        i +
        '" d="' +
        seg(lo, hi, 29, 46) +
        '" fill="color-mix(in srgb,' +
        col +
        ' ' +
        (op.active ? 20 : 8) +
        '%,var(--front))" stroke="' +
        col +
        '" stroke-opacity="' +
        (op.active ? 1 : 0.32) +
        '" stroke-width="' +
        (op.active ? 0.44 : 0.2) +
        '"/>';
      svg +=
        '<path data-w="' +
        i +
        '" d="' +
        seg(lo, hi, 46.6, op.active ? 48.6 : 47.4) +
        '" fill="' +
        col +
        '" opacity="' +
        (op.active ? 1 : 0.45) +
        '"/>';
      const [x, y] = pt(a, 37.4),
        b = button('', op.fn, 'sector');
      b.style.cssText = '--tone:' + col + ';left:' + x + '%;top:' + y + '%';
      b.append(element('kbd', (op.active ? '◆ ' : '') + (i + 1)));
      b.append(element('span', op.label), element('small', op.small));
      b.setAttribute('aria-pressed', String(op.active));
      nodes.append(b);
    });
    for (let i = 0; i < 80; i++) {
      const a = i * 4.5,
        [x, y] = pt(a, 49),
        [X, Y] = pt(a, i % 5 ? 49.4 : 50);
      svg +=
        '<line x1="' +
        x +
        '" y1="' +
        y +
        '" x2="' +
        X +
        '" y2="' +
        Y +
        '" stroke="var(--mut)" stroke-opacity=".6" stroke-width=".15"/>';
    }
    $('svg').innerHTML = svg;
    $('svg').onclick = (e) => {
      if (e.target.hasAttribute('data-w')) items[+e.target.dataset.w].fn();
    };
  }
  let conf,
    tools,
    model,
    stack = [],
    current,
    args = {},
    bindings = new Map(),
    manual = false,
    busy = false,
    error = '',
    timer,
    serial = 0;
  const runs = [];
  const node = () => stack.at(-1),
    props = () => current?.inputSchema.properties || {};
  const option = (label, small, fn, detail = '', active = false) => ({ label, small, fn, detail, active });
  const toolOption = (t) => option(t.name, t.group, () => selectTool(t.name), t.description);
  const available = (names) => names.map((n) => tools.get(n)).filter(Boolean);
  const category = (title, choices) => option(title, choices.length + ' choices', () => push({ title, choices }));
  function home() {
    const intents = conf.groups.map((g) =>
      category(
        g.title,
        g.intents.map((i) => category(i.title, available(i.tools).map(toolOption))),
      ),
    );
    const groups = new Map();
    for (const t of tools.values()) {
      const group = t.group || 'Other';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(toolOption(t));
    }
    const categories = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([g, list]) => category(g, list));
    const quick = (title, names) => {
      const list = available(names);
      return list.length ? category(title, list.map(toolOption)) : null;
    };
    return {
      title: 'Tool map',
      choices: [
        intents.length ? category('By intent', intents) : null,
        quick('Code & repos', [
          'bitbucket_repos',
          'code_search',
          'code_read',
          'semantic_query',
          'semantic_search',
          'semantic_trace',
          'semantic_index',
          'tla_path',
        ]),
        quick('Data & events', [
          'pg_query',
          'kafka_last',
          'clickhouse_query',
          'es_search',
          'find',
          'pg_table',
          'clickhouse_schema',
          'kafka_topic',
        ]),
        category('All tools', categories),
      ].filter(Boolean),
    };
  }
  function reset() {
    if (manual && !confirm('Discard custom JavaScript?')) return;
    manual = false;
    current = null;
    args = {};
    bindings.clear();
    error = '';
    stack = [];
    push(home());
    renderCode();
  }
  function push(n) {
    stack.push({ page: 0, value: '', ...n });
    enter();
  }
  function jump(i) {
    if (i < 0) return;
    stack.length = i + 1;
    enter();
  }
  function enter() {
    notice();
    clearTimeout(timer);
    serial++;
    const n = node();
    field.value = n.key ? inputText(args[n.key]) : n.value;
    if (!manual) code.value = generated();
    if (n.key) fetchChoices('');
    render();
  }
  function inputText(v) {
    return v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  }
  function selectTool(name, values = {}) {
    if (!tools.has(name)) throw Error('This tool is unavailable');
    if (manual && !confirm('Discard custom JavaScript?')) return;
    manual = false;
    current = tools.get(name);
    args = structuredClone(values);
    bindings = new Map();
    error = '';
    if (props().env?.default !== undefined) args.env ??= conf.env;
    const at = stack.findIndex((s) => s.tool || s.key);
    if (at >= 0) stack.length = at;
    push({ title: name, tool: true });
    renderCode();
    targetFields();
  }
  function ordered() {
    const keys = Object.keys(props()),
      required = current?.inputSchema.required || [];
    const priority = (k) => (required.includes(k) ? 0 : ['all', 'env'].includes(k) ? 2 : 1);
    return keys.sort((a, b) => priority(a) - priority(b));
  }
  function chooseField(key) {
    if (manual) return notice('Return to the generated call before changing inputs.');
    if (!node().tool) {
      const index = stack.findIndex((n) => n.tool);
      if (index >= 0) stack.length = index + 1;
      else stack.push({ title: current.name, page: 0, tool: true, value: '' });
    }
    push({ key, title: key, directory: '' });
    $('#target').value = key;
  }
  function choices(n) {
    if (n.key) return n.choices || [];
    let list = n.tool
      ? ordered().map((k) =>
          option(
            k,
            Object.hasOwn(args, k)
              ? inputText(args[k])
              : current.inputSchema.required?.includes(k)
                ? 'Required'
                : 'Optional',
            () => chooseField(k),
            props()[k].description,
            Object.hasOwn(args, k),
          ),
        )
      : n.choices;
    const q = n.value.trim().toLowerCase();
    if (!q) return list;
    if (stack.length === 1) list = [...tools.values()].map(toolOption);
    const rank = (o) => (o.label === q ? 0 : o.label.startsWith(q) ? 1 : o.label.includes(q) ? 2 : 3);
    return list
      .filter((o) =>
        q.split(/\s+/).every((word) => (o.label + ' ' + o.small + ' ' + o.detail).toLowerCase().includes(word)),
      )
      .sort((a, b) => rank(a) - rank(b));
  }
  async function fetchChoices(query, cursor) {
    const n = node(),
      token = ++serial;
    if (cursor == null) {
      n.choices = [];
      n.page = 0;
    }
    n.info = 'Looking up choices…';
    try {
      const r = await api('/choices', {
        env: conf.env,
        tool: current.name,
        arguments: args,
        field: n.key,
        query,
        cursor,
        tree: true,
        directory: n.directory,
      });
      if (token !== serial) return;
      if (cursor) n.choices.pop();
      const add = (r.choices || []).map((o) =>
        option(
          o.label || String(o.value),
          o.prefix || o.kind || 'Use value',
          () => {
            if (r.source === 'sql' && o.facts?.table) {
              const table = o.facts.table
                .split('.')
                .map((part) => '"' + part.replaceAll('"', '""') + '"')
                .join('.');
              const sql = (prefix, suffix = '') => {
                if (o.facts.db) {
                  args.db = o.facts.db;
                  bindings.delete('db');
                }
                setValue('sql', prefix + ' FROM ' + table + suffix);
                jump(stack.findIndex((n) => n.tool));
              };
              push({
                title: o.label,
                choices: [
                  option('Select rows', 'Limit 20', () => sql('SELECT *', ' LIMIT 20')),
                  option('Count rows', 'Aggregate', () => sql('SELECT count(*)')),
                ],
              });
              return;
            }
            if (o.browse !== undefined) push({ key: n.key, title: o.label, directory: o.browse });
            else setValue(n.key, props()[n.key].type === 'array' && !Array.isArray(o.value) ? [o.value] : o.value);
          },
          o.detail,
          JSON.stringify(o.value) === JSON.stringify(args[n.key]),
        ),
      );
      if (props()[n.key].type === 'boolean' && !cursor && !add.length)
        for (const v of [true, false]) add.push(option(String(v), 'Boolean', () => setValue(n.key, v)));
      n.choices.push(...add);
      if (r.nextCursor != null)
        n.choices.push(option('More results', 'Load', () => fetchChoices(query, r.nextCursor)));
      n.info = (r.gaps || []).join(' ');
    } catch (e) {
      if (token !== serial) return;
      n.info = e.message;
    }
    render();
  }
  function render() {
    const n = node(),
      list = choices(n),
      count = Math.max(1, Math.ceil(list.length / 4));
    n.page = Math.min(n.page, count - 1);
    const items = list.slice(n.page * 4, n.page * 4 + 4);
    const crumbs = $('.crumbs');
    crumbs.replaceChildren();
    stack.forEach((s, i) => {
      if (i) crumbs.append(element('span', '›'));
      crumbs.append(s === n ? element('b', s.title) : button(s.title, () => jump(i)));
    });
    $('.parent').disabled = stack.length === 1;
    $('.depth').textContent =
      'Level ' + stack.length + ' · ' + (n.key ? 'Set input' : n.tool ? 'Parameters' : 'Browse');
    $('.place').textContent = n.key ? current.name : n.tool ? 'Parameters' : 'Explore';
    $('.here').textContent = n.title;
    $('.fieldname').textContent = n.key
      ? 'Value · /'
      : stack.length === 1
        ? 'Search all tools · /'
        : 'Filter choices · /';
    field.placeholder = n.key
      ? String(props()[n.key].type || 'value')
      : stack.length === 1
        ? 'e.g. kafka'
        : 'Type to filter';
    $('.dive').textContent = n.key
      ? field.value
        ? 'Apply value ↵'
        : 'Clear input ↵'
      : items.length
        ? 'Open ' + items[0].label + ' ↵'
        : 'No matches';
    $('.dive').disabled = !items.length && !n.key;
    $('datalist').replaceChildren(...list.slice(0, 40).map((o) => new Option(o.label, o.label)));
    $('.pages').textContent = n.page + 1 + ' / ' + count;
    $('.prev').disabled = n.page === 0;
    $('.next').disabled = n.page >= count - 1;
    $('.prev').onclick = () => {
      n.page--;
      render();
    };
    $('.next').onclick = () => {
      n.page++;
      render();
    };
    const info = $('#info'),
      help = [n.key ? props()[n.key].description : '', n.info].filter(Boolean).join(' ');
    info.textContent = help || items[0]?.detail || '';
    ring(items);
    root.querySelectorAll('.sector').forEach((b, i) => {
      const o = items[i];
      b.title = [o.label, o.small, o.detail].filter(Boolean).join(' · ');
      b.onfocus = b.onmouseenter = () => (info.textContent = b.title);
      b.onblur = b.onmouseleave = () => (info.textContent = help || items[0]?.detail || '');
    });
  }
  function setValue(key, value, source) {
    if (manual) return notice('Return to the generated call before changing inputs.');
    if (value === undefined) delete args[key];
    else args = { ...args, [key]: value };
    if (source) bindings.set(key, source);
    else bindings.delete(key);
    error = '';
    renderCode();
    if (node().key) jump(stack.findIndex((n) => n.tool));
    else render();
  }
  function parseField(type, value) {
    if (type === 'string' || (Array.isArray(type) && type.includes('string'))) return value;
    return JSON.parse(value);
  }
  function apply() {
    const n = node();
    if (!n.key) return $('.sector')?.click();
    if (manual) return notice('Restore the generated call before changing inputs.');
    const value = field.value,
      type = props()[n.key].type;
    if (!value) return setValue(n.key, undefined);
    const choice = n.choices?.find((o) => o.label === value);
    if (choice && !choice.active) return choice.fn();
    try {
      const parsed = parseField(type, value);
      setValue(n.key, parsed);
    } catch {
      notice('Enter valid JSON for ' + n.key + ' or use More inputs.');
    }
  }
  field.oninput = () => {
    const n = node();
    n.page = 0;
    if (n.key) {
      if (n.choices?.some((o) => o.label === field.value)) {
        clearTimeout(timer);
        serial++;
        return;
      }
      if (!manual) {
        try {
          const draft = { ...args };
          if (field.value) draft[n.key] = parseField(props()[n.key].type, field.value);
          else delete draft[n.key];
          code.value = generated(draft, n.key);
        } catch {
          code.value = generated();
        }
      }
      clearTimeout(timer);
      serial++;
      n.choices = [];
      n.info = '';
      timer = setTimeout(() => fetchChoices(field.value), 220);
    } else n.value = field.value;
    render();
  };
  $('.parent').onclick = () => jump(stack.length - 2);
  $('.dive').onclick = apply;
  $('#reset').onclick = reset;
  function generated(input = args, editing) {
    if (!current)
      return '// Choose a category or search by intent.\n// A call will appear here as you fill the inputs.';
    const lines = [],
      entries = [];
    for (const [key, value] of Object.entries(input)) {
      let expression = pretty(value);
      if (key !== editing && bindings.has(key)) {
        const name = 'input' + (lines.length + 1);
        lines.push(
          'const ' + name + ' = ' + expression + '; // ' + bindings.get(key).replace(/[\r\n\u2028\u2029]/g, ' '),
        );
        expression = name;
      }
      entries.push('  ' + JSON.stringify(key) + ': ' + expression);
    }
    return [
      ...lines,
      'return await tools[' + JSON.stringify(current.name) + ']({\n' + entries.join(',\n') + '\n});',
    ].join('\n');
  }
  function renderCode() {
    const description = $('#description'),
      fields = $('#fields'),
      bridge = $('.bridge');
    $('#tool').textContent = current?.name || 'Choose a tool';
    description.textContent =
      current?.description ||
      'Browse by intent, search for a tool, or select a source on the map. Each run adds a result you can use in the next call.';
    fields.replaceChildren();
    bridge.replaceChildren();
    if (current && !manual) {
      for (const k of ordered().filter(
        (k) =>
          current.inputSchema.required?.includes(k) ||
          Object.hasOwn(args, k) ||
          ['repo', 'glob', 'params', 'query', 'operation', 'target'].includes(k),
      )) {
        const b = button(
          k + (Object.hasOwn(args, k) ? ' ✓' : current.inputSchema.required?.includes(k) ? ' *' : ''),
          () => chooseField(k),
        );
        b.title = props()[k].description || k;
        fields.append(b);
      }
      for (const [key, ref] of bindings) {
        const line = element('div');
        line.append(
          element('strong', ref + ' → ' + key),
          ' ',
          button('Edit copy', () => {
            bindings.delete(key);
            renderCode();
            chooseField(key);
          }),
        );
        bridge.append(line);
      }
    }
    bridge.hidden = !bridge.childElementCount;
    code.readOnly = !manual;
    if (!manual) code.value = generated();
    if (!error) json.value = pretty(args);
    $('#bind').disabled = manual || !current;
    $('.advanced [role=alert]').textContent = error;
    $('.refs').disabled = !tools.has('code') || busy || !!error;
    $('.refs').textContent = manual ? 'Restore generated call' : 'Edit JavaScript';
    $('.more').disabled = !current || manual;
    $('.play').disabled = busy || !!error || (!current && !manual);
    $('.play').textContent = busy
      ? 'Running…'
      : (manual ? 'Run JavaScript' : current ? 'Run ' + current.name : 'Run') + '  ⌘/Ctrl ↵';
    $('#cancel').hidden = !busy;
    $('#reuse').disabled = !runs.length;
  }
  $('.refs').onclick = () => {
    if (manual && !confirm('Restore the generated call and discard JavaScript edits?')) return;
    if (!manual && node().key && field.value !== inputText(args[node().key])) {
      apply();
      if (node().key) return;
    }
    manual = !manual;
    $('.advanced').hidden = true;
    renderCode();
    if (manual) code.focus();
  };
  $('.more').onclick = () => {
    if (node().key && field.value !== inputText(args[node().key])) {
      apply();
      if (node().key) return;
    }
    const el = $('.advanced');
    el.hidden = !el.hidden;
    if (!el.hidden) json.focus();
  };
  json.oninput = () => {
    try {
      const parsed = JSON.parse(json.value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Provide a JSON object');
      args = parsed;
      bindings.clear();
      error = '';
    } catch (e) {
      error = e.message;
    }
    const value = json.value,
      pos = json.selectionStart;
    renderCode();
    json.value = value;
    json.setSelectionRange(pos, pos);
    if (node().key) field.value = inputText(args[node().key]);
    render();
  };
  // Display typed snapshots from completed calls. Argument edits never replay a source.
  let activeRun = -1,
    values = [],
    job;
  const source = () => runs[activeRun];
  const pointer = (s) => s.replaceAll('~', '~0').replaceAll('/', '~1');
  function flatten(run) {
    const rows = [];
    function visit(value, path) {
      if (rows.length >= 1500) return;
      if (value !== null && typeof value === 'object') {
        if (value.project && value.repo)
          rows.push({ path: path + ' (project/repo)', value: value.project + '/' + value.repo });
        const match = typeof value.file === 'string' && value.file.match(/^(.+):(\d+)$/);
        if (match)
          rows.push(
            { path: path + '/file (path)', value: match[1] },
            { path: path + '/file (line)', value: Number(match[2]) },
          );
        for (const [k, v] of Object.entries(value)) visit(v, path + '/' + pointer(k));
      }
      if (value !== undefined && value !== '[redacted]') rows.push({ path, value });
    }
    visit(run.result, '');
    return rows;
  }
  function targetFields() {
    const picker = $('#target');
    picker.replaceChildren(...ordered().map((k) => new Option('→ ' + k, k)));
    if (node()?.key) picker.value = node().key;
    $('#bind').disabled = !current || manual;
  }
  function showValues() {
    if (!source()) return;
    const query = $('#filter').value.toLowerCase(),
      list = $('#values');
    values = flatten(source());
    list.replaceChildren();
    values.forEach(({ path, value }, i) => {
      const label = (path || '/') + '   ' + inputText(value).slice(0, 125);
      if (label.toLowerCase().includes(query)) list.append(new Option(label, i));
    });
    list.selectedIndex = 0;
    targetFields();
  }
  function showRun(index) {
    activeRun = index;
    const output = $('.output'),
      run = source(),
      route = $('.route');
    route.replaceChildren();
    route.hidden = !$('#fm-board').hidden;
    runs.forEach((v, i) => {
      const b = button('', () => showRun(i), index === i ? 'current' : 'past');
      b.append(element('em', i + 1), element('strong', v.tool), element('small', v.ok ? 'Done' : 'Failed'));
      route.append(b);
    });
    $('#source').replaceChildren(...runs.map((v, i) => new Option('#' + (i + 1) + ' · ' + v.tool, i)));
    $('#source').value = index;
    $('#filter').value = '';
    showValues();
    output.replaceChildren(element('strong', '#' + (index + 1) + ' · ' + run.tool + ' · ' + run.env));
    if (run.recordView) output.append(' · ', link(run.recordView, 'Saved call'));
    if (run.result?.view && typeof run.result.view === 'string')
      output.append(' · ', link(run.result.view, 'Open result'));
    if (run.saveError) output.append(element('p', run.saveError));
    if (run.previewTruncated)
      output.append(element('p', 'Partial preview. Values are checked against the saved call before reuse.'));
    const preview = element('pre', pretty(run.ok ? run.result : run.error));
    output.append(preview);
    if (run.result?.job && tools.has('job_get'))
      output.append(button('Inspect background job', () => selectTool('job_get', { job: run.result.job })));
    if (run.ok)
      output.append(
        button('Reuse a result or capture evidence', () => {
          $('.origin').hidden = false;
          $('#values').focus();
        }),
      );
    model.panelIfVisible();
  }
  $('#source').onchange = (e) => showRun(Number(e.target.value));
  $('#filter').oninput = showValues;
  $('#reuse').onclick = () => {
    $('.origin').hidden = !$('.origin').hidden;
    showValues();
  };
  function selected() {
    const run = source(),
      pick = values[$('#values').value];
    if (!run?.ok || !pick) throw Error('Choose a successful result and a value.');
    return { ...pick, run, ref: '#' + (activeRun + 1) + ' ' + run.tool + (pick.path || '/') };
  }
  $('#bind').onclick = guard(async () => {
    const { run, path, value, ref } = selected(),
      key = $('#target').value,
      tool = current;
    if (!key || !tool) throw Error('Select the next tool first.');
    if (run.previewTruncated) {
      if (!run.recordView || path.endsWith(')')) throw Error('Choose an original field from the saved result.');
      const full = await call('result_read', {
        id: run.recordView.split('/').pop(),
        path: '/result' + path,
        all: true,
      });
      if (JSON.stringify(full.value) !== JSON.stringify(value))
        throw Error('Partial value. Narrow the source call before binding.');
    }
    if (tool !== current) return;
    let v = value;
    if (key === 'params' && tool.name === 'pg_query' && !Array.isArray(v)) v = [v];
    if (key === 'params' && tool.name === 'clickhouse_query' && (v === null || typeof v !== 'object')) {
      const name = prompt('Parameter name from {name:Type}', args.sql?.match(/\{(\w+):/)?.[1] || 'id');
      if (!name) return;
      v = { [name]: v };
    }
    if (key === 'target' && tool.name === 'semantic_query' && typeof v === 'string') v = { name: v };
    if (props()[key].type === 'string' && typeof v !== 'string') v = inputText(v);
    setValue(key, v, ref);
  });
  $('#entity').onclick = guard(() => model.capture(selected(), false));
  $('#step').onclick = guard(() => model.capture(selected(), true));
  $('#cancel').onclick = guard(async () => {
    if (job) await request('admin/job/' + encodeURIComponent(job) + '/cancel', {});
  });
  $('.play').onclick = guard(async () => {
    if (busy || error) return;
    if (node().key && !manual && field.value !== inputText(args[node().key])) {
      apply();
      if (node().key) return;
    }
    const tool = manual ? 'code' : current.name,
      argumentsToRun = manual ? { code: code.value } : args;
    if (
      tool === 'architecture_save' &&
      !confirm('Publish this document to the shared architecture library for all users?')
    )
      return;
    busy = true;
    renderCode();
    try {
      const started = await api('/run', { tool, arguments: argumentsToRun, env: conf.env });
      job = started.job;
      let run;
      do {
        await new Promise((resolve) => setTimeout(resolve, 250));
        run = await api('/run/' + encodeURIComponent(job));
      } while (['running', 'queued'].includes(run.state));
      if (!run.result) throw Error(run.error?.message || run.error || run.state);
      runs.push({ ...run.result, job });
      showRun(runs.length - 1);
    } finally {
      busy = false;
      job = null;
      renderCode();
    }
  });
  $('.hint').onclick = () => {
    const panel = $('.advice');
    panel.hidden = !panel.hidden;
    if (panel.hidden) return;
    const box = $('#suggestions');
    box.replaceChildren();
    const guide = {
      bitbucket_repos: ['code_search', 'Bind a project/repo pair to repo. Pick a glob to explore folders.'],
      code_search: ['code_read', 'Use the hit’s file path and line for path and from. Keep the same repo.'],
      code_read: [
        'semantic_query',
        'Select a retained analysis and a target method to inspect callers with Joern.',
      ],
      kafka_last: ['pg_query', 'Bind an event field to params. Use $1 in a read-only query.'],
      pg_query: ['clickhouse_query', 'Bind a result field to params using a matching {name:Type} placeholder.'],
      clickhouse_query: ['es_search', 'Use a trace identifier from a row to filter the matching index.'],
      clickhouse_schema: ['clickhouse_query', 'Choose the suggested SQL from the schema result.'],
    }[source()?.tool || current?.name];
    if (guide && tools.has(guide[0]))
      box.append(
        element('p', guide[1]),
        button('Prepare ' + guide[0], () => {
          const repo = source()?.arguments?.repo;
          selectTool(guide[0], repo && ['code_read', 'semantic_query'].includes(guide[0]) ? { repo } : {});
          if (source()) $('.origin').hidden = false;
        }),
      );
    box.append(
      element(
        'p',
        conf.model.configured && conf.model.allowed
          ? 'Ask sends the goal, selected call and current result preview to the configured model. Suggestions open as drafts.'
          : 'Model hints unavailable. Use the intent menu or search the tool descriptions.',
      ),
    );
  };
  $('#ask').onclick = guard(async () => {
    const box = $('#suggestions');
    $('#ask').disabled = true;
    box.textContent = 'Requesting suggestions…';
    try {
      const response = await api('/assist', {
        mode: source() ? 'interpret' : 'suggest',
        goal: $('#goal').value || 'Suggest the next call and query using available evidence.',
        tool: current?.name,
        arguments: args,
        env: conf.env,
        job: source()?.job,
      });
      box.replaceChildren(element('p', response.summary || response.message));
      for (const note of [...(response.observations || []), ...(response.uncertainties || [])])
        box.append(element('p', note));
      for (const next of response.next || [])
        if (tools.has(next.tool))
          box.append(
            button('Prepare ' + next.tool, () => selectTool(next.tool, next.arguments)),
            element('p', [next.reason, ...next.missing].join(' · ')),
          );
    } catch (e) {
      box.textContent = e.message;
    } finally {
      $('#ask').disabled = false;
    }
  });
  function switchMode(visible) {
    if (!conf) return;
    $('#fm-board').hidden = !visible;
    $('.route').hidden = visible || !runs.length;
    $('.split').hidden = visible;
    $('#fm-open').setAttribute('aria-pressed', String(visible));
    $('#explore').setAttribute('aria-pressed', String(!visible));
  }
  $('#explore').onclick = () => switchMode(false);
  $('#fm-open').onclick = () => model?.open();
  document.addEventListener('keydown', (e) => {
    if (!model || e.isComposing) return;
    const key = e.key.toLowerCase(),
      feature = !$('#fm-board').hidden;
    if (e.ctrlKey || e.metaKey) {
      if (key === 'enter' && !feature) {
        e.preventDefault();
        $('.play').click();
      }
      if (feature && key === 's') {
        e.preventDefault();
        $('#fm-save').click();
      }
      if (feature && key === 'z' && !e.target.matches('input,textarea')) {
        e.preventDefault();
        $('#fm-undo').click();
      }
      return;
    }
    if (e.altKey) return;
    if (e.target.matches('input,textarea,select')) {
      if (e.target === field && key === 'enter') {
        e.preventDefault();
        apply();
        field.blur();
      }
      if (key === 'escape') {
        e.preventDefault();
        e.target.blur();
        if (e.target === field) jump(stack.length - 2);
      }
      return;
    }
    const keys = {
      f: '#fm-open',
      t: '#explore',
      ...(feature
        ? { e: '#fm-add', l: '#fm-link', w: '#fm-step' }
        : { h: '.hint', m: '.more', r: '#reuse', escape: '.parent', arrowleft: '.prev', arrowright: '.next' }),
    };
    if (keys[key]) {
      e.preventDefault();
      $(keys[key])?.click();
      return;
    }
    if (feature) return;
    if (key === '/') {
      e.preventDefault();
      field.focus();
      field.select();
    }
    if (/^[1-4]$/.test(key)) root.querySelectorAll('.sector')[Number(key) - 1]?.click();
    if (key === 'enter' && e.target === document.body) apply();
  });
  guard(async () => {
    conf = await api('?' + new URLSearchParams({ env: params.get('env') || '' }));
    tools = new Map(conf.tools.map((t) => [t.name, t]));
    $('.split').hidden = false;
    $('#scope').textContent = conf.identity.principalId + ' / ' + conf.identity.storyId;
    $('#env').replaceChildren(...conf.envs.map((name) => new Option(name, name)));
    $('#env').value = conf.env;
    $('#env').onchange = () => {
      const url = new URL(location.href);
      url.searchParams.delete('draft');
      url.searchParams.set('env', $('#env').value);
      location.assign(url);
    };
    $('#ask').disabled = !conf.model.configured || !conf.model.allowed;
    model = window.radialModel({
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
    });
    reset();
    if (params.get('feature')) await model.load(params.get('feature'));
    else if (params.has('draft')) {
      const id = params.get('draft');
      if (!/^[a-z0-9]+$/i.test(id)) throw Error('Invalid draft identifier');
      const { result } = await api('/evidence/' + id);
      if (result.previewTruncated || result.result?.protocol !== 'dt.tool-map/v1')
        throw Error('This result is not a complete tool draft.');
      selectTool(result.result.tool, result.result.arguments);
    }
  })();
})();
