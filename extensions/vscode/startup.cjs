// VS Code can inherit another installation's settings. Windows environment
// names are case insensitive, including when the editor passes a plain object.
function localEnvironment(source,port){
  const env={DT_PORT:String(port)}
  for(const [name,value] of Object.entries(source)){
    const key=name.toUpperCase()
    if(key==='DT_SSH_CONFIG')env.DT_SSH_CONFIG=value
    else if(!key.startsWith('DT_'))env[name]=value
  }
  return env
}

// Startup stderr can contain config values and plugin output. Show only known
// diagnostics and numeric locations, never the raw text.
function startupFailure(log,port,exit){
  const prefix='Local dt could not start. '
  if(/EADDRINUSE|address already in use/i.test(log))
    return 'Port '+port+' is already in use. Change devTool.mcpPort in User Settings and reload the window.'
  if(/unprotected local config\.json/.test(log)){
    const reason=/unprotected local config\.json \((team security profile|server\.accessTokens|server\.apiKey or DT_API_KEY|linked config|invalid config\.json)\)/.exec(log)?.[1]
    return prefix+'Personal mode needs a separate local config.json. Check '+(reason||'server.securityProfile, server.apiKey, DT_API_KEY and server.accessTokens')+'. Keep protected server settings in their own folder.'
  }
  if(/Legacy test targets and runner URLs/.test(log))
    return prefix+'Use a local config without tests.targets or tests.runnerUrl.'
  if(/another laptop process owns this worker/.test(log))
    return prefix+'Another dt process already owns a worker in this config.'
  if(/expected execution\.workers\.<name>\.ssh/.test(log))
    return prefix+'Each execution.workers entry needs an ssh destination.'
  if(/Each access token needs/.test(log))
    return prefix+'Invalid server.accessTokens. Personal mode needs a separate local config without access tokens.'
  const position=/ at line (\d{1,9}) column (\d{1,9})/.exec(log)
  if(position)return prefix+'Check config.json at line '+position[1]+', column '+position[2]+'.'
  if(/permission denied|access is denied|EACCES/i.test(log))
    return prefix+'Check access to the config, cache and temporary folders.'
  return prefix+(exit===null?'Timed out waiting for MCP on port '+port+'.':'Process exited with code '+exit+'.')+' Run dt --config with this folder for diagnostics.'
}
module.exports={localEnvironment,startupFailure}
