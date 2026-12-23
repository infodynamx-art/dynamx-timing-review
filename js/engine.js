/*
 * Dynamx Timing Review - engine
 * Copyright (c) 2026 Stephen O'Prey (Dynamx). All rights reserved.
 * Not open source: see the LICENSE file for what you may and may not do.
 *
 * Pure calculation code. No DOM, no network, no storage. The same file runs in
 * the browser (as window.TimingEngine) and in Node (module.exports) so every
 * number on the page can be checked by the tests in /tests.
 *
 * Reading order:
 *   1. CSV reader            createCsvParser, parseCsv
 *   2. Values                parseDate, parseMoney, detectDayFirst
 *   3. Columns               detectColumns
 *   4. Rows to orders        createIngest
 *   5. Survival maths        kaplanMeier and helpers
 *   6. The review            analyze
 *   7. Words                 buildReviews, zoneRules, buildSummary, zonesCsv
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TimingEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var HOUR = 3600000;

  // Reasons an order is left out. One order can carry several.
  var FLAG = { CANCELLED: 1, REFUNDED: 2, ZERO: 4, RENEWAL: 8, NO_CUSTOMER: 16 };

  var DEFAULTS = {
    subscriptions: 'setAside', // 'setAside' | 'include'
    excludeZero: true,
    mergeHours: 0,             // fold orders this close together into one purchase
    warmupDays: null,          // null = decide from the file
    percentiles: [50, 80, 95], // nudge, winback, lapsed
    groupVariants: true,
    productWindow: 90,
    minProductCustomers: 30,
    minRebuyEvents: 25,
    maxHorizon: 365
  };

  /* ------------------------------------------------------------------ *
   * 1. CSV reader
   * Streaming, RFC 4180: quoted fields, doubled quotes, line breaks inside
   * quotes, CRLF, a BOM, and a comma, semicolon, tab or pipe delimiter.
   * ------------------------------------------------------------------ */

  function sniffDelimiter(text) {
    var counts = { ',': 0, ';': 0, '\t': 0, '|': 0 };
    var inQ = false;
    for (var i = 0; i < text.length && i < 20000; i++) {
      var ch = text[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ) {
        if (ch === '\n' || ch === '\r') { if (i > 0) break; }
        else if (counts[ch] !== undefined) counts[ch]++;
      }
    }
    var best = ',', bestN = 0;
    for (var k in counts) if (counts[k] > bestN) { best = k; bestN = counts[k]; }
    return best;
  }

  function createCsvParser(onRow, options) {
    options = options || {};
    var delim = options.delimiter ? options.delimiter.charCodeAt(0) : 0;
    var row = [], buf = '';
    var inQ = false, qPending = false, crPending = false, first = true;

    function endField() { row.push(buf); buf = ''; }
    function endRow() {
      endField();
      if (!(row.length === 1 && row[0] === '')) onRow(row);
      row = [];
    }

    return {
      push: function (s) {
        if (!s) return;
        if (first) {
          first = false;
          if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
          if (!delim) delim = sniffDelimiter(s).charCodeAt(0);
        }
        var i = 0, n = s.length, start = 0, c;
        if (qPending) {
          // The last chunk ended on a quote inside a quoted field.
          qPending = false;
          if (n && s.charCodeAt(0) === 34) { buf += '"'; i = 1; start = 1; }
          else inQ = false;
        }
        if (crPending) {
          crPending = false;
          if (n && s.charCodeAt(i) === 10) { i++; start = i; }
        }
        for (; i < n; i++) {
          c = s.charCodeAt(i);
          if (inQ) {
            if (c === 34) {
              buf += s.slice(start, i);
              if (i + 1 < n) {
                if (s.charCodeAt(i + 1) === 34) { buf += '"'; i++; start = i + 1; }
                else { inQ = false; start = i + 1; }
              } else { qPending = true; start = i + 1; }
            }
          } else if (c === 34) {
            if (buf === '' && start === i) { inQ = true; start = i + 1; }
          } else if (c === delim) {
            buf += s.slice(start, i); endField(); start = i + 1;
          } else if (c === 10 || c === 13) {
            buf += s.slice(start, i); endRow();
            if (c === 13) {
              if (i + 1 < n) { if (s.charCodeAt(i + 1) === 10) i++; }
              else crPending = true;
            }
            start = i + 1;
          }
        }
        if (start < n) buf += s.slice(start);
      },
      end: function () {
        if (qPending) { qPending = false; inQ = false; }
        if (buf !== '' || row.length) endRow();
      }
    };
  }

  function parseCsv(text, options) {
    var rows = [];
    var p = createCsvParser(function (r) { rows.push(r); }, options);
    p.push(text);
    p.end();
    return rows;
  }

  function toCsv(rows) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], line = [];
      for (var j = 0; j < r.length; j++) {
        var v = r[j] === null || r[j] === undefined ? '' : String(r[j]);
        // A leading =, +, - or @ makes a spreadsheet run the cell as a formula.
        if (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) v = "'" + v;
        line.push(/[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
      }
      out.push(line.join(','));
    }
    return out.join('\r\n') + '\r\n';
  }

  /* ------------------------------------------------------------------ *
   * 2. Values
   * ------------------------------------------------------------------ */

  var RE_ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i;
  var RE_YMD_SLASH = /^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?$/;
  var RE_DMY = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?$/;

  function validYmd(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return false;
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function hour12(h, ampm) {
    if (!ampm) return h;
    var pm = /p/i.test(ampm);
    if (h === 12) return pm ? 12 : 0;
    return pm ? h + 12 : h;
  }

  // Returns { t, ym, ld } or null.
  //   t  = the instant in ms (a time with no offset is read as written)
  //   ym = calendar month index (year * 12 + month) in the time as written,
  //        so cohorts follow the store's own clock
  //   ld = the calendar day as written, in days since 1970
  function parseDate(s, dayFirst) {
    if (s === null || s === undefined) return null;
    s = String(s).trim();
    if (!s) return null;
    var m, y, mo, d, h = 0, mi = 0, se = 0, off = 0;

    // Fast path for the layout Shopify writes: "2025-01-06 18:22:07 -0500".
    if (s.length === 25 && s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45 && s.charCodeAt(10) === 32 && s.charCodeAt(19) === 32) {
      y = +s.slice(0, 4); mo = +s.slice(5, 7); d = +s.slice(8, 10);
      h = +s.slice(11, 13); mi = +s.slice(14, 16); se = +s.slice(17, 19);
      var sg = s.charCodeAt(20) === 45 ? -1 : 1;
      off = sg * (+s.slice(21, 23) * 60 + +s.slice(23, 25));
      if (y === y && mo === mo && d === d && h === h && mi === mi && se === se && off === off && validYmd(y, mo, d)) {
        return { t: Date.UTC(y, mo - 1, d, h, mi, se) - off * 60000, ym: y * 12 + (mo - 1), ld: Date.UTC(y, mo - 1, d) / DAY };
      }
      h = 0; mi = 0; se = 0; off = 0;
    }

    if ((m = RE_ISO.exec(s))) {
      y = +m[1]; mo = +m[2]; d = +m[3];
      h = +(m[4] || 0); mi = +(m[5] || 0); se = +(m[6] || 0);
      if (m[7] && !/^(z|utc|gmt)$/i.test(m[7])) {
        var sign = m[7][0] === '-' ? -1 : 1;
        var digits = m[7].replace(/[^0-9]/g, '');
        off = sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4));
      }
    } else if ((m = RE_YMD_SLASH.exec(s))) {
      y = +m[1]; mo = +m[2]; d = +m[3];
      h = hour12(+(m[4] || 0), m[7]); mi = +(m[5] || 0); se = +(m[6] || 0);
    } else if ((m = RE_DMY.exec(s))) {
      var a = +m[1], b = +m[2];
      y = +m[3]; if (y < 100) y += y < 70 ? 2000 : 1900;
      if (dayFirst === true || (dayFirst !== false && a > 12)) { d = a; mo = b; }
      else { mo = a; d = b; }
      h = hour12(+(m[4] || 0), m[7]); mi = +(m[5] || 0); se = +(m[6] || 0);
    } else if (/^\d{10}$/.test(s) || /^\d{13}$/.test(s)) {
      var ms = s.length === 10 ? +s * 1000 : +s;
      var du = new Date(ms);
      return { t: ms, ym: du.getUTCFullYear() * 12 + du.getUTCMonth(), ld: Math.floor(ms / DAY) };
    } else {
      // "Jan 5, 2025 3:45 PM" and similar. Read the parts, keep them as written.
      if (!/[a-z]{3}/i.test(s)) return null;
      var parsed = new Date(s);
      if (isNaN(parsed.getTime())) return null;
      y = parsed.getFullYear(); mo = parsed.getMonth() + 1; d = parsed.getDate();
      h = parsed.getHours(); mi = parsed.getMinutes(); se = parsed.getSeconds();
    }
    if (!validYmd(y, mo, d) || h > 24 || mi > 59 || se > 60) return null;
    var t = Date.UTC(y, mo - 1, d, h, mi, se) - off * 60000;
    return { t: t, ym: y * 12 + (mo - 1), ld: Date.UTC(y, mo - 1, d) / DAY };
  }

  // true = day comes first, false = month first, null = cannot tell.
  function detectDayFirst(samples) {
    var dayFirst = 0, monthFirst = 0;
    for (var i = 0; i < samples.length; i++) {
      var m = RE_DMY.exec(String(samples[i] || '').trim());
      if (!m) continue;
      var a = +m[1], b = +m[2];
      if (a > 12 && b <= 12) dayFirst++;
      else if (b > 12 && a <= 12) monthFirst++;
    }
    if (dayFirst && !monthFirst) return true;
    if (monthFirst && !dayFirst) return false;
    return null;
  }

  function parseMoney(s) {
    if (typeof s === 'number') return s;
    if (s === null || s === undefined) return NaN;
    s = String(s).trim();
    if (!s) return NaN;
    var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s);
    s = s.replace(/[^0-9.,]/g, '');
    if (!s) return NaN;
    var lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) {
      if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (lastComma >= 0) {
      // "1,234" is a thousands comma, "12,5" and "12,50" are decimals.
      if (/^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
      else s = s.replace(',', '.');
    } else if (lastDot >= 0) {
      if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, '');
    }
    var v = parseFloat(s);
    if (isNaN(v)) return NaN;
    return neg ? -v : v;
  }

  /* ------------------------------------------------------------------ *
   * 3. Columns
   * ------------------------------------------------------------------ */

  function normHeader(h) {
    return String(h === null || h === undefined ? '' : h).replace(/^\uFEFF/, '').toLowerCase()
      .replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  var FIELD_NAMES = {
    orderId: ['name', 'order id', 'order number', 'order no', 'order #', 'order', 'order name', 'orderid', 'order reference', 'number', 'id'],
    date: ['created at', 'order date', 'date created', 'created', 'date', 'processed at', 'paid at', 'order created', 'purchase date', 'timestamp', 'created date', 'order placed', 'date ordered'],
    customer: ['email', 'customer email', 'billing email', 'email address', 'billing email address', 'contact email', 'customer id', 'customerid', 'customer', 'customer name', 'billing name', 'phone'],
    total: ['total', 'order total', 'total price', 'grand total', 'order total (inc tax)', 'order total (ex tax)', 'total amount', 'amount', 'n. revenue', 'net revenue', 'net sales', 'revenue', 'order amount', 'subtotal'],
    product: ['lineitem name', 'line item name', 'product name', 'item name', 'product', 'products', 'product(s)', 'product title', 'item', 'title', 'product details', 'lineitem sku', 'sku'],
    quantity: ['lineitem quantity', 'line item quantity', 'quantity', 'qty', 'item quantity', 'items sold'],
    status: ['financial status', 'order status', 'status', 'payment status'],
    cancelled: ['cancelled at', 'canceled at'],
    tags: ['tags', 'order tags'],
    source: ['source', 'source name', 'sales channel', 'channel'],
    currency: ['currency', 'order currency', 'currency code'],
    refunded: ['refunded amount', 'refund amount', 'total refunded']
  };

  function detectColumns(header) {
    var norm = header.map(normHeader);
    var map = {};
    for (var field in FIELD_NAMES) {
      map[field] = -1;
      var names = FIELD_NAMES[field];
      for (var i = 0; i < names.length && map[field] < 0; i++) {
        var idx = norm.indexOf(names[i]);
        if (idx >= 0) map[field] = idx;
      }
    }
    var has = function (n) { return norm.indexOf(n) >= 0; };
    var shopify = has('name') && has('email') && has('created at') && has('lineitem name') && has('financial status');
    if (shopify) {
      map.orderId = norm.indexOf('name');
      map.customer = norm.indexOf('email');
      map.date = norm.indexOf('created at');
      map.total = norm.indexOf('total');
      map.product = norm.indexOf('lineitem name');
      map.quantity = norm.indexOf('lineitem quantity');
      map.status = norm.indexOf('financial status');
    }
    var missing = [];
    if (map.date < 0) missing.push('date');
    if (map.customer < 0) missing.push('customer');
    return { format: shopify ? 'shopify' : 'generic', map: map, missing: missing, header: header.slice() };
  }

  /* ------------------------------------------------------------------ *
   * 4. Rows to orders
   * One order can span several rows (one per line item). For each order
   * field, the first row that carries a value wins.
   * ------------------------------------------------------------------ */

  var RE_RENEWAL_TAG = /(recurring|renewal|rebill)/i;
  var RE_RENEWAL_SOURCE = /^subscription_contract$/i;
  var RE_STATUS_SHOPIFY_OUT = /^(refunded|voided|expired)$/i;
  var RE_STATUS_GENERIC_OUT = /(cancel|void|fail|trash|declin|draft|abandon|^refunded$|^pending payment$)/i;

  function createIngest(header, mapping, options) {
    options = options || {};
    var format = options.format || 'generic';
    var dayFirst = options.dayFirst === undefined ? null : options.dayFirst;
    var m = mapping;
    var byId = new Map(), list = [];
    var productIndex = new Map(), products = [];
    var rowsRead = 0, rowsNoDate = 0;
    var currencies = {};

    function cell(row, idx) {
      if (idx < 0 || idx >= row.length) return '';
      var v = row[idx];
      return v === null || v === undefined ? '' : String(v).trim();
    }

    function productId(name) {
      var id = productIndex.get(name);
      if (id === undefined) { id = products.length; products.push(name); productIndex.set(name, id); }
      return id;
    }

    return {
      addRow: function (row) {
        rowsRead++;
        var id = m.orderId >= 0 ? cell(row, m.orderId) : '';
        if (!id) {
          if (m.orderId >= 0 && format === 'shopify') return; // a broken row
          id = '\u0000row' + rowsRead;                        // one order per row
        }
        var o = byId.get(id);
        var fresh = false;
        if (!o) {
          o = { id: id, key: '', t: NaN, ym: 0, total: NaN, items: [], flags: 0, cur: '', status: '', cancelled: '', tags: '', src: '', dateRaw: '' };
          byId.set(id, o); list.push(o); fresh = true;
        }
        var v;
        // Shopify puts the order's own fields on its first row only.
        if (fresh || format !== 'shopify') {
          if (!o.key) { v = cell(row, m.customer); if (v) o.key = v.toLowerCase(); }
          if (!o.dateRaw) { v = cell(row, m.date); if (v) o.dateRaw = v; }
          if (isNaN(o.total)) { v = cell(row, m.total); if (v !== '') o.total = parseMoney(v); }
          if (!o.status) { v = cell(row, m.status); if (v) o.status = v; }
          if (!o.cancelled) { v = cell(row, m.cancelled); if (v) o.cancelled = v; }
          if (!o.tags) { v = cell(row, m.tags); if (v) o.tags = v; }
          if (!o.src) { v = cell(row, m.source); if (v) o.src = v; }
          if (!o.cur) { v = cell(row, m.currency); if (v) o.cur = v.toUpperCase(); }
        }
        v = cell(row, m.product);
        if (v) {
          var q = m.quantity >= 0 ? parseInt(cell(row, m.quantity), 10) : 1;
          o.items.push(productId(v), q > 0 ? q : 1);
        }
      },

      // A sample of raw dates, to decide whether the day or the month comes first.
      dateSamples: function (limit) {
        var out = [];
        for (var i = 0; i < list.length && out.length < (limit || 2000); i++) if (list[i].dateRaw) out.push(list[i].dateRaw);
        return out;
      },

      finish: function () {
        var df = dayFirst;
        var ambiguous = false;
        if (df === null) {
          var guess = detectDayFirst(this.dateSamples(5000));
          var anySlash = false;
          for (var s = 0; s < list.length && s < 200; s++) if (RE_DMY.test(list[s].dateRaw)) { anySlash = true; break; }
          if (guess === null && anySlash) ambiguous = true;
          df = guess === true;
        }
        var orders = [];
        var counts = { cancelled: 0, refunded: 0, zero: 0, renewal: 0, noCustomer: 0 };
        var hasTags = false, hasSource = false, hasProducts = false, hasTotals = false;
        for (var i = 0; i < list.length; i++) {
          var o = list[i];
          var d = parseDate(o.dateRaw, df);
          if (!d) { rowsNoDate++; continue; }
          var flags = 0;
          if (o.cancelled) flags |= FLAG.CANCELLED;
          if (format === 'shopify') {
            if (RE_STATUS_SHOPIFY_OUT.test(o.status)) flags |= FLAG.REFUNDED;
          } else if (o.status && RE_STATUS_GENERIC_OUT.test(o.status) && !/partial/i.test(o.status)) {
            if (/cancel/i.test(o.status)) flags |= FLAG.CANCELLED; else flags |= FLAG.REFUNDED;
          }
          if (!isNaN(o.total)) { hasTotals = true; if (o.total <= 0) flags |= FLAG.ZERO; }
          if ((o.tags && RE_RENEWAL_TAG.test(o.tags)) || (o.src && RE_RENEWAL_SOURCE.test(o.src))) flags |= FLAG.RENEWAL;
          if (!o.key) flags |= FLAG.NO_CUSTOMER;
          if (o.tags) hasTags = true;
          if (o.src) hasSource = true;
          if (o.items.length) hasProducts = true;
          if (flags & FLAG.CANCELLED) counts.cancelled++;
          else if (flags & FLAG.REFUNDED) counts.refunded++;
          else if (flags & FLAG.NO_CUSTOMER) counts.noCustomer++;
          if (flags & FLAG.ZERO) counts.zero++;
          if (flags & FLAG.RENEWAL) counts.renewal++;
          if (o.cur) currencies[o.cur] = (currencies[o.cur] || 0) + 1;
          orders.push({ id: o.id, key: o.key, t: d.t, ym: d.ym, ld: d.ld, total: isNaN(o.total) ? 0 : o.total, items: o.items, flags: flags, cur: o.cur });
        }
        return {
          format: format, orders: orders, products: products,
          rowsRead: rowsRead, ordersRead: list.length, ordersNoDate: rowsNoDate,
          flagCounts: counts, currencies: currencies,
          hasTags: hasTags, hasSource: hasSource, hasProducts: hasProducts, hasTotals: hasTotals,
          dayFirst: df, dateAmbiguous: ambiguous
        };
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * 5. Survival maths
   *
   * "How long until the next order" is a time-to-event question. Some
   * customers have not reordered yet simply because they have not had
   * time. Kaplan-Meier counts each customer for exactly as long as we could
   * watch them, so recent customers do not drag the answer down.
   *
   * durs[i] = whole days watched, evts[i] = 1 if the next order came on
   * that day, 0 if we stopped watching (the file ended).
   * ------------------------------------------------------------------ */

  function kaplanMeier(durs, evts) {
    var n = durs.length, maxT = 0, i, t;
    for (i = 0; i < n; i++) if (durs[i] > maxT) maxT = durs[i];
    var d = new Int32Array(maxT + 1), c = new Int32Array(maxT + 1);
    var events = 0;
    for (i = 0; i < n; i++) {
      if (evts[i]) { d[durs[i]]++; events++; } else c[durs[i]]++;
    }
    var F = new Float64Array(maxT + 1), lo = new Float64Array(maxT + 1), hi = new Float64Array(maxT + 1);
    var risk = new Int32Array(maxT + 1);
    var atRisk = n, S = 1, varSum = 0;
    for (t = 0; t <= maxT; t++) {
      risk[t] = atRisk;
      if (atRisk > 0 && d[t] > 0) {
        S *= 1 - d[t] / atRisk;
        if (atRisk > d[t]) varSum += d[t] / (atRisk * (atRisk - d[t]));
      }
      F[t] = 1 - S;
      // 95% range, log-log (stays inside 0..1).
      if (S > 0 && S < 1 && varSum > 0) {
        var se = Math.sqrt(varSum) / Math.abs(Math.log(S));
        var sLo = Math.pow(S, Math.exp(1.96 * se)), sHi = Math.pow(S, Math.exp(-1.96 * se));
        lo[t] = 1 - sHi; hi[t] = 1 - sLo;
      } else { lo[t] = F[t]; hi[t] = F[t]; }
      atRisk -= d[t] + c[t];
    }
    return { n: n, events: events, maxT: maxT, F: F, lo: lo, hi: hi, risk: risk, d: d };
  }

  function kmAt(km, t) {
    if (!km || km.n === 0) return 0;
    if (t < 0) return 0;
    if (t > km.maxT) t = km.maxT;
    return km.F[t];
  }

  function kmRange(km, t) {
    if (!km || km.n === 0) return [0, 0];
    if (t > km.maxT) t = km.maxT;
    if (t < 0) return [0, 0];
    return [km.lo[t], km.hi[t]];
  }

  // The last day on which enough customers were still being watched.
  function reliableDay(km, minRisk) {
    var last = 0;
    for (var t = 0; t <= km.maxT; t++) { if (km.risk[t] >= minRisk) last = t; else break; }
    return last;
  }

  // Among customers who do reorder within `horizon` days: the day by which
  // share p of them have.
  function kmQuantile(km, p, horizon) {
    var H = Math.min(horizon, km.maxT);
    var target = p * km.F[H];
    if (target <= 0) return 0;
    var loI = 0, hiI = H;
    while (loI < hiI) {
      var mid = (loI + hiI) >> 1;
      if (km.F[mid] >= target - 1e-12) hiI = mid; else loI = mid + 1;
    }
    return loI;
  }

  // Share of the comebacks (within the horizon) that have happened by day t.
  function shareBy(km, t, horizon) {
    var H = Math.min(horizon, km.maxT);
    var top = km.F[H];
    if (top <= 0) return 0;
    return Math.min(1, kmAt(km, Math.min(t, H)) / top);
  }

  // Of customers who reach day t without reordering, the share who still do
  // within the horizon.
  function stillBack(km, t, horizon) {
    var H = Math.min(horizon, km.maxT);
    if (t >= H) return 0;
    var ft = kmAt(km, t), fh = km.F[H];
    if (ft >= 1) return 0;
    return Math.max(0, (fh - ft) / (1 - ft));
  }

  function median(sorted) {
    var n = sorted.length;
    if (!n) return NaN;
    return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  }

  function summarizeClock(durs, evts, maxHorizon) {
    var km = kaplanMeier(durs, evts);
    var n = km.n;
    var minRisk = Math.max(20, Math.min(100, Math.ceil(0.01 * n)));
    var reliable = n ? reliableDay(km, minRisk) : 0;
    var horizon = Math.min(maxHorizon, reliable);
    var observed = [];
    var sameDay = 0;
    for (var i = 0; i < durs.length; i++) {
      if (evts[i]) {
        if (durs[i] <= horizon) observed.push(durs[i]);
        if (durs[i] === 0) sameDay++;
      }
    }
    observed.sort(function (a, b) { return a - b; });
    var status = 'ok';
    if (km.events < 10 || horizon < 45) status = 'insufficient';
    else if (km.events < 60 || n < 200) status = 'thin';

    // Week by week: of customers still waiting at the start of the week,
    // the share who reorder during it; and the share of all comebacks
    // (within the horizon) that land in that week.
    var weeks = [];
    var top = horizon >= 0 && n ? km.F[Math.min(horizon, km.maxT)] : 0;
    for (var w = 0; w * 7 <= horizon; w++) {
      var a = w * 7, b = Math.min(horizon, a + 6);
      var fPrev = a === 0 ? 0 : km.F[a - 1];
      var fEnd = km.F[Math.min(b, km.maxT)];
      var rate = fPrev < 1 ? (fEnd - fPrev) / (1 - fPrev) : 0;
      weeks.push({ week: w, from: a, to: b, rate: rate, share: top > 0 ? (fEnd - fPrev) / top : 0, atRisk: km.risk[Math.min(a, km.maxT)] });
    }
    var peak = null;
    for (var k = 0; k < weeks.length; k++) {
      // Skip the first days: same-day add-on orders are not a comeback.
      if (weeks[k].from < 7) continue;
      if (!peak || weeks[k].share > peak.share) peak = weeks[k];
    }
    return {
      km: km, n: n, events: km.events, minRisk: minRisk, reliable: reliable, horizon: horizon, status: status,
      everWithin: top,
      everRange: n ? kmRange(km, Math.min(horizon, km.maxT)) : [0, 0],
      observedShare: n ? km.events / n : 0,
      naiveMedian: median(observed), naiveN: observed.length,
      sameDayShare: km.events ? sameDay / km.events : 0,
      weeks: weeks, peakWeek: peak
    };
  }

  /* ------------------------------------------------------------------ *
   * 6. The review
   * ------------------------------------------------------------------ */

  function baseProduct(name) {
    var i = name.lastIndexOf(' - ');
    if (i > 0 && name.length - i - 3 <= 40) return name.slice(0, i).trim();
    return name;
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function monthLabel(ym) {
    return MONTHS[ym % 12] + ' ' + Math.floor(ym / 12);
  }

  // "2026-12-14" from a calendar day number (days since 1970).
  function isoDay(ld) {
    return new Date(ld * DAY).toISOString().slice(0, 10);
  }

  // "14 Dec 2026"
  function niceDay(ld) {
    var d = new Date(ld * DAY);
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  // Decide whether the file starts when the store did. Two signs together
  // say it does not:
  //   1. the first four weeks are already as busy as a normal four weeks, and
  //   2. customers "first seen" in those weeks reorder much sooner than
  //      customers first seen later, because many of them are old customers
  //      whose earlier orders are missing from the file.
  // When both hold, customers first seen in the opening stretch are not
  // counted as new.
  function detectWarmup(customers, times, start, end) {
    var span = (end - start) / DAY;
    var none = { truncated: false, days: 0, span: span };
    if (span < 150) return none;
    var blocks = Math.floor(span / 28);
    var counts = new Array(blocks).fill(0);
    for (var i = 0; i < times.length; i++) {
      var b = Math.floor((times[i] - start) / (28 * DAY));
      if (b >= 0 && b < blocks) counts[b]++;
    }
    var med = median(counts.slice().sort(function (a, b) { return a - b; }));
    if (!(med > 0 && counts[0] >= 0.5 * med)) return none;

    var earlyN = 0, earlyBack = 0, laterN = 0, laterBack = 0;
    var earlyTo = start + 28 * DAY, laterFrom = start + 56 * DAY, laterTo = end - 31 * DAY;
    for (var c = 0; c < customers.length; c++) {
      var ord = customers[c].orders, t1 = ord[0].t;
      var back = ord.length > 1 && ord[1].t - t1 <= 30 * DAY;
      if (t1 < earlyTo) { earlyN++; if (back) earlyBack++; }
      else if (t1 >= laterFrom && t1 < laterTo) { laterN++; if (back) laterBack++; }
    }
    if (earlyN >= 100 && laterN >= 100) {
      var early = earlyBack / earlyN, later = laterBack / laterN;
      if (!(early > later * 1.25 && early - later > 0.01)) return none;
    }
    return { truncated: true, days: Math.max(30, Math.min(120, Math.round(span * 0.2))), span: span };
  }

  function analyze(dataset, userSettings) {
    var settings = {};
    var k;
    for (k in DEFAULTS) settings[k] = DEFAULTS[k];
    if (userSettings) for (k in userSettings) if (userSettings[k] !== undefined) settings[k] = userSettings[k];
    settings.percentiles = settings.percentiles.slice();

    var all = dataset.orders;
    var i, j, o;

    // ---- window of the file ----
    var start = Infinity, end = -Infinity, startDay = Infinity, endDay = -Infinity;
    for (i = 0; i < all.length; i++) {
      o = all[i];
      if (o.t < start) start = o.t;
      if (o.t > end) end = o.t;
      if (o.ld < startDay) startDay = o.ld;
      if (o.ld > endDay) endDay = o.ld;
    }
    if (!all.length) { start = 0; end = 0; startDay = 0; endDay = 0; }

    // ---- dominant currency ----
    var mainCur = '', mainCurN = 0, curCount = 0;
    for (k in dataset.currencies) { curCount++; if (dataset.currencies[k] > mainCurN) { mainCurN = dataset.currencies[k]; mainCur = k; } }

    // ---- subscribers ----
    // A renewal is charged on a schedule, so it says nothing about when a
    // customer chooses to come back. Customers with renewals are set aside.
    var hasRenewals = dataset.flagCounts.renewal > 0;
    var subscribers = new Set();
    if (hasRenewals && settings.subscriptions === 'setAside') {
      for (i = 0; i < all.length; i++) if ((all[i].flags & FLAG.RENEWAL) && all[i].key) subscribers.add(all[i].key);
    }

    // ---- which orders count ----
    var excluded = { cancelled: 0, refunded: 0, zero: 0, noCustomer: 0, subscriberOrders: 0, otherCurrency: 0 };
    var used = [];
    for (i = 0; i < all.length; i++) {
      o = all[i];
      if (o.flags & FLAG.CANCELLED) { excluded.cancelled++; continue; }
      if (o.flags & FLAG.REFUNDED) { excluded.refunded++; continue; }
      if (o.flags & FLAG.NO_CUSTOMER) { excluded.noCustomer++; continue; }
      if (settings.excludeZero && (o.flags & FLAG.ZERO)) { excluded.zero++; continue; }
      if (subscribers.size && subscribers.has(o.key)) { excluded.subscriberOrders++; continue; }
      used.push(o);
    }

    // ---- customers, in time order ----
    used.sort(function (a, b) { return a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    var custIndex = new Map(), customers = [];
    var multi = curCount > 1;
    for (i = 0; i < used.length; i++) {
      o = used[i];
      var ci = custIndex.get(o.key);
      if (ci === undefined) { ci = customers.length; custIndex.set(o.key, ci); customers.push({ key: o.key, orders: [] }); }
      var list = customers[ci].orders;
      var rev = o.total;
      if (multi && o.cur && o.cur !== mainCur) { rev = 0; excluded.otherCurrency++; }
      if (settings.mergeHours > 0 && list.length && o.t - list[list.length - 1].t <= settings.mergeHours * HOUR) {
        // Same purchase: add to the earlier order.
        var prev = list[list.length - 1];
        prev.total += rev;
        prev.items = prev.items.concat(o.items);
      } else {
        list.push({ t: o.t, ym: o.ym, ld: o.ld, total: rev, items: o.items });
      }
    }

    // ---- does the file start when the store did? ----
    var times = new Array(used.length);
    for (i = 0; i < used.length; i++) times[i] = used[i].t;
    var wu = detectWarmup(customers, times, start, end);
    var autoWarmup = settings.warmupDays === null || settings.warmupDays === undefined;
    var warmupDays = autoWarmup ? wu.days : Math.max(0, settings.warmupDays);
    var newFrom = start + warmupDays * DAY;

    // ---- the two clocks, and where every customer stands today ----
    var maxD = Math.floor((end - start) / DAY) + 1;
    var since = {
      oneTime: { count: new Int32Array(maxD + 1), revenue: new Float64Array(maxD + 1) },
      repeat: { count: new Int32Array(maxD + 1), revenue: new Float64Array(maxD + 1) }
    };
    var fDur = [], fEvt = [], rDur = [], rEvt = [];
    var newCount = 0, carried = 0, repeatCustomers = 0, purchases = 0, revenue = 0, recentNew = 0;
    var recentFrom = end - 56 * DAY;
    for (i = 0; i < customers.length; i++) {
      var c = customers[i], ord = c.orders, n = ord.length;
      var t1 = ord[0].t, spent = 0;
      for (j = 0; j < n; j++) spent += ord[j].total;
      purchases += n; revenue += spent;
      var d = Math.floor((end - ord[n - 1].t) / DAY);
      c.daysSince = d; c.spent = spent;
      var g = n === 1 ? since.oneTime : since.repeat;
      g.count[d]++; g.revenue[d] += spent;

      // First order to second order, for customers we saw from their start.
      c.isNew = t1 >= newFrom;
      if (c.isNew) {
        newCount++;
        if (t1 >= recentFrom) recentNew++;
        if (n > 1) { fDur.push(Math.floor((ord[1].t - t1) / DAY)); fEvt.push(1); }
        else { fDur.push(Math.floor((end - t1) / DAY)); fEvt.push(0); }
      } else carried++;

      // Later gaps: second to third order and beyond.
      if (n > 1) {
        repeatCustomers++;
        for (j = 1; j < n - 1; j++) { rDur.push(Math.floor((ord[j + 1].t - ord[j].t) / DAY)); rEvt.push(1); }
        rDur.push(d); rEvt.push(0);
      }
    }
    var first = summarizeClock(fDur, fEvt, settings.maxHorizon);
    var repeat = summarizeClock(rDur, rEvt, settings.maxHorizon);

    var report = {
      settings: settings,
      meta: {
        format: dataset.format, start: start, end: end, startDay: startDay, endDay: endDay,
        spanDays: all.length ? Math.round((end - start) / DAY) : 0,
        rowsRead: dataset.rowsRead, ordersRead: dataset.ordersRead, ordersNoDate: dataset.ordersNoDate,
        ordersUsed: used.length, purchases: purchases, customers: customers.length,
        newCustomers: newCount, carriedIn: carried, repeatCustomers: repeatCustomers,
        weeklyNew: recentNew / 8,
        revenue: revenue, currency: mainCur, currencies: dataset.currencies, multiCurrency: multi,
        excluded: excluded, subscribers: subscribers.size, hasRenewals: hasRenewals, renewalOrders: dataset.flagCounts.renewal,
        warmup: { days: warmupDays, auto: autoWarmup, truncated: wu.truncated, suggested: wu.days },
        hasProducts: dataset.hasProducts, hasTotals: dataset.hasTotals, dateAmbiguous: dataset.dateAmbiguous, dayFirst: dataset.dayFirst
      },
      first: first,
      repeat: repeat,
      since: since
    };
    report.cohorts = buildCohorts(customers, end);
    report.products = dataset.hasProducts
      ? buildProducts(dataset, customers, end, settings, first)
      : { first: [], rebuy: [], window: settings.productWindow, storeRate: null, groups: 0 };
    // Customers stay with the engine for the zone export. The property is
    // hidden from loops and copies, so a report can be passed around or
    // saved without carrying anyone's email address.
    Object.defineProperty(report, 'customers', { value: customers, enumerable: false, writable: true });
    applyMarkers(report);
    return report;
  }

  // The plain median, 80th percentile and so on of the gaps seen so far,
  // ignoring customers who have not had time. Shown beside the adjusted
  // figures so the difference is visible.
  function naiveQuantile(km, p, horizon) {
    var H = Math.min(horizon, km.maxT), total = 0, t;
    for (t = 0; t <= H; t++) total += km.d[t];
    if (!total) return null;
    var target = p * total, cum = 0;
    for (t = 0; t <= H; t++) { cum += km.d[t]; if (cum >= target - 1e-9) return t; }
    return H;
  }

  function zoneIndex(m, d) { return d <= m.nudge ? 0 : d <= m.winback ? 1 : d <= m.lapsed ? 2 : 3; }

  // Markers, zones and the words that quote them depend only on the three
  // percentile settings. The page can change those and call this again
  // without re-reading any orders.
  function applyMarkers(report) {
    var p = report.settings.percentiles;
    function markersFor(clock) {
      if (clock.status === 'insufficient') return null;
      var H = clock.horizon;
      var nudge = kmQuantile(clock.km, p[0] / 100, H);
      var winback = Math.max(nudge + 1, kmQuantile(clock.km, p[1] / 100, H));
      var lapsed = Math.max(winback + 1, kmQuantile(clock.km, p[2] / 100, H));
      return {
        nudge: nudge, winback: winback, lapsed: lapsed, horizon: H,
        shares: [shareBy(clock.km, nudge, H), shareBy(clock.km, winback, H), shareBy(clock.km, lapsed, H)],
        naive: [naiveQuantile(clock.km, p[0] / 100, H), naiveQuantile(clock.km, p[1] / 100, H), naiveQuantile(clock.km, p[2] / 100, H)]
      };
    }
    var mFirst = markersFor(report.first);
    var mRepeatOwn = markersFor(report.repeat);
    // With few repeat buyers the later-gap clock is unreadable: use the first-order clock for them too.
    var mRepeat = mRepeatOwn || mFirst;
    report.markers = { first: mFirst, repeat: mRepeat, repeatBorrowed: !mRepeatOwn && !!mFirst };

    function zonesFrom(hist, clock, m) {
      var z = [
        { key: 'window', from: 0, to: m.nudge },
        { key: 'due', from: m.nudge + 1, to: m.winback },
        { key: 'late', from: m.winback + 1, to: m.lapsed },
        { key: 'lapsed', from: m.lapsed + 1, to: null }
      ];
      var total = 0, i;
      for (i = 0; i < z.length; i++) { z[i].customers = 0; z[i].revenue = 0; z[i].expectedBack = 0; z[i].stillBackAtEntry = stillBack(clock.km, z[i].from, m.horizon); }
      for (var d = 0; d < hist.count.length; d++) {
        var n = hist.count[d];
        if (!n) continue;
        var zone = z[zoneIndex(m, d)];
        zone.customers += n; zone.revenue += hist.revenue[d];
        zone.expectedBack += n * stillBack(clock.km, d, m.horizon);
        total += n;
      }
      return { zones: z, total: total };
    }
    var zones = { oneTime: null, repeat: null, oneTimeTotal: 0, repeatTotal: 0 };
    if (mFirst) {
      var a = zonesFrom(report.since.oneTime, report.first, mFirst);
      var b = zonesFrom(report.since.repeat, mRepeatOwn ? report.repeat : report.first, mRepeat);
      zones = { oneTime: a.zones, repeat: b.zones, oneTimeTotal: a.total, repeatTotal: b.total };
    }
    report.zones = zones;
    report.reviews = buildReviews(report);
    report.test = buildTest(report);
    report.takeaways = buildTakeaways(report);
    return report;
  }

  function buildCohorts(customers, end) {
    var windows = [30, 60, 90, 180, 365];
    var byMonth = new Map();
    for (var i = 0; i < customers.length; i++) {
      var c = customers[i];
      if (!c.isNew) continue;
      var ym = c.orders[0].ym;
      var co = byMonth.get(ym);
      if (!co) { co = { ym: ym, n: 0, firstValue: 0, lastFirst: 0, back: [0, 0, 0, 0, 0], rev: [0, 0, 0, 0, 0] }; byMonth.set(ym, co); }
      var t1 = c.orders[0].t;
      co.n++; co.firstValue += c.orders[0].total;
      if (t1 > co.lastFirst) co.lastFirst = t1;
      // Whole days, the same way the curve counts them.
      var gap = c.orders.length > 1 ? Math.floor((c.orders[1].t - t1) / DAY) : Infinity;
      for (var w = 0; w < windows.length; w++) {
        if (gap <= windows[w]) co.back[w]++;
        for (var j = 0; j < c.orders.length; j++) {
          if (Math.floor((c.orders[j].t - t1) / DAY) <= windows[w]) co.rev[w] += c.orders[j].total; else break;
        }
      }
    }
    var out = [];
    byMonth.forEach(function (co) {
      // A window only counts once every customer in the month has had it in full.
      var watched = (end - co.lastFirst) / DAY;
      out.push({
        ym: co.ym, label: monthLabel(co.ym), n: co.n, firstValue: co.n ? co.firstValue / co.n : 0,
        rate: windows.map(function (w, idx) { return watched >= w + 1 ? co.back[idx] / co.n : null; }),
        revenue: windows.map(function (w, idx) { return watched >= w + 1 ? co.rev[idx] / co.n : null; })
      });
    });
    out.sort(function (a, b) { return a.ym - b.ym; });

    // When single months hold only a handful of new customers, their rates
    // jump about on one order. Group by calendar quarter for the table then.
    // (rows stays monthly: the sentence above the table needs real months.)
    var sizes = out.map(function (r) { return r.n; }).sort(function (a, b) { return a - b; });
    var typical = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
    var shown = out, period = 'month';
    if (out.length >= 4 && typical < 40) {
      var byQuarter = new Map();
      byMonth.forEach(function (co) {
        var key = Math.floor(co.ym / 12) * 4 + Math.floor((co.ym % 12) / 3);
        var q = byQuarter.get(key);
        if (!q) { q = { key: key, n: 0, firstValue: 0, lastFirst: 0, back: [0, 0, 0, 0, 0], rev: [0, 0, 0, 0, 0] }; byQuarter.set(key, q); }
        q.n += co.n; q.firstValue += co.firstValue;
        if (co.lastFirst > q.lastFirst) q.lastFirst = co.lastFirst;
        for (var w2 = 0; w2 < windows.length; w2++) { q.back[w2] += co.back[w2]; q.rev[w2] += co.rev[w2]; }
      });
      shown = [];
      byQuarter.forEach(function (q) {
        var watched = (end - q.lastFirst) / DAY, m0 = (q.key % 4) * 3;
        shown.push({
          key: q.key, label: MONTHS[m0] + '\u2013' + MONTHS[m0 + 2] + ' ' + Math.floor(q.key / 4), n: q.n, firstValue: q.n ? q.firstValue / q.n : 0,
          rate: windows.map(function (w, idx) { return watched >= w + 1 ? q.back[idx] / q.n : null; }),
          revenue: windows.map(function (w, idx) { return watched >= w + 1 ? q.rev[idx] / q.n : null; })
        });
      });
      shown.sort(function (a, b) { return a.key - b.key; });
      period = 'quarter';
    }
    return { windows: windows, rows: out, shown: shown, period: period };
  }

  function buildProducts(dataset, customers, end, settings, firstClock) {
    var names = dataset.products;
    // Map each raw line-item name to a product group.
    var groupOf = new Int32Array(names.length), groups = [], groupIndex = new Map();
    for (var n = 0; n < names.length; n++) {
      var g = settings.groupVariants ? baseProduct(names[n]) : names[n];
      var gi = groupIndex.get(g);
      if (gi === undefined) { gi = groups.length; groups.push(g); groupIndex.set(g, gi); }
      groupOf[n] = gi;
    }
    function basket(order) {
      var items = order.items;
      if (items.length === 2) return [groupOf[items[0]]];
      var seen = [];
      for (var x = 0; x < items.length; x += 2) {
        var gid = groupOf[items[x]];
        if (seen.indexOf(gid) < 0) seen.push(gid);
      }
      return seen;
    }

    var G = groups.length;
    var H = firstClock.horizon;
    var win = settings.productWindow;
    var fs = new Array(G);       // first-order stats per product
    var secondTotal = 0;         // second orders seen
    var secondHas = new Int32Array(G);
    var rb = new Array(G);       // same-product rebuy gaps
    var storeFull = 0, storeBack = 0;
    var last = new Float64Array(G), touched = [];

    for (var i = 0; i < customers.length; i++) {
      var c = customers[i], ord = c.orders;
      var b1 = basket(ord[0]);
      var b2 = ord.length > 1 ? basket(ord[1]) : null;
      if (c.isNew) {
        var t1 = ord[0].t;
        var dur = ord.length > 1 ? Math.floor((ord[1].t - t1) / DAY) : Math.floor((end - t1) / DAY);
        var evt = ord.length > 1 ? 1 : 0;
        // The window counts only for customers who have had all of it.
        var full = (end - t1) / DAY >= win + 1;
        if (full) { storeFull++; if (evt && dur <= win) storeBack++; }
        if (b2) { secondTotal++; for (var s = 0; s < b2.length; s++) secondHas[b2[s]]++; }
        for (var a = 0; a < b1.length; a++) {
          var st = fs[b1[a]] || (fs[b1[a]] = { n: 0, dur: [], evt: [], full: 0, back: 0, value: 0, again: 0, seconds: 0, next: new Map() });
          st.n++; st.dur.push(dur); st.evt.push(evt); st.value += ord[0].total;
          if (full) { st.full++; if (evt && dur <= win) st.back++; }
          if (b2) {
            st.seconds++;
            for (var q = 0; q < b2.length; q++) {
              if (b2[q] === b1[a]) st.again++;
              else st.next.set(b2[q], (st.next.get(b2[q]) || 0) + 1);
            }
          }
        }
      }
      // Rebuy gaps: the same product, order after order.
      touched.length = 0;
      for (var j = 0; j < ord.length; j++) {
        var bj = j === 0 ? b1 : j === 1 && b2 ? b2 : basket(ord[j]);
        for (var p = 0; p < bj.length; p++) {
          var gid2 = bj[p];
          var r = rb[gid2] || (rb[gid2] = { buyers: 0, dur: [], evt: [] });
          if (last[gid2] === 0) { r.buyers++; touched.push(gid2); }
          else { r.dur.push(Math.floor((ord[j].t - last[gid2]) / DAY)); r.evt.push(1); }
          last[gid2] = ord[j].t;
        }
      }
      for (var u = 0; u < touched.length; u++) {
        rb[touched[u]].dur.push(Math.floor((end - last[touched[u]]) / DAY)); rb[touched[u]].evt.push(0);
        last[touched[u]] = 0;
      }
    }

    var firstRows = [];
    for (var gI = 0; gI < G; gI++) {
      var f = fs[gI];
      if (!f || f.n < settings.minProductCustomers) continue;
      var km = kaplanMeier(f.dur, f.evt);
      var hz = Math.min(H, km.maxT);
      var nextTop = null;
      f.next.forEach(function (count, gid) {
        if (!nextTop || count > nextTop.count) nextTop = { name: groups[gid], count: count, gid: gid };
      });
      if (nextTop && f.seconds) {
        nextTop.share = nextTop.count / f.seconds;
        var base = secondTotal ? secondHas[nextTop.gid] / secondTotal : 0;
        nextTop.lift = base > 0 ? nextTop.share / base : null;
        delete nextTop.gid;
      }
      firstRows.push({
        name: groups[gI], customers: f.n, firstValue: f.value / f.n,
        rate: f.full >= 20 ? f.back / f.full : null, rateBase: f.full,
        within: km.F[hz], typicalDay: km.events >= 10 ? kmQuantile(km, 0.5, hz) : null,
        seconds: f.seconds, againShare: f.seconds >= 10 ? f.again / f.seconds : null,
        next: nextTop && f.seconds >= 10 && nextTop.count >= 5 ? nextTop : null
      });
    }
    firstRows.sort(function (x, y) { return y.customers - x.customers; });

    var rebuyRows = [];
    for (var gR = 0; gR < G; gR++) {
      var rr = rb[gR];
      if (!rr) continue;
      var ev = 0;
      for (var e = 0; e < rr.evt.length; e++) ev += rr.evt[e];
      if (ev < settings.minRebuyEvents) continue;
      var km2 = kaplanMeier(rr.dur, rr.evt);
      var minRisk = Math.max(15, Math.min(100, Math.ceil(0.01 * km2.n)));
      var hz2 = Math.min(settings.maxHorizon, reliableDay(km2, minRisk));
      if (hz2 < 30) continue;
      rebuyRows.push({
        name: groups[gR], buyers: rr.buyers, rebuys: ev, horizon: hz2,
        within: km2.F[Math.min(hz2, km2.maxT)],
        p25: kmQuantile(km2, 0.25, hz2), p50: kmQuantile(km2, 0.5, hz2), p75: kmQuantile(km2, 0.75, hz2)
      });
    }
    rebuyRows.sort(function (x, y) { return y.rebuys - x.rebuys; });

    return {
      first: firstRows.slice(0, 40), rebuy: rebuyRows.slice(0, 40), window: win,
      storeRate: storeFull ? storeBack / storeFull : null, groups: G,
      firstTotal: firstRows.length, rebuyTotal: rebuyRows.length
    };
  }

  /* ------------------------------------------------------------------ *
   * 7. Words
   * ------------------------------------------------------------------ */

  function pct(x, digits) {
    if (x === null || x === undefined || isNaN(x)) return 'n/a';
    var d = digits === undefined ? (Math.abs(x) < 0.0995 ? 1 : 0) : digits;
    return (x * 100).toFixed(d) + '%';
  }

  function num(x) {
    return Math.round(x).toLocaleString('en-US');
  }

  function horizonWords(h) {
    return h >= 365 ? 'a year' : h + ' days';
  }

  // "Half" reads better than "50%" at the start of a sentence.
  function shareWords(p, capital) {
    if (p === 50) return capital ? 'Half' : 'half';
    if (p === 25) return capital ? 'A quarter' : 'a quarter';
    if (p === 75) return capital ? 'Three quarters' : 'three quarters';
    return p + '%';
  }

  // Up to three things to look at first. Each has a finding (what the orders
  // show) and a check (what to do about it).
  function buildReviews(report) {
    var out = [];
    var f = report.first, m = report.markers && report.markers.first, z = report.zones;
    if (!m) return out;
    var hw = horizonWords(m.horizon);
    var pc = report.settings.percentiles;

    out.push({
      id: 'nudge',
      title: 'Put an email inside the comeback window',
      finding: shareWords(pc[0], true) + ' of second orders arrive by day ' + m.nudge + '. ' + pct(1 - m.shares[1], 0) +
        ' arrive after day ' + m.winback + '. A post-purchase series that ends in week one has nothing in that window.',
      check: 'Check the day your last post-purchase email sends. If it is well before day ' + m.nudge +
        ', test one email near day ' + m.nudge + ' for customers who have not reordered.'
    });

    if (z && z.oneTime) {
      var late = z.oneTime[2];
      out.push({
        id: 'winback',
        title: 'Start winback near day ' + m.winback,
        finding: 'By day ' + m.winback + ', ' + pct(m.shares[1], 0) + ' of the second orders that arrive within ' + hw +
          ' are in. ' + num(late.customers) + ' one-time buyers sit between day ' + late.from + ' and day ' + late.to +
          ' today. On current habits ' + (Math.round(late.expectedBack) < 1 ? 'almost none' : 'about ' + num(late.expectedBack)) +
          ' of them would still reorder.',
        check: 'Compare your winback delay with day ' + m.winback + '. Sent earlier, an offer reaches people who were coming back anyway. Sent much later, most have already decided.'
      });
    }

    var prod = report.products;
    var candidate = null;
    if (prod && prod.rebuy && prod.rebuy.length) {
      for (var i = 0; i < prod.rebuy.length; i++) {
        var r = prod.rebuy[i];
        // Listed most-rebought first. Take the first with a clear cycle:
        // a real share of buyers come back for it, and the early half of
        // those repeat purchases is bunched rather than spread out.
        if (r.p50 >= 10 && r.within >= 0.15 && (r.p50 - r.p25) <= r.p50 * 0.5) { candidate = r; break; }
      }
    }
    if (candidate) {
      out.push({
        id: 'replenish',
        title: 'Time a reminder for ' + candidate.name,
        finding: num(candidate.rebuys) + ' repeat purchases of ' + candidate.name + '. Half arrive by day ' + candidate.p50 +
          ' and the middle half land between day ' + candidate.p25 + ' and day ' + candidate.p75 + '.',
        check: 'Send a reminder a few days before day ' + candidate.p50 + ' to buyers who have not bought it again.'
      });
    } else if (prod && prod.first && prod.first.length > 1 && prod.storeRate !== null) {
      var best = bestFirstProduct(prod);
      if (best && best.rate > prod.storeRate * 1.2) {
        out.push({
          id: 'gateway',
          title: 'Look at who starts with ' + best.name,
          finding: 'Customers whose first order includes ' + best.name + ' reorder within ' + prod.window + ' days ' +
            pct(best.rate, 0) + ' of the time. The store average is ' + pct(prod.storeRate, 0) + '.',
          check: 'Check whether your welcome series and paid traffic lead with this product. This is a pattern in past orders, not proof that the product causes the return.'
        });
      }
    }
    if (out.length < 3 && f.sameDayShare >= 0.05) {
      out.push({
        id: 'addon',
        title: 'Catch the forgotten item',
        finding: pct(f.sameDayShare, 0) + ' of second orders arrive within a day of the first. These are usually add-ons, not comebacks.',
        check: 'Check the order confirmation page and email for an easy way to add to an order before it ships.'
      });
    }
    return out.slice(0, 3);
  }

  function bestFirstProduct(prod, worst) {
    var pick = null;
    for (var b = 0; b < prod.first.length; b++) {
      var row = prod.first[b];
      if (row.rate === null || row.rateBase < 50) continue;
      if (!pick || (worst ? row.rate < pick.rate : row.rate > pick.rate)) pick = row;
    }
    return pick;
  }

  // The first test to run: does an email near the nudge day bring back more
  // customers than no email? Sized with the usual rule of thumb for comparing
  // two proportions (80% power, 5% significance): n = 16 p(1-p) / d^2.
  function buildTest(report) {
    var m = report.markers && report.markers.first;
    if (!m) return null;
    var km = report.first.km;
    var fN = kmAt(km, m.nudge), fW = kmAt(km, m.winback);
    if (fN >= 1) return null;
    var baseline = (fW - fN) / (1 - fN);
    var lift = 0.15;
    var target = baseline * (1 + lift);
    var mid = (baseline + target) / 2, delta = target - baseline;
    var perGroup = delta > 0 ? Math.ceil(16 * mid * (1 - mid) / (delta * delta)) : null;
    var weeklyEligible = report.meta.weeklyNew * (1 - fN);
    var weeks = perGroup && weeklyEligible > 0 ? Math.ceil(2 * perGroup / weeklyEligible) : null;
    // A split test is only worth setting up if it can finish. Past six months
    // we say so, and work out the smallest lift a six-month test could show.
    var practical = weeks !== null && weeks <= 26;
    var seeable = null;
    if (!practical && weeklyEligible > 0 && baseline > 0) {
      var half = 13 * weeklyEligible, d = 0;
      for (var it = 0; it < 40; it++) {
        var pm = Math.min(0.999, baseline + d / 2);
        d = Math.sqrt(16 * pm * (1 - pm) / half);
      }
      if (baseline + d < 1 && d / baseline <= 1) seeable = d / baseline;
    }
    return {
      nudge: m.nudge, winback: m.winback, baseline: baseline, target: target, lift: lift,
      perGroup: perGroup, weeklyEligible: weeklyEligible, weeks: weeks, measureDays: m.winback - m.nudge,
      practical: practical, seeable: seeable
    };
  }

  // How long a test would take to fill, in words a merchant would use.
  function fillWords(weeks) {
    if (!weeks) return 'n/a';
    if (weeks <= 26) return '\u2248 ' + weeks + (weeks === 1 ? ' week' : ' weeks');
    if (weeks <= 52) return 'over six months';
    if (weeks <= 104) return 'over a year';
    if (weeks <= 520) return 'over ' + Math.floor(weeks / 52) + ' years';
    return 'over ten years';
  }

  // One plain sentence for the top of each section.
  function buildTakeaways(report) {
    var t = { curve: '', method: '', cohorts: '', products: '', rebuy: '', later: '' };
    var m = report.markers && report.markers.first, f = report.first;
    if (!m) return t;
    var pc = report.settings.percentiles;
    t.curve = shareWords(pc[0], true) + ' of second orders arrive by day ' + m.nudge + '.' +
      (f.peakWeek ? ' The busiest week is day ' + f.peakWeek.from + ' to ' + f.peakWeek.to + '.' : '');

    if (m.naive[1] !== null && Math.abs(m.winback - m.naive[1]) >= 3) {
      t.method = 'Counting only the gaps seen so far puts the ' + pc[1] + '% mark at day ' + m.naive[1] +
        '. Allowing for customers who have not had time yet moves it to day ' + m.winback + '.';
    } else {
      t.method = 'Counting only the gaps seen so far gives almost the same answer here, so this file has enough history behind it.';
    }

    var mr = report.markers.repeat;
    if (mr && !report.markers.repeatBorrowed) {
      var diff = mr.nudge - m.nudge;
      t.later = 'After a second order the clock ' + (Math.abs(diff) < 3 ? 'barely changes' : diff < 0 ? 'runs faster' : 'runs slower') +
        ': half of next orders arrive by day ' + mr.nudge + ', and ' + pct(report.repeat.everWithin, 0) + ' reorder within ' + horizonWords(mr.horizon) +
        ' against ' + pct(f.everWithin, 0) + ' after a first order.';
    }

    // Cohorts: months that stand out on the 90-day rate.
    var rows = report.cohorts.rows, wi = report.cohorts.windows.indexOf(90);
    var seen = rows.filter(function (r) { return r.rate[wi] !== null && r.n >= 50; });
    if (seen.length >= 4) {
      var rates = seen.map(function (r) { return r.rate[wi]; }).sort(function (a, b) { return a - b; });
      var med = median(rates);
      var low = seen.filter(function (r) { return r.rate[wi] < med * 0.85; });
      var last3 = seen.slice(-3), before = seen.slice(0, -3);
      var avg = function (list) { var s = 0, n = 0; list.forEach(function (r) { s += r.rate[wi] * r.n; n += r.n; }); return n ? s / n : null; };
      var parts = [];
      if (low.length && low.length <= 3) {
        parts.push('Customers who first bought in ' + low.map(function (r) { return r.label; }).join(' and ') +
          ' reordered less within 90 days (' + low.map(function (r) { return pct(r.rate[wi], 0); }).join(' and ') +
          ') than a typical month (' + pct(med, 0) + ').');
      }
      var a3 = avg(last3), ab = avg(before);
      if (a3 !== null && ab !== null && Math.abs(a3 - ab) >= 0.02) {
        parts.push('The last three months we can measure averaged ' + pct(a3, 0) + ', ' + (a3 > ab ? 'up from ' : 'down from ') + pct(ab, 0) + ' before.');
      }
      t.cohorts = parts.join(' ') || 'The 90-day reorder rate has held steady around ' + pct(med, 0) + ' from month to month.';
    } else if (report.cohorts.period === 'quarter') {
      t.cohorts = 'Too few new customers each month to compare one month with another, so they are grouped by quarter.';
    }

    var prod = report.products;
    if (prod && prod.first.length > 1 && prod.storeRate !== null) {
      var best = bestFirstProduct(prod), worst = bestFirstProduct(prod, true);
      if (best && worst && best !== worst) {
        t.products = 'Customers who start with ' + best.name + ' come back most often (' + pct(best.rate, 0) + ' within ' + prod.window +
          ' days). ' + worst.name + ' buyers return least (' + pct(worst.rate, 0) + '). The store average is ' + pct(prod.storeRate, 0) + '.';
      }
    }
    if (prod && prod.rebuy.length > 1) {
      var steady = rebuyShown(prod);
      if (steady.length > 1) {
        var fast = steady.slice().sort(function (a, b) { return a.p50 - b.p50; })[0];
        var slow = steady.slice().sort(function (a, b) { return b.p50 - a.p50; })[0];
        t.rebuy = fast.name + ' is rebought fastest (half by day ' + fast.p50 + '). ' + slow.name + ' takes longest (day ' + slow.p50 + ').';
      }
    }
    return t;
  }

  // The same-product rows worth showing: products that a fair share of buyers
  // do buy again. The table and the sentence above it both use this list, so
  // they can never disagree.
  function rebuyShown(prod) {
    var often = prod.rebuy.filter(function (r) { return r.within >= 0.08; });
    return (often.length ? often : prod.rebuy).slice(0, 12);
  }

  // The marker days written out as Klaviyo flow settings.
  function flowPlan(report) {
    var m = report.markers;
    if (!m || !m.first) return [];
    function plan(title, who, mk, count) {
      var filters = ['Placed Order zero times since starting this flow', count];
      var steps = [
        { day: mk.nudge, what: who === 'first' ? 'Second-order email' : 'Reorder email' },
        { day: mk.winback, what: 'Winback starts' },
        { day: mk.lapsed, what: 'Last message, then stop' }
      ];
      return {
        title: title, trigger: 'Placed Order', filters: filters, steps: steps,
        text: [title, 'Trigger: Placed Order', 'Flow filters: ' + filters.join(' AND ')]
          .concat(steps.map(function (s) { return 'Wait until day ' + s.day + ': ' + s.what.charAt(0).toLowerCase() + s.what.slice(1); })).join('\n')
      };
    }
    var out = [plan('Flow for first-time buyers', 'first', m.first, 'Placed Order equals 1 over all time')];
    if (!m.repeatBorrowed) out.push(plan('Flow for repeat buyers', 'repeat', m.repeat, 'Placed Order is at least 2 over all time'));
    return out;
  }

  var ZONE_NAMES = { window: 'In window', due: 'Due', late: 'Late', lapsed: 'Lapsed' };

  // Klaviyo segment conditions for one zone, in the words the segment builder uses.
  function zoneRules(group, zone) {
    var rules = [group === 'oneTime' ? 'Placed Order equals 1 over all time' : 'Placed Order is at least 2 over all time'];
    if (zone.from > 0) rules.push('Placed Order zero times in the last ' + (zone.from - 1) + ' days');
    if (zone.to !== null) rules.push('Placed Order at least once in the last ' + zone.to + ' days');
    return rules;
  }

  function buildSummary(report, label) {
    var L = [];
    var meta = report.meta, f = report.first, r = report.repeat, m = report.markers;
    var pc = report.settings.percentiles;
    L.push('DYNAMX TIMING REVIEW SUMMARY v1');
    L.push('Store: ' + (label || 'Not named'));
    L.push('Orders from ' + isoDay(meta.startDay) + ' to ' + isoDay(meta.endDay) + (meta.currency ? ' · ' + meta.currency : ''));
    L.push('Orders read: ' + num(meta.ordersRead) + ' · used: ' + num(meta.ordersUsed) + ' · customers: ' + num(meta.customers));
    L.push('');
    L.push('FIRST ORDER TO SECOND ORDER');
    L.push('Customers followed: ' + num(f.n) + ' · with a second order so far: ' + num(f.events) + ' (' + pct(f.observedShare, 1) + ')');
    if (m && m.first) {
      var hw = horizonWords(m.first.horizon);
      L.push('Estimated to reorder within ' + hw + ': ' + pct(f.everWithin, 1) + ' (95% range ' + pct(f.everRange[0], 1) + ' to ' + pct(f.everRange[1], 1) + ')');
      L.push('Of those second orders: ' + pc[0] + '% by day ' + m.first.nudge + ', ' + pc[1] + '% by day ' + m.first.winback + ', ' + pc[2] + '% by day ' + m.first.lapsed);
      L.push('Same marks counting only gaps seen so far: day ' + m.first.naive.join(', day '));
      if (f.peakWeek) L.push('Busiest week for second orders: day ' + f.peakWeek.from + ' to ' + f.peakWeek.to);
    } else {
      L.push('Not enough second orders to read timing.');
    }
    L.push('');
    L.push('LATER ORDERS (second to third and beyond)');
    if (m && m.repeat && !m.repeatBorrowed) {
      L.push('Gaps followed: ' + num(r.n) + ' · completed: ' + num(r.events));
      L.push('Next order within ' + horizonWords(m.repeat.horizon) + ': ' + pct(r.everWithin, 1));
      L.push('Of those: ' + pc[0] + '% by day ' + m.repeat.nudge + ', ' + pc[1] + '% by day ' + m.repeat.winback + ', ' + pc[2] + '% by day ' + m.repeat.lapsed);
    } else {
      L.push('Not enough repeat buyers to read separately.');
    }
    if (report.zones && report.zones.oneTime) {
      L.push('');
      L.push('WHERE CUSTOMERS ARE ON ' + isoDay(meta.endDay));
      ['oneTime', 'repeat'].forEach(function (g) {
        L.push(g === 'oneTime' ? 'One order:' : 'Two or more orders:');
        report.zones[g].forEach(function (z) {
          L.push('  ' + ZONE_NAMES[z.key] + ' (day ' + z.from + (z.to === null ? '+' : ' to ' + z.to) + '): ' + num(z.customers) +
            ' customers · about ' + num(z.expectedBack) + ' still expected back');
        });
      });
    }
    if (report.test && report.test.perGroup) {
      var ts = report.test;
      L.push('');
      L.push('FIRST TEST');
      if (ts.practical) {
        L.push('One email near day ' + ts.nudge + ' against no email, first-time buyers who have not reordered, split at random.');
        L.push('Measure: share with a second order by day ' + ts.winback + '. Baseline ' + pct(ts.baseline, 1) + '. About ' + num(ts.perGroup) +
          ' customers per group to see a lift to ' + pct(ts.target, 1) + ' (about ' + ts.weeks + ' weeks to fill at current volume).');
      } else {
        L.push('One email near day ' + ts.nudge + ' for first-time buyers who have not reordered, sent to all of them.');
        L.push('A split test is not practical at this volume: ' + num(ts.perGroup) + ' customers per group for a ' + pct(ts.lift, 0) +
          ' lift, ' + fillWords(ts.weeks) + ' to fill. Compare the 90-day reorder rate of the next three months of new customers with the last three, and treat it as a hint.');
      }
    }
    L.push('');
    L.push('COVERAGE');
    var ex = meta.excluded;
    L.push('Left out: ' + num(ex.cancelled) + ' cancelled · ' + num(ex.refunded) + ' refunded or voided · ' + num(ex.zero) + ' zero-value · ' + num(ex.noCustomer) + ' with no customer');
    if (meta.subscribers) L.push('Subscribers set aside: ' + num(meta.subscribers) + ' customers, ' + num(ex.subscriberOrders) + ' orders');
    if (meta.warmup.days) L.push('Customers first seen in the first ' + meta.warmup.days + ' days are not counted as new (' + num(meta.carriedIn) + ' customers)');
    if (meta.multiCurrency) L.push('More than one currency: revenue figures use ' + meta.currency + ' orders only');
    L.push('Order history shows when customers came back. It cannot show what an email would have changed.');
    return L.join('\n');
  }

  // One row per customer with their zone. Built on the person's own device
  // and handed straight to them. Nothing is sent anywhere.
  function zonesCsv(report) {
    var rows = [['Email', 'Orders', 'First order', 'Last order', 'Days since last order', 'Total spent', 'Timing group', 'Timing zone']];
    var cs = report.customers || [];
    var m = report.markers;
    if (!m || !m.first) return toCsv(rows);
    var keys = ['window', 'due', 'late', 'lapsed'];
    for (var i = 0; i < cs.length; i++) {
      var c = cs[i], one = c.orders.length === 1;
      var zone = keys[zoneIndex(one ? m.first : m.repeat, c.daysSince)];
      rows.push([c.key, c.orders.length, isoDay(c.orders[0].ld), isoDay(c.orders[c.orders.length - 1].ld), c.daysSince,
        (Math.round(c.spent * 100) / 100).toFixed(2), one ? 'One order' : 'Repeat buyer', ZONE_NAMES[zone]]);
    }
    return toCsv(rows);
  }

  return {
    DAY: DAY, FLAG: FLAG, DEFAULTS: DEFAULTS, ZONE_NAMES: ZONE_NAMES,
    createCsvParser: createCsvParser, parseCsv: parseCsv, toCsv: toCsv, sniffDelimiter: sniffDelimiter,
    parseDate: parseDate, parseMoney: parseMoney, detectDayFirst: detectDayFirst,
    detectColumns: detectColumns, normHeader: normHeader, FIELD_NAMES: FIELD_NAMES,
    createIngest: createIngest,
    kaplanMeier: kaplanMeier, kmAt: kmAt, kmRange: kmRange, kmQuantile: kmQuantile, naiveQuantile: naiveQuantile,
    shareBy: shareBy, stillBack: stillBack, reliableDay: reliableDay,
    analyze: analyze, applyMarkers: applyMarkers, baseProduct: baseProduct, monthLabel: monthLabel, isoDay: isoDay, niceDay: niceDay,
    buildReviews: buildReviews, buildTest: buildTest, buildTakeaways: buildTakeaways,
    zoneRules: zoneRules, flowPlan: flowPlan, rebuyShown: rebuyShown, fillWords: fillWords, buildSummary: buildSummary, zonesCsv: zonesCsv,
    pct: pct, num: num, horizonWords: horizonWords, shareWords: shareWords
  };
});
