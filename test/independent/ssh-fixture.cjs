#!/usr/bin/env node
// Loopback substitute for OpenSSH plus a Linux worker. Reports are synthetic.
const http=require('node:http'), fs=require('node:fs'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2), host=args.at(-2), key=hash(host);
const forwards=args.flatMap((s,i)=>s==='-L'?[args[i+1]]:[]);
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
