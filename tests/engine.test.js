// Run with: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const E = require('../js/engine.js');
const S = require('../js/sample.js');

const DAY = E.DAY;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b}, got ${a}`);

function datasetFromRows(rows, options) {
  const det = E.detectColumns(rows[0]);
  const ing = E.createIngest(rows[0], det.map, Object.assign({ format: det.format }, options || {}));
  for (let i = 1; i < rows.length; i++) ing.addRow(rows[i]);
  return ing.finish();
}

/* ---------------------------------------------------------------- CSV */

test('CSV: quoted fields, doubled quotes, line breaks inside quotes, CRLF, BOM', () => {
  const text = '\uFEFFName,Note,Total\r\n#1,"Hello, ""world""",10.00\r\n#2,"line one\nline two",5\r\n#3,,0\r\n';
  assert.deepStrictEqual(E.parseCsv(text), [
    ['Name', 'Note', 'Total'],
    ['#1', 'Hello, "world"', '10.00'],
    ['#2', 'line one\nline two', '5'],
    ['#3', '', '0']
  ]);
});

test('CSV: no trailing newline, blank lines skipped, lone CR line ends', () => {
  assert.deepStrictEqual(E.parseCsv('a,b\n\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepStrictEqual(E.parseCsv('a,b\r1,2\r'), [['a', 'b'], ['1', '2']]);
  assert.deepStrictEqual(E.parseCsv('a,b\n1,'), [['a', 'b'], ['1', '']]);
});

test('CSV: semicolon and tab files are detected', () => {
  assert.deepStrictEqual(E.parseCsv('a;b;c\n1;"x;y";3\n'), [['a', 'b', 'c'], ['1', 'x;y', '3']]);
  assert.deepStrictEqual(E.parseCsv('a\tb\n1\t2\n'), [['a', 'b'], ['1', '2']]);
});

test('CSV: the same rows come out wherever the file is cut into chunks', () => {
  const text = 'Name,Note,Total\r\n#1,"Hello, ""world""",10.00\r\n#2,"line one\r\nline two","5"\r\n#3,"""quoted""",0\r\n#4,plain,"7"';
  const whole = E.parseCsv(text);
  assert.strictEqual(whole.length, 5);
  for (let cut = 1; cut < text.length; cut++) {
    for (let cut2 = cut; cut2 <= Math.min(text.length, cut + 3); cut2++) {
      const rows = [];
      const p = E.createCsvParser(r => rows.push(r));
      p.push(text.slice(0, cut)); p.push(text.slice(cut, cut2)); p.push(text.slice(cut2)); p.end();
      assert.deepStrictEqual(rows, whole, `cut at ${cut}, ${cut2}`);
    }
  }
});

test('CSV: writing then reading returns the same cells, and formulas are defused', () => {
  const rows = [['a', 'b'], ['x,y', 'say "hi"'], ['multi\nline', ''], ['=SUM(A1)', '-5'], ['+44 20', '@handle']];
  const back = E.parseCsv(E.toCsv(rows));
  assert.deepStrictEqual(back.slice(0, 3), rows.slice(0, 3));
  assert.strictEqual(back[3][0], "'=SUM(A1)");
  assert.strictEqual(back[3][1], '-5', 'a plain negative number is left alone');
  assert.strictEqual(back[4][0], "'+44 20");
  assert.strictEqual(back[4][1], "'@handle");
});

/* ------------------------------------------------------------- values */

test('dates: Shopify, ISO, slashed, named months, offsets', () => {
  const a = E.parseDate('2025-01-06 18:22:07 -0500');
  assert.strictEqual(a.t, Date.UTC(2025, 0, 6, 23, 22, 7));
  assert.strictEqual(a.ym, 2025 * 12);
  assert.strictEqual(E.isoDay(a.ld), '2025-01-06');
  // Late evening in the store is the next day in UTC. The calendar day stays the store's.
  const late = E.parseDate('2026-12-14 23:59:59 -0500');
  assert.strictEqual(E.isoDay(late.ld), '2026-12-14');
  assert.strictEqual(new Date(late.t).toISOString(), '2026-12-15T04:59:59.000Z');
  assert.strictEqual(E.parseDate('2025-03-09T08:00:00Z').t, Date.UTC(2025, 2, 9, 8));
  assert.strictEqual(E.parseDate('2025-03-09T08:00:00+05:30').t, Date.UTC(2025, 2, 9, 2, 30));
  assert.strictEqual(E.parseDate('2025-03-09').t, Date.UTC(2025, 2, 9));
  assert.strictEqual(E.parseDate('3/9/2025 4:05 PM').t, Date.UTC(2025, 2, 9, 16, 5));
  assert.strictEqual(E.parseDate('3/9/2025', true).t, Date.UTC(2025, 8, 3));
  assert.strictEqual(E.parseDate('25/12/2025').t, Date.UTC(2025, 11, 25), 'a day above 12 can only be a day');
  assert.strictEqual(E.parseDate('09.03.25', true).t, Date.UTC(2025, 2, 9));
  assert.strictEqual(E.parseDate('12/31/2025 12:10 AM').t, Date.UTC(2025, 11, 31, 0, 10));
  assert.strictEqual(E.parseDate('2025/03/09 10:00').t, Date.UTC(2025, 2, 9, 10));
  assert.strictEqual(E.parseDate('1736205727').t, 1736205727000);
  const named = E.parseDate('Jan 5, 2025 3:45 PM');
  assert.strictEqual(named.t, Date.UTC(2025, 0, 5, 15, 45));
  for (const bad of ['', '   ', 'not a date', '2025-02-30', '2025-13-01', '31/31/2025', '12345', null, undefined]) {
    assert.strictEqual(E.parseDate(bad), null, String(bad));
  }
});

test('dates: working out whether the day or the month comes first', () => {
  assert.strictEqual(E.detectDayFirst(['01/02/2025', '13/02/2025']), true);
  assert.strictEqual(E.detectDayFirst(['01/02/2025', '02/13/2025']), false);
  assert.strictEqual(E.detectDayFirst(['01/02/2025', '03/04/2025']), null);
  assert.strictEqual(E.detectDayFirst(['2025-01-02']), null);
});

test('money: symbols, thousands separators, decimal commas, negatives', () => {
  assert.strictEqual(E.parseMoney('1234.56'), 1234.56);
  assert.strictEqual(E.parseMoney('$1,234.56'), 1234.56);
  assert.strictEqual(E.parseMoney('1.234,56 €'), 1234.56);
  assert.strictEqual(E.parseMoney('12,50'), 12.5);
  assert.strictEqual(E.parseMoney('1,234'), 1234);
  assert.strictEqual(E.parseMoney('1,234,567'), 1234567);
  assert.strictEqual(E.parseMoney('1.234.567'), 1234567);
  assert.strictEqual(E.parseMoney('(12.00)'), -12);
  assert.strictEqual(E.parseMoney('-3.5'), -3.5);
  assert.strictEqual(E.parseMoney('0.00'), 0);
  assert.ok(isNaN(E.parseMoney('')));
  assert.ok(isNaN(E.parseMoney('n/a')));
});

/* ------------------------------------------------------------ columns */

test('columns: a Shopify export is recognised by its headers', () => {
  const det = E.detectColumns(S.HEADER);
  assert.strictEqual(det.format, 'shopify');
  assert.strictEqual(S.HEADER[det.map.orderId], 'Name');
  assert.strictEqual(S.HEADER[det.map.customer], 'Email');
  assert.strictEqual(S.HEADER[det.map.date], 'Created at');
  assert.strictEqual(S.HEADER[det.map.total], 'Total');
  assert.strictEqual(S.HEADER[det.map.product], 'Lineitem name');
  assert.strictEqual(S.HEADER[det.map.cancelled], 'Cancelled at');
  assert.deepStrictEqual(det.missing, []);
  // Shopify's help page spells it with one L.
  const det2 = E.detectColumns(S.HEADER.map(h => h === 'Cancelled at' ? 'Canceled at' : h));
  assert.ok(det2.map.cancelled >= 0);
});

test('columns: other exports are mapped by common header names', () => {
  const header = ['Order ID', 'Order Date', 'Customer Email', 'Order Total', 'Product Name', 'Quantity', 'Order Status'];
  const det = E.detectColumns(header);
  assert.strictEqual(det.format, 'generic');
  assert.deepStrictEqual([det.map.orderId, det.map.date, det.map.customer, det.map.total, det.map.product, det.map.quantity, det.map.status], [0, 1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(E.detectColumns(['foo', 'bar']).missing, ['date', 'customer']);
});

/* -------------------------------------------------------------- orders */

test('orders: line-item rows fold into one order; each reason for leaving an order out is flagged', () => {
  const H = S.HEADER;
  const row = o => H.map(h => o[h] === undefined ? '' : o[h]);
  const rows = [H,
    row({ Name: '#1', Email: 'A@Example.com', 'Financial Status': 'paid', Total: '30.00', 'Created at': '2025-01-01 10:00:00 -0500', 'Lineitem quantity': '2', 'Lineitem name': 'Tea - 50g', Source: 'web', Currency: 'USD' }),
    row({ Name: '#1', Email: 'A@Example.com', 'Created at': '2025-01-01 10:00:00 -0500', 'Lineitem quantity': '1', 'Lineitem name': 'Balm' }),
    row({ Name: '#2', Email: 'b@example.com', 'Financial Status': 'voided', Total: '10.00', 'Created at': '2025-01-02 10:00:00 -0500', 'Lineitem name': 'Tea - 50g', 'Cancelled at': '2025-01-02 11:00:00 -0500' }),
    row({ Name: '#3', Email: 'c@example.com', 'Financial Status': 'refunded', Total: '10.00', 'Created at': '2025-01-03 10:00:00 -0500', 'Lineitem name': 'Balm' }),
    row({ Name: '#4', Email: 'd@example.com', 'Financial Status': 'paid', Total: '0.00', 'Created at': '2025-01-04 10:00:00 -0500', 'Lineitem name': 'Balm' }),
    row({ Name: '#5', Email: 'e@example.com', 'Financial Status': 'paid', Total: '37.80', 'Created at': '2025-01-05 10:00:00 -0500', 'Lineitem name': 'Greens', Tags: 'VIP, Subscription Recurring Order' }),
    row({ Name: '#6', Email: '', 'Financial Status': 'paid', Total: '12.00', 'Created at': '2025-01-06 10:00:00 -0500', 'Lineitem name': 'Balm', Source: 'pos' }),
    row({ Name: '#7', Email: 'f@example.com', 'Financial Status': 'partially_refunded', Total: '40.00', 'Created at': '2025-01-07 10:00:00 -0500', 'Lineitem name': 'Tea - 100g', Source: 'subscription_contract' }),
    row({ Name: '#8', Email: 'g@example.com', 'Financial Status': 'paid', Total: '9.00', 'Created at': 'garbage', 'Lineitem name': 'Balm' })
  ];
  const ds = datasetFromRows(rows);
  assert.strictEqual(ds.rowsRead, 9);
  assert.strictEqual(ds.ordersRead, 8);
  assert.strictEqual(ds.ordersNoDate, 1);
  assert.strictEqual(ds.orders.length, 7);
  const by = Object.fromEntries(ds.orders.map(o => [o.id, o]));
  assert.strictEqual(by['#1'].key, 'a@example.com');
  assert.strictEqual(by['#1'].total, 30);
  assert.deepStrictEqual(by['#1'].items.map((v, i) => i % 2 ? v : ds.products[v]), ['Tea - 50g', 2, 'Balm', 1]);
  assert.strictEqual(by['#1'].flags, 0);
  assert.ok(by['#2'].flags & E.FLAG.CANCELLED);
  assert.ok(by['#3'].flags & E.FLAG.REFUNDED);
  assert.ok(by['#4'].flags & E.FLAG.ZERO);
  assert.ok(by['#5'].flags & E.FLAG.RENEWAL);
  assert.ok(by['#6'].flags & E.FLAG.NO_CUSTOMER);
  assert.ok(by['#7'].flags & E.FLAG.RENEWAL, 'Shopify subscription billing counts as a renewal');
  assert.strictEqual(by['#7'].flags & E.FLAG.REFUNDED, 0, 'a part refund still counts as an order');
  assert.deepStrictEqual(ds.currencies, { USD: 1 });
});

test('orders: a plain one-row-per-order file with day-first dates and statuses', () => {
  const rows = [
    ['Order ID', 'Order Date', 'Customer Email', 'Order Total', 'Product Name', 'Order Status'],
    ['100', '13/01/2025 09:00', 'a@x.com', '£20.00', 'Soap', 'completed'],
    ['101', '02/02/2025 09:00', 'a@x.com', '£25.00', 'Soap', 'completed'],
    ['102', '03/02/2025 09:00', 'b@x.com', '£25.00', 'Soap', 'cancelled'],
    ['103', '04/02/2025 09:00', 'c@x.com', '£25.00', 'Soap', 'failed'],
    ['104', '05/02/2025 09:00', 'c@x.com', '£25.00', 'Soap', 'partially refunded']
  ];
  const ds = datasetFromRows(rows);
  assert.strictEqual(ds.format, 'generic');
  assert.strictEqual(ds.dayFirst, true);
  assert.strictEqual(ds.dateAmbiguous, false);
  assert.strictEqual(E.isoDay(ds.orders[1].ld), '2025-02-02');
  assert.strictEqual(ds.orders[0].total, 20);
  assert.ok(ds.orders[2].flags & E.FLAG.CANCELLED);
  assert.ok(ds.orders[3].flags & E.FLAG.REFUNDED);
  assert.strictEqual(ds.orders[4].flags, 0);
  // Dates that could be read either way are flagged so the page can ask.
  const ds2 = datasetFromRows([rows[0], ['1', '01/02/2025', 'a@x.com', '1', 'Soap', 'completed'], ['2', '03/04/2025', 'a@x.com', '1', 'Soap', 'completed']]);
  assert.strictEqual(ds2.dateAmbiguous, true);
});

/* ------------------------------------------------------- survival maths */

test('Kaplan-Meier matches a hand-worked example', () => {
  // Durations (days) and whether the next order came: the textbook way.
  // t=1: 6 at risk, 1 event  -> S = 5/6
  // t=2: 5 at risk, 1 censored
  // t=3: 4 at risk, 2 events -> S = 5/6 * 2/4
  // t=5: 2 at risk, 1 event  -> S = 5/6 * 1/2 * 1/2
  // t=8: 1 at risk, censored
  const km = E.kaplanMeier([1, 2, 3, 3, 5, 8], [1, 0, 1, 1, 1, 0]);
  near(km.F[0], 0, 1e-12);
  near(km.F[1], 1 - 5 / 6, 1e-12);
  near(km.F[2], 1 - 5 / 6, 1e-12);
  near(km.F[3], 1 - 5 / 12, 1e-12);
  near(km.F[4], 1 - 5 / 12, 1e-12);
  near(km.F[5], 1 - 5 / 24, 1e-12);
  near(km.F[8], 1 - 5 / 24, 1e-12);
  assert.deepStrictEqual(Array.from(km.risk), [6, 6, 5, 4, 2, 2, 1, 1, 1]);
  assert.strictEqual(km.events, 4);
  // Of the comebacks within 8 days, half are in by day 3.
  assert.strictEqual(E.kmQuantile(km, 0.5, 8), 3);
  assert.strictEqual(E.kmQuantile(km, 1, 8), 5);
  assert.strictEqual(E.kmQuantile(km, 0.01, 8), 1);
  near(E.shareBy(km, 3, 8), (1 - 5 / 12) / (1 - 5 / 24), 1e-12);
  // Reach day 3 without reordering: chance of doing so by day 8.
  near(E.stillBack(km, 3, 8), ((1 - 5 / 24) - (1 - 5 / 12)) / (5 / 12), 1e-12);
  assert.strictEqual(E.stillBack(km, 8, 8), 0);
  assert.strictEqual(E.naiveQuantile(km, 0.5, 8), 3);
  assert.strictEqual(E.naiveQuantile(km, 0.75, 8), 3);
  assert.strictEqual(E.naiveQuantile(km, 0.76, 8), 5);
});

test('Kaplan-Meier: with nobody cut short it equals simple counting', () => {
  const durs = [], evts = [];
  for (let i = 0; i < 1000; i++) { durs.push(i % 50); evts.push(1); }
  const km = E.kaplanMeier(durs, evts);
  for (const t of [0, 10, 25, 49]) near(km.F[t], (t + 1) / 50, 1e-9);
});

test('Kaplan-Meier: customers who have not had time yet do not drag the answer down', () => {
  // 1,000 customers. Everyone would reorder on day 60. Half joined 30 days ago.
  const durs = [], evts = [];
  for (let i = 0; i < 500; i++) { durs.push(60); evts.push(1); }
  for (let i = 0; i < 500; i++) { durs.push(30); evts.push(0); }
  const km = E.kaplanMeier(durs, evts);
  near(km.F[60], 1, 1e-12, 'adjusted');
  assert.strictEqual(km.events / km.n, 0.5, 'simple counting says half');
});

/* ------------------------------------------------------------ the review */

function tinyDataset() {
  // Four customers, file runs 1 Jan to 11 Apr 2025 (100 days).
  //  a: orders day 0, day 10, day 40
  //  b: orders day 0, day 30
  //  c: order day 50 only
  //  d: order day 100 only (the last day)
  const day = n => new Date(Date.UTC(2025, 0, 1) + n * DAY).toISOString().slice(0, 10) + ' 12:00:00 +0000';
  const H = ['Name', 'Email', 'Financial Status', 'Created at', 'Total', 'Lineitem name', 'Lineitem quantity'];
  return datasetFromRows([H,
    ['#1', 'a@x.com', 'paid', day(0), '10.00', 'Tea - 50g', '1'],
    ['#2', 'b@x.com', 'paid', day(0), '20.00', 'Balm', '1'],
    ['#3', 'a@x.com', 'paid', day(10), '10.00', 'Tea - 100g', '1'],
    ['#4', 'b@x.com', 'paid', day(30), '20.00', 'Tea - 50g', '1'],
    ['#5', 'a@x.com', 'paid', day(40), '10.00', 'Tea - 50g', '1'],
    ['#6', 'c@x.com', 'paid', day(50), '5.00', 'Balm', '1'],
    ['#7', 'd@x.com', 'paid', day(100), '7.00', 'Balm', '1']
  ]);
}

test('review: a small file where every number can be checked by hand', () => {
  const rep = E.analyze(tinyDataset());
  const m = rep.meta;
  assert.strictEqual(m.ordersRead, 7);
  assert.strictEqual(m.ordersUsed, 7);
  assert.strictEqual(m.customers, 4);
  assert.strictEqual(m.repeatCustomers, 2);
  assert.strictEqual(m.spanDays, 100);
  assert.strictEqual(E.isoDay(m.startDay), '2025-01-01');
  assert.strictEqual(E.isoDay(m.endDay), '2025-04-11');
  near(m.revenue, 82, 1e-9);
  // First to second order: a = 10 days, b = 30 days, c watched 50 days, d watched 0 days.
  const km = rep.first.km;
  assert.strictEqual(rep.first.n, 4);
  assert.strictEqual(rep.first.events, 2);
  near(km.F[9], 0, 1e-12);
  near(km.F[10], 1 / 3, 1e-12, 'day 10: three still watched, one reorders');
  near(km.F[30], 2 / 3, 1e-12, 'day 30: two still watched, one reorders');
  // Later gaps: a has one finished gap (30 days) and is then watched 60 days; b is watched 70 days.
  assert.strictEqual(rep.repeat.n, 3);
  assert.strictEqual(rep.repeat.events, 1);
  // Days since the last order: a 60, b 70, c 50, d 0.
  assert.strictEqual(rep.since.oneTime.count[50], 1);
  assert.strictEqual(rep.since.oneTime.count[0], 1);
  assert.strictEqual(rep.since.repeat.count[60], 1);
  assert.strictEqual(rep.since.repeat.count[70], 1);
  near(rep.since.repeat.revenue[60], 30, 1e-9);
  // Too little to read timing from: the review says so and gives no markers.
  assert.strictEqual(rep.first.status, 'insufficient');
  assert.strictEqual(rep.markers.first, null);
  assert.deepStrictEqual(rep.reviews, []);
  // Cohorts: all four first bought in Jan-Apr 2025.
  assert.deepStrictEqual(rep.cohorts.rows.map(r => [r.label, r.n]), [['Jan 2025', 2], ['Feb 2025', 1], ['Apr 2025', 1]]);
  assert.strictEqual(rep.cohorts.rows[0].rate[0], 1, 'both January customers reordered within 30 days');
  assert.strictEqual(rep.cohorts.rows[0].rate[2], 1);
  assert.strictEqual(rep.cohorts.rows[0].rate[3], null, 'nobody has been watched for 180 days');
  assert.strictEqual(rep.cohorts.rows[1].rate[0], 0);
  assert.strictEqual(rep.cohorts.rows[2].rate[0], null);
  // Customers are kept for the export but do not travel with the report.
  assert.strictEqual(rep.customers.length, 4);
  assert.ok(!Object.keys(rep).includes('customers'));
  assert.ok(!JSON.stringify(rep).includes('a@x.com'), 'no email address in a copied report');
});

test('review: settings change which orders count', () => {
  const day = n => new Date(Date.UTC(2025, 0, 1) + n * DAY).toISOString().slice(0, 19).replace('T', ' ') + ' +0000';
  const H = S.HEADER;
  const row = o => H.map(h => o[h] === undefined ? '' : o[h]);
  const rows = [H];
  // 300 ordinary customers who reorder after 20 days, one order an hour later (an add-on).
  for (let i = 0; i < 300; i++) {
    rows.push(row({ Name: 'A' + i, Email: `c${i}@x.com`, 'Financial Status': 'paid', Total: '10.00', 'Created at': day(i % 100), 'Lineitem name': 'Tea' }));
    rows.push(row({ Name: 'B' + i, Email: `c${i}@x.com`, 'Financial Status': 'paid', Total: '4.00', 'Created at': day(i % 100 + 1 / 24), 'Lineitem name': 'Balm' }));
    rows.push(row({ Name: 'C' + i, Email: `c${i}@x.com`, 'Financial Status': 'paid', Total: '10.00', 'Created at': day(i % 100 + 20), 'Lineitem name': 'Tea' }));
  }
  // 50 subscribers with two renewals each, and 20 customers with a free replacement.
  for (let i = 0; i < 50; i++) {
    rows.push(row({ Name: 'S' + i, Email: `s${i}@x.com`, 'Financial Status': 'paid', Total: '30.00', 'Created at': day(i), 'Lineitem name': 'Greens', Tags: 'Subscription First Order' }));
    rows.push(row({ Name: 'T' + i, Email: `s${i}@x.com`, 'Financial Status': 'paid', Total: '30.00', 'Created at': day(i + 30), 'Lineitem name': 'Greens', Tags: 'Subscription Recurring Order' }));
    rows.push(row({ Name: 'U' + i, Email: `s${i}@x.com`, 'Financial Status': 'paid', Total: '30.00', 'Created at': day(i + 60), 'Lineitem name': 'Greens', Tags: 'Subscription Recurring Order' }));
  }
  for (let i = 0; i < 20; i++) {
    rows.push(row({ Name: 'R' + i, Email: `r${i}@x.com`, 'Financial Status': 'paid', Total: '15.00', 'Created at': day(i), 'Lineitem name': 'Tea' }));
    rows.push(row({ Name: 'Z' + i, Email: `r${i}@x.com`, 'Financial Status': 'paid', Total: '0.00', 'Created at': day(i + 5), 'Lineitem name': 'Tea' }));
  }
  rows.push(row({ Name: 'END', Email: 'end@x.com', 'Financial Status': 'paid', Total: '1.00', 'Created at': day(200), 'Lineitem name': 'Tea' }));
  const ds = datasetFromRows(rows);

  const def = E.analyze(ds, { warmupDays: 0 });
  assert.strictEqual(def.meta.subscribers, 50);
  assert.strictEqual(def.meta.excluded.subscriberOrders, 150);
  assert.strictEqual(def.meta.excluded.zero, 20);
  assert.strictEqual(def.meta.customers, 321);
  near(E.kmAt(def.first.km, 0), 300 / 321, 1e-9, 'add-on orders count as second orders by default');

  const merged = E.analyze(ds, { mergeHours: 24, warmupDays: 0 });
  near(E.kmAt(merged.first.km, 0), 0, 1e-9, 'folded into the first purchase');
  // By day 20 the one customer who only just arrived is no longer being watched.
  near(E.kmAt(merged.first.km, 20), 300 / 320, 1e-9);
  near(merged.meta.revenue, def.meta.revenue, 1e-6, 'folding orders loses no revenue');
  assert.strictEqual(merged.meta.purchases, def.meta.purchases - 300);

  const withSubs = E.analyze(ds, { subscriptions: 'include', warmupDays: 0 });
  assert.strictEqual(withSubs.meta.customers, 371);
  assert.strictEqual(withSubs.meta.excluded.subscriberOrders, 0);

  const withZero = E.analyze(ds, { excludeZero: false, warmupDays: 0 });
  assert.strictEqual(withZero.meta.excluded.zero, 0);
  assert.ok(E.kmAt(withZero.first.km, 5) > E.kmAt(def.first.km, 5), 'free replacements would look like second orders');
});

// A long-running store with a known answer, to test files that start mid-history.
// 25 new customers a day. A quarter reorder, about 35 days later. Once someone
// has reordered, they keep coming back 65% of the time.
function steadyStore(firstDay, lastDay) {
  let seed = 7;
  const rand = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };
  const rows = [['Order ID', 'Order Date', 'Customer Email', 'Order Total']];
  let id = 0, cust = 0;
  const push = (day, email) => { if (day >= firstDay && day <= lastDay) rows.push([String(++id), new Date(Date.UTC(2024, 0, 1) + day * DAY).toISOString(), email, '10']); };
  for (let d = -900; d <= lastDay; d++) for (let k = 0; k < 25; k++) {
    const email = `u${++cust}@x.com`;
    let day = d + k / 100;
    push(day, email);
    let chance = 0.25;
    while (rand() < chance) { day += 15 + rand() * 40; push(day, email); chance = 0.65; }
  }
  return rows;
}

test('review: a file that starts mid-history is spotted and its early customers set apart', () => {
  // The truth, from a file that goes back to the store's first day.
  const whole = E.analyze(datasetFromRows(steadyStore(-900, 500)), { warmupDays: 0 });
  const truth = E.kmAt(whole.first.km, 90);
  near(truth, 0.25, 0.005, 'true 90-day reorder rate');

  // The same store exported from day 0: 500 days of a store already trading.
  const ds = datasetFromRows(steadyStore(0, 500));
  const cut = E.analyze(ds);
  assert.strictEqual(cut.meta.warmup.truncated, true);
  assert.strictEqual(cut.meta.warmup.days, 100);
  assert.ok(cut.meta.carriedIn > 2000);
  // Left alone, old customers look like new ones who reorder at once.
  const raw = E.analyze(ds, { warmupDays: 0 });
  const errRaw = Math.abs(E.kmAt(raw.first.km, 90) - truth), errCut = Math.abs(E.kmAt(cut.first.km, 90) - truth);
  assert.ok(errRaw > 0.01, 'without the fix the rate is off by ' + errRaw.toFixed(4));
  assert.ok(errCut < errRaw / 5, 'with it the error falls to ' + errCut.toFixed(4));
  // The person can overrule it either way.
  assert.strictEqual(raw.meta.carriedIn, 0);
  assert.strictEqual(E.analyze(ds, { warmupDays: 30 }).meta.warmup.days, 30);
});

test('review: a store that really did open busy, or simply grew, is left alone', () => {
  // Busy from the first day, but these customers are all genuinely new.
  const rows = [['Order ID', 'Order Date', 'Customer Email', 'Order Total']];
  let id = 0;
  for (let d = 0; d < 400; d++) for (let k = 0; k < 20; k++) {
    const email = `n${d}_${k}@x.com`;
    rows.push([String(++id), new Date(Date.UTC(2024, 0, 1) + d * DAY + k * 60000).toISOString(), email, '10']);
    if (k % 3 === 0 && d + 30 < 400) rows.push([String(++id), new Date(Date.UTC(2024, 0, 1) + (d + 30) * DAY).toISOString(), email, '10']);
  }
  assert.strictEqual(E.analyze(datasetFromRows(rows)).meta.warmup.truncated, false);
  // The example store starts small and grows.
  assert.strictEqual(E.analyze(S.dataset({ scale: 0.05 })).meta.warmup.truncated, false);
});

test('review: revenue ignores orders in a second currency, timing still counts them', () => {
  const rows = [['Order ID', 'Order Date', 'Customer Email', 'Order Total', 'Currency'],
    ['1', '2025-01-01', 'a@x.com', '10', 'USD'], ['2', '2025-01-05', 'a@x.com', '10', 'USD'],
    ['3', '2025-01-02', 'b@x.com', '900', 'JPY'], ['4', '2025-01-09', 'b@x.com', '10', 'USD']];
  const rep = E.analyze(datasetFromRows(rows));
  assert.strictEqual(rep.meta.multiCurrency, true);
  assert.strictEqual(rep.meta.currency, 'USD');
  near(rep.meta.revenue, 30, 1e-9);
  assert.strictEqual(rep.meta.excluded.otherCurrency, 1);
  assert.strictEqual(rep.first.events, 2);
});

/* ------------------------------------------------ the example store, whole */

const sample = S.dataset();
const report = E.analyze(sample);
const ref = JSON.parse(fs.readFileSync(path.join(__dirname, 'reference.json'), 'utf8'));

test('example store: the fast path equals writing the CSV and reading it back', () => {
  const rows = [];
  S.generate(r => rows.push(r));
  const csv = E.toCsv(rows);
  let ing = null;
  const p = E.createCsvParser(row => {
    if (!ing) { const det = E.detectColumns(row); ing = E.createIngest(row, det.map, { format: det.format }); } else ing.addRow(row);
  });
  for (let i = 0; i < csv.length; i += 70001) p.push(csv.slice(i, i + 70001));
  p.end();
  const viaCsv = ing.finish();
  assert.strictEqual(viaCsv.orders.length, sample.orders.length);
  assert.strictEqual(viaCsv.rowsRead, sample.rowsRead);
  assert.deepStrictEqual(viaCsv.flagCounts, sample.flagCounts);
  for (let i = 0; i < sample.orders.length; i++) {
    const a = viaCsv.orders[i], b = sample.orders[i];
    if (a.id !== b.id || a.key !== b.key || a.t !== b.t || a.ym !== b.ym || a.ld !== b.ld || Math.abs(a.total - b.total) > 1e-9 || a.flags !== b.flags || a.items.length !== b.items.length) {
      assert.fail(`order ${i} differs: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
    for (let j = 0; j < a.items.length; j += 2) {
      if (viaCsv.products[a.items[j]] !== sample.products[b.items[j]] || a.items[j + 1] !== b.items[j + 1]) assert.fail(`order ${i} items differ`);
    }
  }
});

test('example store: counts match the independent pandas and lifelines calculation', () => {
  const m = report.meta;
  assert.strictEqual(m.rowsRead, ref.rowsRead);
  assert.strictEqual(m.ordersRead, ref.ordersRead);
  assert.strictEqual(m.ordersUsed, ref.ordersUsed);
  assert.strictEqual(m.customers, ref.customers);
  assert.strictEqual(m.subscribers, ref.subscribers);
  assert.deepStrictEqual(
    { cancelled: m.excluded.cancelled, refunded: m.excluded.refunded, noCustomer: m.excluded.noCustomer, zero: m.excluded.zero, subscriberOrders: m.excluded.subscriberOrders },
    ref.excluded);
  near(m.revenue, ref.revenue, 0.01, 'revenue');
});

test('example store: the comeback curve matches lifelines to nine decimal places', () => {
  assert.strictEqual(report.first.n, ref.first.n);
  assert.strictEqual(report.first.events, ref.first.events);
  for (const d of Object.keys(ref.first.F)) near(E.kmAt(report.first.km, +d), ref.first.F[d], 1e-9, 'F(' + d + ')');
  near(report.first.everRange[0], ref.first.range365[0], 1e-6, 'lower range');
  near(report.first.everRange[1], ref.first.range365[1], 1e-6, 'upper range');
  near(report.first.sameDayShare, ref.first.sameDayShare, 1e-12);
  assert.strictEqual(report.repeat.n, ref.repeat.n);
  assert.strictEqual(report.repeat.events, ref.repeat.events);
  for (const d of Object.keys(ref.repeat.F)) near(E.kmAt(report.repeat.km, +d), ref.repeat.F[d], 1e-9, 'repeat F(' + d + ')');
});

test('example store: marker days and the simple-counting days match', () => {
  const mf = report.markers.first, mr = report.markers.repeat;
  assert.deepStrictEqual([mf.nudge, mf.winback, mf.lapsed], ref.first.marks);
  assert.deepStrictEqual(mf.naive, ref.first.naive);
  assert.deepStrictEqual([mr.nudge, mr.winback, mr.lapsed], ref.repeat.marks);
  assert.strictEqual(mf.horizon, 365);
  assert.ok(mf.naive[1] < mf.winback, 'simple counting reads early in a growing store');
});

test('example store: zones match, and every customer is in exactly one', () => {
  for (const g of ['oneTime', 'repeat']) {
    report.zones[g].forEach((z, i) => {
      assert.strictEqual(z.customers, ref.zones[g][i].customers, g + ' ' + z.key);
      near(z.revenue, ref.zones[g][i].revenue, 0.01, g + ' revenue ' + z.key);
      near(z.expectedBack, ref.zones[g][i].expectedBack, 1e-6, g + ' expected back ' + z.key);
    });
  }
  const total = report.zones.oneTime.concat(report.zones.repeat).reduce((s, z) => s + z.customers, 0);
  assert.strictEqual(total, report.meta.customers);
  assert.strictEqual(report.zones.oneTimeTotal + report.zones.repeatTotal, report.meta.customers);
});

test('example store: the Klaviyo segment rules select the customers in each zone, to within the boundary day', () => {
  // Read each rule the way Klaviyo's segment builder does and apply it to every customer.
  const end = report.meta.end;
  function matches(rule, c) {
    let m;
    const n = c.orders.length;
    if ((m = /^Placed Order equals (\d+) over all time$/.exec(rule))) return n === +m[1];
    if ((m = /^Placed Order is at least (\d+) over all time$/.exec(rule))) return n >= +m[1];
    const inLast = days => c.orders.filter(o => end - o.t < days * DAY).length;
    if ((m = /^Placed Order zero times in the last (\d+) days$/.exec(rule))) return inLast(+m[1]) === 0;
    if ((m = /^Placed Order at least once in the last (\d+) days$/.exec(rule))) return inLast(+m[1]) >= 1;
    throw new Error('unknown rule: ' + rule);
  }
  const counts = { oneTime: [0, 0, 0, 0], repeat: [0, 0, 0, 0] };
  let borderline = 0;
  for (const c of report.customers) {
    const g = c.orders.length === 1 ? 'oneTime' : 'repeat';
    let hits = 0, where = -1;
    report.zones[g].forEach((z, i) => { if (E.zoneRules(g, z).every(r => matches(r, c))) { hits++; where = i; } });
    // Klaviyo counts back from now in whole days. A customer can sit exactly
    // on a boundary by a few hours, so allow the neighbouring zone.
    const own = report.zones[g].findIndex(z => c.daysSince >= z.from && (z.to === null || c.daysSince <= z.to));
    assert.ok(hits <= 1, 'no customer matches two zones');
    if (hits === 1) { counts[g][where]++; if (where !== own) borderline++; }
    else borderline++;
  }
  assert.ok(borderline / report.customers.length < 0.02, `boundary cases: ${borderline}`);
  for (const g of ['oneTime', 'repeat']) report.zones[g].forEach((z, i) => {
    assert.ok(Math.abs(counts[g][i] - z.customers) <= Math.max(25, z.customers * 0.03), `${g} ${z.key}: rules ${counts[g][i]} vs zone ${z.customers}`);
  });
});

test('example store: cohort rates match month by month', () => {
  assert.strictEqual(report.cohorts.rows.length, ref.cohorts.length);
  report.cohorts.rows.forEach((row, i) => {
    const r = ref.cohorts[i];
    assert.strictEqual(row.label, E.monthLabel(+r.month.slice(0, 4) * 12 + (+r.month.slice(5, 7) - 1)));
    assert.strictEqual(row.n, r.n);
    row.rate.forEach((v, w) => {
      if (r.rate[w] === null) assert.strictEqual(v, null, `${row.label} window ${w}`);
      else near(v, r.rate[w], 1e-12, `${row.label} window ${w}`);
    });
  });
});

test('example store: product figures match', () => {
  near(report.products.storeRate, ref.storeRate90, 1e-12, 'store rate');
  assert.strictEqual(report.products.first.length, Object.keys(ref.productRate90).length);
  for (const row of report.products.first) near(row.rate, ref.productRate90[row.name], 1e-12, row.name);
  const tea = report.products.rebuy.find(r => r.name === 'Calm Blend Loose Leaf Tea');
  assert.strictEqual(tea.buyers, ref.teaRebuy.buyers);
  assert.strictEqual(tea.rebuys, ref.teaRebuy.rebuys);
  near(tea.within, ref.teaRebuy.within365, 1e-9);
  assert.deepStrictEqual([tea.p25, tea.p50, tea.p75], [ref.teaRebuy.p25, ref.teaRebuy.p50, ref.teaRebuy.p75]);
});

test('example store: moving a marker updates zones and words without re-reading orders', () => {
  const copy = E.analyze(sample);
  const before = copy.zones.oneTime.map(z => z.customers);
  copy.settings.percentiles = [40, 70, 90];
  E.applyMarkers(copy);
  assert.ok(copy.markers.first.nudge < report.markers.first.nudge);
  assert.ok(copy.markers.first.winback < report.markers.first.winback);
  assert.notDeepStrictEqual(copy.zones.oneTime.map(z => z.customers), before);
  assert.strictEqual(copy.zones.oneTime.reduce((s, z) => s + z.customers, 0), before.reduce((s, x) => s + x, 0));
  assert.ok(copy.reviews[0].finding.startsWith('40% of second orders arrive by day ' + copy.markers.first.nudge));
  assert.ok(copy.takeaways.curve.includes('day ' + copy.markers.first.nudge));
  assert.strictEqual(copy.test.nudge, copy.markers.first.nudge);
});

test('example store: a report survives being copied to another thread', () => {
  const clone = structuredClone(report);
  assert.strictEqual(clone.customers, undefined);
  clone.settings.percentiles = [50, 80, 95];
  E.applyMarkers(clone);
  assert.deepStrictEqual(clone.markers, report.markers);
  assert.deepStrictEqual(clone.zones, report.zones);
  assert.deepStrictEqual(clone.reviews, report.reviews);
});

test('example store: the zone export has one row per customer and agrees with the zones', () => {
  const rows = E.parseCsv(E.zonesCsv(report));
  assert.deepStrictEqual(rows[0], ['Email', 'Orders', 'First order', 'Last order', 'Days since last order', 'Total spent', 'Timing group', 'Timing zone']);
  assert.strictEqual(rows.length - 1, report.meta.customers);
  const tally = {};
  for (let i = 1; i < rows.length; i++) { const k = rows[i][6] + '|' + rows[i][7]; tally[k] = (tally[k] || 0) + 1; }
  report.zones.oneTime.forEach(z => assert.strictEqual(tally['One order|' + E.ZONE_NAMES[z.key]] || 0, z.customers));
  report.zones.repeat.forEach(z => assert.strictEqual(tally['Repeat buyer|' + E.ZONE_NAMES[z.key]] || 0, z.customers));
  assert.match(rows[1][2], /^\d{4}-\d{2}-\d{2}$/);
});

test('example store: the test plan is sized from the store’s own numbers', () => {
  const t = report.test, km = report.first.km, m = report.markers.first;
  const fN = E.kmAt(km, m.nudge), fW = E.kmAt(km, m.winback);
  near(t.baseline, (fW - fN) / (1 - fN), 1e-12);
  near(t.target, t.baseline * 1.15, 1e-12);
  const mid = (t.baseline + t.target) / 2, d = t.target - t.baseline;
  assert.strictEqual(t.perGroup, Math.ceil(16 * mid * (1 - mid) / (d * d)));
  assert.ok(t.weeks >= 1 && t.weeks < 52);
  assert.strictEqual(t.measureDays, m.winback - m.nudge);
});

test('cohorts: a small store is grouped by quarter, and the quarters add up to the months', () => {
  const big = E.analyze(S.dataset(), {}).cohorts;
  assert.strictEqual(big.period, 'month');
  assert.strictEqual(big.shown, big.rows, 'a store with full months is shown month by month');
  const rep = E.analyze(S.dataset({ scale: 0.004 }), {});
  const co = rep.cohorts;
  assert.strictEqual(co.period, 'quarter');
  assert.strictEqual(co.shown.reduce((s, q) => s + q.n, 0), co.rows.reduce((s, m) => s + m.n, 0), 'every new customer is in exactly one quarter');
  assert.match(co.shown[0].label, /^(Jan\u2013Mar|Apr\u2013Jun|Jul\u2013Sep|Oct\u2013Dec) \d{4}$/);
  // Rebuild one quarter's 30-day rate from its fully watched months.
  const first = co.shown[0], y = Number(first.label.slice(-4)), m0 = ['Jan', 'Apr', 'Jul', 'Oct'].indexOf(first.label.slice(0, 3)) * 3;
  const months = co.rows.filter(m => Math.floor(m.ym / 12) === y && m.ym % 12 >= m0 && m.ym % 12 <= m0 + 2);
  assert.strictEqual(months.reduce((s, m) => s + m.n, 0), first.n);
  const back = months.reduce((s, m) => s + Math.round(m.rate[0] * m.n), 0);
  assert.ok(Math.abs(first.rate[0] - back / first.n) < 1e-9);
  // The newest quarter cannot show a window its newest customers have not had.
  const last = co.shown[co.shown.length - 1];
  assert.strictEqual(last.rate[4], null);
  assert.match(rep.takeaways.cohorts, /grouped by quarter/);
});

test('test plan: a store too small to finish a split test is told so, with the lift six months could show', () => {
  const mid = E.analyze(S.dataset({ scale: 0.2 }), {}).test;
  assert.strictEqual(mid.practical, false);
  assert.ok(mid.weeks > 26);
  // Check the six-month figure against the sizing rule it comes from.
  const half = 13 * mid.weeklyEligible, d = mid.seeable * mid.baseline, pm = mid.baseline + d / 2;
  assert.ok(Math.abs(16 * pm * (1 - pm) / (d * d) - half) / half < 0.001, 'six months of customers is exactly enough for that lift');
  assert.ok(mid.seeable > mid.lift && mid.seeable < 1);
  const tiny = E.analyze(S.dataset({ scale: 0.004 }), {}).test;
  assert.strictEqual(tiny.practical, false);
  assert.strictEqual(tiny.seeable, null, 'not even a doubled rate would show');
  assert.strictEqual(E.fillWords(1), '\u2248 1 week');
  assert.strictEqual(E.fillWords(13), '\u2248 13 weeks');
  assert.strictEqual(E.fillWords(40), 'over six months');
  assert.strictEqual(E.fillWords(64), 'over a year');
  assert.strictEqual(E.fillWords(244), 'over 4 years');
  assert.strictEqual(E.fillWords(5000), 'over ten years');
  assert.strictEqual(E.fillWords(null), 'n/a');
  assert.match(E.buildSummary(E.analyze(S.dataset({ scale: 0.2 }), {}), 'x'), /A split test is not practical at this volume/);
});

test('example store: the words quote the numbers on the page', () => {
  const m = report.markers.first;
  assert.strictEqual(report.reviews.length, 3);
  assert.deepStrictEqual(report.reviews.map(r => r.id), ['nudge', 'winback', 'replenish']);
  assert.ok(report.reviews[0].finding.includes('Half of second orders arrive by day ' + m.nudge));
  assert.ok(report.reviews[1].title.endsWith('day ' + m.winback));
  assert.ok(report.reviews[1].finding.includes(E.num(report.zones.oneTime[2].customers) + ' one-time buyers'));
  const summary = E.buildSummary(report, S.NAME + ' (fictional)');
  assert.ok(summary.startsWith('DYNAMX TIMING REVIEW SUMMARY v1\nStore: Example Botanicals (fictional)\nOrders from 2025-01-06 to 2026-12-14 · USD'));
  assert.ok(summary.includes(`50% by day ${m.nudge}, 80% by day ${m.winback}, 95% by day ${m.lapsed}`));
  assert.ok(!/@example\.com/.test(summary), 'no customer details in the summary');
  for (const key of ['curve', 'method', 'cohorts', 'products', 'rebuy', 'later']) assert.ok(report.takeaways[key].length > 20, key);
  assert.ok(report.takeaways.products.includes('Starter Sampler'));
  assert.ok(report.takeaways.cohorts.includes('Nov 2025') && report.takeaways.cohorts.includes('Dec 2025'));
});

test('example store: the figures stored in index.html for the home screen dial are current', () => {
  const { exampleDial, stored } = require('../tools/refresh-example.js');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.deepStrictEqual(stored(html), exampleDial(), 'run: node tools/refresh-example.js');
});

test('README: the worked example quotes the example store’s real figures', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const m = report.markers.first, t = report.test, f = report.first;
  [
    E.num(f.n) + ' customers placed a first order', E.num(f.events) + ' of them have ordered again',
    '| Nudge | ' + m.nudge + ' | 50% |', '| Winback | ' + m.winback + ' | 80% |', '| Lapsed | ' + m.lapsed + ' | 95% |',
    'day ' + f.peakWeek.from + ' to ' + f.peakWeek.to,
    '**' + E.pct(1 - m.shares[1], 0) + ' of second orders arrive after day ' + m.winback + '**',
    'the 80% mark at **day ' + m.naive[1] + '**', 'moves it to **day ' + m.winback + '**',
    '**' + E.num(Math.round(t.weeklyEligible)) + ' first-time buyers** reach day ' + m.nudge,
    '**' + E.pct(t.baseline, 1) + '** of them reorder by day ' + m.winback,
    'from ' + E.pct(t.baseline, 1) + ' to ' + E.pct(t.target, 1), E.num(t.perGroup) + ' customers in each half', 'about ' + t.weeks + ' weeks',
    E.num(report.meta.rowsRead) + ' rows'
  ].forEach(words => assert.ok(readme.includes(words), 'README should say: ' + words));
  assert.deepStrictEqual(report.settings.percentiles, [50, 80, 95]);
});

test('example store: the same seed gives the same store', () => {
  const again = E.analyze(S.dataset());
  assert.deepStrictEqual(again.markers, report.markers);
  assert.strictEqual(again.meta.ordersRead, report.meta.ordersRead);
  near(again.meta.revenue, report.meta.revenue, 1e-9);
});
