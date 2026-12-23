/*
 * Dynamx Timing Review - charts
 * Copyright (c) 2026 Stephen O'Prey (Dynamx). All rights reserved.
 * Not open source: see the LICENSE file for what you may and may not do.
 *
 * Small hand-built SVG charts. Every label is set with textContent, so a
 * product name from someone's file can never be read as markup.
 *
 *   dial   the signature gauge: one sweep of the ring is the whole window
 *   curve  share of customers who have reordered by each day, with the
 *          weekly spread of those orders underneath on the same day axis
 */
(function (root) {
  'use strict';

  var E = root.TimingEngine;
  var NS = 'http://www.w3.org/2000/svg';

  function svg(tag, attrs, text) {
    var n = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) if (attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // h('div', {class: 'x', text: 'hello'}, child, child)
  function h(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'on') { for (var ev in v) n.addEventListener(ev, v[ev]); }
        else if (k === 'style') { for (var p in v) n.style.setProperty(p, v[p]); }
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function append(parent, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { for (var i = 0; i < kid.length; i++) append(parent, kid[i]); return; }
    parent.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  function icon(name) {
    var s = svg('svg', { class: 'ic', 'aria-hidden': 'true' });
    s.appendChild(svg('use', { href: '#i-' + name }));
    return s;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  /* ------------------------------------------------------------ tooltip */

  var tipEl = null;
  function tip() {
    if (!tipEl) { tipEl = h('div', { class: 'tip', role: 'tooltip', hidden: true }); document.body.appendChild(tipEl); }
    return tipEl;
  }
  // lines: [strong text, ...rows], each row a string or [label, value]
  function showTip(x, y, lines) {
    var t = clear(tip());
    lines.forEach(function (line, i) {
      if (i === 0) t.appendChild(h('strong', { text: line }));
      else if (Array.isArray(line)) t.appendChild(h('span', null, h('b', { text: line[0] }), ' ' + line[1]));
      else t.appendChild(h('span', { text: line }));
    });
    t.hidden = false;
    var r = t.getBoundingClientRect();
    var left = x + 16, top = y + 16;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 16;
    if (left < 8) left = 8;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 12;
    t.style.setProperty('left', left + 'px');
    t.style.setProperty('top', Math.max(8, top) + 'px');
  }
  function hideTip() { if (tipEl) tipEl.hidden = true; }

  // Hover and keyboard focus show the same details.
  function describe(node, lines) {
    node.addEventListener('pointerenter', function (e) { showTip(e.clientX, e.clientY, lines()); });
    node.addEventListener('pointermove', function (e) { showTip(e.clientX, e.clientY, lines()); });
    node.addEventListener('pointerleave', hideTip);
    node.addEventListener('focus', function () { var r = node.getBoundingClientRect(); showTip(r.left + r.width / 2, r.bottom - 8, lines()); });
    node.addEventListener('blur', hideTip);
  }

  /* --------------------------------------------------------------- dial */

  // data: { horizon, nudge, winback, lapsed, weeks: [share per week], line, value, caption, label }
  function dial(container, data) {
    clear(container);
    container.className = 'dial';
    var W = 360, HGT = 292, cx = 180, cy = 172, R = 126, SW = 20;
    var A0 = 135, SWEEP = 270, H = data.horizon;
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + HGT, role: 'img', 'aria-label': data.label, class: data.animate ? 'draw' : null });
    function pt(r, deg) { var a = deg * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }
    function deg(day) { return A0 + SWEEP * Math.max(0, Math.min(H, day)) / H; }
    function arc(r, d0, d1) {
      var p0 = pt(r, d0), p1 = pt(r, d1);
      return 'M' + p0[0].toFixed(2) + ' ' + p0[1].toFixed(2) + 'A' + r + ' ' + r + ' 0 ' + (d1 - d0 > 180 ? 1 : 0) + ' 1 ' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2);
    }

    // One tick a week around the outside. Every 13th is longer: a quarter.
    var weeksInWindow = Math.floor(H / 7);
    for (var w = 0; w <= weeksInWindow; w++) {
      var dg = deg(w * 7), long = w % 13 === 0;
      var a = pt(R + SW / 2 + 7, dg), b = pt(R + SW / 2 + (long ? 16 : 11), dg);
      s.appendChild(svg('line', { class: 'tick', x1: a[0].toFixed(2), y1: a[1].toFixed(2), x2: b[0].toFixed(2), y2: b[1].toFixed(2), 'stroke-width': long ? 1.6 : 1 }));
    }

    // The ring: four zones, freshest first, with a gap at each marker day.
    var cuts = [0, data.nudge, data.winback, data.lapsed, H];
    var GAP = 1.5;
    for (var z = 0; z < 4; z++) {
      var d0 = deg(cuts[z]) + (z ? GAP / 2 : 0), d1 = deg(cuts[z + 1]) - (z < 3 ? GAP / 2 : 0);
      if (d1 - d0 < 0.6) d1 = d0 + 0.6;
      s.appendChild(svg('path', { class: 'seg s' + (z + 1), d: arc(R, d0, d1), 'stroke-width': SW, pathLength: 1 }));
    }

    // Inside the ring: one bar per week, as long as that week's share of orders.
    var max = 0, i;
    for (i = 0; i < data.weeks.length; i++) if (data.weeks[i] > max) max = data.weeks[i];
    for (i = 0; i < data.weeks.length; i++) {
      var mid = Math.min(H, i * 7 + 3.5), share = data.weeks[i];
      if (share <= 0 || max <= 0) continue;
      var len = 3 + 27 * share / max;
      var o = pt(R - SW / 2 - 6, deg(mid)), n = pt(R - SW / 2 - 6 - len, deg(mid));
      s.appendChild(svg('line', { class: 'week', x1: o[0].toFixed(2), y1: o[1].toFixed(2), x2: n[0].toFixed(2), y2: n[1].toFixed(2), 'stroke-width': 3, 'stroke-linecap': 'round' }));
    }

    // Day numbers at the marker gaps, and at both ends of the ring.
    var lastDeg = -99;
    [data.nudge, data.winback, data.lapsed].forEach(function (day) {
      var dgr = deg(day);
      if (dgr - lastDeg < 13) return;
      lastDeg = dgr;
      var p = pt(R + SW / 2 + 27, dgr), c = Math.cos(dgr * Math.PI / 180);
      s.appendChild(svg('text', { x: p[0].toFixed(1), y: p[1].toFixed(1), 'text-anchor': c > 0.35 ? 'start' : c < -0.35 ? 'end' : 'middle', 'dominant-baseline': 'middle' }, String(day)));
    });
    var e0 = pt(R, A0), e1 = pt(R, A0 + SWEEP);
    s.appendChild(svg('text', { x: (e0[0] - 2).toFixed(1), y: (e0[1] + 27).toFixed(1), 'text-anchor': 'middle', 'font-weight': 400 }, 'day 0'));
    s.appendChild(svg('text', { x: (e1[0] + 2).toFixed(1), y: (e1[1] + 27).toFixed(1), 'text-anchor': 'middle', 'font-weight': 400 }, 'day ' + H));

    container.appendChild(s);
    container.appendChild(h('div', { class: 'value' }, h('span', { text: data.line }), h('strong', { text: data.value }), h('small', { text: data.caption })));
  }

  /* -------------------------------------------------------------- curve */

  function niceStep(max, lines) {
    var steps = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5];
    for (var i = 0; i < steps.length; i++) if (max / steps[i] <= lines) return steps[i];
    return 0.5;
  }

  // model: { km, horizon, weeks, peak, markers: [{day, label, mine}], endLabel, xTitle, unit }
  function curve(container, model) {
    clear(container);
    container.className = 'chart';
    var W = Math.max(300, Math.round(container.clientWidth || 900));
    var small = W < 560;
    var L = 44, RGT = 16, plotH = small ? 190 : 250, GAPH = 46, barsH = small ? 60 : 78, B = 40;
    var km = model.km, H = Math.min(model.horizon, km.maxT);

    // Marker labels sit above the plot. Give each the first row where it does
    // not run into a neighbour, then make the top margin as tall as needed.
    var marks = model.markers.filter(function (m) { return m.day !== null && m.day >= 0 && m.day <= H; })
      .slice().sort(function (a, b) { return a.day - b.day; });
    marks.forEach(function (m) {
      m.text = small && m.short ? m.short : m.label;
      m.x = L + (W - L - RGT) * m.day / H;
      m.w = m.text.length * 6.7 + 4;
      m.anchor = m.x + 5 + m.w > W - RGT ? 'end' : 'start';
      m.left = m.anchor === 'start' ? m.x + 5 : m.x - 5 - m.w;
      m.right = m.left + m.w;
    });
    // Work from the right. A label goes one row above any marker to its
    // right whose line or label it would otherwise run into, so labels step
    // down like a staircase and no line cuts through a name.
    var rowEnds = [];
    for (var mi = marks.length - 1; mi >= 0; mi--) {
      var row = 0;
      for (var mj = mi + 1; mj < marks.length; mj++) {
        if (marks[mj].x < marks[mi].right + 8 || marks[mj].left < marks[mi].right + 8) row = Math.max(row, marks[mj].row + 1);
      }
      marks[mi].row = row;
      rowEnds[row] = true;
    }
    var labelRows = Math.max(1, rowEnds.length);
    var T = 20 + labelRows * 17 + 10;
    var HGT = T + plotH + GAPH + barsH + B;
    var top = km.F[H];
    var step = niceStep(top * 1.12, 5);
    var yMax = Math.max(step, Math.ceil(top * 1.12 / step) * step);
    var x = function (d) { return L + (W - L - RGT) * d / H; };
    var y = function (v) { return T + plotH * (1 - v / yMax); };
    var by0 = T + plotH + GAPH, by1 = by0 + barsH;

    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + HGT, width: W, height: HGT, tabindex: 0, role: 'img', 'aria-label': model.aria });
    var i, d;

    // y grid and labels
    for (var v = 0; v <= yMax + 1e-9; v += step) {
      s.appendChild(svg('line', { class: v === 0 ? 'base' : 'grid', x1: L, x2: W - RGT, y1: y(v).toFixed(1), y2: y(v).toFixed(1) }));
      s.appendChild(svg('text', { x: L - 8, y: (y(v) + 4).toFixed(1), 'text-anchor': 'end' }, (v * 100).toFixed(step < 0.01 ? 1 : 0) + '%'));
    }
    // x ticks, shared by both plots
    var xs = H > 300 ? 60 : H > 150 ? 30 : H > 70 ? 15 : 7;
    if (small && H > 300) xs = 90;
    for (d = 0; d <= H; d += xs) {
      s.appendChild(svg('text', { x: x(d).toFixed(1), y: by1 + 18, 'text-anchor': d === 0 ? 'start' : 'middle' }, String(d)));
    }
    s.appendChild(svg('line', { class: 'base', x1: L, x2: W - RGT, y1: by1, y2: by1 }));
    s.appendChild(svg('text', { class: 'axis-title', x: W - RGT, y: by1 + 34, 'text-anchor': 'end' }, model.xTitle));
    s.appendChild(svg('text', { class: 'axis-title', x: L, y: by0 - 14 }, model.barsTitle));

    // 95% range, then the curve itself
    var up = '', down = '', line = '', area = 'M' + x(0).toFixed(1) + ' ' + y(0).toFixed(1);
    for (d = 0; d <= H; d++) {
      var px = x(d).toFixed(1);
      up += (d ? 'L' : 'M') + px + ' ' + y(Math.min(yMax, km.hi[d])).toFixed(1);
      down = 'L' + px + ' ' + y(km.lo[d]).toFixed(1) + down;
      line += (d ? 'L' : 'M') + px + ' ' + y(km.F[d]).toFixed(1);
      area += 'L' + px + ' ' + y(km.F[d]).toFixed(1);
    }
    s.appendChild(svg('path', { class: 'wash', d: area + 'L' + x(H).toFixed(1) + ' ' + y(0).toFixed(1) + 'Z' }));
    s.appendChild(svg('path', { class: 'band', d: up + down + 'Z' }));
    s.appendChild(svg('path', { class: 'line', d: line }));

    // weekly bars
    var maxShare = 0;
    for (i = 0; i < model.weeks.length; i++) if (model.weeks[i].share > maxShare) maxShare = model.weeks[i].share;
    for (i = 0; i < model.weeks.length; i++) {
      var wk = model.weeks[i];
      if (wk.share <= 0) continue;
      var x0 = x(wk.from), x1 = x(Math.min(H, wk.to + 1));
      var bw = Math.max(1, Math.min(24, x1 - x0 - 2)), bx = (x0 + x1) / 2 - bw / 2;
      var bh = Math.max(1, barsH * wk.share / maxShare), r = Math.min(4, bw / 2, bh);
      var path = 'M' + bx.toFixed(1) + ' ' + by1 + 'V' + (by1 - bh + r).toFixed(1) + 'Q' + bx.toFixed(1) + ' ' + (by1 - bh).toFixed(1) + ' ' + (bx + r).toFixed(1) + ' ' + (by1 - bh).toFixed(1) +
        'H' + (bx + bw - r).toFixed(1) + 'Q' + (bx + bw).toFixed(1) + ' ' + (by1 - bh).toFixed(1) + ' ' + (bx + bw).toFixed(1) + ' ' + (by1 - bh + r).toFixed(1) + 'V' + by1 + 'Z';
      s.appendChild(svg('path', { class: 'bar' + (model.peak && wk.week === model.peak.week ? ' peak' : ''), d: path }));
    }
    // Name the darker bar, on the subplot's title line where nothing is in the way.
    if (model.peak && model.peakLabel && W >= 640) {
      s.appendChild(svg('rect', { class: 'bar peak', x: W - RGT - 10, y: by0 - 23, width: 10, height: 10, rx: 2 }));
      s.appendChild(svg('text', { class: 'endlabel', x: W - RGT - 17, y: by0 - 14, 'text-anchor': 'end' }, model.peakLabel));
    }

    // marker days: dashed reference lines through both plots, named at the top
    // Lines first, then names on a white ground, so a name is never struck through.
    marks.forEach(function (m) {
      m.ty = T - 12 - m.row * 17;
      s.appendChild(svg('line', { class: 'ref' + (m.mine ? ' mine' : ''), x1: m.x.toFixed(1), x2: m.x.toFixed(1), y1: m.ty - 9, y2: by1 }));
    });
    marks.forEach(function (m) {
      s.appendChild(svg('rect', { class: 'labelground', x: (m.left - 2).toFixed(1), y: m.ty - 11, width: (m.w + 4).toFixed(1), height: 15 }));
      s.appendChild(svg('text', { class: 'reflabel' + (m.mine ? ' mine' : ''), x: (m.x + (m.anchor === 'start' ? 5 : -5)).toFixed(1), y: m.ty, 'text-anchor': m.anchor }, m.text));
      if (!m.mine) s.appendChild(svg('circle', { class: 'dot', cx: m.x.toFixed(1), cy: y(km.F[m.day]).toFixed(1), r: 5 }));
    });

    // the end of the curve, named
    s.appendChild(svg('circle', { class: 'dot', cx: x(H).toFixed(1), cy: y(top).toFixed(1), r: 5 }));
    var endAbove = y(top) - 14 > T + 6;
    s.appendChild(svg('text', { class: 'endlabel', x: (x(H) - 10).toFixed(1), y: (endAbove ? y(top) - 12 : y(top) + 22).toFixed(1), 'text-anchor': 'end' }, model.endLabel));

    // hover and keyboard: a hairline that snaps to the day
    var cross = svg('line', { class: 'cross', y1: T - 4, y2: by1, visibility: 'hidden' });
    var cdot = svg('circle', { class: 'dot', r: 5, visibility: 'hidden' });
    s.appendChild(cross); s.appendChild(cdot);
    var hit = svg('rect', { class: 'hit', x: L, y: T - 4, width: W - L - RGT, height: by1 - T + 4 });
    s.appendChild(hit);
    var current = null;
    function point(day, cxp, cyp) {
      current = Math.max(0, Math.min(H, day));
      var px2 = x(current), wk2 = model.weeks[Math.floor(current / 7)];
      cross.setAttribute('x1', px2); cross.setAttribute('x2', px2); cross.setAttribute('visibility', 'visible');
      cdot.setAttribute('cx', px2); cdot.setAttribute('cy', y(km.F[current])); cdot.setAttribute('visibility', 'visible');
      var lines = ['Day ' + current,
        [E.pct(km.F[current], 1), model.tipHave],
        [E.pct(E.shareBy(km, current, H), 0), model.tipShare]];
      if (wk2) lines.push([E.pct(wk2.share, 1), model.tipWeek + ' (day ' + wk2.from + ' to ' + wk2.to + ')']);
      if (cxp === undefined) { var rct = s.getBoundingClientRect(); cxp = rct.left + px2 * rct.width / W; cyp = rct.top + y(km.F[current]) * rct.height / HGT; }
      showTip(cxp, cyp, lines);
    }
    function off() { current = null; cross.setAttribute('visibility', 'hidden'); cdot.setAttribute('visibility', 'hidden'); hideTip(); }
    hit.addEventListener('pointermove', function (e) {
      var rct = s.getBoundingClientRect();
      var sx = (e.clientX - rct.left) * W / rct.width;
      point(Math.round((sx - L) / (W - L - RGT) * H), e.clientX, e.clientY);
    });
    hit.addEventListener('pointerleave', off);
    s.addEventListener('keydown', function (e) {
      var stepBy = e.shiftKey ? 7 : 1;
      if (e.key === 'ArrowRight') { point((current === null ? -1 : current) + stepBy); e.preventDefault(); }
      else if (e.key === 'ArrowLeft') { point((current === null ? H + 1 : current) - stepBy); e.preventDefault(); }
      else if (e.key === 'Home') { point(0); e.preventDefault(); }
      else if (e.key === 'End') { point(H); e.preventDefault(); }
      else if (e.key === 'Escape') off();
    });
    s.addEventListener('blur', off);
    container.appendChild(s);
  }

  root.TimingCharts = { h: h, svg: svg, icon: icon, clear: clear, dial: dial, curve: curve, showTip: showTip, hideTip: hideTip, describe: describe };
})(typeof self !== 'undefined' ? self : this);
