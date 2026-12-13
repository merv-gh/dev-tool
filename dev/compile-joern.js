// Compile only the three shipped Scala programs against the pinned Joern distribution.
// No repository sources or request parameters are incorporated into the classes.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

function compile(cli, scripts, output) {
  fs.mkdirSync(output, {recursive:true});
  const files = [], digests = {};
  for (const [name, entry] of Object.entries({'enrich-project':'DtEnrich', query:'DtQuery', 'flow-map':'DtFlowMap'})) {
    const source = fs.readFileSync(path.join(scripts,name+'.sc'),'utf8');
    const marker = '@main def exec(';
    if (source.split(marker).length !== 2) throw Error('Unexpected Joern entry point in '+name);
    const file = path.join(output,entry+'.scala');
    const wrapper = `object ${entry} {
  implicit val resolver: ICallResolver = NoResolve
  def main(args: Array[String]): Unit = exec(args(0),args(1),args(2),args(3))
  def exec(`;
    fs.writeFileSync(file,source.replace(marker,wrapper)+'\n}\n');
    files.push(file);
    digests[name] = crypto.createHash('sha256').update(source).digest('hex');
  }
  const session=path.join(__dirname,'JoernSession.scala');
  digests.frontend=crypto.createHash('sha256').update(fs.readFileSync(session)).digest('hex');
  files.push(session);
  const cp=[path.join(cli,'lib','*'),path.join(cli,'frontends','javasrc2cpg','lib','*')].join(path.delimiter);
  execFileSync('java',['-Xmx2g','-cp',cp,'dotty.tools.dotc.Main','-usejavacp','-d',output,...files],{stdio:['ignore',2,2]});
  fs.writeFileSync(path.join(output,'scripts.json'),JSON.stringify(digests));
}
if (require.main===module) compile(...process.argv.slice(2));
module.exports = {compile};
