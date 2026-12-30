// Package the Linux musl worker with its image definitions. Pin the installer to these exact bytes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const [version,binary,out]=process.argv.slice(2);
if(!/^v[0-9][A-Za-z0-9._-]*$/.test(version))throw Error('Expected a v-prefixed release tag');
fs.mkdirSync(out,{recursive:true});
const archive=path.resolve(out,'dt-worker-linux-x64.tar.gz');
const stage=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-release-'));
try{
  fs.copyFileSync(binary,path.join(stage,'dt-worker'));
  for(const name of ['compose.pc.yml','compose.images.yml','network.Dockerfile'])
    fs.copyFileSync(path.join(__dirname,name),path.join(stage,name));
  execFileSync('tar',[...(process.platform==='darwin'?['--no-xattrs']:[]),'-czf',archive,'-C',stage,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
  const digest=crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const template=fs.readFileSync(path.join(__dirname,'install_worker.sh'),'utf8');
  fs.writeFileSync(path.join(out,'install_worker.sh'),template.replace('@TAG@',version).replace('@DIGEST@',digest));
}finally{fs.rmSync(stage,{recursive:true,force:true});}
