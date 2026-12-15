// One cancellable execution for the whole operation, including rate-limit
// waits, REST pagination, version probes, Git and source indexing.
const E=require('./execution');
async function bounded(title,ms,work){
  E.check();
  if(ms<=0)throw Error(title+' exceeded the library graph time budget');
  const controller=new AbortController();
  const timeout=title+' timed out after '+ms+' ms';
  const timer=setTimeout(()=>controller.abort(Error(timeout)),ms);
  try{
    return await E.run({kind:'library',title,signal:controller.signal},async()=>{
      const signal=E.signal();
      let stop;
      const interrupted=new Promise((_,reject)=>{
        stop=()=>reject(E.abortError(signal.reason));
        signal.addEventListener('abort',stop,{once:true});
      });
      try{return await Promise.race([interrupted,work(signal)]);}
      finally{signal.removeEventListener('abort',stop);}
    });
  }catch(e){
    E.check();
    if(controller.signal.aborted)throw Error(timeout);
    throw e;
  }finally{clearTimeout(timer);}
}
module.exports={bounded};
