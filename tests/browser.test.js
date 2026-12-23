// Drives the real page in Chrome. Run with: npm test
// Needs Playwright (npm i -D playwright) and Chrome. Skips itself if either is missing.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const E = require('../js/engine.js');
const S = require('../js/sample.js');

let chromium = null;
for (const name of [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean)) {
  try { chromium = require(name).chromium; break; } catch (e) { /* try the next */ }
}
const chromePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
const skip = !chromium ? 'Playwright is not installed' : false;

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'timing-review-'));
const expected = E.analyze(S.dataset());

let server, base, browser;

function write(name, text) { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; }

async function open(options) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, options || {}));
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  page.problems = []; page.requested = [];
  page.on('console', m => { if (m.type() === 'error') page.problems.push(m.text()); });
  page.on('pageerror', e => page.problems.push(String(e)));
  page.on('request', r => page.requested.push(r.url()));
  return page;
}
const reportReady = page => page.waitForSelector('#report:not([hidden]) #report-title', { timeout: 60000 });
const text = (page, sel) => page.locator(sel).first().innerText();

test.before(async () => {
  if (skip) return;
  server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run'] });
});
test.after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('home: draws the example dial from stored figures and asks for nothing outside its own files', { skip }, async () => {
  const page = await open();
  await page.goto(base);
  await page.waitForSelector('#home-dial svg');
  assert.match(await text(page, '#home-dial .value strong'), new RegExp('^Day ' + expected.markers.first.nudge + '$'));
  assert.strictEqual(await page.locator('#home-dial .seg').count(), 4);
  await page.locator('#home-tabs button').nth(1).click();
  assert.match(await text(page, '#home-dial .value strong'), new RegExp('^Day ' + expected.markers.repeat.nudge + '$'));
  await page.waitForTimeout(1500);
  const outside = page.requested.filter(u => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  assert.deepStrictEqual(outside, [], 'no request leaves the page');
  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('the security policy refuses fetch, beacons, sockets, remote images and form posts', { skip }, async () => {
  // The page's own code never tries any of these. This checks the second
  // line of defence: if some script did try, the browser would refuse.
  // The address ends in .invalid, which can never exist, so the test itself
  // sends nothing anywhere.
  // (No policy can stop a page from opening a link, which is why the proof
  // offered to visitors is simpler: go offline, then choose the file.)
  const page = await open();
  const refused = [];
  page.on('requestfailed', r => { if (r.url().includes('timing-review-test.invalid')) refused.push(r.failure() && r.failure().errorText); });
  await page.goto(base);
  const result = await page.evaluate(async () => {
    const blocked = [];
    document.addEventListener('securitypolicyviolation', e => blocked.push(e.effectiveDirective));
    const tries = {};
    try { await fetch('https://timing-review-test.invalid/collect', { method: 'POST', body: 'x' }); tries.fetch = 'sent'; } catch (e) { tries.fetch = 'blocked'; }
    navigator.sendBeacon('https://timing-review-test.invalid/collect', 'x');
    try { new WebSocket('wss://timing-review-test.invalid/socket'); } catch (e) { /* refused at once */ }
    tries.image = await new Promise(resolve => { const i = new Image(); i.onload = () => resolve('sent'); i.onerror = () => resolve('blocked'); i.src = 'https://timing-review-test.invalid/pixel.gif?x=1'; });
    const form = document.createElement('form'); form.action = 'https://timing-review-test.invalid/collect'; form.method = 'post'; document.body.appendChild(form); form.submit();
    await new Promise(resolve => setTimeout(resolve, 300));
    tries.policy = blocked.sort();
    return tries;
  });
  assert.strictEqual(result.fetch, 'blocked');
  assert.strictEqual(result.image, 'blocked');
  assert.deepStrictEqual(result.policy, ['connect-src', 'connect-src', 'connect-src', 'form-action', 'img-src'], 'fetch, beacon, socket, form and image were each refused');
  assert.ok(refused.length >= 1 && refused.every(reason => reason === 'csp'), 'anything the browser began was stopped by the policy');
  assert.strictEqual(new URL(page.url()).origin + '/', base, 'and the form post went nowhere');
  await page.context().close();
});

test('example: opens, shows the engine’s numbers, and the controls work', { skip }, async () => {
  const page = await open();
  await page.goto(base);
  await page.click('#try-example');
  await reportReady(page);
  const m = expected.markers.first;
  assert.strictEqual(await text(page, '.panel .dial .value strong'), 'Day ' + m.nudge);
  assert.deepStrictEqual(await page.locator('.panel .legend strong').allInnerTexts(), ['Day ' + m.nudge, 'Day ' + m.winback, 'Day ' + m.lapsed]);
  assert.strictEqual(await page.locator('.review').count(), 3);
  assert.ok((await text(page, '.review h3')).includes('comeback window'));
  assert.strictEqual(await page.locator('.zone').count(), 8);
  const counts = (await page.locator('.zone .count').allInnerTexts()).map(t => +t.replace(/,/g, ''));
  assert.deepStrictEqual(counts, expected.zones.oneTime.concat(expected.zones.repeat).map(z => z.customers));
  assert.ok(await page.locator('table.heat tbody tr').count() >= 20);
  assert.ok(await page.locator('.first .row').count() >= 8);
  assert.strictEqual(new URL(page.url()).hash, '#example');

  // Move the winback marker: days, zones and words follow without a reload.
  await page.evaluate(() => { const i = document.getElementById('mark-winback'); i.value = 70; i.dispatchEvent(new Event('input', { bubbles: true })); });
  const copy = E.analyze(S.dataset()); copy.settings.percentiles = [50, 70, 95]; E.applyMarkers(copy);
  assert.strictEqual(await text(page, '.control:nth-child(2) output'), 'Day ' + copy.markers.first.winback);
  assert.ok((await text(page, '.review:nth-child(2) h3')).endsWith('day ' + copy.markers.first.winback));
  assert.deepStrictEqual((await page.locator('.zone .count').allInnerTexts()).slice(0, 4).map(t => +t.replace(/,/g, '')), copy.zones.oneTime.map(z => z.customers));
  assert.ok((await text(page, '.flow li:nth-child(2) b')).endsWith(String(copy.markers.first.winback)));

  // Your own delays.
  await page.fill('#your-nudge', '10');
  await page.fill('#your-winback', '60');
  assert.match(await text(page, '.yours div:nth-of-type(1) p'), /^By day 10, \d+% of second orders have arrived/);
  assert.match(await text(page, '.yours div:nth-of-type(2) p'), /^On day 60, \d+% of second orders are still to come/);
  assert.strictEqual(await page.locator('.chart .ref.mine').count(), 2);

  // The other clock.
  await page.locator('.panel .tabs button').nth(1).click();
  assert.strictEqual(await text(page, '.panel .dial .value strong'), 'Day ' + copy.markers.repeat.nudge);
  assert.match(await text(page, '.yours div:nth-of-type(1) p'), /of next orders have arrived/);

  // Keyboard reading of the curve.
  await page.locator('.chart svg').focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  assert.strictEqual(await text(page, '.tip strong'), 'Day 1');
  await page.keyboard.press('End');
  assert.strictEqual(await text(page, '.tip strong'), 'Day 365');
  await page.keyboard.press('Escape');

  // Copy summary: totals only.
  await page.getByRole('button', { name: 'Copy summary' }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clip.startsWith('DYNAMX TIMING REVIEW SUMMARY v1\nStore: Example Botanicals (fictional)'));
  assert.ok(!/@/.test(clip), 'no email addresses');

  // Customers by zone, made on the device, with the marker days on screen.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Customers by zone (CSV)' }).click()]);
  const rows = E.parseCsv(fs.readFileSync(await download.path(), 'utf8'));
  assert.strictEqual(rows.length - 1, expected.meta.customers);
  assert.strictEqual(rows.filter(r => r[6] === 'One order' && r[7] === 'Due').length, copy.zones.oneTime[1].customers);

  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('a real-sized Shopify export (21 MB, 120,000 rows) gives the same review as the example', { skip }, async () => {
  const fd = fs.openSync(path.join(tmp, 'orders_export_1.csv'), 'w');
  let batch = [];
  S.generate(row => { batch.push(row); if (batch.length >= 5000) { fs.writeSync(fd, E.toCsv(batch)); batch = []; } });
  fs.writeSync(fd, E.toCsv(batch)); fs.closeSync(fd);
  const page = await open();
  await page.goto(base);
  const started = Date.now();
  await page.setInputFiles('#file', path.join(tmp, 'orders_export_1.csv'));
  await reportReady(page);
  const took = Date.now() - started;
  const m = expected.markers.first;
  assert.deepStrictEqual(await page.locator('.panel .legend strong').allInnerTexts(), ['Day ' + m.nudge, 'Day ' + m.winback, 'Day ' + m.lapsed]);
  assert.strictEqual((await text(page, '#report .eyebrow.dot')).toLowerCase(), 'orders_export_1');
  assert.strictEqual(await text(page, '.titleblock .pill'), 'PRIVATE · ON THIS DEVICE');
  assert.ok((await text(page, '.note:nth-child(2)')).includes(expected.meta.rowsRead.toLocaleString('en-US') + ' rows'));
  assert.ok(took < 20000, 'read and reviewed in ' + took + ' ms');
  assert.ok(!page.requested.some(u => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:')), 'the file went nowhere');

  // A setting: fold add-on orders into the first purchase.
  await page.getByLabel('Count orders within 24 hours as one purchase').check();
  await page.waitForFunction(() => !document.getElementById('report').classList.contains('busy') && document.querySelector('.switches input:checked'));
  const merged = E.analyze(S.dataset(), { mergeHours: 24 });
  await page.waitForFunction(day => document.querySelector('.panel .dial .value strong').textContent === 'Day ' + day, merged.markers.first.nudge);
  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('another platform’s export: the page asks which column is which, then reads it', { skip }, async () => {
  const rows = [['Order ID', 'Order Date', 'Customer Email', 'Order Total', 'Product Name', 'Order Status']];
  let id = 1000;
  for (let c = 0; c < 900; c++) {
    const start = c % 300;
    const day = d => { const t = new Date(Date.UTC(2025, 0, 13) + d * 86400000); return String(t.getUTCDate()).padStart(2, '0') + '/' + String(t.getUTCMonth() + 1).padStart(2, '0') + '/' + t.getUTCFullYear() + ' 09:30'; };
    rows.push([String(++id), day(start), `buyer${c}@example.com`, '£24.00', 'Soap Bar', 'completed']);
    if (c % 3 === 0) rows.push([String(++id), day(start + 20 + (c % 40)), `buyer${c}@example.com`, '£24.00', 'Soap Bar', 'completed']);
    if (c % 50 === 0) rows.push([String(++id), day(start + 5), `buyer${c}@example.com`, '£24.00', 'Soap Bar', 'cancelled']);
  }
  const file = write('woo-orders.csv', E.toCsv(rows));
  const page = await open();
  await page.goto(base);
  await page.setInputFiles('#file', file);
  await page.waitForSelector('dialog#columns[open]');
  assert.ok((await text(page, '#columns-intro')).includes('not a Shopify export'));
  assert.strictEqual(await page.locator('#map-date').inputValue(), '1');
  assert.strictEqual(await page.locator('#map-customer').inputValue(), '2');
  assert.strictEqual(await page.locator('#map-dayfirst').inputValue(), 'true');
  await page.getByRole('button', { name: 'Read this file' }).click();
  await reportReady(page);
  assert.match(await text(page, '.panel .dial .value strong'), /^Day \d+$/);
  assert.ok((await text(page, '.note:nth-child(2)')).includes('18 cancelled'));
  assert.ok((await text(page, '.titleblock .meta')).includes('GBP') === false, 'no currency column, none claimed');
  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('files the page cannot use get a plain explanation', { skip }, async () => {
  const page = await open();
  await page.goto(base);
  // An Excel workbook.
  await page.setInputFiles('#file', { name: 'orders.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from([0x50, 0x4B, 3, 4, 20, 0, 6, 0, 8, 0, 0, 0]) });
  await page.waitForSelector('#work-error:not([hidden])');
  assert.strictEqual(await text(page, '#work-error-title'), 'That is not a CSV file');
  await page.click('#work-back');
  // Nothing in it.
  await page.setInputFiles('#file', { name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Email\n') });
  await page.waitForSelector('#work-error:not([hidden])');
  assert.strictEqual(await text(page, '#work-error-title'), 'No orders found in that file');
  await page.click('#work-back');
  // No date column: the page asks.
  await page.setInputFiles('#file', { name: 'odd.csv', mimeType: 'text/csv', buffer: Buffer.from('ref,who,amount\n1,a@x.com,10\n2,b@x.com,12\n') });
  await page.waitForSelector('dialog#columns[open]');
  assert.ok((await text(page, '#columns-intro')).includes('could not find'));
  await page.getByRole('button', { name: 'Cancel' }).click();
  // Too little history: the review says so and invents nothing.
  const few = [S.HEADER];
  for (let i = 0; i < 40; i++) few.push(['#' + i, `a${i}@x.com`, 'paid', '', '', 'USD', '10', '0', '0', '10.00', '', '0', '2026-11-' + String(1 + (i % 28)).padStart(2, '0') + ' 10:00:00 -0500', '1', 'Tea', '10', 'T', '', '0', '', 'web']);
  await page.setInputFiles('#file', write('small.csv', E.toCsv(few)));
  await reportReady(page);
  assert.ok((await text(page, '.thin')).startsWith('Not enough second orders to read timing yet.'));
  assert.strictEqual(await page.locator('.panel').count(), 0);
  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('dropping a file on the page works like choosing it', { skip }, async () => {
  const page = await open();
  await page.goto(base);
  const csv = E.toCsv([S.HEADER, ['#1', 'a@x.com', 'paid', '', '', 'USD', '10', '0', '0', '10.00', '', '0', '2026-01-05 10:00:00 -0500', '1', 'Tea', '10', 'T', '', '0', '', 'web']]);
  await page.evaluate(text => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'dropped.csv', { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, csv);
  await reportReady(page);
  assert.strictEqual((await text(page, '#report .eyebrow.dot')).toLowerCase(), 'dropped');
  await page.context().close();
});

test('phone width: nothing spills sideways, on the home screen or in the report', { skip }, async () => {
  const page = await open({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.goto(base);
  await page.waitForSelector('#home-dial svg');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  assert.ok(await fits(), 'home');
  await page.click('#try-example');
  await reportReady(page);
  await page.waitForTimeout(400);
  assert.ok(await fits(), 'report');
  assert.strictEqual(await page.locator('details.rulesbox[open]').count(), 0, 'rules start folded on a phone');
  assert.deepStrictEqual(page.problems, []);
  await page.context().close();
});

test('opened straight from disk, with no web server, the page still works', { skip }, async () => {
  const page = await open();
  await page.goto('file://' + path.join(ROOT, 'index.html') + '#example');
  await reportReady(page);
  assert.strictEqual(await text(page, '.panel .dial .value strong'), 'Day ' + expected.markers.first.nudge);
  assert.deepStrictEqual(page.problems.filter(p => !/Worker|worker/.test(p)), []);
  await page.context().close();
});
