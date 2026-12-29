// The Node registry admits the call, honors deployment overrides and supplies
// local site/route annotations. Only the authenticated coordinator reads the
// catalog. Never forward arbitrary model arguments as internal adapter fields.
async function read(tool, a) {
  const { DT_RUST_CATALOG_URL:url, DT_RUST_CATALOG_TOKEN:token } = process.env;
  if (!/^http:\/\/127\.0\.0\.1:\d+\/tools$/.test(url) || !token)
    throw Error('Native catalog service is not configured');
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
    return await require('./adapter-port').execute(tool,args,{url,token,scopeAware:true});
  } catch (e) {
    if (['DT_CATALOG_GENERATION','DT_CATALOG_INDEX','DT_RESULT_TOO_LARGE','DT_ARGUMENT_INVALID'].includes(e.code))
      e.statusCode = 409;
    throw e;
  }
}
module.exports = { read };
