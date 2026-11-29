// Ephemeral async scope for runtime-only values; never persist the scope itself.
const {AsyncLocalStorage}=require('node:async_hooks'),scope=new AsyncLocalStorage();
const current=()=>scope.getStore()||[];
const run=(values,fn)=>scope.run([...new Set([...current(),...values].filter(v=>typeof v==='string'&&v))],fn);
module.exports={current,run};
