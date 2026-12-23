// The home screen shows the example store's dial before any orders are
// worked out. Its few figures are stored in index.html. Run this after
// changing js/sample.js or js/engine.js to refresh them:
//
//   node tools/refresh-example.js
//
// tests/engine.test.js fails if the stored figures have gone stale.
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../js/engine.js');
const S = require('../js/sample.js');

function exampleDial() {
  const rep = E.analyze(S.dataset());
  const out = { percentiles: rep.settings.percentiles };
  for (const which of ['first', 'repeat']) {
    const c = rep[which], m = rep.markers[which];
    out[which] = {
      horizon: m.horizon, nudge: m.nudge, winback: m.winback, lapsed: m.lapsed,
      ever: +c.everWithin.toFixed(4), weeks: c.weeks.map(w => +w.share.toFixed(4))
    };
  }
  return out;
}

const BLOCK = /(<script type="application\/json" id="example-dial">)([\s\S]*?)(<\/script>)/;

function stored(html) {
  const m = BLOCK.exec(html);
  return m ? JSON.parse(m[2]) : null;
}

if (require.main === module) {
  const file = path.join(__dirname, '..', 'index.html');
  const html = fs.readFileSync(file, 'utf8');
  if (!BLOCK.test(html)) { console.error('No example-dial block found in index.html'); process.exit(1); }
  const next = html.replace(BLOCK, (all, open, old, close) => open + JSON.stringify(exampleDial()) + close);
  if (next === html) console.log('index.html is already up to date');
  else { fs.writeFileSync(file, next); console.log('index.html refreshed'); }
}

module.exports = { exampleDial, stored };
