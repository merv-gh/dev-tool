// Keep simultaneous queries and their database pools on the chosen network.
const routes = new (require('node:async_hooks').AsyncLocalStorage)();
const current = () => routes.getStore() || 'direct';
const via = (peer,fn) => routes.run(peer,fn);

async function open(worker,{host,port,path}) {
  if(path || host.length!==1)throw Error('Worker routing needs one TCP database host');
  const link=await require('./native-runner').dial(worker,host[0],Number(port[0]));
  const socket=require('node:net').createConnection(link.port,'127.0.0.1');
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>socket.destroy(Error('Worker socket timed out')),5000);
    const fail=err=>{clearTimeout(timer);socket.destroy();reject(err||Error('Worker socket closed'));};
    socket.once('error',fail).once('close',fail);
    socket.once('readable',()=>{
      if(socket.read(1)?.[0]!==1)return fail(Error('Worker connection rejected'));
      clearTimeout(timer);
      socket.off('error',fail).off('close',fail);
      resolve(socket);
    });
    socket.write(link.key);
  });
}
module.exports={via,current,open};
