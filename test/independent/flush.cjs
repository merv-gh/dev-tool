// The coordinator stops its children on exit. Flush before it does so.
const fs = require('node:fs');
const path = require('node:path');
const {isMainThread,threadId,workerData} = require('node:worker_threads');
if (isMainThread ? process.argv[2]==='serve' : workerData?.dtIsolate) {
  const marker = path.join(process.env.DT_HOME,'flush');
  const pending = marker+'-'+process.pid+'-'+threadId;
  fs.writeFileSync(pending,'');
  const timer = setInterval(()=>{
    if (!fs.existsSync(marker)) return;
    clearInterval(timer);
    require('node:v8').takeCoverage();
    fs.rmSync(pending);
    if(isMainThread) fs.writeFileSync(marker+'ed',String(process.pid));
  },50);
  timer.unref();
}
