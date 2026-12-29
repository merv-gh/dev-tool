// Build on a trusted Linux Docker host, never mount the laptop home. Keep
// binary pipes inside Node (Windows PowerShell converts pipelines to text).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');

const binaries = ['dt.exe','dt-worker.exe'];
const digest = data => createHash('sha256').update(data).digest('hex');
const options = {maxBuffer:64*1024*1024, stdio:['pipe','pipe','inherit'], windowsHide:true};

function sources(root) {
  const tracked = execFileSync('git',['ls-files','-z','--','src'],{cwd:root,encoding:'utf8'}).split('\0');
  const files = ['windows.Dockerfile','Cargo.lock','Cargo.toml','config.example.json',
    'webui.env.example','worker.env.example','src/reporter.cjs','src/worker-cache.gradle',
    ...tracked.filter(f=>/^src\/(?:[\w-]+\/)*[\w-]+\.rs$/.test(f))];
  const inputs = new Map();
  for (const name of files) {
    const file = path.join(root,name);
    if (!fs.lstatSync(file).isFile() || path.relative(fs.realpathSync(root),fs.realpathSync(file))!==path.normalize(name))
      throw Error('Expected regular build input '+name);
    inputs.set(name,fs.readFileSync(file));
  }
  return inputs;
}

function pack(inputs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'dt-windows-'));
  try {
    for (const [file,bytes] of inputs) {
      const out = path.join(tmp,file);
      fs.mkdirSync(path.dirname(out),{recursive:true});
      fs.writeFileSync(out,bytes,{flag:'wx'});
    }
    return execFileSync('tar',['--format=ustar','-cf','-',...inputs.keys()],{
      ...options,cwd:tmp,env:{...process.env,COPYFILE_DISABLE:'1',LC_ALL:'C'}
    });
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}

function builder(mode,pc,config) {
  const args = ['buildx','build','--progress','plain','--output','type=tar,dest=-','-f','windows.Dockerfile','-'];
  if (mode==='docker') return ['docker',args];
  if (mode!=='pc') throw Error('Select docker or pc as the Windows builder.');
  const ssh = ['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
    '-o','ForwardAgent=no','-o','ForwardX11=no','-o','ConnectTimeout=10'];
  if (pc && pc!=='-') {
    if (!/^[\w][\w.-]{0,62}@[a-zA-Z0-9][\w.-]{0,252}$/.test(pc)) throw Error('Expected user@host for the build PC.');
    ssh.push(pc);
  } else {
    if (!config || !fs.existsSync(config)) throw Error('Supply -Pc user@host or pair the PC first.');
    ssh.push('-F',config,'dt-lab');
  }
  return ['ssh',[...ssh,'docker '+args.join(' ')]];
}

function unpack(archive) {
  // Extract named members to memory only. Never let a tar entry write a path.
  return binaries.map(name=>{
    const bytes = execFileSync('tar',['-xOf','-',name],{...options,input:archive});
    const pe = bytes.readUInt32LE(60);
    if (bytes.toString('latin1',0,2)!=='MZ' || bytes.readUInt32LE(pe)!==0x4550 ||
        bytes.readUInt16LE(pe+4)!==0x8664 || bytes.readUInt16LE(pe+24)!==0x20b)
      throw Error('Expected a Windows x64 executable for '+name);
    return bytes;
  });
}

function build(root,inputs,compile) {
  const key = digest(JSON.stringify([...inputs].map(([file,data])=>[file,digest(data)])));
  const target = path.join(root,'target');
  const profile = 'docker-win-'+key.slice(0,24);
  const out = path.join(target,profile);
  if (fs.existsSync(out)) {
    const info = JSON.parse(fs.readFileSync(path.join(out,'build.json'),'utf8'));
    if (key!==info.key || binaries.some(name=>digest(fs.readFileSync(path.join(out,name)))!==info[name]))
      throw Error('Cached Windows binaries changed. Move aside '+out+' and rebuild.');
    return profile;
  }
  const bytes = unpack(compile(pack(inputs)));
  fs.mkdirSync(target,{recursive:true});
  const staging = fs.mkdtempSync(path.join(target,'.win-'));
  try {
    const info = {key};
    binaries.forEach((name,i)=>{
      fs.writeFileSync(path.join(staging,name),bytes[i],{flag:'wx'});
      info[name] = digest(bytes[i]);
    });
    fs.writeFileSync(path.join(staging,'build.json'),JSON.stringify(info));
    fs.renameSync(staging,out);
  } finally { fs.rmSync(staging,{recursive:true,force:true}); }
  return profile;
}

if (require.main===module) {
  try {
    const [mode,pc,config] = process.argv.slice(2);
    console.log(build(__dirname,sources(__dirname),input=>{
      const [cmd,args] = builder(mode,pc,config);
      console.error('Building Windows x64 binaries using '+(mode==='pc'?'Docker on the SSH PC':'local Docker')+'...');
      return execFileSync(cmd,args,{...options,input});
    }));
  } catch (e) {
    console.error(e.message);
    console.error('Check Git, tar and the selected Linux Docker Buildx host. For a trusted SSH PC use -Builder pc -Pc user@host.');
    process.exitCode = 1;
  }
}
module.exports = {sources,pack,builder,unpack,build};
