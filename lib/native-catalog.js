// The Node registry admits the call, honors deployment overrides and supplies
// local site/route annotations. Only the authenticated coordinator reads the
// catalog. Never forward arbitrary model arguments as internal adapter fields.
function backend() {
  const { DT_RUST_CATALOG_URL:url, DT_RUST_CATALOG_TOKEN:token } = process.env;
  if (!/^http:\/\/127\.0\.0\.1:\d+\/tools$/.test(url) || !token)
    throw Error('Native catalog service is not configured');
  return {url,token,scopeAware:true};
}

async function read(tool, a) {
  const access = require('./access');
  access.checkTool(tool);
  access.checkEnv(a.env);
  const args = { env:a.env, limit:a.limit };
  if (tool !== 'find') Object.assign(args, { cursor:a.cursor, generation:a.generation });
  if (tool === 'catalog_usage') Object.assign(args, { object:a.object, direction:a.direction });
  else {
    args.q = a.q || '';
    const routes = require('./routes');
    const hasRoutes = Object.keys(routes.load().routes).length > 0;
    const hasSites = require('./config').getBrowser().sites.length > 0;
    args.has_live = hasSites || hasRoutes;
    if (args.has_live) {
      const { kind,words } = require('./catalog-store').terms(args.q);
      const lines = require('./catalog').liveLines(kind);
      const limit = Math.max(1,Math.min(a.limit || 50,tool === 'find' ? 300 : 500));
      args.live = [];
      for (const line of lines) {
        const lower = line.toLowerCase();
        if (words.every(w=>lower.includes(w))) args.live.push(line);
        if (args.live.length === limit) break;
      }
    }
  }
  try {
    return await require('./adapter-port').execute(tool,args,backend());
  } catch (e) {
    if (['DT_CATALOG_GENERATION','DT_CATALOG_INDEX','DT_RESULT_TOO_LARGE','DT_ARGUMENT_INVALID'].includes(e.code))
      e.statusCode = 409;
    throw e;
  }
}
// Keep the compatibility path for exceptional legacy encodings. Never
// reinterpret a transport, cancellation or authorization error as a retry.
async function readResult(a) {
  const access = require('./access');
  access.checkTool('result_read');
  if (require('./semantic-protocol').ID.test(a.id)) return require('./chat-context').read(a);
  const {id,path,all,cursor,max_bytes,fields,field,aggregate,where} = a;
  const args = {id,path,all,cursor,max_bytes,fields,field,aggregate,where,
    public_url:require('./results').publicUrl(), webui_user:access.current().webui?.user};
  try {
    return await require('./adapter-port').execute('result_read',args,backend());
  } catch (e) {
    if (e.code==='DT_RESULT_COMPAT') return require('./chat-context').read(a);
    if (e.code==='DT_CONTEXT_ARGUMENT') e.statusCode=400;
    if (e.code==='DT_NOT_FOUND') e.statusCode=404;
    throw e;
  }
}
module.exports = { read, readResult };
