// Makes the README images in media/ from the live page and the example store.
// Usage: node tools/make-media.js      (needs Playwright and Chrome)
//
// Every figure in the images comes from the page itself, so the pictures can
// never drift from what the tool shows. Run it again after changing the design.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

let chromium = null;
for (const name of [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean)) {
  try { chromium = require(name).chromium; break; } catch (e) { /* try the next */ }
}
if (!chromium) { console.error('Playwright is not installed: npm i -D playwright'); process.exit(1); }
const chromePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'media');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp' };
const LOGO = 'data:image/webp;base64,' + fs.readFileSync(path.join(ROOT, 'assets', 'dynamx-logo.webp')).toString('base64');

const SHELL = `
  * { box-sizing: border-box; margin: 0; }
  html, body { height: 100%; }
  body { font-family: Arial, Helvetica, sans-serif; color: #fff; overflow: hidden;
    background: radial-gradient(at 95% 4%, #116a8b, transparent 59%), linear-gradient(120deg, #0c2633 5%, #103a4d 70%, #124459); position: relative; }
  body::before { content: ""; position: absolute; inset: 0; background-image: radial-gradient(#ffffff2e 1px, transparent 1px); background-size: 16px 16px;
    -webkit-mask-image: linear-gradient(115deg, transparent 45%, #000); mask-image: linear-gradient(115deg, transparent 45%, #000); }
  .logo { background: #fff; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; }
  .logo img { display: block; }
  .sky { color: #89eaff; }
`;

// One framed screenshot: words on the left, the product on the right.
function frame(o) {
  const dashes = [1, 2, 3, 4].map(i => `<i class="${i <= o.step ? 'on' : ''}"></i>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>${SHELL}
    .left { position: absolute; left: 87px; top: 66px; bottom: 76px; width: 470px; display: flex; flex-direction: column; }
    .logo { width: 300px; height: 115px; }
    .logo img { width: 262px; height: auto; }
    .eyebrow { margin-top: 176px; display: flex; align-items: center; gap: 20px; font-size: 21px; letter-spacing: .16em; font-weight: 700; color: #89eaff; }
    .eyebrow::before { content: ""; width: 46px; height: 3px; background: #89eaff; border-radius: 3px; }
    h1 { margin-top: 30px; font-size: 80px; line-height: 1.07; letter-spacing: -.052em; }
    p { margin-top: 34px; font-size: 28.5px; line-height: 1.52; color: #e6f1f5; }
    .count { margin-top: auto; display: flex; align-items: center; gap: 16px; font-size: 22px; font-weight: 700; }
    .count i { width: 38px; height: 4px; border-radius: 4px; background: #ffffff38; }
    .count i.on { background: #89eaff; }
    .count span { font-weight: 400; color: #e6f1f5; border-left: 1px solid #ffffff55; padding-left: 26px; margin-left: 10px; }
    .shot { position: absolute; left: 632px; top: 49px; width: 1220px; height: 982px; border-radius: 30px; overflow: hidden; background: #f7fbfd;
      box-shadow: 0 0 0 12px #ffffff14, 0 30px 80px #02121c66; }
    .shot img { display: block; width: 1220px; height: auto; }
    .shot::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 120px; background: linear-gradient(#f7fbfd00, #f7fbfd 88%); }
  </style><body>
    <div class="left">
      <div class="logo"><img src="${LOGO}" alt=""></div>
      <div class="eyebrow">TIMING REVIEW</div>
      <h1>${o.title}<br><span class="sky">${o.accent}</span></h1>
      <p>${o.text}</p>
      <div class="count">0${o.step}${dashes}04<span>Example data</span></div>
    </div>
    <div class="shot"><img src="${o.image}" alt=""></div>
  </body>`;
}

function banner(base, dial) {
  return `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${base}styles.css"><style>${SHELL}
    body { background: radial-gradient(at 95% 4%, #116a8b, transparent 59%), linear-gradient(120deg, #0c2633 5%, #103a4d 70%, #124459) !important; }
    .logo { position: absolute; left: 86px; top: 122px; width: 246px; height: 94px; }
    .logo img { width: 214px; height: auto; }
    h1 { position: absolute; left: 86px; top: 246px; font-size: 118px; line-height: 1; letter-spacing: -.052em; color: #fff; }
    .tag { position: absolute; left: 86px; top: 384px; font-size: 34px; letter-spacing: -.01em; color: #e6f1f5; }
    .rings { position: absolute; left: 1424px; top: 258px; }
    .rings i { position: absolute; border: 1px solid #ffffff17; border-radius: 50%; transform: translate(-50%, -50%); }
    .panel { position: absolute; left: 1164px; top: 10px; width: 520px; background: none !important; border: 0 !important; box-shadow: none !important; padding: 0 !important; overflow: visible !important; }
    .panel::before { display: none !important; }
    .panel .dial { width: 520px !important; margin: 0 !important; }
    .panel .dial .value { top: 36%; }
    .panel .dial .value span { font-size: 14px; letter-spacing: .14em; text-transform: uppercase; color: #e6f1f5; }
    .panel .dial .value strong { font-size: 66px; margin: 8px 0 10px; }
    .panel .dial .value small { font-size: 18px; background: none; padding: 0; font-weight: 400; }
    .panel .dial text { font-size: 9px; }
    .example { position: absolute; left: 1164px; width: 520px; top: 470px; text-align: center; font-size: 15px; letter-spacing: .16em; color: #e6f1f5; }
  </style><body>
    <div class="rings">${[560, 660, 770, 890, 1020].map(d => `<i style="width:${d}px;height:${d}px"></i>`).join('')}</div>
    <div class="logo"><img src="${LOGO}" alt=""></div>
    <h1>Timing <span class="sky">Review</span></h1>
    <div class="tag">See when customers come back.</div>
    <div class="panel"><div id="dial"></div></div>
    <div class="example">EXAMPLE DATA</div>
    <script src="${base}js/engine.js"></script><script src="${base}js/charts.js"></script>
    <script>
      var d = ${JSON.stringify(dial)};
      TimingCharts.dial(document.getElementById('dial'), { horizon: d.horizon, nudge: d.nudge, winback: d.winback, lapsed: d.lapsed, weeks: d.weeks,
        line: 'Half are back by', value: 'Day ' + d.nudge, caption: Math.round(d.ever * 100) + '% reorder in a year', label: 'Example dial' });
    </script>
  </body>`;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run'] });

  // 1. The product, at twice the size so it stays sharp inside the frames.
  // (The page's own security policy would refuse the style added below, so
  // this one browser window is told to set the policy aside.)
  const app = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, bypassCSP: true });
  const page = await app.newPage();
  await page.goto(base + '#example');
  await page.waitForSelector('#report:not([hidden]) #report-title', { timeout: 60000 });
  await page.waitForTimeout(1200);
  await page.addStyleTag({ content: 'nav, .reporthead { display: none !important; } main { padding-top: 0 !important; }' });
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); });
  const full = await page.screenshot({ fullPage: true });
  const fullH = await page.evaluate(() => document.documentElement.scrollHeight);
  const topOf = sel => page.evaluate(s => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null; }, sel);
  const starts = {
    dial: await topOf('#report .eyebrow.dot'),
    curve: await topOf('section.block:has(#mark-nudge)'),
    zones: await topOf('section.block:has(.zones)'),
    cohorts: await topOf('section.block:has(table.heat)')
  };
  const dial = await page.evaluate(() => JSON.parse(document.getElementById('example-dial').textContent).first);
  await app.close();

  // Cut a 1220 x 982 window out of the long screenshot for each frame.
  const cut = await browser.newContext({ viewport: { width: 1220, height: 982 }, deviceScaleFactor: 2 });
  const cutter = await cut.newPage();
  const fullUri = 'data:image/png;base64,' + full.toString('base64');
  async function crop(top) {
    const y = Math.max(0, Math.min(fullH - 982, top - 44));
    await cutter.setContent(`<body style="margin:0;background:#f7fbfd;overflow:hidden"><img src="${fullUri}" style="position:absolute;left:-30px;top:${-y}px;width:1280px">`);
    await cutter.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
    return 'data:image/png;base64,' + (await cutter.screenshot()).toString('base64');
  }

  const frames = [
    { file: 'example-timing.png', step: 1, top: starts.dial, title: 'See your', accent: 'window.', text: 'Find the day by which half of second orders arrive, and the days that mark late and lapsed.' },
    { file: 'example-curve.png', step: 2, top: starts.curve, title: 'Set your', accent: 'delays.', text: 'Move the markers on your own curve. Compare them with the delays your flows use today.' },
    { file: 'example-zones.png', step: 3, top: starts.zones, title: 'Build the', accent: 'segments.', text: 'See where every customer sits today, with the Klaviyo rules for each group ready to copy.' },
    { file: 'example-months.png', step: 4, top: starts.cohorts, title: 'Watch it', accent: 'change.', text: 'Follow each month’s new customers to see whether they come back more often, or less.' }
  ];
  const stage = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const sp = await stage.newPage();
  for (const f of frames) {
    f.image = await crop(f.top);
    await sp.setContent(frame(f));
    await sp.waitForFunction(() => Array.prototype.every.call(document.images, i => i.complete && i.naturalWidth > 0));
    await sp.screenshot({ path: path.join(OUT, f.file) });
    console.log('wrote media/' + f.file);
  }
  await stage.close();

  const wide = await browser.newContext({ viewport: { width: 1800, height: 548 }, deviceScaleFactor: 1, bypassCSP: true });
  const bp = await wide.newPage();
  await bp.goto(base + 'index.html');            // same origin, so the banner can load the page's own styles and dial
  await bp.setContent(banner(base, dial));
  await bp.waitForFunction(() => window.TimingCharts && document.querySelector('#dial svg') && document.images[0].complete);
  await bp.waitForTimeout(300);
  await bp.screenshot({ path: path.join(OUT, 'timing-review.png') });
  console.log('wrote media/timing-review.png');

  await browser.close();
  server.close();
})().catch(e => { console.error(e); process.exit(1); });
