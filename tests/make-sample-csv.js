// Writes the fictional example store as a Shopify-style orders CSV.
// Usage: node tests/make-sample-csv.js out.csv
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../js/engine.js');
const S = require('../js/sample.js');

const out = process.argv[2] || path.join(__dirname, 'example-botanicals-orders.csv');
const fd = fs.openSync(out, 'w');
let batch = [];
let rows = 0;
S.generate(row => {
  batch.push(row); rows++;
  if (batch.length >= 5000) { fs.writeSync(fd, E.toCsv(batch)); batch = []; }
});
if (batch.length) fs.writeSync(fd, E.toCsv(batch));
fs.closeSync(fd);
console.log('wrote ' + rows + ' rows to ' + out);
