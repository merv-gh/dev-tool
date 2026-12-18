const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

// Exercise the human path in a second browser, including the trace workbench.
async function verify(inspector,output){
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1480,height:940}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(inspector);
    await page.locator('.box[title="In transit"]').click();
    await page.getByRole('button',{name:'Trace to database',exact:true}).click();
    const evidence=page.locator('.sql-evidence');
    await evidence.waitFor();
    assert.match(await evidence.textContent(),/sales\.orders\.status/);
    assert.match(await evidence.textContent(),/\$1 = '42'/);
    const statement=await evidence.locator('pre').textContent();
    assert.match(statement,/^\/\*dt:[\da-f-]{36}\*\/ SELECT status, carrier, destination FROM sales\.orders WHERE id = \$1$/);
    if(output)await page.screenshot({path:path.join(output,'inspector.png')});
    const [trace]=await Promise.all([page.waitForEvent('popup'),page.getByText('Open database trace for In transit').click()]);
    await trace.locator('#utExecutedSql').waitFor();
    assert.equal(await trace.locator('#utExecutedSql').textContent(),statement+"\n$1 = '42'");
    await trace.click('#utSqlRead');
    assert.match(await trace.locator('#utInspect').textContent(),/row\.getString\("status"\)/);
    await trace.locator('#utNodes button').filter({hasText:'Executed SQL'}).click();
    await trace.click('#utSqlSite');
    assert.match(await trace.locator('#utInspect').textContent(),/statement\.executeQuery\(\)/);
    if(output)await trace.screenshot({path:path.join(output,'joern.png')});
    await trace.locator('#utNodes button').filter({hasText:'statuscolumn'}).click();
    const draft=trace.locator('#utSql');
    assert.match(await draft.inputValue(),/SELECT "status" FROM "sales"."orders"/);
    await draft.fill((await draft.inputValue()).replace('WHERE FALSE','WHERE id = 42'));
    await trace.click('#utQuery');
    await trace.locator('#utQueryOutput').filter({hasText:'In transit'}).waitFor();
    await trace.close();
    if(new URL(inspector).searchParams.has('session')){
      await page.click('[data-panel="map"]');
      await page.locator('#panel button').filter({hasText:'/orders/73'}).first().click();
      await page.locator('.box[title="Lisbon"]').click();
      await page.getByRole('button',{name:'Trace to database',exact:true}).click();
      await evidence.waitFor();
      assert.match(await evidence.textContent(),/sales\.orders\.destination/);
      assert.match(await evidence.textContent(),/\$1 = '73'/);
      assert.notEqual(await evidence.locator('pre').textContent(),statement);
      await page.click('[data-panel="map"]');
      await page.locator('#panel button').filter({hasText:'/orders/42'}).first().click();
      await page.locator('.box[title="In transit"]').click();
      await page.getByText('Edit as mock',{exact:true}).click();
      const rules=page.locator('#rules');
      await rules.waitFor();
      await rules.fill((await rules.inputValue()).replace('In transit','Held for pickup'));
      await page.click('#apply');
      await page.locator('#status').filter({hasText:'1 rule active'}).waitFor();
      const go=page.getByRole('button',{name:'Go',exact:true});
      await go.click();
      await page.locator('.box[title="Held for pickup"]').click();
      await page.getByRole('button',{name:'Trace to database',exact:true}).click();
      await page.getByText('Open database trace for Held for pickup').waitFor();
      assert.equal(await evidence.count(),0);
      await page.click('[data-panel="mocks"]');
      await page.click('#clear');
      await page.locator('#status').filter({hasText:'0 rules active'}).waitFor();
      await go.click();
      await page.locator('.box[title="In transit"]').waitFor();
    }
    assert.deepEqual(errors,[]);
    console.log('Verified field selection, PostgreSQL statement and binds, Joern call site and read-only result.');
  }finally{await browser.close();}
}
if(require.main===module)verify(...process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={verify};
