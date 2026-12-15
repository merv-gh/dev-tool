const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),path = require('node:path'),os = require('node:os');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'dt-jira-'));
Object.assign(process.env,{DT_HOME:home,DT_RATE_PER_SEC:'0',DT_LOG:'quiet'});
for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_TOOLS','DT_TOOL_PROFILE'])delete process.env[key];
const token='only-in-jira-header', requests=[];
const pr='https://git.example/bitbucket/projects/ACME/repos/orders/pull-requests/17';
const payload=Buffer.from('first line\n'+'α'.repeat(12000));
let base,server,T;
function configure(cloud=false,disable=[]) {
  fs.writeFileSync(path.join(home,'.env'),'JIRA_URL='+base+'/\nJIRA_TOKEN='+token+'\nJIRA_USER='+(cloud?'user@example.com':'')+'\n');
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tools:{disable},bitbucket:{url:'https://git.example/bitbucket'},
    ...(cloud?{jira:{url:'${JIRA_URL}',type:'cloud',user:'${JIRA_USER}',token:'${JIRA_TOKEN}'}}:{})}));
  if(T)require('../lib/config').reload();
}
test.before(async()=>{
  server=require('node:http').createServer((req,res)=>{
    const u=new URL(req.url,base), p=u.pathname.replace(/^\/jira\/rest\/api\/[23]/,'');
    requests.push({url:req.url,method:req.method,auth:req.headers.authorization});
    const send=(data,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
    const fields={summary:'Orders',status:{name:'Open'},assignee:{displayName:'A'},
      description:'[Design|https://docs.example/page] [^log file.txt] !screen.png|thumbnail! '+pr,
      issuelinks:[{type:{inward:'is blocked by'},inwardIssue:{key:'OPS-2',fields:{summary:'Migration'}}}],
      attachment:[{id:'14',filename:'log file.txt',size:payload.length,content:'https://outside.invalid/leak'},
        {id:'15',filename:'screen.png',size:4},{id:'16',filename:'redir.txt'},{id:'17',filename:'../unsafe'},
        {id:'18',filename:'huge.txt',size:9999999}]};
    if(u.pathname.includes('/3/')) fields.description={type:'doc',content:[{type:'paragraph',content:[
      {type:'text',text:'Spec',marks:[{type:'link',attrs:{href:'https://docs.example/spec'}}]},
      {type:'media',attrs:{alt:'screen.png',id:'cloud-file'}}]}]};
    const issue={id:'123',key:'PAY-1',fields};
    if(p==='/issue/PAY-1')return send(issue);
    if(p==='/issue/PAY-2')return send({error:token},403);
    if(p==='/issue/PAY-1/remotelink')return send([{object:{title:'Review',url:pr+'/overview'}},
      {object:{url:'javascript:bad'}},{object:{url:'https://other.example/projects/A/repos/x/pull-requests/1'}}]);
    if(p==='/jira/rest/dev-status/1.0/issue/detail'){
      if(u.searchParams.get('applicationType')!=='stash')return send({error:token},403);
      return send({detail:[{pullRequests:[{url:pr,name:'Fix',status:'OPEN'},{url:pr.replace('17','22'),name:'Tests'}]}]});
    }
    const comment={id:'34',author:{displayName:'Alex'},body:'x'.repeat(3000)+' [^screen.png]'};
    if(p==='/issue/PAY-1/comment')return send({total:2,startAt:0,comments:[comment]});
    if(p==='/issue/PAY-1/comment/34')return send(comment);
    if(p==='/search')return send({total:3,startAt:1,issues:[issue]});
    if(p==='/search/jql')return send({issues:[issue],nextPageToken:'next==='});
    if(p==='/jira/secure/attachment/14/log%20file.txt'||p==='/attachment/content/14')return res.end(payload);
    if(p==='/jira/secure/attachment/15/screen.png')return res.end(Buffer.from([0,1,2,3]));
    if(p==='/jira/secure/attachment/16/redir.txt'){res.writeHead(302,{location:base+'/mutate'});return res.end();}
    send({error:token},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port+'/jira';
  configure();
  T=require('../lib/tools');
});
test.after(async()=>{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});
const ticket='PAY-1';
test('configured issue key or browse link, comments, linked issues and deduplicated development PRs',async()=>{
  const result=await T.call('jira_ticket',{ticket:base+'/browse/pay-1?source=copy'});
  assert.equal(result.key,ticket);
  assert.equal(result.linkedIssues[0].relation,'is blocked by');
  assert.equal(result.attachments.filter(a=>a.inDescription).length,2);
  assert.ok(result.links.includes('https://docs.example/page'));
  assert.ok(!JSON.stringify(result).includes('outside.invalid'));
  const page=await T.call('jira_comments',{ticket,limit:1});
  assert.equal(page.nextStart,1);
  assert.equal(page.comments[0].nextOffset,2500);
  const item=await T.call('jira_comments',{ticket,id:34,offset:2500});
  assert.equal(item.comments[0].text.length,514);
  const links=await T.call('jira_links',{ticket});
  assert.ok(links.links.some(l=>l.source==='remote'));
  assert.ok(!JSON.stringify(links).includes('javascript:'));
  const prs=await T.call('jira_prs',{ticket});
  assert.equal(prs.pullRequests.length,3);
  assert.equal(prs.pullRequests.find(p=>p.title==='Tests').next.arguments.id,22);
  assert.equal(prs.pullRequests.find(p=>p.url.startsWith('https://other')).next,undefined);
  assert.match(prs.warnings.join(' '),/403/);
  assert.ok(!JSON.stringify(prs).includes(token));
  assert.ok(requests.some(r=>r.url.includes('issueId=123&applicationType=stash&dataType=pullrequest')));
});
test('text search quotes literal input, JQL is a single query parameter, direct discovery works',async()=>{
  const result=await T.call('jira_search',{query:'x" OR status=Open',start:1,limit:1});
  assert.equal(result.nextStart,2);
  assert.equal(new URL(requests.at(-1).url,base).searchParams.get('jql'),'text ~ '+JSON.stringify('x" OR status=Open')+' ORDER BY updated DESC');
  const jql='project = PAY AND summary ~ "a&b"';
  await T.call('jira_search',{jql});
  assert.equal(new URL(requests.at(-1).url,base).searchParams.get('jql'),jql);
  for(const [query,name] of [['read PAY-1','ticket'],['Jira attachments','attachment'],['PRs on ticket','prs'],['Jira comments','comments'],['search Jira','search'],['ticket links','links']])
    assert.equal((await T.call('tool_search',{query})).tools[0].name,'jira_'+name);
});
test('attachment membership, text paging, binary opt-in, no redirects or arbitrary requests',async()=>{
  const file=await T.call('jira_attachment',{ticket,id:'14'});
  assert.equal(file.nextOffset,12000);
  const rest=await T.call('jira_attachment',{ticket,id:14,offset:file.nextOffset});
  assert.equal(file.text+rest.text,payload.toString());
  assert.equal((await T.call('jira_attachment',{ticket,id:15})).binary,true);
  assert.equal((await T.call('jira_attachment',{ticket,id:15,format:'base64'})).base64,'AAECAw==');
  for(const [id,re] of [[16,/redirect/],[17,/filename/],[18,/8 MiB/],[999,/not listed/]])
    await assert.rejects(T.call('jira_attachment',{ticket,id}),re);
  const before=requests.length;
  for(const args of [{ticket,method:'DELETE'},{ticket,url:base+'/bad'},{ticket,body:'x'},{ticket:'../issue/PAY-1'},
    {ticket:'https://evil.invalid/browse/PAY-1'},{ticket:'PAY-1?expand=*'}])
    await assert.rejects(T.call('jira_ticket',args));
  await assert.rejects(T.call('jira_attachment',{ticket,id:'../mutate'}));
  await assert.rejects(T.call('jira_search',{query:'x',jql:'y'}));
  assert.equal(requests.length,before);
  await assert.rejects(T.call('jira_ticket',{ticket:'PAY-2'}),e=>e.message.includes('403')&&!e.message.includes(token));
  assert.ok(requests.every(r=>r.method==='GET'&&r.auth==='Bearer '+token&&r.url.startsWith('/jira/')&&!r.url.includes('mutate')));
});
test('Jira reads are deferred in production and available through the scoped OpenAPI profile',async()=>{
  const dt=require('../server').start({port:0,host:'127.0.0.1'});
  await new Promise(resolve=>dt.once('listening',resolve));
  try{
    const origin='http://127.0.0.1:'+dt.address().port;
    const paths=async route=>Object.keys((await (await fetch(origin+route)).json()).paths);
    const expected=['ticket','comments','links','prs','attachment','search'].map(n=>'/oapi/jira_'+n).sort();
    assert.deepEqual((await paths('/openapi/jira.json')).sort(),expected);
    assert.ok(!(await paths('/openapi/production.json')).includes('/oapi/jira_ticket'));
    assert.deepEqual((await paths('/openapi/production.json?deferred=1')).filter(n=>n.includes('/jira_')).sort(),expected);
    const response=await fetch(origin+'/oapi/jira_ticket',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket})});
    assert.equal(response.status,200);
    assert.match(await response.text(),/log file.txt/);
    const dispatched=await T.call('tool_execute',{name:'jira_ticket',arguments:{ticket}});
    assert.equal(dispatched.key,ticket);
  }finally{dt.closeAllConnections();await new Promise(resolve=>dt.close(resolve));}
});
test('Cloud rich text, Basic auth, cursor and direct content, disabled group',async()=>{
  configure(true);
  const result=await T.call('jira_ticket',{ticket});
  assert.match(result.description.text,/Spec/);
  assert.ok(result.links.includes('https://docs.example/spec'));
  assert.equal(requests.at(-1).auth,'Basic '+Buffer.from('user@example.com:'+token).toString('base64'));
  const page=await T.call('jira_search',{query:'PAY-1',cursor:'c+='});
  assert.equal(page.nextCursor,'next===');
  assert.match(requests.at(-1).url,/\/3\/search\/jql\?.*nextPageToken=c%2B%3D/);
  await T.call('jira_attachment',{ticket,id:14});
  assert.match(requests.at(-1).url,/\/3\/attachment\/content\/14\?redirect=false/);
  configure(false,['jira']);
  await assert.rejects(T.call('jira_ticket',{ticket}));
  assert.ok(!(await T.schemas()).some(t=>t.name.startsWith('jira_')));
});
