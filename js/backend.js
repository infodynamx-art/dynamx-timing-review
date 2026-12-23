/*
 * Dynamx Timing Review - backend
 * Copyright (c) 2026 Stephen O'Prey (Dynamx). All rights reserved.
 * Not open source: see the LICENSE file for what you may and may not do.
 *
 * Holds the orders and does the heavy work. The page runs this file in a
 * Web Worker so reading a large file never freezes the screen. Where a
 * worker cannot start (for example a page opened straight from disk), the
 * same code runs on the page itself.
 *
 * Nothing here talks to a network. Orders come in from a file the person
 * chose, results go back to the page.
 */
(function (root) {
  'use strict';

  var isWorker = typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope;
  if (isWorker) importScripts('engine.js', 'sample.js');

  var E = root.TimingEngine, S = root.TimingSample;
  var CHUNK = 4 * 1024 * 1024;

  function pause() { return new Promise(function (resolve) { setTimeout(resolve, 0); }); }

  function stripExt(name) { return String(name || '').replace(/\.[a-z0-9]{1,5}$/i, ''); }

  function sniffEncoding(bytes) {
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return 'utf-16le';
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return 'utf-16be';
    return 'utf-8';
  }

  function looksBinary(bytes) {
    // .xlsx and .zip start with "PK"; old .xls with D0 CF.
    return (bytes[0] === 0x50 && bytes[1] === 0x4B) || (bytes[0] === 0xD0 && bytes[1] === 0xCF);
  }

  function createCore(emit) {
    var dataset = null, report = null, sampleDataset = null;

    function fail(code, message) { var e = new Error(message); e.code = code; throw e; }

    return {
      // The fictional store.
      sample: function (args) {
        if (!sampleDataset) sampleDataset = S.dataset();
        dataset = sampleDataset;
        report = E.analyze(dataset, args.settings);
        return { report: report, label: S.NAME, sample: true };
      },

      // Look at the top of a file: which columns it has and whether they are understood.
      inspect: async function (args) {
        var file = args.file;
        if (!file || !file.size) fail('empty', 'That file is empty.');
        var head = new Uint8Array(await file.slice(0, Math.min(file.size, 512 * 1024)).arrayBuffer());
        if (looksBinary(head)) fail('binary', 'That looks like an Excel or zip file. Export it as CSV and try again.');
        var text = new TextDecoder(sniffEncoding(head)).decode(head);
        var complete = file.size <= head.length;
        var rows = [];
        var parser = E.createCsvParser(function (r) { rows.push(r); });
        parser.push(text);
        if (complete) parser.end();
        if (rows.length < 2) fail('norows', 'No order rows found. The file needs a header row and at least one order.');
        var header = rows[0];
        var det = E.detectColumns(header);
        var dates = [];
        if (det.map.date >= 0) for (var i = 1; i < rows.length && dates.length < 400; i++) if (rows[i][det.map.date]) dates.push(rows[i][det.map.date]);
        var readable = 0;
        var dayFirst = E.detectDayFirst(dates);
        for (var d = 0; d < dates.length; d++) if (E.parseDate(dates[d], dayFirst === true)) readable++;
        var slashed = dates.some(function (x) { return /^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}/.test(String(x).trim()); });
        return {
          name: file.name, size: file.size, header: header, format: det.format, map: det.map, missing: det.missing,
          sampleRow: rows[1], dayFirst: dayFirst, datesAmbiguous: slashed && dayFirst === null,
          datesReadable: dates.length ? readable / dates.length : 0
        };
      },

      // Read the whole file and build the review.
      load: async function (args) {
        var file = args.file, total = file.size, offset = 0;
        var head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        if (looksBinary(head)) fail('binary', 'That looks like an Excel or zip file. Export it as CSV and try again.');
        var decoder = new TextDecoder(sniffEncoding(head));
        var ingest = null, rows = 0, lastEmit = 0;
        var parser = E.createCsvParser(function (row) {
          if (!ingest) {
            var det = E.detectColumns(row);
            var map = args.mapping || det.map;
            if (map.date < 0 || map.customer < 0) fail('columns', 'The file needs an order date and a customer email or ID.');
            ingest = E.createIngest(row, map, { format: args.mapping ? (args.format || 'generic') : det.format, dayFirst: args.dayFirst === undefined ? null : args.dayFirst });
            return;
          }
          ingest.addRow(row); rows++;
        });
        while (offset < total) {
          var buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
          offset += buf.byteLength;
          parser.push(decoder.decode(buf, { stream: true }));
          var now = Date.now();
          if (now - lastEmit > 80 || offset >= total) { lastEmit = now; emit({ type: 'progress', phase: 'read', bytes: offset, total: total, rows: rows }); }
          if (!isWorker) await pause();
        }
        parser.push(decoder.decode());
        parser.end();
        if (!ingest || !rows) fail('norows', 'No order rows found. The file needs a header row and at least one order.');
        emit({ type: 'progress', phase: 'analyse', rows: rows });
        if (!isWorker) await pause();
        dataset = ingest.finish();
        if (!dataset.orders.length) fail('nodates', 'None of the dates in the date column could be read. Check the column choice and try again.');
        report = E.analyze(dataset, args.settings);
        return { report: report, label: stripExt(file.name), sample: false };
      },

      // The same orders with different settings.
      settings: function (args) {
        if (!dataset) fail('nodata', 'No orders loaded.');
        report = E.analyze(dataset, args.settings);
        return { report: report };
      },

      // Customers by zone, using the marker days on screen.
      zonesCsv: function (args) {
        if (!report) fail('nodata', 'No orders loaded.');
        report.settings.percentiles = args.percentiles.slice();
        E.applyMarkers(report);
        return { csv: E.zonesCsv(report), rows: report.meta.customers };
      },

      // The fictional store as a file, to show the layout the review expects.
      sampleCsv: function () {
        var parts = [], batch = [];
        S.generate(function (row) {
          batch.push(row);
          if (batch.length >= 4000) { parts.push(E.toCsv(batch)); batch = []; }
        });
        if (batch.length) parts.push(E.toCsv(batch));
        return { csv: parts.join('') };
      }
    };
  }

  if (isWorker) {
    var core = createCore(function (event) { root.postMessage({ event: event }); });
    root.onmessage = function (e) {
      var m = e.data;
      Promise.resolve().then(function () { return core[m.cmd](m.args || {}); }).then(function (result) {
        root.postMessage({ id: m.id, ok: true, result: result });
      }, function (err) {
        root.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err), code: (err && err.code) || 'error' });
      });
    };
    root.postMessage({ ready: true });
  } else {
    root.TimingBackendCore = createCore;
  }
})(typeof self !== 'undefined' ? self : this);
