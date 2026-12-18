// Fixed Playwright adapters. Only JSON data crosses into the MCP process.
// Keep these functions self-contained: their source also ships in dist/dt.js.
function code(fn, data = null) {
  return `async page => (${fn.toString()})(page, JSON.parse(${JSON.stringify(JSON.stringify(data))}))`;
}

async function observe(page) {
  return page.evaluate(() => {
    const fields = [], links = [], seen = new Set();
    let scanned = 0, truncated = false;
    function add(value, r) {
      const text = value?.trim().replace(/\s+/g,' ');
      if (!text || !r || r.width < 1 || r.height < 1) return;
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      const w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
      if (w <= 0 || h <= 0) return;
      if (fields.length >= 400) { truncated = true; return; }
      fields.push({text:text.slice(0,240), rect:[x,y,w,h].map(Math.round)});
    }
    function scan(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        if (++scanned > 15000) { truncated = true; break; }
        if (n.nodeType === 1) {
          if (n.matches('a[href]') && typeof n.href === 'string' && !seen.has(n.href)) {
            seen.add(n.href);
            if (links.length < 150 && n.href.length <= 2048) links.push(n.href);
            else truncated = true;
          }
          if (n.shadowRoot) scan(n.shadowRoot);
          if (!n.matches('input,textarea,select') || !n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
          if (/password|hidden|file|email|tel|otp|secret|token|cc-|one-time|passcode/i.test([n.type,n.name,n.id,n.autocomplete].join(' '))) continue;
          const value = n.tagName === 'SELECT' ? n.selectedOptions[0]?.text :
            /^(checkbox|radio)$/.test(n.type) ? String(n.checked) : n.value;
          add(value,n.getBoundingClientRect());
        } else {
          const el = n.parentElement;
          if (!el || !n.data.trim() || el.closest('script,style,noscript,select,textarea,[contenteditable]') ||
              !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          add(n.data,range.getBoundingClientRect());
        }
      }
    }
    if (document.body) scan(document.body);
    return {url:location.href, documentId:performance.timeOrigin, width:innerWidth,height:innerHeight,
      fields,links,truncated,frames:window.frames.length};
  });
}

async function interact(page, input) {
  if (input.action === 'point') await page.mouse.click(input.x,input.y);
  else if (input.action === 'scroll') await page.mouse.wheel(0,input.delta);
  else if (input.action === 'insert') await page.keyboard.insertText(input.text);
  return {done:true};
}

async function intercept(page, rules) {
  // One handler per page. Swap rules synchronously, including on an already signed-in page.
  if (!page.__dtMock && rules.length) {
    const state = {rules:[]};
    state.handle = async route => {
      const req = route.request();
      const rule = state.rules.find(r => r.method === req.method() && r.url === req.url());
      if (!rule || !['xhr','fetch'].includes(req.resourceType())) return route.fallback();
      rule.hits++;
      if (rule.block) return route.abort('blockedbyclient');
      const headers = {'x-dt-mock':'synthetic','cache-control':'no-store'};
      const origin = req.headers().origin;
      if (origin) {
        headers['access-control-allow-origin'] = origin;
        headers['access-control-allow-credentials'] = 'true';
      }
      return route.fulfill({status:rule.status,contentType:'application/json',headers,body:JSON.stringify(rule.json)});
    };
    await page.route('**/*',state.handle);
    page.__dtMock = state;
  }
  if (page.__dtMock) {
    page.__dtMock.rules = rules;
    if (!rules.length) {
      await page.unroute('**/*',page.__dtMock.handle);
      delete page.__dtMock;
    }
  }
  return {active:rules.length};
}

async function counts(page) {
  return {hits:(page.__dtMock?.rules || []).map(r=>r.hits)};
}

// Native network details sometimes have no Content-Length (or only a gzip
// length). Chromium can enforce a decoded resource budget in the browser.
// Keep only identities here. Never replay a request to recover a missing body.
async function enableBuffer(page, limit) {
  if(page.__dtBuffer)return {enabled:true};
  const client=await page.context().newCDPSession(page);
  try{
    await client.send('Network.enable',{maxResourceBufferSize:limit,maxTotalBufferSize:3*1048576,maxPostDataSize:0});
  }catch{await client.detach();return {enabled:false};}
  const entries=new Map();
  page.__dtBuffer={client,entries};
  client.on('Network.requestWillBeSent',({requestId,request,type,frameId})=>{
    if(type==='Document' && frameId===page.__dtBuffer.frameId)entries.clear();
    if(type==='Document' && !page.__dtBuffer.frameId)page.__dtBuffer.frameId=frameId;
    if(!['Fetch','XHR'].includes(type)||request.url.length>8192)return;
    if(entries.size>=200)entries.delete(entries.keys().next().value);
    entries.set(requestId,{requestId,method:request.method,url:request.url,bytes:0});
  });
  client.on('Network.responseReceived',({requestId,response})=>{
    const row=entries.get(requestId);
    if(row)row.status=response.status;
  });
  client.on('Network.dataReceived',({requestId,dataLength})=>{
    const row=entries.get(requestId);
    if(row)row.bytes+=dataLength;
  });
  client.on('Network.loadingFinished',({requestId})=>{
    const row=entries.get(requestId);
    if(row)row.done=true;
  });
  return {enabled:true};
}
async function buffered(page, {method,url,status,limit}) {
  const store=page.__dtBuffer;
  if(!store)return {};
  const matches=[...store.entries.values()].filter(r=>r.method===method&&r.url===url&&r.status===status);
  if(matches.length!==1)return {};
  const {requestId,done,bytes}=matches[0];
  if(!done||!bytes||bytes>limit)return {};
  const result=await store.client.send('Network.getResponseBody',{requestId});
  if(!result.base64Encoded && result.body.length<=limit)return {text:result.body};
  return {};
}
module.exports={code,observe,interact,intercept,counts,enableBuffer,buffered};
