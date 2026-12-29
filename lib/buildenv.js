// What a project's build needs from its machine: the private repository credentials and proxies that
// build scripts read from gradle.properties (mavenUser, mavenPassword, nexusUrl...) or the environment.
//   tests.gradleProperties   files, read in order (the first value of a key wins); then
//                            <config folder>/gradle.properties, and ~/.gradle/gradle.properties when
//                            GRADLE_USER_HOME points elsewhere (as in the container)
//   tests.env                environment variables for every build (Maven settings.xml can use ${env.X})
// Values may be ${VAR} from .env. Gradle gets project properties as ORG_GRADLE_PROJECT_<name> (nothing is
// written to disk), systemProp.* and org.gradle.* as -D. Every value is masked in what dt shows.
const fs = require('fs');
const os = require('os');
const path = require('path');

function gradleFiles(cfg,terminal=false) {
  const { HOME } = require('./config');
  const files = [...(cfg.gradleProperties || []).map(f => path.resolve(HOME, f)), path.join(HOME, 'gradle.properties')];
  if (terminal) files.push(path.join(HOME,'.gradle','gradle.properties'));
  const userHome = path.join(os.homedir(), '.gradle', 'gradle.properties');
  if (cfg.gradleHome && path.resolve(cfg.gradleHome) !== path.dirname(userHome)) files.push(userHome);
  return [...new Set(files)].filter(f => fs.existsSync(f));
}

function gradleProperties(cfg,vars) {
  const { parseProperties } = require('./passport/extract');
  const { load, interpolate } = require('./config');
  const lookup = load().lookup(vars);
  const props = {}, from = {};
  for (const f of gradleFiles(cfg,!!vars)) {
    for (const [k, v] of Object.entries(parseProperties(fs.readFileSync(f, 'utf8')))) {
      if (k in props) continue;
      props[k] = String(interpolate(vars ? propertyValue(v) : v, lookup));
      from[k] = f;
    }
  }
  return { props, from };
}

// { env, args, secrets } for one build run
function forBuild(cfg, tool, vars) {
  const env = {}, args = [], secrets = [];
  for (const [k, v] of Object.entries(cfg.env || {})) { env[k] = String(v); secrets.push(String(v)); }
  const sources = [];
  if (tool === 'gradle') {
    const { props, from } = gradleProperties(cfg,vars);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('systemProp.')) args.push(`-D${k.slice(11)}=${v}`);
      else if (k.startsWith('org.gradle.')) args.push(`-D${k}=${v}`);
      else env[`ORG_GRADLE_PROJECT_${k}`] = v;
      if (/pass|secret|token|key|user|cred|auth/i.test(k)) secrets.push(v);
    }
    sources.push(...new Set(Object.values(from)));
  }
  return { env, args, secrets: secrets.filter(s => s && s.length >= 3), sources };
}

const mask = (text, secrets) => {
  let t = String(text ?? '');
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) t = t.split(s).join('***');
  return t;
};

module.exports = { forBuild, gradleProperties, gradleFiles, mask };

// Only a reviewed Gradle build on a laptop network can use these inputs.
// The model never supplies a path, property name or environment override.
const repositoryName = name => /^[a-zA-Z][\w.-]{0,95}$/.test(name) &&
  /^(?:nexus|artifactory|repo|repository|maven|mavenrepo|mavenrepository|nexusrepo|nexusrepository|mavenmirror|gradlerepo)(?:url|uri|host|port|baseurl|releasesurl|snapshotsurl|user|username|login|password|passwd|pass|token|apikey|accesstoken)$/i.test(name.replace(/[_.-]/g,''));

// Decode Java properties once before re-encoding for the worker. In
// particular, Gradle and IDEs often store a repository URL as https\://...
function propertyValue(value) {
  return value.replace(/\\(u[0-9a-fA-F]{4}|.)/g,(_,code)=>code.length===5 ?
    String.fromCharCode(parseInt(code.slice(1),16)) : ({t:'\t',r:'\r',n:'\n',f:'\f'}[code]??code));
}

function remoteGradle(id,tool,diagnostics) {
  if (tool!=='gradle') return;
  const {HOME,load,parseEnvFile,interpolate,getTests}=require('./config');
  const state=load(), target=state.raw.tests?.targets?.[id];
  const route=state.raw.execution?.routes?.[target?.routes?.[0]];
  if (!(target?.gradleRepository ?? (id==='lab-vpn')) || target?.reviewed!==true ||
      target.kind!=='live-dev' || target.resolveDependencies!==true || target.routes?.length!==1 ||
      route?.network!==true || route.environment!==target.environment || route.worker!==target.worker) return;
  const environment=target.environment;
  require('./access').checkEnv(environment);
  const source=state.raw.tests.gradleSourceHome || HOME;
  const cfg=getTests(state.envVars?.[environment]);
  const envFile=state.raw.envs[environment]?.envFile;
  const vars={...state.secrets,...(state.envVars?.[environment] ?? (envFile && parseEnvFile(path.resolve(HOME,envFile))))};
  if (source!==HOME && !state.envVars) {
    // Older pairings contain the merged environment only. Keep the original
    // file selection and ordering when reading rotated repository variables.
    const files=state.raw.tests.gradleEnvFiles?.[environment] || [];
    for (const file of ['.env',...files]) {
      const resolved=path.resolve(source,file);
      if (!resolved.startsWith(path.resolve(source)+path.sep)) throw Error('Invalid Gradle environment file');
      Object.assign(vars,parseEnvFile(resolved));
    }
  }
  const lookup=state.lookup(vars);
  const resolve=value=>interpolate(value,key=>{
    if (/^DT_(?:WORKER|UI|NATIVE|MODEL)_TOKEN$/i.test(key)) throw Error('Reserved Gradle credential reference');
    return lookup(key);
  });
  const properties={},env={};
  const files=new Map();
  function add(file,label) {
    if (!files.has(file)) files.set(file,label);
  }
  for(const f of cfg.gradleProperties) add(path.resolve(source,f),'configured');
  if (!state.linkedRoot) add(path.join(HOME,'gradle.properties'),'paired');
  add(path.join(source,'gradle.properties'),'source');
  add(path.join(source,'.gradle','gradle.properties'),'source/.gradle');
  const custom=state.raw.tests.gradleUserHome || process.env.DT_GRADLE_USER_HOME;
  const customHome=custom && resolve(custom);
  if (customHome) add(path.resolve(source,customHome,'gradle.properties'),'configured Gradle home');
  if (process.env.GRADLE_USER_HOME) add(path.join(process.env.GRADLE_USER_HOME,'gradle.properties'),'GRADLE_USER_HOME');
  add(path.join(os.homedir(),'.gradle','gradle.properties'),'user/.gradle');
  if (diagnostics) Object.assign(diagnostics,{environment,sourceHomeLinked:source!==HOME,files:[]});
  for (const [file,label] of files) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    diagnostics?.files.push(label);
    const entries=require('./passport/extract').parseProperties(fs.readFileSync(file,'utf8'));
    for (const [k,v] of Object.entries(entries)) {
      if (!repositoryName(k) || Object.hasOwn(properties,k)) continue;
      const value=resolve(propertyValue(v));
      if (!value) throw Error('Missing Gradle repository value for '+k+' in the selected environment');
      properties[k]=value;
    }
  }
  for(const [key,value] of Object.entries({...process.env,...vars,...cfg.env})){
    if (typeof value!=='string' || !value) continue;
    if (key.startsWith('ORG_GRADLE_PROJECT_')) {
      const name=key.slice('ORG_GRADLE_PROJECT_'.length);
      if(repositoryName(name))properties[name]??=resolve(value);
    }else if (/^[A-Za-z][A-Za-z0-9_]*$/.test(key) && repositoryName(key)) {
      env[key]=resolve(value);
    }
  }
  // Bridge common differences between builds that read System.getenv and
  // builds that use Gradle project properties. Keep explicit values intact.
  if (route.executorRouting) bridgeRepository(properties,env);
  const values=[...Object.values(properties),...Object.values(env)];
  if(!values.length)return;
  if(values.some(v=>!v || /[\0\r\n]/.test(v)))throw Error('Missing or multiline Gradle repository variable');
  return {properties,env};
}
function bridgeRepository(properties,env) {
    for (const [variable,property] of [['NEXUS_USER','nexusUser'],['NEXUS_USERNAME','nexusUsername'],
        ['NEXUS_PASSWORD','nexusPassword'],['NEXUS_URL','nexusUrl'],['NEXUS_TOKEN','nexusToken']]) {
      if (env[variable]) properties[property]??=env[variable];
      if (properties[property]) env[variable]??=properties[property];
    }
    if (properties.nexusUsername || properties.nexusUser) {
      properties.nexusUser??=properties.nexusUsername;
      properties.nexusUsername??=properties.nexusUser;
      env.NEXUS_USER??=properties.nexusUser;
      env.NEXUS_USERNAME??=properties.nexusUsername;
    }
}
module.exports.remoteGradle=remoteGradle;
module.exports.bridgeRepository=bridgeRepository;
module.exports.repositoryName=repositoryName;
