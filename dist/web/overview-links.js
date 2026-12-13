// Indexed sites describe possible interactions only. Keep both sides as evidence.
function overviewLinks(rows) {
  const aliases = new Map(), endpoints = new Map(), topics = new Map(), tables = new Map();
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  function route(target) {
    const m = /^(\w+)\s+(?:https?:\/\/)?([^/\s]*)\s*(\/[^?#]*)$/i.exec(target);
    if (!m) return {};
    return {host:m[2].split(':')[0].toLowerCase(), key:m[1].toUpperCase()+' '+m[3].replace(/\{[^}]+\}/g,'{}')};
  }
  const keyOf = repo => repo?.split('@')[0];
  const libraries = new Set(rows.flatMap(r=>r.sites.filter(s=>s.library).map(s=>keyOf(s.repo))));
  const services = rows.filter(r=>r.service || !libraries.has(r.repo));
  for (const row of rows) row.links = [];
  for (const row of services) {
    for (const alias of new Set([row.service,row.repo?.split('/').pop()].filter(Boolean))) add(aliases,alias.toLowerCase(),row);
    for (const site of row.sites) {
      if (!site.target || /unresolved|\$\{/.test(site.target)) continue;
      const item = {row,site};
      if (site.kind==='http-ingress') {
        const {key} = route(site.target);
        if (key) add(endpoints,key,item);
      }
      if (site.kind==='kafka-consume') add(topics,site.target,item);
      if (/^db-(read|write)s?$/.test(site.kind)) add(tables,site.target,item);
    }
  }
  const seen = new Set();
  function link(from,site,to,peer,kind,basis) {
    if (site.db && peer?.db && site.db!==peer.db || site.cluster && peer?.cluster && site.cluster!==peer.cluster) return;
    if (from===to || site.library && peer?.library && site.repo===peer.repo && site.where===peer.where) return;
    const id = JSON.stringify([from.id,to.id,kind,site.target,site.repo,site.where,peer?.repo,peer?.where]);
    if (seen.has(id)) return;
    seen.add(id);
    from.links.push({kind,basis,site,peer,other:to.id,direction:'out'});
    to.links.push({kind,basis,site:peer,peer:site,other:from.id,direction:'in'});
  }
  for (const row of services) for (const site of row.sites) {
    const {target,kind} = site;
    if (!target || /unresolved|\$\{/.test(target)) continue;
    if (kind==='http-egress') {
      const {host,key} = route(target);
      const destination=site.service?.toLowerCase() || host;
      if (!key && !destination) continue;
      const destinations = aliases.get(destination) || [];
      if (destination) {
        for (const to of destinations) {
          const match = endpoints.get(key)?.find(e=>e.row===to);
          link(row,site,to,match?.site,'REST',match?'Service and route':'Service name only');
        }
      } else for (const e of endpoints.get(key)||[]) link(row,site,e.row,e.site,'REST','Route only');
    }
    if (kind==='kafka-produce') for (const e of topics.get(target)||[]) link(row,site,e.row,e.site,'Kafka','Topic name');
    if (/^db-writes?$/.test(kind)) for (const e of tables.get(target)||[]) {
      const shared = e.site.kind.startsWith('db-write');
      if (!shared || row.id<e.row.id) link(row,site,e.row,e.site,'Postgres',shared?'Shared writers':'Writer and reader');
    }
  }
}
if (typeof module !== 'undefined') module.exports = overviewLinks;
