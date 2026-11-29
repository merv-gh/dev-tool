#!/usr/bin/env node
// Disposable dt/Consul fixture for a real Grafana + Infinity instance. No production services queried.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
async function main(){
 const o={home:'',port:'4000',backend:'http://host.docker.internal:4000',public:'http://127.0.0.1:4000',uid:'dt-services-demo'};for(let i=2;i<process.argv.length;i+=2){const k=process.argv[i].replace(/^--/,'');if(!(k in o)||!process.argv[i+1])throw Error('Unknown/missing option');o[k]=process.argv[i+1];}
 if(!o.home)throw Error('--home NEW_DIRECTORY required');o.home=path.resolve(o.home);if(fs.existsSync(path.join(o.home,'config.json')))throw Error('Refuse to overwrite an existing demo home');fs.mkdirSync(o.home,{recursive:true,mode:0o700});
 const checks=[['orders','passing'],['payments','warning'],['inventory','critical']].map(([name,status])=>({ServiceName:name,ServiceID:name+'-1',Node:'demo',Name:'HTTP readiness',Status:status,Output:status==='passing'?'OK':'Illustrative '+status}));
 const consul=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/v1/agent/self'?{Config:{Datacenter:'demo'}}:req.url==='/v1/catalog/services'?{orders:[],payments:[],inventory:[]}:checks));});await new Promise(r=>consul.listen(0,'127.0.0.1',r));
 process.env.DT_HOME=o.home;process.env.DT_LOG='quiet';process.env.DT_RATE_PER_SEC='0';
 fs.writeFileSync(path.join(o.home,'config.json'),JSON.stringify({envs:{demo:{consul:'http://127.0.0.1:'+consul.address().port}},server:{trustNetwork:true,publicUrl:o.public},grafana:{url:'${DT_GRAFANA_URL}',publicUrl:'${DT_GRAFANA_PUBLIC_URL}',password:'${DT_GRAFANA_PASSWORD}',token:'${DT_GRAFANA_TOKEN}',gcx:'${DT_GCX}',embed:true}}),{mode:0o600});
 const server=require('../../server').start({port:Number(o.port),host:'0.0.0.0'});await new Promise(r=>server.listening?r():server.once('listening',r));
 const G=require('../../lib/grafana'),T=require('../../lib/tools');require('../../lib/routes').learn([{method:'GET',url:'http://shop.demo/api/orders/42',status:200},{method:'GET',url:'http://shop.demo/api/inventory',status:503}], 'Grafana demo fixture');
 const ds=await G.datasources({action:'save',datasource:{uid:'dev-tool-json',name:'Dev-tool JSON',type:'yesoreyeram-infinity-datasource',access:'proxy',jsonData:{auth_method:'none',allowedHosts:[o.backend]}}});
 const saved=await T.call('grafana_example',{uid:o.uid,dtUrl:o.backend,dtPublicUrl:o.public,env:'demo',save:true});
 fs.writeFileSync(path.join(o.home,'demo.json'),JSON.stringify({uid:o.uid,datasource:ds.uid||'dev-tool-json',url:G.link(o.uid),port:Number(o.port)}));
 console.log(JSON.stringify({demo:true,dashboard:G.link(o.uid),apiExplorer:o.public+'/api-client',health:o.public+'/api/grafana/data/health?env=demo',saved:saved.status}));
 const stop=async()=>{server.close();consul.close();await require('../../lib/isolate').stop();await require('../../lib/state-store').close();process.exit(0);};process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
main().catch(e=>{console.error(e.message);process.exit(1);});
