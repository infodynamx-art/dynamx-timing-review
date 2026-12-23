/*
 * Dynamx Timing Review - the example store
 * Copyright (c) 2026 Stephen O'Prey (Dynamx). All rights reserved.
 * Not open source: see the LICENSE file for what you may and may not do.
 *
 * "Example Botanicals" is fictional. This file invents its order history
 * from a fixed seed, in the same layout as a Shopify orders export, so the
 * example runs through exactly the same code as a real file.
 *
 * Nothing here is measured from a real store. The shapes are chosen to show
 * what the review can find: products with different reorder cycles, gift
 * buyers who rarely return, a holiday rush, subscription renewals, a few
 * cancelled and refunded orders.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TimingSample = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var NAME = 'Example Botanicals';
  var HEADER = ['Name', 'Email', 'Financial Status', 'Paid at', 'Fulfillment Status', 'Currency', 'Subtotal', 'Shipping', 'Taxes', 'Total',
    'Discount Code', 'Discount Amount', 'Created at', 'Lineitem quantity', 'Lineitem name', 'Lineitem price', 'Lineitem sku',
    'Cancelled at', 'Refunded Amount', 'Tags', 'Source'];

  // cycle  = typical days before the next order when this was the main item
  // back   = chance a first-time buyer of it ever returns
  // again  = chance the next order is for the same product
  // weight = share of first orders
  var PRODUCTS = [
    { name: 'Calm Blend Loose Leaf Tea', sku: 'TEA-CALM', variants: [['50g', 18, 0.55], ['100g', 29, 0.45]], cycle: 33, back: 0.38, again: 0.66, weight: 0.16 },
    { name: 'Daily Greens Powder', sku: 'GRN-DAILY', variants: [['30 servings', 42, 1]], cycle: 30, back: 0.43, again: 0.74, weight: 0.12 },
    { name: 'Sleep Tincture', sku: 'TNC-SLEEP', variants: [['30ml', 34, 1]], cycle: 45, back: 0.34, again: 0.62, weight: 0.10 },
    { name: 'Rosehip Face Oil', sku: 'OIL-ROSE', variants: [['30ml', 38, 1]], cycle: 80, back: 0.25, again: 0.58, weight: 0.10 },
    { name: 'Lavender Body Balm', sku: 'BLM-LAV', variants: [['60g', 24, 1]], cycle: 58, back: 0.27, again: 0.52, weight: 0.09 },
    { name: 'Eucalyptus Shower Steamers', sku: 'STM-EUC', variants: [['6 pack', 16, 0.6], ['12 pack', 28, 0.4]], cycle: 24, back: 0.31, again: 0.60, weight: 0.08 },
    { name: 'Starter Sampler', sku: 'KIT-START', variants: [['', 22, 1]], cycle: 27, back: 0.48, again: 0.04, weight: 0.12 },
    { name: 'Ceramic Tea Infuser', sku: 'ACC-INFUSE', variants: [['', 26, 1]], cycle: 41, back: 0.20, again: 0.03, weight: 0.05 },
    { name: 'Botanical Gift Set', sku: 'KIT-GIFT', variants: [['', 64, 1]], cycle: 95, back: 0.10, again: 0.12, weight: 0.10 },
    { name: 'Linen Pillow Mist', sku: 'MST-LINEN', variants: [['100ml', 21, 1]], cycle: 52, back: 0.23, again: 0.50, weight: 0.08 }
  ];
  var IDX = { TEA: 0, GREENS: 1, TINCTURE: 2, STEAMERS: 5, SAMPLER: 6, INFUSER: 7, GIFT: 8 };

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function money(x) { return (Math.round(x * 100) / 100).toFixed(2); }

  // Local store time, written the way Shopify writes it.
  function stamp(localMs) {
    var d = new Date(localMs);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2) + ' ' +
      pad(d.getUTCHours(), 2) + ':' + pad(d.getUTCMinutes(), 2) + ':' + pad(d.getUTCSeconds(), 2) + ' -0500';
  }

  function build(options) {
    options = options || {};
    var rand = mulberry32(options.seed === undefined ? 20261214 : options.seed);
    var scale = options.scale === undefined ? 1 : options.scale;
    var spare = null;
    function normal() {
      if (spare !== null) { var s = spare; spare = null; return s; }
      var u = 0, v = 0;
      while (u === 0) u = rand();
      v = rand();
      var r = Math.sqrt(-2 * Math.log(u)), th = 2 * Math.PI * v;
      spare = r * Math.sin(th);
      return r * Math.cos(th);
    }
    function poisson(lambda) {
      if (lambda < 30) {
        var L = Math.exp(-lambda), k = 0, p = 1;
        do { k++; p *= rand(); } while (p > L);
        return k - 1;
      }
      return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
    }
    function pick(weights) {
      var total = 0, i;
      for (i = 0; i < weights.length; i++) total += weights[i];
      var x = rand() * total;
      for (i = 0; i < weights.length; i++) { x -= weights[i]; if (x <= 0) return i; }
      return weights.length - 1;
    }

    var START = Date.UTC(2025, 0, 6);            // launch day, local store time
    var END = Date.UTC(2026, 11, 14, 23, 59, 59); // the file ends here
    var days = Math.round((Date.UTC(2026, 11, 14) - START) / DAY) + 1;

    function inRange(t, y, m1, d1, m2, d2) { return t >= Date.UTC(y, m1 - 1, d1) && t < Date.UTC(y, m2 - 1, d2 + 1); }
    function seasonOf(t) {
      var bfcm = inRange(t, 2025, 11, 24, 12, 1) || inRange(t, 2026, 11, 23, 11, 30);
      var runUp = inRange(t, 2025, 12, 2, 12, 18) || inRange(t, 2026, 12, 1, 12, 14);
      var preNov = inRange(t, 2025, 11, 10, 11, 23) || inRange(t, 2026, 11, 9, 11, 22);
      var mothers = inRange(t, 2025, 5, 4, 5, 10) || inRange(t, 2026, 5, 3, 5, 9);
      var month = new Date(t).getUTCMonth();
      var f = 1;
      if (bfcm) f = 2.6; else if (runUp) f = 1.6; else if (preNov) f = 1.15; else if (mothers) f = 1.35;
      else if (month === 0) f = 0.85; else if (month === 6 || month === 7) f = 0.93;
      return { factor: f, gifting: bfcm || runUp ? 3.2 : mothers ? 1.8 : 1, holiday: bfcm || runUp, bfcm: bfcm };
    }
    var WEEKDAY = [1.08, 1.05, 1.0, 0.98, 0.97, 0.92, 0.98];
    var PROGRAM_FROM = Date.UTC(2026, 1, 1); // a better post-purchase series goes live

    // Worked out once per day, not once per order.
    var seasons = [];
    for (var sd = 0; sd < days; sd++) seasons.push(seasonOf(START + sd * DAY));
    function season(t) { return seasons[Math.min(days - 1, Math.floor((t - START) / DAY))]; }
    var variantWeights = PRODUCTS.map(function (p) { return p.variants.map(function (x) { return x[2]; }); });
    var otherWeights = PRODUCTS.map(function (unused, not) {
      return PRODUCTS.map(function (p, i) { return i === not || i === IDX.GIFT || i === IDX.INFUSER ? 0 : p.weight; });
    });
    var firstWeights = {};
    [1, 1.8, 3.2].forEach(function (gifting) {
      firstWeights[gifting] = PRODUCTS.map(function (p, i) { return i === IDX.GIFT ? p.weight * gifting : p.weight; });
    });
    var lineNames = PRODUCTS.map(function (p) {
      return p.variants.map(function (v) {
        return { name: v[0] ? p.name + ' - ' + v[0] : p.name, sku: p.sku + (v[0] ? '-' + v[0].replace(/[^0-9a-z]/gi, '').toUpperCase() : ''), price: v[1] };
      });
    });
    function lineFor(index) {
      var options = lineNames[index];
      var v = options[options.length === 1 ? 0 : pick(variantWeights[index])];
      return { name: v.name, sku: v.sku, price: v.price, qty: 1 };
    }

    var orders = [];
    var customerCount = 0;

    function timeOfDay() {
      // Mostly evenings.
      var h = rand() < 0.62 ? 17 + rand() * 6.5 : 7 + rand() * 10;
      return Math.floor(h * 3600000 + rand() * 60000);
    }

    function otherProduct(not) { return pick(otherWeights[not]); }

    function makeOrder(cust, t, main, index, extra) {
      var lines = [lineFor(main)];
      if (rand() < 0.12) lines[0].qty = 2;
      if (rand() < 0.27) lines.push(lineFor(otherProduct(main)));
      var subtotal = 0;
      for (var li = 0; li < lines.length; li++) subtotal += lines[li].price * lines[li].qty;
      var se = season(t);
      var code = '', discount = 0;
      if (se.bfcm && rand() < 0.7) { code = 'BFCM25'; discount = subtotal * 0.25; }
      else if (index === 1 && rand() < 0.38) { code = 'WELCOME10'; discount = subtotal * 0.10; }
      var shipping = subtotal - discount < 45 ? 5.95 : 0;
      var o = {
        cust: cust, t: t, lines: lines, subtotal: subtotal, discount: discount, code: code, shipping: shipping,
        total: subtotal - discount + shipping, status: 'paid', cancelledAt: '', refunded: 0, tags: '', source: 'web', main: main
      };
      if (extra) for (var k in extra) o[k] = extra[k];
      var r = rand();
      if (r < 0.005) { o.status = 'voided'; o.cancelledAt = stamp(t + (1 + rand() * 5) * 3600000); }
      else if (r < 0.014) { o.status = 'refunded'; o.refunded = o.total; }
      else if (r < 0.028) { o.status = 'partially_refunded'; o.refunded = o.lines[0].price; }
      orders.push(o);
      // Now and then something arrives damaged and a free replacement goes out.
      if (o.status === 'paid' && rand() < 0.0035) {
        var rt = t + (4 + rand() * 8) * DAY;
        if (rt <= END) orders.push({ cust: cust, t: rt, lines: [lines[0]], subtotal: lines[0].price * lines[0].qty, discount: lines[0].price * lines[0].qty,
          code: 'REPLACE100', shipping: 0, total: 0, status: 'paid', cancelledAt: '', refunded: 0, tags: 'replacement', source: 'shopify_draft_order', main: main });
      }
      return o;
    }

    for (var d = 0; d < days; d++) {
      var dayStart = START + d * DAY;
      var growth = 14 + 104 * (1 - Math.exp(-d / 420)) / (1 - Math.exp(-707 / 420));
      var se = seasons[d];
      var lambda = growth * se.factor * WEEKDAY[new Date(dayStart).getUTCDay()] * scale;
      var arrivals = poisson(lambda);
      for (var a = 0; a < arrivals; a++) {
        customerCount++;
        var cust = { id: customerCount, email: rand() < 0.0025 ? '' : 'c' + pad(customerCount, 6) + '@example.com' };
        var t = dayStart + timeOfDay();
        var main = pick(firstWeights[se.gifting]);
        var speed = Math.exp(0.22 * normal());

        // Subscribers: renewals arrive on a schedule, not by choice.
        if (main === IDX.GREENS && rand() < 0.16) {
          makeOrder(cust, t, main, 1, { tags: 'Subscription First Order' });
          var rt = t;
          while (rand() < 0.83) {
            rt += 30 * DAY;
            if (rt > END) break;
            orders.push({ cust: cust, t: rt, lines: [{ name: 'Daily Greens Powder - 30 servings', sku: 'GRN-DAILY-30SERVINGS', price: 37.8, qty: 1 }],
              subtotal: 37.8, discount: 0, code: '', shipping: 0, total: 37.8, status: 'paid', cancelledAt: '', refunded: 0,
              tags: 'Subscription Recurring Order', source: 'subscription_contract', main: main });
          }
          continue;
        }

        var first = makeOrder(cust, t, main, 1, cust.email ? null : { source: 'pos' });
        var index = 1, cur = t, curMain = first.main;
        for (;;) {
          var chance;
          if (index === 1) {
            chance = PRODUCTS[curMain].back * (se.holiday ? 0.72 : 1) * (t >= PROGRAM_FROM ? 1.14 : 1);
          } else chance = index === 2 ? 0.60 : 0.70;
          if (rand() >= chance) break;
          var gap;
          var kind = rand();
          if (index === 1 && kind < 0.045) gap = (5 + rand() * 1100) / 1440;           // forgot something
          else if (kind < 0.24) gap = 60 + 330 * Math.pow(rand(), 1.15);               // came back eventually
          else gap = Math.max(3, PRODUCTS[curMain].cycle * speed * (index >= 2 ? 0.92 : 1) * Math.exp((index === 1 ? 0.5 : 0.36) * normal()));
          cur += gap * DAY;
          if (cur > END) break;
          var nextMain;
          if (curMain === IDX.SAMPLER) nextMain = [IDX.TEA, IDX.GREENS, IDX.TINCTURE, IDX.STEAMERS][pick([0.34, 0.26, 0.2, 0.2])];
          else if (curMain === IDX.INFUSER) nextMain = rand() < 0.66 ? IDX.TEA : otherProduct(curMain);
          else nextMain = rand() < PRODUCTS[curMain].again ? curMain : otherProduct(curMain);
          index++;
          curMain = makeOrder(cust, cur, nextMain, index, null).main;
        }
      }
    }

    orders.sort(function (x, y) { return x.t - y.t || x.cust.id - y.cust.id; });
    return { orders: orders, customers: customerCount };
  }

  // Calls onRow once per CSV row (header first), in Shopify's export layout.
  function generate(onRow, options) {
    var built = build(options);
    onRow(HEADER.slice());
    for (var i = 0; i < built.orders.length; i++) {
      var o = built.orders[i];
      var name = '#' + (1001 + i), created = stamp(o.t);
      for (var l = 0; l < o.lines.length; l++) {
        var line = o.lines[l];
        if (l === 0) {
          onRow([name, o.cust.email, o.status, o.status === 'voided' ? '' : created, o.cancelledAt ? '' : 'fulfilled', 'USD',
            money(o.subtotal), money(o.shipping), '0.00', money(o.total), o.code, money(o.discount), created,
            String(line.qty), line.name, money(line.price), line.sku, o.cancelledAt, money(o.refunded), o.tags, o.source]);
        } else {
          onRow([name, o.cust.email, '', '', '', '', '', '', '', '', '', '', created,
            String(line.qty), line.name, money(line.price), line.sku, '', '', '', '']);
        }
      }
    }
    return { name: NAME, orders: built.orders.length, customers: built.customers };
  }

  // The same orders, already in the shape the engine works on. This skips
  // writing and re-reading a 120,000-row file every time the example opens.
  // tests/engine.test.js checks it matches generate() read through the
  // normal CSV path, order for order.
  function dataset(options) {
    var built = build(options);
    var products = [], productIndex = new Map();
    var orders = new Array(built.orders.length);
    var counts = { cancelled: 0, refunded: 0, zero: 0, renewal: 0, noCustomer: 0 };
    var rows = 0;
    var monthOfDay = {};
    for (var i = 0; i < built.orders.length; i++) {
      var o = built.orders[i];
      var items = [];
      for (var l = 0; l < o.lines.length; l++) {
        var id = productIndex.get(o.lines[l].name);
        if (id === undefined) { id = products.length; products.push(o.lines[l].name); productIndex.set(o.lines[l].name, id); }
        items.push(id, o.lines[l].qty);
      }
      rows += o.lines.length;
      var total = Math.round(o.total * 100) / 100;
      var local = Math.floor(o.t / 1000) * 1000;
      var ld = Math.floor(local / DAY);
      var ym = monthOfDay[ld];
      if (ym === undefined) { var d = new Date(ld * DAY); ym = monthOfDay[ld] = d.getUTCFullYear() * 12 + d.getUTCMonth(); }
      var flags = 0;
      if (o.cancelledAt) flags |= 1;
      if (o.status === 'refunded' || o.status === 'voided') flags |= 2;
      if (total <= 0) flags |= 4;
      if (o.source === 'subscription_contract' || (o.tags && /(recurring|renewal|rebill)/i.test(o.tags))) flags |= 8;
      if (!o.cust.email) flags |= 16;
      if (flags & 1) counts.cancelled++; else if (flags & 2) counts.refunded++; else if (flags & 16) counts.noCustomer++;
      if (flags & 4) counts.zero++;
      if (flags & 8) counts.renewal++;
      orders[i] = { id: '#' + (1001 + i), key: o.cust.email, t: local + 5 * 3600000, ym: ym, ld: ld, total: total, items: items, flags: flags, cur: 'USD' };
    }
    return {
      format: 'shopify', orders: orders, products: products,
      rowsRead: rows, ordersRead: orders.length, ordersNoDate: 0,
      flagCounts: counts, currencies: { USD: orders.length },
      hasTags: true, hasSource: true, hasProducts: true, hasTotals: true,
      dayFirst: false, dateAmbiguous: false
    };
  }

  return { NAME: NAME, HEADER: HEADER, PRODUCTS: PRODUCTS, generate: generate, dataset: dataset };
});
