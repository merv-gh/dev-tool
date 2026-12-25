// Run with node dev/test-radial.js after installing Playwright Chromium.
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { chromium } = require('playwright');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-radial-'));
Object.assign(process.env, {
  DT_HOME: home,
  DT_NO_DOCTOR: '1',
  DT_RATE_PER_SEC: '0',
  DT_LOG: 'quiet',
  DT_STATE_BACKEND: 'legacy',
});
fs.writeFileSync(
  path.join(home, 'config.json'),
  JSON.stringify({ envs: { dev: {} }, tools: { plugins: ['fixture.js'] } }),
);
fs.writeFileSync(
  path.join(home, 'fixture.js'),
  "module.exports=[{name:'fixture_order',description:'Look up an order',input:{id:{type:'integer'}},run:a=>({rows:[{order_id:a.id||42,status:'created'}]})}]",
);
const writer = require('../lib/catalog-store').writer('dev', 'test-map');
writer.finishEdges();
writer.line('pg orders sales.orders ~1: id int');
writer.commit();
const server = require('../server').start({ port: 0 });
(async () => {
  await new Promise((r) => server.once('listening', r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 940 } });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.on('response', async (r) => {
    if (r.status() >= 400) console.error(r.url(), r.status(), (await r.text()).slice(0, 200));
  });
  page.setDefaultTimeout(7500);
  const screenshot = async (name) => {
    if (process.env.DT_RADIAL_SHOTS)
      await page.screenshot({ path: path.join(process.env.DT_RADIAL_SHOTS, name + '.png'), fullPage: true });
  };
  const click = (s) => page.locator(s).click(),
    fill = (s, v) => page.locator(s).fill(v);
  try {
    await page.goto('http://127.0.0.1:' + server.address().port + '/workbench?radial=1&story=orders');
    await page.waitForSelector('.sector');
    await screenshot('map');
    await page.keyboard.press('1');
    await page.keyboard.press('1');
    await page.keyboard.press('1');
    assert.equal(await page.locator('.crumbs button').count(), 3);
    await page.keyboard.press('Escape');
    await click('#reset');
    await page.keyboard.press('3');
    await click('.next');
    await click('.prev');
    await click('#reset');
    await fill('#dtf-value', 'fixture_order');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.output pre');
    assert.match(await page.textContent('.output pre'), /42/);
    await click('#reset');
    await fill('#dtf-value', 'pg_query');
    await page.keyboard.press('Enter');
    await click('#reuse');
    await page.selectOption('#target', 'params');
    await click('#bind');
    assert.match(await page.inputValue('.draft'), /42/);
    await page.locator('#fields button').filter({ hasText: 'sql' }).click();
    await page.locator('.sector').filter({ hasText: 'sales.orders' }).click();
    await page.locator('.sector').filter({ hasText: 'Select rows' }).click();
    assert.match(await page.inputValue('.draft'), /LIMIT 20/);
    await page.locator('#fields button').filter({ hasText: 'sql' }).click();
    await fill('#dtf-value', 'select $1 as id');
    await page.keyboard.press('Enter');
    assert.match(await page.inputValue('.draft'), /select \$1/);
    await screenshot('bound');
    await click('#entity');
    await fill('[name=name]', 'Order');
    await click('form button[type=submit]');
    await click('#fm-add');
    await fill('[name=name]', 'Order created');
    await page.selectOption('[name=kind]', 'Event');
    await click('form button[type=submit]');
    await click('#fm-link');
    await fill('[name=label]', 'emits');
    await fill('[name=from]', 'id');
    await fill('[name=to]', 'order_id');
    await fill('[name=start]', 'Postgres: insert order');
    await fill('[name=end]', 'Kafka: publish order_created');
    await fill('[name=source]', 'Checkout.java:20');
    await click('form button[type=submit]');
    await click('#fm-step');
    await fill('[name=name]', 'OrderMapper.toEvent');
    await fill('[name=loc]', 'Checkout.java:20');
    await fill('[name=guard]', 'Only once');
    await fill('[name=body]', 'return OrderCreated.of(order.id());');
    await click('form button[type=submit]');
    await click('#fm-save');
    await fill('[name=title]', 'Order placement');
    await fill('[name=id]', 'order-flow');
    await click('form button[type=submit]');
    await page.getByText('Saved revision 1.').waitFor();
    await page.reload();
    await page.getByText('OrderMapper.toEvent', { exact: false }).first().waitFor();
    await screenshot('feature');
    await click('#fm-view');
    await page.waitForSelector('iframe');
    const inline = page.frameLocator('iframe');
    await inline.locator('#feature summary').first().click();
    await inline.getByText('Only once').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot('mobile-feature');
    await click('#explore');
    await screenshot('mobile-map');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const sent = await page.request.post(new URL('/api/tool/workbench_map', page.url()).href, {
      headers: { 'x-dt-story': 'orders' },
      data: { tool: 'fixture_order', arguments: { id: 123 } },
    });
    const editor = new URL((await sent.json()).result.editor);
    await page.goto(new URL(editor.pathname + editor.search, page.url()).href);
    await page.locator('#tool').filter({ hasText: 'fixture_order' }).waitFor();
    assert.match(await page.inputValue('.draft'), /123/);
    assert.equal(await page.locator('.output pre').count(), 0);
    await click('.play');
    await page.waitForSelector('.output pre');
    assert.match(await page.textContent('.output pre'), /123/);
    await click('.refs');
    await fill('.draft', 'return 2 + 3;');
    await click('.play');
    await page.waitForSelector('.route button:nth-child(2)');
    assert.match(await page.textContent('.output pre'), /5/);
    assert.deepEqual(errors, []);
    console.log('Radial workflow passed');
  } catch (e) {
    console.error(
      await page.textContent('#notice'),
      (await page.textContent('body')).replace(/\s+/g, ' ').slice(0, 680),
    );
    throw e;
  } finally {
    await browser.close();
  }
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    server.closeAllConnections();
    server.close();
    await require('../lib/isolate').stop();
    await require('../lib/state-store').close();
    fs.rmSync(home, { recursive: true, force: true });
  });
