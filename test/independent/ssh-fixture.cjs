#!/usr/bin/env node
// Loopback substitute for OpenSSH plus a Linux worker. Reports are synthetic.
const http=require('node:http'), fs=require('node:fs'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2), host=args.at(-2), key=hash(host);
if(host==='missing')process.exit(1); const forwards=args.flatMap((s,i)=>s==='-L'?[args[i+1]]:[]);
const port=n=>Number(forwards.find(s=>s.endsWith(':'+n)).split(':')[1]);
const log=data=>fs.appendFileSync('events',JSON.stringify({host,...data})+'\n');
const line=Buffer.from(JSON.stringify({type:'test:pass',data:{name:'remote',file:'/work/test/a.test.cjs',nesting:0,details:{duration_ms:4}}}));
const bytes=Buffer.concat([Buffer.alloc(4),line]);bytes.writeUInt32BE(line.length);
const runs=new Map();
http.createServer(async(req,res)=>{
  const raw=[];for await(const chunk of req)raw.push(chunk);
  const buffer=Buffer.concat(raw);
  if(req.headers.authorization!=='Bearer '+key){res.writeHead(401).end();return;}
  const path=req.url.split('?')[0];
  const reply=v=>res.end(JSON.stringify(v));
  if(['/v1/info','/v1/probe'].includes(path))return reply({protocol:'dt.worker/v1',generationFence:true,
    reportParts:true,laptopNetwork:true,host:false,ready:true,missing:[],slots:1});
  if(path.startsWith('/v1/missing/'))return res.end(buffer);
  if(path.startsWith('/v1/blob/'))return res.end();
  if(path==='/v1/run'){
    const b=JSON.parse(buffer);
    log({run:b.run,files:b.files.map(f=>f.path),routes:b.routes.length,downloads:b.resolve_dependencies});
    if(fs.existsSync('exercise-network')){
      try {await dns(b.routes[0]);}catch{return res.writeHead(400).end();}
    }
    const result={state:'finished',scope:b.scope,manifest:hash(buffer),root:'/work',code:0,
      events:[{seq:1,state:'finished',at:1700000000}],message:'fixture',output:'',elapsed_ms:4,cleanup_pending:false,reports:[],
      artifact:{sha256:hash(bytes),bytes:bytes.length,parts:[hash(bytes)]}};
    runs.set(b.run,result);
    return reply(result);
  }
  if(path.includes('/report/'))return res.end(bytes);
  if(path.startsWith('/v1/run/'))return reply(runs.get(path.split('/')[3]));
  res.writeHead(404).end();
}).listen(port(4101),'127.0.0.1',()=>{log({connected:true});console.log(key);});

// An isolated DNS namespace. The name below cannot resolve on the laptop.
const net=require('node:net');
net.createServer(socket=>{
  let bytes=Buffer.alloc(0);
  socket.on('error',()=>{});
  function read(chunk){
    bytes=Buffer.concat([bytes,chunk]);
    if(bytes.length<66)return;
    if(bytes.subarray(0,64).toString()!==hash('dt.network/v1/'+key))return socket.destroy();
    if(bytes[64]===1){
      if(bytes.length<66+bytes[65])return;
      log({dns:bytes.subarray(66).toString()});
      return socket.end(Buffer.from([1,192,0,2,12]));
    }
    if(bytes.length<71)return;
    log({tcp:bytes.subarray(65,69).join('.'),port:bytes.readUInt16BE(69)});
    socket.off('data',read);
    socket.write(Buffer.from([1]));
    socket.once('data',()=>{
      const error=Buffer.from('SERROR\0C08006\0Mfixture on '+host+'\0\0');
      const header=Buffer.alloc(5);header[0]=69;header.writeUInt32BE(error.length+4,1);
      socket.end(Buffer.concat([header,error]));
    });
  }
  socket.on('data',read);
}).listen(port(4102),'127.0.0.1');
async function dns(route){
  const reverse=args.find(a=>a.startsWith('127.0.0.1:14200:'));
  const client=net.connect(Number(reverse.split(':').at(-1)),'127.0.0.1');
  const name=Buffer.from('build.invalid');
  client.write(Buffer.concat([Buffer.from(route.capability),Buffer.from([1,name.length]),name]));
  let reply=Buffer.alloc(0);
  for await(const b of client){reply=Buffer.concat([reply,b]);if(reply.length>=5)break;}
  if(reply.toString('hex')!=='01c000020c')throw Error('missing DNS response');
}
