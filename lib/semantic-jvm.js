// A single warm slot per job kind. Concurrent workers keep the one-shot
// launcher. Never share a JVM between owners, or overlap commands inside it.
const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const {error}=require('./semantic-protocol');

class Session {
  constructor(config, owner, heap, cwd) {
    this.owner=owner;
    this.calls=0;
    this.pending=null;
    this.busy=true;
    const cli=path.dirname(config.joern);
    const cp=[config.classes,path.join(cli,'lib','*'),path.join(cli,'frontends','javasrc2cpg','lib','*')].join(path.delimiter);
    const env=Object.fromEntries(['PATH','JAVA_HOME'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
    env.HOME=path.join(cwd,'home');
    env.TMPDIR=path.join(cwd,'tmp');
    for(const dir of [env.HOME,env.TMPDIR])fs.mkdirSync(dir,{recursive:true});
    const p=this.proc=spawn('java',[`-Xmx${heap}m`,'-cp',cp,'DtSession'],{
      cwd,env:require('./utf8').environment(env),stdio:['pipe','pipe','pipe']
    });
    this.closed=new Promise(resolve=>p.once('close',code=>{
      this.dead=true;
      this.pending?.reject(error('Joern JVM exited ('+code+'): '+this.tail.slice(-2000),'DT_SEMANTIC_EXECUTION',500));
      this.pending=null;
      resolve();
    }));
    p.on('error',e=>this.fail(e));
    p.stdin.on('error',e=>this.fail(e));
    p.stderr.setEncoding('utf8').on('data',data=>{
      this.tail=(this.tail+data).slice(-4096);
      if ((this.bytes+=Buffer.byteLength(data))>16*1048576)this.fail(Error('Joern output exceeded budget'));
    });
    let text='';
    p.stdout.setEncoding('utf8').on('data',data=>{
      text+=data;
      if(text.length>4096 || !this.pending)return this.fail(Error('Unexpected JVM response'));
      if(!text.includes('\n'))return;
      try{
        const result=JSON.parse(text);
        text='';
        this.pending.resolve(result);
        this.pending=null;
      }catch(e){this.fail(e);}
    });
  }
  fail(e){
    this.pending?.reject(e);
    this.pending=null;
    this.stop();
  }
  stop(){
    clearTimeout(this.timer);
    if(!this.dead){this.dead=true;this.proc.kill('SIGKILL');}
    return this.closed;
  }
  async run(command,signal){
    signal.throwIfAborted();
    if(this.dead || this.pending)throw Error('Joern session unavailable');
    this.tail='';this.bytes=0;this.calls++;
    const abort=()=>this.fail(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    try{
      const data=await new Promise((resolve,reject)=>{
        this.pending={resolve,reject};
        this.proc.stdin.write(JSON.stringify(command)+'\n');
      });
      signal.throwIfAborted();
      return data;
    }finally{signal.removeEventListener('abort',abort);}
  }
}

class Pool {
  constructor(config){
    this.config=config;
    this.slots=new Map();
    // Idle heaps must also fit alongside every admissible running job.
    this.enabled=config.reuse && config.classes && fs.existsSync(path.join(config.classes,'DtSession.class')) &&
      config.parseConcurrency*config.parseMemoryMb + config.queryConcurrency*config.queryMemoryMb <= config.totalMemoryMb;
  }
  async acquire(kind,owner,heap,cwd,eligible){
    if(!this.enabled || this.closed)return;
    const slot=this.slots.get(kind);
    if(slot?.busy)return;
    if(slot){
      clearTimeout(slot.timer);
      slot.busy=true;
      if(eligible && !slot.dead && slot.owner===owner && slot.calls<64)return slot;
      await slot.stop();
      this.slots.delete(kind);
    }
    if(!eligible || this.closed)return;
    const fresh=new Session(this.config,owner,heap,cwd);
    this.slots.set(kind,fresh);
    return fresh;
  }
  release(slot){
    if(!slot)return;
    slot.busy=false;
    if(!slot.dead)slot.timer=setTimeout(()=>slot.stop(),this.config.idleMs).unref();
  }
  async close(){
    this.closed=true;
    await Promise.all([...this.slots.values()].map(s=>s.stop()));
  }
}
module.exports={Pool,Session};
