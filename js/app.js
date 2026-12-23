/*
 * Dynamx Timing Review - the page
 * Copyright (c) 2026 Stephen O'Prey (Dynamx). All rights reserved.
 * Not open source: see the LICENSE file for what you may and may not do.
 *
 * Three screens: home, working, report. The orders live in the backend
 * (a Web Worker where possible). This file asks it for a review and draws
 * the result. Moving a marker is worked out here, from the compact curve
 * the backend sends, so the page responds at once.
 */
(function () {
  'use strict';

  var E = window.TimingEngine, C = window.TimingCharts;
  var h = C.h, icon = C.icon, clear = C.clear;
  var $ = function (id) { return document.getElementById(id); };

  var LINKS = {
    booking: 'https://dynamx.mx/booking/?utm_source=timing-review&utm_medium=tool&utm_campaign=free_tools',
    audit: 'https://audit.dynamx.mx/?source=other'
  };
  var ZONE_HINT = { window: 'on schedule', due: 'slower than half', late: 'slower than most', lapsed: 'rarely return' };
  var SLIDERS = [
    { key: 'nudge', name: 'Nudge', min: 20, max: 65 },
    { key: 'winback', name: 'Winback', min: 66, max: 92 },
    { key: 'lapsed', name: 'Lapsed', min: 93, max: 99 }
  ];

  var state = {
    view: 'home', clock: 'first', homeClock: 'first',
    report: null, label: '', sample: false,
    settings: { subscriptions: 'setAside', excludeZero: true, mergeHours: 0, warmupDays: null, groupVariants: true, percentiles: [50, 80, 95] },
    yours: { nudge: '', winback: '' },
    cohortMetric: 'rate',
    file: null, load: null
  };
  var inClaude = !!(window.claude && window.claude.use);
  var EXAMPLE = JSON.parse($('example-dial').textContent);
  var parts = {};      // section updaters for the report on screen
  var resizeTimer = null;

  /* ------------------------------------------------------------ helpers */

  function int(x) { return Math.round(x).toLocaleString('en-US'); }
  function pct(x, d) { return E.pct(x, d); }
  function money(x, cur) {
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: x >= 100 ? 0 : 2 }).format(x); }
    catch (e) { return int(x); }
  }
  function megabytes(bytes) { return bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + ' MB'; }
  function clockOf(report, which) { return which === 'repeat' && !report.markers.repeatBorrowed ? report.repeat : report.first; }
  function markersOf(report, which) { return which === 'repeat' ? report.markers.repeat : report.markers.first; }

  function toast(message) {
    var old = document.querySelector('.toast');
    if (old) old.remove();
    var t = h('div', { class: 'toast', role: 'status', text: message });
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  }

  function copyText(text, button, done) {
    function ok() {
      if (button) {
        var label = button.querySelector('span');
        var was = label ? label.textContent : '';
        button.classList.add('done');
        if (label) label.textContent = 'Copied';
        setTimeout(function () { button.classList.remove('done'); if (label) label.textContent = was; }, 1600);
      } else toast(done || 'Copied');
    }
    function fallback() {
      var ta = h('textarea', { class: 'sr', 'aria-hidden': 'true' });
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); ok(); } catch (e) { toast('Copy did not work in this browser. Select the text and copy it by hand.'); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  }

  // Hand a file made on this device to the person.
  function saveFile(filename, text) {
    if (inClaude) {
      return window.claude.use('downloads').then(function (dl) {
        if (!dl) { toast('Saving files is not available in this view. Open the page in a browser tab.'); return; }
        return dl.save({ filename: filename, data: text }).then(function () { toast('Saved ' + filename); }, function (err) {
          if (!err || err.code !== 'declined') toast('The file could not be saved here.');
        });
      });
    }
    var url = URL.createObjectURL(new Blob([text], { type: /\.csv$/.test(filename) ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }));
    var a = h('a', { href: url, download: filename, class: 'sr' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast('Saved ' + filename);
    return Promise.resolve();
  }

  /* ------------------------------------------------------------ backend */

  var backend = (function () {
    var worker = null, core = null, pending = {}, seq = 0, listener = function () {};
    var ready;
    function useMain() { worker = null; core = window.TimingBackendCore(function (ev) { listener(ev); }); }
    try {
      worker = new Worker('js/backend.js');
      ready = new Promise(function (resolve) {
        var settled = false;
        function fallback() { if (settled) return; settled = true; try { worker.terminate(); } catch (e) { /* gone */ } useMain(); resolve(); }
        var timer = setTimeout(fallback, 5000);
        worker.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); clearTimeout(timer); fallback(); };
        worker.onmessage = function (e) {
          var m = e.data;
          if (m.ready) { if (!settled) { settled = true; clearTimeout(timer); resolve(); } return; }
          if (m.event) { listener(m.event); return; }
          var p = pending[m.id];
          if (!p) return;
          delete pending[m.id];
          if (m.ok) p.resolve(m.result);
          else { var err = new Error(m.error); err.code = m.code; p.reject(err); }
        };
      });
    } catch (e) { useMain(); ready = Promise.resolve(); }
    return {
      call: function (cmd, args) {
        return ready.then(function () {
          if (!worker) {
            // Let the screen draw its "working" state before the page does the sums itself.
            return new Promise(function (resolve) { setTimeout(resolve, 30); }).then(function () { return core[cmd](args || {}); });
          }
          return new Promise(function (resolve, reject) {
            var id = ++seq;
            pending[id] = { resolve: resolve, reject: reject };
            worker.postMessage({ id: id, cmd: cmd, args: args || {} });
          });
        });
      },
      onEvent: function (fn) { listener = fn; },
      mode: function () { return ready.then(function () { return worker ? 'worker' : 'page'; }); }
    };
  })();

  /* -------------------------------------------------------------- views */

  function show(view) {
    state.view = view;
    document.body.setAttribute('data-screen', view);
    $('home').hidden = view !== 'home';
    $('working').hidden = view !== 'working';
    $('report').hidden = view !== 'report';
    C.hideTip();
    window.scrollTo(0, 0);
    var title = view === 'home' ? $('home-title') : view === 'working' ? $('work-title') : $('report-title');
    if (title) title.focus({ preventScroll: true });
    document.title = view === 'report' ? (state.label ? state.label + ' · ' : '') + 'Dynamx Timing Review' : 'Dynamx Timing Review';
  }

  function setHash(name) {
    var want = name ? '#' + name : '';
    if (location.hash === want) return;
    try { history.replaceState(null, '', want || location.pathname + location.search); } catch (e) { location.hash = name || 'home'; }
  }

  function goHome() {
    state.report = null; parts = {};
    clear($('report'));
    setHash('');
    show('home');
  }

  function working(title, detail) {
    $('work-title').textContent = title;
    $('work-detail').textContent = detail || 'Nothing is uploaded.';
    $('work-meter').className = 'meter busy';
    $('work-meter').firstElementChild.style.removeProperty('width');
    $('work-meter').hidden = false;
    $('work-error').hidden = true;
    $('work-back').hidden = true;
    show('working');
  }

  function showError(err) {
    var known = { binary: 'That is not a CSV file', norows: 'No orders found in that file', columns: 'The review could not find the columns it needs', nodates: 'The dates could not be read', empty: 'That file is empty' };
    $('work-title').textContent = 'That file did not work';
    $('work-detail').textContent = '';
    $('work-meter').hidden = true;
    $('work-error-title').textContent = known[err && err.code] || 'Something went wrong while reading the file';
    $('work-error-text').textContent = (err && err.message) || 'Try exporting the orders again as CSV.';
    $('work-error').hidden = false;
    $('work-back').hidden = false;
    show('working');
  }

  backend.onEvent(function (ev) {
    if (ev.type !== 'progress' || state.view !== 'working') return;
    var meter = $('work-meter');
    if (ev.phase === 'read') {
      meter.className = 'meter';
      meter.firstElementChild.style.setProperty('width', Math.round(100 * ev.bytes / Math.max(1, ev.total)) + '%');
      $('work-detail').textContent = megabytes(ev.bytes) + ' of ' + megabytes(ev.total) + ' read · ' + int(ev.rows) + ' rows · nothing is uploaded';
    } else {
      meter.className = 'meter busy';
      meter.firstElementChild.style.removeProperty('width');
      $('work-title').textContent = 'Working out the timing';
      $('work-detail').textContent = int(ev.rows) + ' rows read. Following each customer from order to order.';
    }
  });

  /* ------------------------------------------------------- getting data */

  // In a worker the example is worked out quietly after the page loads, so it opens at once.
  var prewarm = null;
  var EXAMPLE_SETTINGS = { subscriptions: 'setAside', excludeZero: true, mergeHours: 0, warmupDays: null, groupVariants: true, percentiles: [50, 80, 95] };

  function openExample() {
    state.settings = Object.assign({}, EXAMPLE_SETTINGS, { percentiles: [50, 80, 95] });
    var ready = prewarm;
    prewarm = null;
    if (!ready) {
      working('Opening the example store', 'Example Botanicals is fictional. Its orders are invented on your device.');
      ready = backend.call('sample', { settings: state.settings });
    }
    ready.then(function (res) { setReport(res); setHash('example'); }, showError);
  }

  function chooseFile(file) {
    if (!file) return;
    state.file = file;
    working('Reading your orders', file.name + ' · ' + megabytes(file.size) + ' · nothing is uploaded');
    backend.call('inspect', { file: file }).then(function (info) {
      if (info.format === 'shopify' && !info.missing.length) startLoad({});
      else openColumns(info);
    }, showError);
  }

  function startLoad(choice) {
    state.load = choice;
    working('Reading your orders', state.file.name + ' · ' + megabytes(state.file.size) + ' · nothing is uploaded');
    var settings = Object.assign({}, state.settings, { warmupDays: null, percentiles: [50, 80, 95] });
    state.settings = settings;
    backend.call('load', { file: state.file, mapping: choice.mapping, format: choice.format, dayFirst: choice.dayFirst, settings: settings })
      .then(function (res) { setReport(res); setHash('review'); }, showError);
  }

  function openColumns(info) {
    var dlg = $('columns');
    var fields = ['date', 'customer', 'orderId', 'total', 'product', 'status'];
    fields.forEach(function (f) {
      var sel = clear($('map-' + f));
      var required = f === 'date' || f === 'customer';
      sel.appendChild(h('option', { value: '-1', text: required ? 'Choose a column' : 'Not in this file' }));
      info.header.forEach(function (name, i) {
        var o = h('option', { value: String(i), text: name || 'Column ' + (i + 1) });
        if (info.map[f] === i) o.selected = true;
        sel.appendChild(o);
      });
    });
    $('map-dayfirst').value = info.dayFirst === true ? 'true' : info.dayFirst === false ? 'false' : 'auto';
    $('columns-intro').textContent = info.missing.length
      ? 'The review could not find ' + (info.missing.length === 2 ? 'the order date or the customer column' : info.missing[0] === 'date' ? 'the order date column' : 'the customer column') + ' in ' + info.name + '. Tell it which column is which.'
      : info.name + ' is not a Shopify export, so check the review has matched the columns correctly.';
    $('columns-sample').textContent = info.datesAmbiguous
      ? 'Dates such as ' + (info.sampleRow[info.map.date] || '03/04/2026') + ' could be read two ways. Say which way round they are.'
      : 'First row: ' + info.sampleRow.filter(Boolean).slice(0, 6).join(' · ');
    dlg._info = info;
    show('home');
    dlg.showModal();
  }

  $('columns-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var info = $('columns')._info;
    var map = Object.assign({}, info.map);
    ['date', 'customer', 'orderId', 'total', 'product', 'status'].forEach(function (f) { map[f] = parseInt($('map-' + f).value, 10); });
    if (map.date < 0 || map.customer < 0) { toast('Choose the order date and the customer column.'); return; }
    var df = $('map-dayfirst').value;
    $('columns').close();
    startLoad({ mapping: map, format: 'generic', dayFirst: df === 'auto' ? undefined : df === 'true' });
  });

  function reanalyse() {
    var el = $('report');
    el.classList.add('busy');
    backend.call('settings', { settings: state.settings }).then(function (res) {
      el.classList.remove('busy');
      setReport({ report: res.report, label: state.label, sample: state.sample }, true);
    }, function (err) { el.classList.remove('busy'); toast((err && err.message) || 'That change did not work.'); });
  }

  function setReport(res, keepScroll) {
    state.report = res.report; state.label = res.label; state.sample = !!res.sample;
    state.settings.percentiles = res.report.settings.percentiles.slice();
    var top = window.scrollY;
    renderReport();
    if (keepScroll) { state.view = 'report'; window.scrollTo(0, top); }
    else show('report');
  }

  /* ---------------------------------------------------------- home dial */

  function dialData(src, which, pcs, animate) {
    var half = E.shareWords(pcs[0], true);
    return {
      animate: !!animate,
      horizon: src.horizon, nudge: src.nudge, winback: src.winback, lapsed: src.lapsed, weeks: src.weeks,
      line: which === 'first' ? half + ' are back by' : half + ' reorder by',
      value: 'Day ' + src.nudge,
      caption: pct(src.ever, 0) + ' reorder in ' + E.horizonWords(src.horizon),
      label: (which === 'first' ? 'After a first order: ' : 'After a repeat order: ') + half.toLowerCase() + ' of the next orders arrive by day ' + src.nudge +
        ', ' + pcs[1] + '% by day ' + src.winback + ' and ' + pcs[2] + '% by day ' + src.lapsed + '. ' + pct(src.ever, 0) + ' reorder within ' + E.horizonWords(src.horizon) + '.'
    };
  }

  function legend(src) {
    return h('div', { class: 'legend' },
      // Each dot is the colour the ring takes from that day on.
      h('div', null, h('span', null, h('i', { class: 'k2' }), 'Nudge'), h('strong', { text: 'Day ' + src.nudge })),
      h('div', null, h('span', null, h('i', { class: 'k3' }), 'Winback'), h('strong', { text: 'Day ' + src.winback })),
      h('div', null, h('span', null, h('i', { class: 'k4' }), 'Lapsed'), h('strong', { text: 'Day ' + src.lapsed })));
  }

  function drawHome() {
    var src = EXAMPLE[state.homeClock];
    var box = clear($('home-dial'));
    var d = h('div');
    box.appendChild(d);
    C.dial(d, dialData(src, state.homeClock, EXAMPLE.percentiles, true));
    box.appendChild(legend(src));
    Array.prototype.forEach.call($('home-tabs').children, function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-clock') === state.homeClock)); });
  }

  /* -------------------------------------------------------------- report */

  function tabs(label, options, current, onPick) {
    var box = h('div', { class: 'tabs', role: 'group', 'aria-label': label });
    options.forEach(function (o) {
      box.appendChild(h('button', { type: 'button', 'aria-pressed': String(o[0] === current), text: o[1], on: { click: function () { onPick(o[0]); } } }));
    });
    box._set = function (value) { Array.prototype.forEach.call(box.children, function (b, i) { b.setAttribute('aria-pressed', String(options[i][0] === value)); }); };
    return box;
  }

  function setClock(which) {
    state.clock = which;
    if (parts.top) parts.top(true);
    if (parts.curve) parts.curve();
  }

  function onMarkers() {
    state.report.settings.percentiles = state.settings.percentiles.slice();
    E.applyMarkers(state.report);
    ['top', 'reviews', 'curve', 'flows', 'zones', 'test'].forEach(function (k) { if (parts[k]) parts[k](); });
  }

  function renderReport() {
    var r = state.report, meta = r.meta, root = clear($('report'));
    parts = {};
    var has = !!r.markers.first;
    if (state.clock === 'repeat' && r.markers.repeatBorrowed) state.clock = 'first';

    // ---- header
    root.appendChild(h('div', { class: 'reporthead' },
      h('button', { class: 'quiet', type: 'button', on: { click: goHome } }, icon('back'), state.sample ? 'Back to start' : 'Start again'),
      h('div', { class: 'group' },
        state.sample ? h('button', { class: 'quiet', type: 'button', on: { click: downloadExample } }, icon('down'), 'Example CSV') : null,
        has ? h('button', { class: 'quiet', type: 'button', on: { click: function () { copyText(E.buildSummary(r, state.label + (state.sample ? ' (fictional)' : '')), null, 'Summary copied. It holds totals only, no customer details.'); } } }, icon('copy'), 'Copy summary') : null,
        inClaude ? null : h('button', { class: 'solid', type: 'button', on: { click: function () { window.print(); } } }, icon('print'), 'Print or save PDF'))));

    root.appendChild(h('div', { class: 'titleblock' },
      h('div', null,
        h('div', { class: 'eyebrow dot', text: state.label || 'Your store' }),
        h('h1', { id: 'report-title', tabindex: '-1' }, 'Your timing ', h('em', { text: 'review.' }))),
      h('div', { class: 'meta' },
        h('div', { text: E.niceDay(meta.startDay) + ' to ' + E.niceDay(meta.endDay) }),
        h('div', { text: int(meta.ordersRead) + ' orders' + (meta.currency ? ' · ' + meta.currency : '') }),
        h('div', null, h('span', { class: 'pill', text: state.sample ? 'Fictional store' : 'Private · on this device' })))));

    if (!has) { root.appendChild(notEnough(r)); root.appendChild(notesBlock(r)); root.appendChild(nextBlock()); return; }
    if (r.first.status === 'thin') {
      root.appendChild(h('div', { class: 'thin' }, h('strong', { text: 'Thin data: ' + int(r.first.events) + ' second orders.' }),
        'The days below are a rough guide. They firm up as more customers reorder.'));
    }

    root.appendChild(topBlock(r));
    root.appendChild(reviewsBlock(r));
    root.appendChild(curveBlock(r));
    root.appendChild(flowsBlock(r));
    root.appendChild(zonesBlock(r));
    if (r.cohorts.rows.length > 1) root.appendChild(cohortsBlock(r));
    if (r.products.first.length || r.products.rebuy.length) root.appendChild(productsBlock(r));
    root.appendChild(testBlock(r));
    root.appendChild(notesBlock(r));
    root.appendChild(nextBlock());
  }

  function notEnough(r) {
    return h('div', { class: 'thin' },
      h('strong', { text: 'Not enough second orders to read timing yet.' }),
      'The review needs at least 10 customers with a second order and about 45 days of history. This file has ' +
      int(r.first.events) + (r.first.events === 1 ? ' customer' : ' customers') + ' with a second order across ' + int(r.meta.spanDays) + ' days. Export a longer period and try again.');
  }

  // ---- dial, headline figures, and the simple-counting comparison
  function topBlock(r) {
    var dialBox = h('div'), legendBox = h('div'), note = h('p', { class: 'chartnote' });
    var tb = tabs('Choose clock', [['first', 'After a first order'], ['repeat', 'After a repeat order']], state.clock, setClock);
    if (r.markers.repeatBorrowed) tb.lastElementChild.disabled = true;
    var tiles = h('div', { class: 'paper tiles' });
    var finding = h('div', { class: 'paper finding' });

    parts.top = function (animate) {
      var which = state.clock, clock = clockOf(r, which), m = markersOf(r, which), pcs = r.settings.percentiles;
      var src = { horizon: m.horizon, nudge: m.nudge, winback: m.winback, lapsed: m.lapsed, ever: clock.everWithin, weeks: clock.weeks.map(function (w) { return w.share; }) };
      C.dial(dialBox, dialData(src, which, pcs, animate === true));
      clear(legendBox).appendChild(legend(src));
      note.textContent = which === 'first'
        ? 'Second orders within ' + m.horizon + ' days of a first order · ' + int(clock.n) + ' customers followed'
        : 'Next orders within ' + m.horizon + ' days of a repeat order · ' + int(clock.n) + ' gaps followed';
      tb._set(which);

      var f = r.first, mf = r.markers.first, hw = E.horizonWords(mf.horizon);
      clear(tiles);
      [['Reorder within ' + hw, pct(f.everWithin, 0), 'estimate · range ' + pct(f.everRange[0], 1) + ' to ' + pct(f.everRange[1], 1)],
        ['Reordered so far', pct(f.observedShare, 0), int(f.events) + ' of ' + int(f.n) + ' customers'],
        ['Busiest week', f.peakWeek ? 'Day ' + f.peakWeek.from + ' to ' + f.peakWeek.to : 'n/a', f.peakWeek ? pct(f.peakWeek.share, 0) + ' of second orders' : ''],
        ['Customers reviewed', int(r.meta.customers), int(r.meta.ordersUsed) + ' orders used']
      ].forEach(function (t) { tiles.appendChild(h('div', { class: 'tile' }, h('span', { text: t[0] }), h('strong', { text: t[1] }), h('small', { text: t[2] }))); });

      clear(finding);
      var naive = mf.naive[1], adj = mf.winback, differs = naive !== null && Math.abs(adj - naive) >= 3;
      var widest = Math.max(adj, naive || 0, 1);
      finding.appendChild(h('div', { class: 'spark' }, icon('spark')));
      finding.appendChild(h('div', { style: { 'min-width': '0', flex: '1' } },
        h('h3', { text: differs ? 'Simple counting reads ' + (naive < adj ? 'early' : 'late') + '.' : 'Simple counting agrees here.' }),
        h('p', { text: r.takeaways.method }),
        naive === null ? null : h('div', { class: 'pair' },
          h('span', { text: 'Gaps seen so far' }), h('div', { class: 'track' }, h('i', { style: { width: (100 * naive / widest).toFixed(1) + '%' } })), h('b', { text: 'Day ' + naive }),
          h('span', { text: 'Allowing for time' }), h('div', { class: 'track' }, h('i', { class: 'strong', style: { width: (100 * adj / widest).toFixed(1) + '%' } })), h('b', { text: 'Day ' + adj }))));
    };
    parts.top(true);

    return h('div', { class: 'top' },
      h('div', { class: 'panel' }, tb, dialBox, legendBox, note),
      h('div', { class: 'side' }, tiles, finding));
  }

  // ---- what to review first
  function reviewsBlock(r) {
    var grid = h('div', { class: 'reviews' });
    parts.reviews = function () {
      clear(grid);
      r.reviews.forEach(function (rv, i) {
        grid.appendChild(h('article', { class: 'paper review' },
          h('span', { class: 'tag', text: 'Review 0' + (i + 1) }),
          h('h3', { text: rv.title }),
          h('p', { text: rv.finding }),
          h('div', { class: 'do' }, h('p', { text: rv.check }))));
      });
    };
    parts.reviews();
    return h('section', { class: 'block' }, h('div', { class: 'blockhead' }, h('h2', { text: 'What to review first' })), grid);
  }

  // ---- the curve, the markers, and your own delays
  function curveBlock(r) {
    var lead = h('p'), figTitle = h('h3'), chart = h('div'), tableBox = h('div', { class: 'tablewrap' });
    var tb = tabs('Choose clock', [['first', 'After a first order'], ['repeat', 'After a repeat order']], state.clock, setClock);
    if (r.markers.repeatBorrowed) tb.lastElementChild.disabled = true;
    var outs = {}, yourText = { nudge: h('p'), winback: h('p') };

    var controls = h('div', { class: 'controls' });
    SLIDERS.forEach(function (sl, i) {
      var input = h('input', { type: 'range', id: 'mark-' + sl.key, min: sl.min, max: sl.max, step: 1, value: state.settings.percentiles[i] });
      var lab = h('span'), out = h('output', { for: 'mark-' + sl.key });
      outs[sl.key] = { lab: lab, out: out, input: input };
      input.addEventListener('input', function () { state.settings.percentiles[i] = +input.value; onMarkers(); });
      controls.appendChild(h('div', { class: 'control' }, h('label', { for: 'mark-' + sl.key }, sl.name, lab), input, out));
    });

    function yourField(key, label) {
      var input = h('input', { type: 'number', id: 'your-' + key, min: 0, max: 730, step: 1, inputmode: 'numeric', placeholder: 'e.g. ' + (key === 'nudge' ? '14' : '90'), value: state.yours[key] });
      input.addEventListener('input', function () { state.yours[key] = input.value; parts.curve(); });
      return h('div', null, h('label', { for: 'your-' + key, text: label }), h('div', { class: 'field' }, input, h('span', { text: 'days after the order' })), yourText[key]);
    }
    var yours = h('div', { class: 'yours' }, h('h3', { text: 'Compare your current delays' }),
      yourField('nudge', 'Last post-purchase email goes out on'), yourField('winback', 'Winback starts on'));

    function yourDay(key) { var v = parseInt(state.yours[key], 10); return isNaN(v) || v < 0 ? null : v; }

    function draw() {
      var which = state.clock, clock = clockOf(r, which), m = markersOf(r, which), km = clock.km, H = m.horizon, pcs = r.settings.percentiles;
      var noun = which === 'first' ? 'second orders' : 'next orders';
      tb._set(which);
      lead.textContent = which === 'first' ? r.takeaways.curve : r.takeaways.later || r.takeaways.curve;
      figTitle.textContent = which === 'first' ? 'Share of customers who have placed a second order, by day since the first' : 'Share of repeat buyers who have ordered again, by day since their last order';
      var marks = [
        { day: m.nudge, label: 'Nudge · day ' + m.nudge, short: 'Nudge ' + m.nudge },
        { day: m.winback, label: 'Winback · day ' + m.winback, short: 'Winback ' + m.winback },
        { day: m.lapsed, label: 'Lapsed · day ' + m.lapsed, short: 'Lapsed ' + m.lapsed }];
      var yn = yourDay('nudge'), yw = yourDay('winback');
      if (yn !== null && yn <= H) marks.push({ day: yn, label: 'Your last email · day ' + yn, short: 'Yours ' + yn, mine: true });
      if (yw !== null && yw <= H) marks.push({ day: yw, label: 'Your winback · day ' + yw, short: 'Yours ' + yw, mine: true });
      C.curve(chart, {
        km: km, horizon: H, weeks: clock.weeks, peak: clock.peakWeek, markers: marks,
        endLabel: pct(clock.everWithin, 0) + ' within ' + E.horizonWords(H),
        peakLabel: clock.peakWeek ? 'Busiest week · day ' + clock.peakWeek.from + ' to ' + clock.peakWeek.to : '',
        xTitle: which === 'first' ? 'Days since the first order' : 'Days since the last order',
        barsTitle: 'Share of ' + noun + ' arriving each week',
        tipHave: which === 'first' ? 'of customers have reordered' : 'of repeat buyers have ordered again',
        tipShare: 'of ' + noun + ' are in', tipWeek: 'of ' + noun + ' arrive this week',
        aria: figTitle.textContent + '. ' + lead.textContent + ' Use the left and right arrow keys to read the curve day by day.'
      });

      SLIDERS.forEach(function (sl, i) {
        outs[sl.key].lab.textContent = 'when ' + pcs[i] + '% are in';
        clear(outs[sl.key].out).appendChild(h('b', { text: 'Day ' + m[sl.key] }));
        if (+outs[sl.key].input.value !== pcs[i]) outs[sl.key].input.value = pcs[i];
        outs[sl.key].input.setAttribute('aria-valuetext', pcs[i] + '% of ' + noun + ' in, day ' + m[sl.key]);
      });

      // table view of the same curve
      var days = [0, 7, 14, 30, 45, 60, 90, 120, 180, 270, 365, m.nudge, m.winback, m.lapsed].filter(function (d, i2, a) { return d <= H && a.indexOf(d) === i2; }).sort(function (a, b) { return a - b; });
      var tbody = h('tbody');
      days.forEach(function (d) {
        var tag = d === m.nudge ? ' · nudge' : d === m.winback ? ' · winback' : d === m.lapsed ? ' · lapsed' : '';
        tbody.appendChild(h('tr', null, h('th', { scope: 'row', text: 'Day ' + d + tag }), h('td', { text: pct(km.F[d], 1) }),
          h('td', { text: pct(km.lo[d], 1) + ' to ' + pct(km.hi[d], 1) }), h('td', { text: pct(E.shareBy(km, d, H), 0) })));
      });
      clear(tableBox).appendChild(h('table', null,
        h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Day' }), h('th', { scope: 'col', text: 'Have reordered' }), h('th', { scope: 'col', text: '95% range' }), h('th', { scope: 'col', text: 'Share of ' + noun + ' in' }))), tbody));

      // your own delays, in words, on whichever clock is showing
      function say(node, bits) { clear(node); bits.forEach(function (b) { node.appendChild(typeof b === 'string' ? document.createTextNode(b) : h('b', { text: b[0] })); }); }
      if (yn === null) say(yourText.nudge, ['Enter a day to see how much of the comeback window comes after your last email.']);
      else {
        var inBy = E.shareBy(km, yn, H);
        say(yourText.nudge, ['By day ' + yn + ', ', [pct(inBy, 0)], ' of ' + noun + ' have arrived. The other ', [pct(1 - inBy, 0)], ' come later' + (yn < m.nudge ? ', after your emails have stopped.' : '.')]);
      }
      if (yw === null) say(yourText.winback, ['Enter a day to see how many ' + noun + ' are still to come when your winback starts.']);
      else {
        var before = E.shareBy(km, yw, H), sb = E.stillBack(km, yw, H);
        if (yw < m.winback) say(yourText.winback, ['On day ' + yw + ', ', [pct(1 - before, 0)], ' of ' + noun + ' are still to come. About ', [pct(sb, 0)], ' of customers who reach that day reorder anyway, so an offer here pays some of them to do what they were going to do.']);
        else if (yw === m.winback) say(yourText.winback, ['Day ' + yw + ' is the winback marker: ', [pct(before, 0)], ' of ' + noun + ' are in.']);
        else say(yourText.winback, ['By day ' + yw + ', ', [pct(before, 0)], ' of ' + noun + ' are in. Customers wait ', [String(yw - m.winback) + ' days'], ' past day ' + m.winback + ' before they hear from you.']);
      }
    }
    parts.curve = draw;

    var card = h('div', { class: 'paper' }, figTitle, chart,
      h('details', { class: 'more' }, h('summary', { text: 'View as a table' }), tableBox),
      controls, yours);
    var block = h('section', { class: 'block' },
      h('div', { class: 'blockhead' }, h('div', null, h('h2', { text: 'When the next order arrives' }), lead), tb), card);
    // The chart is drawn to the width it is given, so draw once it is on the page.
    requestAnimationFrame(draw);
    return block;
  }

  // ---- the marker days as Klaviyo flow settings
  function flowsBlock(r) {
    var grid = h('div', { class: 'flows' });
    parts.flows = function () {
      clear(grid);
      E.flowPlan(r).forEach(function (f) {
        var btn = h('button', { class: 'copy', type: 'button', 'aria-label': 'Copy the settings for the ' + f.title.toLowerCase() }, icon('copy'), h('span', { text: 'Copy' }));
        btn.addEventListener('click', function () { copyText(f.text, btn); });
        var dl = h('dl', null, h('dt', { text: 'Trigger' }), h('dd', { text: f.trigger }), h('dt', { text: 'Flow filters' }));
        f.filters.forEach(function (rule, i) { dl.appendChild(h('dd', { class: i ? 'and' : null, text: rule })); });
        var ol = h('ol');
        f.steps.forEach(function (st) { ol.appendChild(h('li', null, h('small', { text: 'Wait until' }), h('b', { text: 'Day ' + st.day }), h('span', { text: st.what }))); });
        grid.appendChild(h('div', { class: 'paper flow' }, h('h3', null, f.title, btn), dl, ol));
      });
    };
    parts.flows();
    return h('section', { class: 'block' },
      h('div', { class: 'blockhead' }, h('div', null, h('h2', { text: 'Delays to try in Klaviyo' }),
        h('p', { text: 'Your marker days, written as flow settings. Days count from the order that triggers the flow. These are starting points to test, not rules.' }))),
      grid);
  }

  // ---- where every customer sits today, and the Klaviyo rules for each zone
  function zonesBlock(r) {
    var grid = h('div', { class: 'zones' });
    parts.zones = function () {
      // On a phone the rules start folded away, so the four zones fit on a screen.
      var wide = !window.matchMedia || window.matchMedia('(min-width: 681px)').matches;
      clear(grid);
      [['oneTime', 'One order', r.zones.oneTimeTotal, r.markers.first], ['repeat', 'Two or more orders', r.zones.repeatTotal, r.markers.repeat]].forEach(function (g) {
        var zs = r.zones[g[0]], total = Math.max(1, g[2]);
        var bar = h('div', { class: 'segbar', role: 'img', 'aria-label': g[1] + ': ' + zs.map(function (z) { return E.ZONE_NAMES[z.key] + ' ' + int(z.customers); }).join(', ') });
        var list = h('div', { class: 'zonelist' });
        zs.forEach(function (z, i) {
          var share = z.customers / total;
          var seg = h('div', { class: 'z' + (i + 1), tabindex: '0', style: { width: (share * 100).toFixed(2) + '%' }, text: share >= 0.09 ? pct(share, 0) : '' });
          C.describe(seg, function () { return [E.ZONE_NAMES[z.key], [int(z.customers), 'customers'], [pct(share, 0), 'of this group'], [int(z.expectedBack), 'still expected back']]; });
          if (z.customers) bar.appendChild(seg);
          var rules = E.zoneRules(g[0], z);
          var btn = h('button', { class: 'copy', type: 'button', 'aria-label': 'Copy the Klaviyo rules for ' + E.ZONE_NAMES[z.key] }, icon('copy'), h('span', { text: 'Copy' }));
          btn.addEventListener('click', function () { copyText(rules.join('\nAND '), btn); });
          var ol = h('ol');
          rules.forEach(function (rule) { ol.appendChild(h('li', { text: rule })); });
          list.appendChild(h('div', { class: 'zone' },
            h('div', { class: 'key' }, h('i', { class: 'z' + (i + 1) })),
            h('div', null, h('strong', { text: E.ZONE_NAMES[z.key] }), h('span', { class: 'days', text: 'day ' + z.from + (z.to === null ? ' onwards' : ' to ' + z.to) + ' · ' + ZONE_HINT[z.key] })),
            h('div', { class: 'count', text: int(z.customers) }),
            h('div', { class: 'back', text: z.customers ? (Math.round(z.expectedBack) < 1 ? 'Almost none' : 'About ' + int(z.expectedBack)) + ' still expected back (' + pct(z.expectedBack / z.customers, z.expectedBack / z.customers < 0.1 ? 1 : 0) + ')' : 'Nobody here today' }),
            h('details', { class: 'rulesbox', open: wide }, h('summary', { text: 'Klaviyo segment rules' }), h('div', { class: 'rules' }, ol, btn))));
        });
        grid.appendChild(h('div', { class: 'paper zonecard' },
          h('h3', null, g[1], h('span', { text: int(g[2]) + ' customers' })), bar, list));
      });
    };
    parts.zones();
    // Keep each box as the person left it when a marker moves.
    var redraw = parts.zones;
    parts.zones = function () {
      var was = Array.prototype.map.call(grid.querySelectorAll('details.rulesbox'), function (d) { return d.open; });
      redraw();
      Array.prototype.forEach.call(grid.querySelectorAll('details.rulesbox'), function (d, i) { if (was[i] !== undefined) d.open = was[i]; });
    };

    var csv = h('button', { class: 'quiet', type: 'button' }, icon('down'), 'Customers by zone (CSV)');
    csv.addEventListener('click', function () {
      csv.disabled = true;
      backend.call('zonesCsv', { percentiles: state.settings.percentiles }).then(function (res) {
        csv.disabled = false;
        return saveFile('timing-zones-' + E.isoDay(r.meta.endDay) + '.csv', res.csv);
      }, function () { csv.disabled = false; toast('The file could not be made.'); });
    });

    return h('section', { class: 'block' },
      h('div', { class: 'blockhead' }, h('div', null, h('h2', { text: 'Where customers are today' }),
        h('p', { text: 'Every customer sits in one zone, by days since their last order on ' + E.niceDay(r.meta.endDay) + '. The days come from your markers. Build each zone as a Klaviyo segment with the rules shown.' }))),
      grid,
      h('div', { class: 'afterzones' },
        h('p', { text: 'Still expected back is how many customers at that point went on to reorder in the past. That history includes whatever emails you were already sending.' }), csv));
  }

  // ---- month by month
  function cohortsBlock(r) {
    var box = h('div', { class: 'tablewrap' }), lead = r.takeaways.cohorts;
    var ramp = ['#e8f8fc', '#c3e6f1', '#93cfe3', '#5fb2cf', '#3492b3', '#1a6884', '#123f52'];
    var caption = h('span'), FEW = 20, anyFew = false;
    var fewKey = h('span', { class: 'fewkey', hidden: true }, h('span', { class: 'few' }), h('span', { text: 'Fewer than ' + FEW + ' customers: too few to compare.' }));
    function draw() {
      anyFew = false;
      var metric = state.cohortMetric, rows = r.cohorts.shown, wins = r.cohorts.windows;
      var each = r.cohorts.period === 'quarter' ? 'quarter' : 'month';
      caption.textContent = (metric === 'rate'
        ? 'Share of each ' + each + '’s new customers with a second order inside the window.'
        : 'Average spend per new customer inside the window, first order included.') +
        (each === 'quarter' ? ' Grouped by quarter: single months hold too few new customers to compare.' : '');
      var key = metric === 'rate' ? 'rate' : 'revenue';
      // Colour compares months within a column: that is the question the table answers.
      // A column that barely moves is not stretched to look dramatic.
      var cols = wins.map(function (w, wi) {
        var lo = Infinity, hi = -Infinity;
        rows.forEach(function (row) { var v = row[key][wi]; if (v !== null && row.n >= FEW) { if (v < lo) lo = v; if (v > hi) hi = v; } });
        var range = Math.max(hi - lo, 0.25 * hi);
        return { base: hi - range, range: range };
      });
      var thead = h('tr', null, h('th', { scope: 'col', text: 'First order' }), h('th', { scope: 'col', text: 'Customers' }));
      wins.forEach(function (w) { thead.appendChild(h('th', { scope: 'col', text: w + ' days' })); });
      var tbody = h('tbody');
      rows.forEach(function (row) {
        var tr = h('tr', null, h('th', { scope: 'row', text: row.label }), h('td', { text: int(row.n) }));
        row[key].forEach(function (v, wi) {
          if (v === null) { tr.appendChild(h('td', { class: 'cell' }, h('span', { class: 'none', title: 'Not enough time has passed for this ' + each, text: '–' }))); return; }
          var shown = metric === 'rate' ? pct(v, v < 0.1 ? 1 : 0) : money(v, r.meta.currency);
          // A handful of customers can swing from 0% to 60% on one order: show the figure, not a colour.
          if (row.n < FEW) { tr.appendChild(h('td', { class: 'cell' }, h('span', { class: 'few', title: 'Fewer than ' + FEW + ' customers: too few to compare', text: shown }))); anyFew = true; return; }
          var t = cols[wi].range > 0 ? Math.max(0, Math.min(1, (v - cols[wi].base) / cols[wi].range)) : 0;
          var idx = Math.min(ramp.length - 1, Math.floor(t * ramp.length));
          tr.appendChild(h('td', { class: 'cell' }, h('span', { style: { background: ramp[idx], color: idx >= 4 ? '#fff' : '#102d3a' }, text: shown })));
        });
        tbody.appendChild(tr);
      });
      clear(box).appendChild(h('table', { class: 'heat' }, h('thead', null, thead), tbody));
      fewKey.hidden = !anyFew;
      mt._set(metric);
    }
    var mt = tabs('Choose measure', [['rate', 'Reorder rate'], ['revenue', 'Revenue per customer']], state.cohortMetric, function (v) { state.cohortMetric = v; draw(); });
    if (!r.meta.hasTotals) mt.lastElementChild.disabled = true;
    draw();
    return h('section', { class: 'block' },
      h('div', { class: 'blockhead' }, h('div', null, h('h2', { text: 'Is it changing?' }), lead ? h('p', { text: lead }) : null), mt),
      h('div', { class: 'paper' }, h('p', { class: 'fine', style: { 'margin-bottom': '12px' } }, caption), box,
        h('div', { class: 'scale' }, h('span', { text: 'Lower' }), h('span', { class: 'ramp' }), h('span', { text: 'Higher, compared down each column' }), h('span', { class: 'none' }),
          h('span', { text: 'Not enough time yet. A cell fills in once every customer from that ' + (r.cohorts.period === 'quarter' ? 'quarter' : 'month') + ' has had the full window.' }), fewKey)));
  }

  // ---- products: what the first order was, and what gets bought again
  function productsBlock(r) {
    var p = r.products, cards = [];
    if (p.first.length) {
      var rows = p.first.filter(function (x) { return x.rate !== null; }).slice(0, 12);
      var max = 0.05;
      rows.forEach(function (x) { if (x.rate > max) max = x.rate; });
      if (p.storeRate > max) max = p.storeRate;
      max = Math.ceil(max * 20) / 20;
      var list = h('div', { class: 'rows' }, h('div', { class: 'rowhead' }, h('span', { text: 'First order includes' }), h('span', { text: 'Reorder within ' + p.window + ' days' }), h('span', { text: '' })));
      rows.forEach(function (x) {
        var next = x.againShare !== null && (!x.next || x.againShare >= x.next.share) ? 'next: the same again (' + pct(x.againShare, 0) + ')' : x.next ? 'next: ' + x.next.name + ' (' + pct(x.next.share, 0) + ')' : '';
        var track = h('div', { class: 'bartrack', tabindex: '0' }, h('div', { class: 'fill', style: { width: (100 * x.rate / max).toFixed(1) + '%' } }),
          p.storeRate !== null ? h('div', { class: 'avg', style: { left: (100 * p.storeRate / max).toFixed(1) + '%' } }) : null);
        C.describe(track, function () {
          return [x.name, [pct(x.rate, 1), 'reorder within ' + p.window + ' days'], [int(x.customers), 'customers started here'],
            x.typicalDay !== null ? ['Day ' + x.typicalDay, 'half of their second orders are in'] : 'Too few second orders to time'];
        });
        list.appendChild(h('div', { class: 'row' },
          h('div', { class: 'name' }, x.name, h('small', { text: int(x.customers) + ' customers' + (next ? ' · ' + next : '') })), track, h('div', { class: 'fig', text: pct(x.rate, 0) })));
      });
      list.appendChild(h('div', { class: 'axisrow' }, h('span'), h('div', { class: 'ticks' }, h('span', { style: { left: '0' }, text: '0%' }), h('span', { style: { left: '50%' }, text: pct(max / 2, 0) }), h('span', { style: { left: '100%' }, text: pct(max, 0) })), h('span')));
      cards.push(h('div', { class: 'paper first' }, h('h3', { text: 'The first purchase' }),
        r.takeaways.products ? h('p', { class: 'fine', style: { 'margin-top': '8px' }, text: r.takeaways.products }) : null, list,
        h('div', { class: 'keyline' }, h('span', null, h('i', { class: 'kbar' }), 'Reordered within ' + p.window + ' days'),
          p.storeRate !== null ? h('span', null, h('i', { class: 'kavg' }), 'Store average ' + pct(p.storeRate, 0)) : null)));
    }
    if (p.rebuy.length) {
      var rr = E.rebuyShown(p), maxDay = 30;
      rr.forEach(function (x) { if (x.p75 > maxDay) maxDay = x.p75; });
      maxDay = Math.ceil(maxDay * 1.08 / 30) * 30;
      var list2 = h('div', { class: 'rows' }, h('div', { class: 'rowhead' }, h('span', { text: 'Bought again' }), h('span', { text: 'Days between purchases' }), h('span', { text: 'Half by' })));
      rr.forEach(function (x) {
        var track = h('div', { class: 'bartrack', tabindex: '0' },
          h('div', { class: 'range', style: { left: (100 * x.p25 / maxDay).toFixed(1) + '%', width: Math.max(1, 100 * (x.p75 - x.p25) / maxDay).toFixed(1) + '%' } }),
          h('div', { class: 'mid', style: { left: (100 * x.p50 / maxDay).toFixed(1) + '%' } }));
        C.describe(track, function () {
          return [x.name, ['Day ' + x.p50, 'half of repeat purchases are in'], ['Day ' + x.p25 + ' to ' + x.p75, 'the middle half'],
            [pct(x.within, 0), 'of buyers buy it again within ' + E.horizonWords(x.horizon)], [int(x.rebuys), 'repeat purchases']];
        });
        list2.appendChild(h('div', { class: 'row' },
          h('div', { class: 'name' }, x.name, h('small', { text: int(x.rebuys) + ' repeat purchases · ' + pct(x.within, 0) + ' buy again' })), track, h('div', { class: 'fig', text: 'Day ' + x.p50 })));
      });
      list2.appendChild(h('div', { class: 'axisrow' }, h('span'), h('div', { class: 'ticks' }, h('span', { style: { left: '0' }, text: 'day 0' }), h('span', { style: { left: '50%' }, text: String(maxDay / 2) }), h('span', { style: { left: '100%' }, text: String(maxDay) })), h('span')));
      cards.push(h('div', { class: 'paper rebuy' }, h('h3', { text: 'The same product again' }),
        r.takeaways.rebuy ? h('p', { class: 'fine', style: { 'margin-top': '8px' }, text: r.takeaways.rebuy }) : null, list2,
        h('div', { class: 'keyline' }, h('span', null, h('i', { class: 'krange' }), 'Middle half of repeat purchases'), h('span', null, h('i', { class: 'kmid' }), 'Half are in'))));
    }
    return h('section', { class: 'block' },
      h('div', { class: 'blockhead' }, h('div', null, h('h2', { text: 'Which products bring customers back' }),
        h('p', { text: 'A pattern in past orders, not proof of cause. Use it to choose what to feature and when to remind.' }))),
      h('div', { class: cards.length > 1 ? 'two' : '' }, cards));
  }

  // ---- the first test
  function testBlock(r) {
    var panel = h('div', { class: 'panel' });
    parts.test = function () {
      var t = r.test;
      clear(panel);
      if (!t) return;
      // A split test only helps if it can finish. When the store is too small
      // for one, say so and give the next-best check instead.
      var split = t.practical;
      var steps = h('ol', null,
        h('li', null, h('div', null, h('strong', { text: 'Check the measurement' }), h('span', { text: 'Confirm the flow drops anyone who has reordered. In Klaviyo the flow filter is: Placed Order zero times since starting this flow.' }))),
        h('li', null, h('div', null, h('strong', { text: 'Change one thing' }), h('span', { text: split
          ? 'Take first-time buyers who reach day ' + t.nudge + ' without a second order. Send a random half one email. Send the other half nothing new.'
          : 'Add one email near day ' + t.nudge + ' for first-time buyers who have not reordered. Send it to all of them and keep everything else the same.' }))),
        h('li', null, h('div', null, h('strong', { text: 'Decide what counts' }), h('span', { text: split
          ? 'Compare the share of each half with a second order by day ' + t.winback + '. Clicks and attributed revenue cannot show what the email added. The half you left alone can.'
          : 'After three months, compare the 90-day reorder rate of new customers with the months before, under “Is it changing?”. Treat it as a hint, not proof: a sale or a season moves that number too.' }))));
      var dl = h('dl', null);
      [['Customers reaching day ' + t.nudge + ' each week', '≈ ' + int(t.weeklyEligible)],
        ['Reorder by day ' + t.winback + ' today', pct(t.baseline, 1)],
        ['Lift worth catching', pct(t.lift, 0) + ' (to ' + pct(t.target, 1) + ')'],
        ['Customers needed in each half', t.perGroup ? int(t.perGroup) : 'n/a'],
        ['Time to fill both halves', E.fillWords(t.weeks)]
      ].forEach(function (row) { dl.appendChild(h('dt', { text: row[0] })); dl.appendChild(h('dd', { text: row[1] })); });
      var sizingNote = split
        ? 'Sized for an 80% chance of seeing a lift that large. A smaller lift needs more customers. Then allow ' + t.measureDays + ' days for the last customers to reach day ' + t.winback + '.'
        : t.seeable
          ? 'A split test is not practical at this volume. Run for six months, it could only show a lift of about ' + pct(t.seeable, 0) + ' or more. If one email is unlikely to do that, use the simpler check in steps 02 and 03.'
          : 'A split test is not practical at this volume: even a doubled reorder rate would take more than six months to show. Use the simpler check in steps 02 and 03.';
      panel.appendChild(h('div', { class: 'test' },
        h('div', null, h('div', { class: 'eyebrow', text: 'The first test I’d run' }),
          h('h2', { text: 'Does an email near day ' + t.nudge + ' bring more customers back?' }),
          h('p', { style: { 'margin-top': '14px' }, text: split
            ? 'Your orders show when customers return. They cannot show whether an email changes that. This test can.'
            : 'Your orders show when customers return. They cannot show whether an email changes that. A split test could, but at this volume it would take ' + E.fillWords(t.weeks) + ' to fill.' }),
          h('div', { class: 'sizing' }, dl, h('p', { text: sizingNote }))),
        steps));
    };
    parts.test();
    return h('section', { class: 'block' }, panel);
  }

  // ---- how to read it, what was left out, and the switches
  function notesBlock(r) {
    var meta = r.meta, ex = meta.excluded, s = state.settings;
    function li() { var n = h('li'); for (var i = 0; i < arguments.length; i++) n.appendChild(typeof arguments[i] === 'string' ? document.createTextNode(arguments[i]) : arguments[i]); return n; }
    function b(text) { return h('b', { text: text }); }

    var cov = h('ul');
    cov.appendChild(li(b(int(meta.rowsRead) + ' rows'), ' read, holding ', b(int(meta.ordersRead) + ' orders'), ' from ' + E.niceDay(meta.startDay) + ' to ' + E.niceDay(meta.endDay) + '.'));
    cov.appendChild(li(b(int(meta.ordersUsed) + ' orders'), ' from ', b(int(meta.customers) + ' customers'), ' used.'));
    var left = [];
    if (ex.cancelled) left.push(int(ex.cancelled) + ' cancelled');
    if (ex.refunded) left.push(int(ex.refunded) + ' refunded or voided');
    if (ex.zero) left.push(int(ex.zero) + ' zero-value');
    if (ex.noCustomer) left.push(int(ex.noCustomer) + ' with no customer email or ID');
    if (meta.ordersNoDate) left.push(int(meta.ordersNoDate) + ' with a date that could not be read');
    if (left.length) cov.appendChild(li('Left out: ' + left.join(', ') + '.'));
    if (meta.subscribers) cov.appendChild(li(b(int(meta.subscribers) + ' subscribers'), ' set aside with their ' + int(ex.subscriberOrders) + ' orders. Renewals arrive on a schedule, so they say nothing about when a customer chooses to return.'));
    else if (meta.hasRenewals) cov.appendChild(li(int(meta.renewalOrders) + ' subscription renewals are counted as ordinary orders.'));
    if (meta.warmup.days) cov.appendChild(li('The file starts part-way through the store’s history. ', b(int(meta.carriedIn) + ' customers'), ' first seen in the first ' + meta.warmup.days + ' days are not counted as new, because many of them had ordered before the file begins.'));
    if (meta.multiCurrency) cov.appendChild(li('More than one currency. Timing uses every order. Revenue figures use ' + meta.currency + ' orders only (' + int(ex.otherCurrency) + ' left out of revenue).'));
    if (meta.dateAmbiguous) cov.appendChild(li('Dates such as 03/04/2026 were read ' + (meta.dayFirst ? 'day first' : 'month first') + '. If that is wrong, start again and set it under Check your columns.'));
    if (r.first.reliable < 365 && r.markers.first) cov.appendChild(li('The file is too short to follow customers for a full year, so the review stops at ' + r.markers.first.horizon + ' days.'));

    function check(label, hint, checked, onChange) {
      var input = h('input', { type: 'checkbox' });
      input.checked = checked;
      input.addEventListener('change', function () { onChange(input.checked); reanalyse(); });
      return h('label', { class: 'check' }, input, h('span', null, label, hint ? h('small', { text: hint }) : null));
    }
    var switches = h('div', { class: 'switches' });
    if (meta.hasRenewals) switches.appendChild(check('Set subscribers aside', 'Customers with orders tagged as recurring or renewal, or made by Shopify’s subscription billing.', s.subscriptions === 'setAside', function (v) { s.subscriptions = v ? 'setAside' : 'include'; }));
    switches.appendChild(check('Leave out zero-value orders', 'Free replacements would otherwise look like a customer coming back.', s.excludeZero, function (v) { s.excludeZero = v; }));
    switches.appendChild(check('Count orders within 24 hours as one purchase', r.first.sameDayShare ? pct(r.first.sameDayShare, 0) + ' of second orders here arrive within a day of the first.' : 'For add-on orders placed straight after the first.', s.mergeHours > 0, function (v) { s.mergeHours = v ? 24 : 0; }));
    if (meta.hasProducts) switches.appendChild(check('Group sizes and variants of a product', 'Treats “Tea - 50g” and “Tea - 100g” as one product.', s.groupVariants, function (v) { s.groupVariants = v; }));
    var wu = h('input', { type: 'number', id: 'warmup', min: 0, max: 365, step: 1, value: meta.warmup.days, inputmode: 'numeric' });
    wu.addEventListener('change', function () { var v = parseInt(wu.value, 10); s.warmupDays = isNaN(v) ? null : Math.max(0, Math.min(365, v)); reanalyse(); });
    switches.appendChild(h('div', { class: 'inline' }, h('label', { for: 'warmup', text: 'Do not count customers first seen in the first' }), wu, h('span', { text: 'days as new' })));

    return h('section', { class: 'block' },
      h('div', { class: 'notes' },
        h('div', { class: 'paper note' }, h('h3', { text: 'How to read these numbers' }),
          h('ul', null,
            li(b('Reorder within a year'), ' is an estimate. A customer who joined 40 days ago is counted for 40 days, not treated as someone who never came back.'),
            li(b('The marker days'), ' are points on your own curve: the day by which half, most and nearly all of the second orders have arrived. Move them to suit how you work.'),
            li(b('Still expected back'), ' is what customers at that point went on to do in the past. It already includes the effect of any emails you were sending.'),
            li(b('Product figures'), ' credit every product in a first order. They show which customers come back, not why.')),
          h('div', { class: 'limit', text: 'Order history shows when customers came back. It cannot show what an email would have changed.' })),
        h('div', { class: 'paper note' }, h('h3', { text: 'Coverage notes' }), cov, switches)));
  }

  function nextBlock() {
    return h('div', { class: 'next' },
      h('div', { class: 'paper' }, h('h3', { text: 'Want a second opinion?' }),
        h('p', { text: 'Book a free 30-minute call. Stephen will go through your review with you and help you choose the first test.' }),
        h('a', { class: 'solid', href: LINKS.booking, target: '_blank', rel: 'noopener' }, 'Book a free call', icon('arrow'))),
      h('div', { class: 'paper' }, h('h3', { text: 'Which emails earn their keep?' }),
        h('p', { text: 'The free Klaviyo audit compares your campaigns and flows by deliveries, clicks and attributed order value. Read-only, no call needed.' }),
        h('a', { class: 'quiet', href: LINKS.audit, target: '_blank', rel: 'noopener' }, 'Open the free audit', icon('arrow'))));
  }

  function downloadExample() {
    toast('Building the example file…');
    backend.call('sampleCsv').then(function (res) { return saveFile('example-botanicals-orders.csv', res.csv); }, function () { toast('The example file could not be made.'); });
  }

  /* -------------------------------------------------------------- wiring */

  $('choose').addEventListener('click', function () { $('file').click(); });
  $('file').addEventListener('change', function () { var f = $('file').files[0]; $('file').value = ''; chooseFile(f); });
  $('try-example').addEventListener('click', openExample);
  $('work-back').addEventListener('click', goHome);
  Array.prototype.forEach.call($('home-tabs').children, function (btn) {
    btn.addEventListener('click', function () { state.homeClock = btn.getAttribute('data-clock'); drawHome(); });
  });
  document.addEventListener('click', function (e) {
    var open = e.target.closest('[data-open]'), close = e.target.closest('[data-close]');
    if (open) $(open.getAttribute('data-open')).showModal();
    if (close) close.closest('dialog').close();
  });
  Array.prototype.forEach.call(document.querySelectorAll('dialog'), function (d) {
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
  });

  // Drop a file anywhere.
  var dragDepth = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  window.addEventListener('dragenter', function (e) { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('dropping'); });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', function (e) { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dropping'); });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dropping');
    if (e.dataTransfer.files.length) chooseFile(e.dataTransfer.files[0]);
  });

  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (state.view === 'report' && parts.curve) parts.curve(); }, 120);
  });
  window.addEventListener('beforeprint', function () {
    Array.prototype.forEach.call(document.querySelectorAll('details.more'), function (d) { d.open = false; });
    Array.prototype.forEach.call(document.querySelectorAll('details.rulesbox'), function (d) { d.open = true; });
  });
  window.addEventListener('hashchange', function () {
    if (location.hash === '#example' && !(state.view === 'report' && state.sample)) openExample();
    else if ((location.hash === '' || location.hash === '#home') && state.view === 'report') goHome();
  });

  // Start. Inside Claude a new version of the page reloads it, so put back
  // the view and the marker settings that were on screen.
  function start(saved) {
    saved = saved || {};
    if (saved.percentiles && saved.percentiles.length === 3) state.settings.percentiles = saved.percentiles;
    if (saved.yours) state.yours = saved.yours;
    if (saved.clock === 'repeat' || saved.clock === 'first') state.clock = saved.clock;
    drawHome();
    if (!(saved.view === 'example' || location.hash === '#example')) {
      backend.mode().then(function (mode) {
        if (mode === 'worker' && state.view === 'home') prewarm = backend.call('sample', { settings: EXAMPLE_SETTINGS });
      });
    }
    if (saved.view === 'example' || location.hash === '#example') {
      var keep = state.settings.percentiles.slice();
      working('Opening the example store', 'Example Botanicals is fictional. Its orders are invented on your device.');
      backend.call('sample', { settings: state.settings }).then(function (res) {
        setReport(res); setHash('example');
        if (keep.join() !== '50,80,95') { state.settings.percentiles = keep; onMarkers(); if (parts.curve) parts.curve(); }
      }, showError);
    }
  }
  var hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) {
    hot.snapshot(function () {
      return { view: state.view === 'report' && state.sample ? 'example' : 'home', percentiles: state.settings.percentiles, yours: state.yours, clock: state.clock };
    });
  }
  if (hot && hot.ready) hot.ready(start); else start(hot && hot.data);
})();
