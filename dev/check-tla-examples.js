// Exercise generated, self-contained Joern pages with networking disabled.
// With --video, also record the real interface while comparing status branches.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const dir=path.resolve(process.env.DT_FEATURE_DEMO||'work/real-flows');
async function run(){
  const browser=await chromium.launch();
  try{
    const p=await browser.newPage({offline:true,viewport:{width:1160,height:910}});
    const errors=[];
    p.on('pageerror',err=>errors.push(err.message));
    p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url());});
    p.setDefaultTimeout(4000);
    const open=async name=>p.goto(pathToFileURL(path.join(dir,name+'.html')).href);
    const mode=name=>p.click('[data-mode="'+name+'"]');
    const read=id=>p.locator('#tp-'+id).textContent();
    const snap=name=>p.screenshot({path:path.join(dir,name+'.png')});
    async function directions(expected){
      const arrows=await p.locator('#tp-plot [data-direction]').evaluateAll(items=>items.map(el=>{
        const wire=el.querySelector('.wire'),tip=el.querySelector('.tip');
        const from=wire.getPointAtLength(0),to=wire.getPointAtLength(wire.getTotalLength());
        const head=tip.getPointAtLength(0),base=tip.getPointAtLength(8);
        const sign=Math.sign(to.x-from.x);
        if(head.x!==to.x||head.y!==to.y||Math.sign(head.x-base.x)!==sign)return 'wrong tip';
        const dot=el.querySelector('circle.on');
        if(dot&&dot.cx.baseVal.value!==from.x)return 'wrong source';
        return sign<0?'in':'out';
      }));
      assert.deepEqual(arrows,expected);
    }
    await open('onOrderPaid');
    await directions(['in','in','out']);
    assert.match(await read('plot'),/orders.paid.*Kafka → Entry.*ship.d_carriers.*Postgres → Entry.*ship.shipments.*Entry → Postgres/);
    await snap('directions');
    await p.click('#tp-play');
    const active=p.locator('#tp-plot .current [data-direction="in"]');
    assert.equal(await active.locator('animateMotion').getAttribute('path'),await active.locator('.wire').getAttribute('d'));
    await p.click('#tp-play');
    await p.click('#tp-jump');
    assert.match(await read('current'),/ship.d_carriers/);
    assert.equal(await active.locator('animateMotion').getAttribute('path'),await active.locator('.wire').getAttribute('d'));
    await p.click('#tp-jump');
    assert.equal(await p.locator('#tp-plot .current [data-direction="out"] animateMotion').count(),1);
    await mode('control');
    await directions(['in','in','out']);
    await mode('map');
    await p.locator('#tp-stage [data-node-color]').filter({hasText:'Kafka → Entry'}).waitFor();
    await mode('effects');
    await p.selectOption('#tp-branch','1');
    await directions(['in','in']);
    await open('place');
    await p.click('#tp-jump');
    const pos=await read('count');
    assert.match(await read('current'),/reserve/);
    await mode('effects');
    assert.equal(await read('count'),pos);
    assert.equal(await p.locator('#tp-plot [data-go]').count(),3);
    await snap('order-calls');
    await mode('data');
    await p.selectOption('#tp-field','s3');
    assert.match(await read('plot'),/amount/);
    assert.match(await read('plot'),/ledger.record/);
    assert.doesNotMatch(await read('plot'),/events.send/);
    await snap('order-total');
    await p.selectOption('#tp-branch','1');
    assert.match(await read('compare'),/shared steps/);
    await mode('effects');
    assert.match(await read('plot'),/No external/);
    const download=p.waitForEvent('download');
    await p.click('#tp-model summary');
    await p.click('#tp-json');
    const data=JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
    assert.equal(data.path,1);
    assert.equal(data.outcome,'throw');
    assert.equal(data.model.transitions.length,data.groups.length);
    assert.ok(!data.export.module.includes('Kafka'));
    await open('partial');
    await p.click('#tp-lines [data-row="2"]');
    assert.match(await read('current'),/return 0/);
    assert.match(await read('current'),/missed instructions/);
    await open('covered');
    assert.match(await read('status'),/satisfied/);
    await open('changeStatus');
    await directions(['in','out','out']);
    await p.click('#tp-jump');
    await p.click('#tp-jump');
    assert.match(await read('current'),/kafka.send/);
    assert.equal(await p.locator('#tp-plot [data-go]').count(),5);
    await snap('shipment-control');
    await p.click('#tp-plot [data-block="2"]');
    assert.ok(await p.locator('#tp-plot [data-go]').count()>50);
    await p.click('#tp-unfold');
    await mode('effects');
    await directions(['in','out','out']);
    await p.selectOption('#tp-branch','1');
    assert.doesNotMatch(await read('plot'),/Kafka/);
    await p.selectOption('#tp-branch','3');
    assert.match(await read('plot'),/Kafka/);
    await p.setViewportSize({width:390,height:844});
    await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
    for(const lens of ['control','data','effects','map']){
      await mode(lens);
      await p.click('#tp-next');
      assert.equal(await p.locator('animateMotion').count(),0);
      assert.ok(await p.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    await mode('control');
    await snap('phone');
    await p.setViewportSize({width:1160,height:910});
    await p.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
    await open('all-statuses');
    assert.match(await read('status'),/satisfied/);
    await p.click('#tp-status');
    await snap('shipment-tested');
    await open('sent-only');
    assert.match(await read('status'),/violated/);
    await snap('shipment-gaps');
    assert.deepEqual(errors,[]);
    console.log('Verified source, lenses, branch isolation, coverage navigation, export, phone and reduced motion.');
    if(process.argv.includes('--video')){
      const encoder=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate','16','-vcodec','png','-i','-',
        '-pix_fmt','yuv420p','-c:v','libx264','-threads','2','-crf','16','-preset','veryfast','-movflags','+faststart',path.join(dir,'shipment.mp4')],{stdio:['pipe','ignore','inherit']});
      const done=once(encoder,'close');
      async function hold(seconds){
        let frame;
        for(let i=0;i<Math.round(16*seconds);i++){
          if(i<=10){
            await p.evaluate(t=>{const el=document.querySelector('#tp-plot svg');if(el){el.pauseAnimations();el.setCurrentTime(t);}},i/16);
            frame=await p.screenshot();
          }
          if(!encoder.stdin.write(frame))await once(encoder.stdin,'drain');
        }
      }
      try{
        await open('onOrderPaid');
        await p.click('#tp-plot [data-go="0"]');await hold(1.8);
        await p.click('#tp-jump');await hold(1.8);
        await p.click('#tp-jump');await hold(1.8);
        await open('changeStatus');
        await hold(1.4);
        await p.click('#tp-next');await hold(1.6);
        await p.click('#tp-plot [data-go="7"]');await hold(1.5);
        await p.click('#tp-plot [data-go="18"]');await hold(1.5);
        await mode('effects');await hold(1);
        await p.click('#tp-jump');await hold(1.8);
        await p.click('#tp-jump');await hold(1.8);
        await p.selectOption('#tp-branch','2');await hold(2.4);
        await p.selectOption('#tp-branch','1');await hold(2.4);
        await open('place');await mode('data');
        await p.selectOption('#tp-field','s3');await hold(1.8);
        await p.click('#tp-next');await hold(1.8);
        await open('sent-only');await hold(2.2);
        await open('all-statuses');await p.click('#tp-status');await hold(2.5);
      }finally{encoder.stdin.end();}
      assert.equal((await done)[0],0);
    }
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
