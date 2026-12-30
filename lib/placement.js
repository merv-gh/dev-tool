// A placement describes machines, never a data environment or an account.
const reserved = new Set(['local','direct','offline']);
function validate(execution = {}) {
  const {workers = {}} = execution ?? {};
  if (!execution || typeof execution !== 'object' || Array.isArray(execution) ||
      Object.keys(execution).some(k => !['workers','runOn','networkVia'].includes(k)) ||
      !workers || typeof workers !== 'object' || Array.isArray(workers))
    throw Error('Expected execution with workers, runOn and networkVia');
  const hosts = new Set();
  for (const [id, worker] of Object.entries(workers)) {
    if (!/^[a-z][a-z0-9_-]{0,23}$/.test(id) || id.includes('--') || reserved.has(id)) throw Error('Invalid worker name: '+id);
    if (!worker || typeof worker.ssh !== 'string' || Object.keys(worker).length !== 1 ||
        !/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/.test(worker.ssh) || hosts.has(worker.ssh))
      throw Error('Expected a unique SSH destination for '+id);
    hosts.add(worker.ssh);
  }
  resolve(execution);
  return execution;
}
function resolve({workers = {}, runOn = 'local', networkVia = 'direct'} = {}, override = {}) {
  const run = override.runOn === undefined ? runOn : override.runOn;
  const via = override.networkVia === undefined ? networkVia : override.networkVia;
  const known = id => typeof id === 'string' && (id === 'local' || Object.hasOwn(workers,id));
  if (!known(run)) throw Error('Unknown runOn machine');
  if (!known(via) && via !== 'direct' && via !== 'offline') throw Error('Unknown networkVia machine');
  const network = via === run ? 'direct' : via;
  return {runOn:run,networkVia:network};
}
function build(settings,override) {
  const p = resolve(settings,override);
  if (p.runOn === 'local' && p.networkVia !== 'direct')
    throw Error('Native laptop builds require direct networking. Select a Linux worker for isolated networking.');
  return {...p,id:p.runOn === 'local' ? 'local' : p.runOn+'--via--'+p.networkVia};
}
module.exports={validate,resolve,build};
