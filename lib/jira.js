// Jira is a separate credential boundary. Only these fixed GET routes receive
// credentials. Ticket bodies, links and attachment URLs never select a host.
const config = require('./config');
const E = require('./execution');
const MAX = 8 * 1024 * 1024;
const issuePattern = /^[A-Z][A-Z0-9_]{0,99}-[1-9]\d{0,18}$/;
const decimal = value => {
  if (!/^\d{1,20}$/.test(String(value))) throw Error('Expected a numeric Jira ID');
  return String(value);
};
function web(value) {
  try {
    const u = new URL(value);
    if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) return u;
  } catch {}
}
function keyOf(value, base) {
  const url = web(value);
  let key = String(value).trim().toUpperCase();
  if (url) {
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith(new URL(base + '/browse/').pathname))
      throw Error('Use a ticket key or a browse link on the configured Jira server');
    key = url.pathname.split('/').pop().toUpperCase();
  }
  if (!issuePattern.test(key)) throw Error('Expected a Jira ticket such as SHOP-123');
  return key;
}
function client(ticket) {
  const {url, token, user, type} = config.getPersonal().jira;
  if (!url || !token) throw Error('Set JIRA_URL and JIRA_TOKEN in .env');
  const base = web(url);
  if (!base || base.search || base.hash) throw Error('Invalid Jira base URL');
  const cloud = type === 'cloud' || (!type && (!!user || base.hostname.endsWith('.atlassian.net')));
  if (cloud && !user) throw Error('Set JIRA_USER to the Jira Cloud account email');
  const authorization = cloud ? 'Basic ' + Buffer.from(user + ':' + token).toString('base64') : 'Bearer ' + token;
  const key = ticket === undefined ? undefined : keyOf(ticket, url);
  const api = '/rest/api/' + (cloud ? '3' : '2');
  const issue = api + '/issue/' + key;
  let calls = 0;
  async function get(route, params = {}, item) {
    let path;
    switch (route) {
      case 'issue': path = issue; break;
      case 'comments': path = issue + '/comment'; break;
      case 'comment': path = issue + '/comment/' + decimal(item); break;
      case 'links': path = issue + '/remotelink'; break;
      case 'search': path = api + (cloud ? '/search/jql' : '/search'); break;
      case 'development': path = '/rest/dev-status/1.0/issue/detail'; break;
      case 'attachment': {
        const id = decimal(item.id);
        if (!cloud && (!item.filename || /[\\/\x00-\x1f]/.test(item.filename) || /^\.{1,2}$/.test(item.filename)))
          throw Error('Invalid Jira attachment filename');
        path = cloud ? api + '/attachment/content/' + id : '/secure/attachment/' + id + '/' + encodeURIComponent(item.filename);
        break;
      }
      default: throw Error('Unsupported Jira read');
    }
    const target = new URL(url + path);
    if (target.origin !== base.origin || target.pathname !== new URL(url + '/').pathname + path.slice(1))
      throw Error('Invalid Jira path');
    target.search = new URLSearchParams(params);
    if (calls++) await require('./limit').take('jira');
    E.check();
    const binary = route === 'attachment';
    const signal = AbortSignal.any([E.signal(), AbortSignal.timeout(30000)].filter(Boolean));
    let res;
    try {
      res = await fetch(target, {method:'GET', redirect:'manual', signal,
        headers:{authorization, accept:binary ? '*/*' : 'application/json'}});
      if (!res.ok) {
        await res.body?.cancel();
        const why = res.status >= 300 && res.status < 400 ? ' (redirect blocked)' : '';
        throw Error('Jira ' + route + ' returned HTTP ' + res.status + why);
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body || []) {
        size += chunk.length;
        if (size > MAX) throw Error('Jira response exceeds 8 MiB');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (binary) return bytes;
      try { return JSON.parse(bytes.toString('utf8')); }
      catch { throw Error('Jira returned invalid JSON'); }
    } catch (e) {
      E.check();
      if (e.message.startsWith('Jira ')) throw e;
      throw Error('Jira ' + route + (signal.aborted ? ' timed out' : ' request failed'));
    }
  }
  return {get, key, cloud, browse:k=>url + '/browse/' + k};
}

// Cloud uses Atlassian Document Format. Server returns wiki markup.
function body(value) {
  const links = new Set(), media = new Set();
  function link(href) {
    const u = web(href);
    if (u) links.add(u.href);
  }
  function render(n, depth = 0) {
    if (!n || depth > 64) return '';
    if (typeof n === 'string') return n;
    const a = n.attrs || {};
    for (const mark of n.marks || []) if (mark.type === 'link') link(mark.attrs?.href);
    if (n.type === 'text') return n.text || '';
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return a.text || '';
    if (n.type === 'emoji') return a.text || a.shortName || '';
    if (n.type === 'inlineCard' || n.type === 'blockCard') { link(a.url); return a.url || ''; }
    if (n.type === 'media') { media.add(a.alt || a.id); return '[attachment ' + (a.alt || a.id || '') + ']'; }
    const text = (n.content || []).map(x=>render(x,depth+1)).join(n.type === 'tableRow' ? '\t' : '');
    return text + (['paragraph','heading','codeBlock','tableRow','listItem'].includes(n.type) ? '\n' : '');
  }
  const text = render(value).trim();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"\]|!]+/gi)) link(match[0].replace(/[.,;)]*$/, ''));
  for (const match of text.matchAll(/\[\^([^\]\n]+)\]|!([^!|\n]+)(?:\|[^!\n]*)?!/g)) media.add(match[1] || match[2]);
  return {text, links:[...links], media:[...media].filter(Boolean)};
}
const display = person => person?.displayName || person?.name;
function summary(issue, c) {
  const f = issue.fields || {};
  return {key:issue.key, url:c.browse(issue.key), summary:f.summary, status:f.status?.name,
    type:f.issuetype?.name, priority:f.priority?.name, assignee:display(f.assignee), updated:f.updated};
}
function linked(f,c) {
  return (f.issuelinks || []).map(l=>({relation:l.outwardIssue ? l.type?.outward : l.type?.inward,
    ...summary(l.outwardIssue || l.inwardIssue,c)}));
}
function attachments(f, refs) {
  return (f.attachment || []).map(a=>({id:String(a.id), filename:a.filename, mimeType:a.mimeType,
    bytes:a.size, author:display(a.author), created:a.created, inDescription:refs.includes(a.filename)}));
}
const fields = 'summary,status,issuetype,priority,assignee,updated';
function excerpt(text, offset=0, size=12000) {
  return {text:text.slice(offset,offset+size), length:text.length,
    ...(offset+size<text.length ? {nextOffset:offset+size} : {})};
}
async function ticket({ticket,offset}) {
  const c = client(ticket);
  const issue = await c.get('issue',{fields:fields+',description,attachment,issuelinks,reporter,created,labels,parent,subtasks,fixVersions'});
  const f = issue.fields, d = body(f.description);
  return {...summary(issue,c), id:issue.id, reporter:display(f.reporter), created:f.created,
    labels:f.labels, versions:f.fixVersions?.map(v=>v.name), parent:f.parent?.key, subtasks:f.subtasks?.map(t=>t.key),
    description:excerpt(d.text,offset), links:d.links, linkedIssues:linked(f,c), media:d.media,
    attachments:attachments(f,d.media), next:'Use jira_comments, jira_links, jira_prs or jira_attachment with the same ticket.'};
}
async function comments({ticket,start,limit,id,offset}) {
  const c = client(ticket);
  if (offset && id == null) throw Error('Supply the comment id with offset');
  const page = id != null ? {comments:[await c.get('comment',{},id)]} :
    await c.get('comments',{startAt:start,maxResults:limit,orderBy:'created'});
  const items = page.comments.map(x=>{
    const d = body(x.body);
    return {id:x.id, author:display(x.author), created:x.created, updated:x.updated,
      ...excerpt(d.text,offset,id != null ? 12000 : 2500), links:d.links, media:d.media};
  });
  return {ticket:c.key,total:page.total,comments:items,...pagination(page,start,items.length)};
}
function pagination(page,start,n) {
  const end = (page.startAt ?? start)+n;
  return n && end<page.total ? {nextStart:end} : {};
}
async function search({query,jql,start,limit,cursor}) {
  if (!!query?.trim() === !!jql?.trim()) throw Error('Give either query or jql');
  const c = client();
  if ((c.cloud && start) || (!c.cloud && cursor)) throw Error('Cloud uses cursor. Data Center uses start.');
  const text = query?.trim();
  const clause = text && issuePattern.test(text.toUpperCase()) ? 'key = '+text.toUpperCase() :
    'text ~ '+JSON.stringify(text)+' ORDER BY updated DESC';
  const page = await c.get('search',{jql:jql?.trim() || clause,fields,maxResults:limit,
    ...(c.cloud ? (cursor ? {nextPageToken:cursor} : {}) : {startAt:start})});
  return {total:page.total,issues:page.issues.map(i=>summary(i,c)),
    ...(c.cloud ? {nextCursor:page.nextPageToken} : pagination(page,start,page.issues.length))};
}

async function links({ticket}, includePRs=false) {
  const c = client(ticket);
  const issue = await c.get('issue',{fields:'issuelinks,description'});
  const warnings = [], d = body(issue.fields.description);
  const urls = d.links.map(url=>({source:'description',url}));
  const prs = new Map();
  const bb = web(config.getPersonal().bitbucket.url);
  function add(url,source,title,state,development=false) {
    const u = web(url);
    if (!u) return;
    const match = u.pathname.match(/\/projects\/([\w-]+)\/repos\/([\w.-]+)\/pull-requests\/(\d+)(?:\/|$)/i);
    if (!development && !match && !/\/(?:pull-requests|pull|merge_requests)\/\d+(?:\/|$)/i.test(u.pathname)) return;
    const id = match ? u.origin+u.pathname.split('/pull-requests/')[0]+'/pull-requests/'+match[3] : u.href;
    const old = prs.get(id);
    const item = {url:u.href,source,title:title || old?.title,state:state || old?.state};
    if (match && !['.','..'].includes(match[2]) && Number.isSafeInteger(Number(match[3])) && bb && bb.origin === u.origin && u.pathname.startsWith(bb.pathname.replace(/\/$/,'')+'/projects/')) {
      item.next = {tool:'bitbucket_pr',arguments:{project:match[1],repo:match[2],id:Number(match[3])}};
    }
    prs.set(id,item);
  }
  try {
    const remote = await c.get('links');
    for (const l of remote) {
      const url = web(l.object?.url);
      if (url) urls.push({source:'remote',title:l.object.title,url:url.href,relation:l.relationship});
    }
  } catch(e) { E.check(); warnings.push(e.message); }
  if (!includePRs) return {ticket:c.key,linkedIssues:linked(issue.fields,c),links:urls,warnings};
  for (const l of urls) add(l.url,l.source,l.title);
  for (const provider of c.cloud ? ['bitbucket'] : ['stash','bitbucket']) {
    try {
      const r = await c.get('development',{issueId:decimal(issue.id),applicationType:provider,dataType:'pullrequest'});
      if (!Array.isArray(r.detail) || r.errors?.length) warnings.push('Incomplete development panel for '+provider);
      for (const part of r.detail || []) for (const p of part.pullRequests || []) {
        add(p.url,'development',p.name || p.title,p.status || p.state,true);
      }
    } catch(e) { E.check(); warnings.push(provider+': '+e.message); }
  }
  return {ticket:c.key,pullRequests:[...prs.values()],warnings};
}
async function attachment({ticket,id,format,offset}) {
  const c = client(ticket), wanted = decimal(id);
  const issue = await c.get('issue',{fields:'attachment'});
  const item = issue.fields.attachment?.find(a=>String(a.id)===wanted);
  if (!item) throw Error('Attachment not listed on '+c.key);
  const info = {ticket:c.key,id:wanted,filename:item.filename,mimeType:item.mimeType,bytes:item.size};
  if (Number(item.size)>MAX) throw Error('Jira attachment exceeds 8 MiB');
  const bytes = await c.get('attachment',c.cloud ? {redirect:'false'} : {},item);
  if (item.size != null && Number(item.size)!==bytes.length) throw Error('Jira attachment size mismatch');
  if (format==='base64') {
    const end = Math.min(offset+9000,bytes.length);
    return {...info,base64:bytes.subarray(offset,end).toString('base64'),...(end<bytes.length?{nextOffset:end}:{})};
  }
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch {}
  if (text == null || text.includes('\0')) return {...info,binary:true,next:'Read bytes with format=base64 or open the ticket in Jira.',url:c.browse(c.key)};
  return {...info,...excerpt(text,offset)};
}
const str = (description,maxLength=2048)=>({type:'string',minLength:1,maxLength,description});
const number = (description,max,def)=>({type:'integer',minimum:0,maximum:max,default:def,description});
const page = {start:number('Start at nextStart',10000000,0),limit:{...number('Page size',50,10),minimum:1}};
const issue = {ticket:str('Jira key or configured Jira browse URL')};
const offset = number('Resume at nextOffset',MAX,0);
const id = {oneOf:[{type:'string',pattern:'^[0-9]{1,20}$'},{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}]};
function read(name,description,input,required,run) {
  return {name:'jira_'+name,group:'jira',description,input,required,strictInput:true,
    logArgs:['ticket','id','start','limit','offset'],limit:()=> 'jira',run};
}
const tools = [
  read('ticket','Read a Jira issue, description, linked issues and attachment IDs.',{...issue,offset},['ticket'],ticket),
  read('comments','Read Jira comments in order. Supply id and offset for a long comment.',{...issue,...page,id,offset},['ticket'],comments),
  read('links','List Jira ticket relationships, remote links and description URLs without opening external links.',issue,['ticket'],a=>links(a)),
  read('prs','Find attached pull requests in Jira development data and ticket links. Follow matching Bitbucket PRs with bitbucket_pr.',issue,['ticket'],a=>links(a,true)),
  read('attachment','Read a Jira ticket attachment by ID as UTF-8 text or paged base64 bytes. Maximum 8 MiB.',
    {...issue,id,offset,format:{type:'string',enum:['text','base64'],default:'text'}},['ticket','id'],attachment),
  read('search','Search Jira tickets by text, issue key or JQL. Use start for Data Center and cursor for Cloud.',
    {query:str('Text or ticket key'),jql:str('Jira Query Language instead of query',4096),...page,cursor:str('Cloud nextCursor',4096)},[],search),
];
module.exports = {tools};
