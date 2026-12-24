// HTTP(S) connections are selected by configured key only. Never return the
// resolved endpoint, headers or raw upstream errors in a tool response.
const C = require('./config');
const E = require('./execution');
const MAX_BYTES = 1048576;

function databases(env) {
  const e = C.getEnv(env);
  return { env:e.name, databases:Object.keys(e.clickhouse).filter(k => e.clickhouse[k]), defaultDb:e.defaultClickhouseDb };
}

function connection(env, key) {
  const e = C.getEnv(env), db = key || e.defaultClickhouseDb;
  if (!db || !Object.hasOwn(e.clickhouse, db) || !e.clickhouse[db])
    throw Error('Choose a configured ClickHouse database with clickhouse_databases');
  const target = e.clickhouse[db];
  try {
    const url = new URL(target.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.hash ||
        [...url.searchParams.keys()].some(k => !['database', 'user', 'password'].includes(k))) throw Error();
    const user = target.user || decodeURIComponent(url.username) || url.searchParams.get('user') || 'default';
    const pass = target.password ?? url.searchParams.get('password') ?? decodeURIComponent(url.password);
    const database = target.database || url.searchParams.get('database') || decodeURIComponent(url.pathname.slice(1)) || db;
    if (user.includes(':') || database.includes('/')) throw Error();
    url.username = url.password = url.search = '';
    if (!target.database) url.pathname = '/';
    url.searchParams.set('database', database);
    return { env:e.name, db, url, headers:{authorization:'Basic ' + Buffer.from(user + ':' + pass).toString('base64')} };
  } catch {
    throw Error('Invalid ClickHouse configuration. Use an HTTP(S) URL and optional database, user and password.');
  }
}

// A conservative input check for the editor. ClickHouse enforces readonly=1
// independently of this check, including inside WITH and nested expressions.
function validate(sql) {
  if (typeof sql !== 'string') throw Error('ClickHouse SQL required');
  const tokens = sql.replace(/'(?:\\[\s\S]|''|[^'\\])*'|"(?:\\[\s\S]|""|[^"\\])*"|`(?:\\[\s\S]|``|[^`\\])*`|--[^\n]*|\/\*[\s\S]*?\*\//g,
    part => part.startsWith('--') || part.startsWith('/*') ? ' ' : '?').trim().replace(/;$/, '');
  if (!/^(select|with|show|describe|desc|explain)\b/i.test(tokens) || /;|\b(settings|outfile)\b|\bformat\s+\w/i.test(tokens))
    throw Error('Use one read-only ClickHouse SELECT, WITH, SHOW, DESCRIBE or EXPLAIN without SETTINGS, OUTFILE or FORMAT');
}

function parameter(value) {
  if (value === null) return '\\N';
  if (!['string','number','boolean'].includes(typeof value)) throw Error('ClickHouse parameters must be scalar values');
  return String(value).replaceAll('\\','\\\\').replaceAll('\t','\\t').replaceAll('\n','\\n').replaceAll('\r','\\r');
}

async function readRows(response, maxRows) {
  const rows = [], decoder = new TextDecoder();
  let bytes = 0, pending = '';
  function append(line) {
    if (!line.trim()) return true;
    if (rows.length >= maxRows) return false;
    let row;
    try { row = JSON.parse(line); } catch {}
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid ClickHouse result or interrupted query');
    rows.push(row);
    return true;
  }
  for await (const chunk of response.body) {
    const available = MAX_BYTES - bytes;
    const lines = (pending + decoder.decode(chunk.subarray(0, available), {stream:true})).split('\n');
    pending = lines.pop();
    for (const line of lines) if (!append(line)) return {rows, truncated:true};
    bytes += chunk.length;
    if (bytes > MAX_BYTES) return {rows, truncated:true};
  }
  return {rows, truncated:!append(pending + decoder.decode())};
}

async function query({env, db, sql, params = {}, max_rows:maxRows = 10000}) {
  validate(sql);
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 10000) throw Error('max_rows must be 1..10000');
  const target = connection(env, db), {url, headers} = target;
  const ms = C.getTimeouts().clickhouseQueryMs;
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2147483647) throw Error('Invalid clickhouseQueryMs');
  for (const [name,value] of Object.entries(params)) {
    if (!/^[a-zA-Z_]\w*$/.test(name)) throw Error('Invalid ClickHouse parameter name');
    url.searchParams.set('param_' + name, parameter(value));
  }
  // The server can return an entire block past the limit. Stop the stream
  // locally as well, keeping one row of lookahead for accurate truncation.
  const settings = {default_format:'JSONEachRow', output_format_json_quote_64bit_integers:1,
    max_execution_time:Math.ceil(ms / 1000), max_result_rows:maxRows + 1, result_overflow_mode:'break', readonly:1};
  for (const [k,v] of Object.entries(settings)) url.searchParams.set(k,v);
  E.check();
  const started = Date.now(), timeout = AbortSignal.timeout(ms);
  const signal = AbortSignal.any([timeout,E.signal()].filter(Boolean));
  let response;
  try {
    response = await fetch(url, {method:'POST', body:sql, headers, signal, redirect:'error'});
    if (!response.ok) {
      await response.body?.cancel();
      const code = response.headers.get('x-clickhouse-exception-code');
      throw Error('ClickHouse HTTP ' + response.status + (/^\d+$/.test(code) ? ' (code ' + code + ')' : ''));
    }
    const result = await readRows(response, maxRows);
    E.check();
    return {env:target.env, db:target.db, ms:Date.now()-started, maxRows, ...result};
  } catch (error) {
    E.check();
    if (timeout.aborted) throw Error('ClickHouse timeout after ' + ms + ' ms');
    if (response && /^(ClickHouse HTTP |Invalid ClickHouse result)/.test(error.message)) throw error;
    throw Error('ClickHouse request failed. Check the endpoint and connection.');
  }
}

async function schema({env, db, q = '', limit = 30, offset = 0}) {
  const sql = `SELECT database, table, groupArray(100)((name, type)) AS columns, count() AS column_count
    FROM system.columns
    WHERE database = currentDatabase() AND positionCaseInsensitiveUTF8(table, {filter:String}) > 0
    GROUP BY database, table ORDER BY table LIMIT {size:UInt32} OFFSET {start:UInt32}`;
  const r = await query({env,db,sql,params:{filter:q,size:limit+1,start:offset},max_rows:limit});
  if (!r.rows.length && r.truncated) throw Error('ClickHouse schema row exceeds 1 MiB');
  const quote = name => '"' + name.replaceAll('\\','\\\\').replaceAll('"','""') + '"';
  const objects = r.rows.map(row => ({
    name:row.database + '.' + row.table, kind:'table',
    columns:row.columns.map(([name,type]) => ({name,type})), columnsTruncated:Number(row.column_count)>row.columns.length,
    sql:`SELECT * FROM ${quote(row.database)}.${quote(row.table)} LIMIT 20`,
  }));
  return {env:r.env, db:r.db, ms:r.ms, objects, nextOffset:r.truncated ? offset + objects.length : null};
}

module.exports = { databases, query, schema, validate };
