// Fixed on-disk examples, authored without either application's writer or test utilities.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');

const related = 'pg billing shop.links ~1: id int | used by: svc parcel(read)';
const direct = 'pg billing shop.parcel ~2: città text, id int';
const topic = 'kafka parcel.sent 3: id';
const retired = 'pg billing shop.retired ~0: id int';
const lines = [related, direct, topic];
const edge = {db:'billing', target:'shop.parcel', user:'freight', userKind:'service', role:'read'};
const data = {
  rows: [{n:4, paid:true, key:'東'}, {n:-2, paid:false, key:'2'}, {n:1, paid:true, key:null}],
  'a/b': {'~': '🍊漢字'.repeat(50)}, total:10, truncated:true
};
const at = '2025-01-01T00:00:00.000Z';
const hash = text => createHash('sha256').update(text).digest('hex');
const current = hash('current'), previous = hash('previous');

function index(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA user_version=1;
      CREATE TABLE generations(id INTEGER PRIMARY KEY,revision TEXT,at TEXT,count INTEGER,edges INTEGER);
      CREATE TABLE objects(id INTEGER PRIMARY KEY,line TEXT,text TEXT,main TEXT,kind TEXT,start INTEGER,stop INTEGER,key TEXT);
      CREATE VIRTUAL TABLE search USING fts5(text,tokenize='trigram');
      CREATE TABLE edges(id INTEGER PRIMARY KEY,db TEXT,target TEXT,base_target TEXT,user TEXT,base_user TEXT,payload TEXT,start INTEGER,stop INTEGER,key TEXT);`);
    db.prepare('INSERT INTO generations VALUES(1,?,?,1,0),(2,?,?,3,1)').run(previous,at,current,at);
    for (const [i,line] of [retired,...lines].entries()) {
      const lower = line.toLowerCase();
      db.prepare('INSERT INTO objects VALUES(?,?,?,?,?,?,?,NULL)').run(i+1,line,lower,lower.split(' |')[0],
        line.split(' ')[0],i ? 2 : 1,i ? null : 2);
      db.prepare('INSERT INTO search(rowid,text) VALUES(?,?)').run(i+1, lower);
    }
    db.prepare('INSERT INTO edges VALUES(1,?,?,?,?,?,?,2,NULL,NULL)').run(
      edge.db,edge.target,'parcel',edge.user,edge.user,JSON.stringify(edge));
  } finally { db.close(); }
}

function seed(home, worker) {
  const cache = path.join(home,'other cache');
  for (const d of ['indexed','stream','archive','results','private']) fs.mkdirSync(path.join(cache,d),{recursive:true});
  for (const env of ['indexed','archive']) index(path.join(cache,env,'catalog.sqlite'));
  fs.writeFileSync(path.join(cache,'indexed','catalog.txt'),lines.join('\n')+'\n');
  fs.writeFileSync(path.join(cache,'stream','catalog.txt'),[...lines,...Array.from({length:61},(_,i)=>'es box'+i+' 1: label')].join('\n'));
  fs.writeFileSync(path.join(cache,'private','catalog.txt'),'es private 1: internal\n');

  const scopeKey = hash('lab-ui\0desk').slice(0,32);
  const owner = {multiUser:true,principalId:'lab-ui',storyId:'desk',scopeKey,role:'user'};
  const id = 's'+scopeKey+'zfixture000000000000000000';
  const record = {id,kind:'view',view:'json',owner,at,tool:'fixture',toolResponse:true,
    bodyBytes:Buffer.byteLength(JSON.stringify(data)),data};
  fs.writeFileSync(path.join(cache,'results',id+'.json'),JSON.stringify(record));

  const envs = ['indexed','stream','archive'];
  const accounts = [
    {id:'lab-ui',envs}, {id:'peer',envs}, {id:'admin',role:'admin'},
    {id:'reader',envs:['stream'],tools:['find']}, {id:'bound',story:'desk',envs},
    {id:'expired',expiresAt:at}, {id:'disabled',revoked:true}
  ];
  const tokens = {};
  for (const a of accounts) tokens[a.id] = a.token = randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(home,'.env'),'DESK_KEY='+tokens['lab-ui']+'\n');
  accounts[0].token = '${DESK_KEY}';
  const config = {
    envs:{indexed:{},stream:{},archive:{},private:{}},tools:{enable:['all']},
    server:{securityProfile:'team',accessTokens:accounts},
    tests:{compileCheck:false,waitMs:30000,timeoutMs:45000,targets:{draft:{kind:'local',reviewed:false}}}
  };
  if (worker) {
    config.execution = {workers:{lab:{transport:'trusted-local',maxBuilds:1}}};
    const target = {worker:'lab',kind:'local',reviewed:true,routes:[],principals:['lab-ui','peer']};
    config.tests.webuiTarget = 'bench';
    Object.assign(config.tests.targets,{bench:target,restricted:{...target,principals:['peer']},scratch:{...target,postgres:true}});
  }
  const save = () => fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config));
  save();
  return {cache,tokens,save,config,id};
}
module.exports = {seed,related,direct,topic,retired,lines,edge,data,current,previous};
