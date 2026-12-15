// Fixed fields only. URLs, remote errors, request headers and tool payloads
// can contain credentials. Keep a synchronous record even during exit.
function log(event, fields = {}) {
  const entry = { kind:'tool-server', event, pid:process.pid, uptimeSec:Math.floor(process.uptime()), ...fields };
  try { require('./trace').write(entry); } catch {}
  try {
    if (process.env.DT_LOG !== 'quiet') require('node:fs').writeSync(2, JSON.stringify({at:new Date().toISOString(),...entry})+'\n');
  } catch {}
}
function code(error) {
  return /^[A-Z][A-Z_0-9]{1,60}$/.test(error?.code) ? error.code : 'INTERNAL_ERROR';
}

function monitor(server) {
  let state, lastDiscoveryFailure = 0;
  server.on(require('node:events').errorMonitor, error=>log('listener_error',{code:code(error)}));
  server.on('listening',()=>log('listening',{port:server.address().port}));
  server.once('close',()=>log('listener_closed'));
  async function readiness() {
    let reason, count, plugins;
    try {
      const tools = require('./tools');
      const registry = await tools.ready({discovery:true});
      count = registry.active.length;
      plugins = registry.errors.length;
      if (require('./config').generation().lastError) reason = 'invalid_config';
      else if (!count) reason = 'no_enabled_tools';
      else if (tools.registryStatus().lastError) reason = 'last_good_registry';
    } catch { reason = 'registry_unavailable'; }
    const ok = !reason || reason === 'last_good_registry';
    const current = [reason,count,plugins].join('/');
    if (state !== current) {
      log(ok ? 'ready' : 'unavailable',{reason,count,registryErrors:plugins});
      state = current;
    }
    return {ok,...(reason ? {reason} : {})};
  }
  function observe(req,res) {
    if (!/^\/(?:openapi[./]|oapi\/|mcp(?:\?|$)|api\/tools?(?:[/?]|$))/.test(req.url)) return;
    const discovery = req.url.startsWith('/openapi');
    const started = Date.now();
    res.once('close',()=>{
      const status = res.writableFinished ? res.statusCode : 499;
      if (status >= 500 || status===499 || (discovery && status>=400)) {
        const now = Date.now();
        if (!discovery || now-lastDiscoveryFailure>10000)
          log(discovery?'discovery_failed':'transport_failed',{status,elapsedMs:now-started});
        if (discovery) lastDiscoveryFailure = now;
      } else if (discovery && lastDiscoveryFailure && status===200) {
        log('discovery_restored');
        lastDiscoveryFailure = 0;
      }
    });
  }
  return {readiness,observe};
}

// The CLI owns its process. Embedded and test servers never install signal handlers.
function supervise(server) {
  let stopping;
  process.on('uncaughtExceptionMonitor',(error,origin)=>log('fatal',{origin,code:code(error)}));
  process.once('exit',exitCode=>log('exit',{exitCode,signal:stopping}));
  function stop(signal) {
    if (stopping) return;
    stopping = signal;
    log('shutdown_requested',{signal});
    const deadline = setTimeout(()=>{
      log('drain_timeout',{signal});
      process.exit(1);
    },8000);
    server.close(async error=>{
      if (error) log('close_error',{code:code(error)});
      const cleanup = await Promise.allSettled([
        require('./isolate').stop(),require('./state-store').close(),require('./observations').close()
      ]);
      const failed = cleanup.filter(r=>r.status==='rejected').length;
      if (failed) log('cleanup_failed',{failed});
      clearTimeout(deadline);
      process.exit(error || failed ? 1 : 0);
    });
  }
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>stop(signal));
}
module.exports={log,code,monitor,supervise};
