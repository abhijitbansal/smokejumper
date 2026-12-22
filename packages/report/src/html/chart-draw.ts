/**
 * The drawing part of the chart script (D415): it follows the Chart.js bundle in the same script element and reads the `sj-charts`
 * data block. Like `SCRIPT` it is a constant string with no report data in it and holds no `</script`, no `<!--` and no `<script`.
 * It never turns text into markup: labels go to the canvas, and the one table it makes is built from elements and `textContent`.
 *
 * It runs beside `SCRIPT` and needs nothing from it: it watches the page for what changes a chart. A chart is made when its block is
 * first seen (a hidden tab has no size), and made again after a change of Day or Night. Chart.js follows the size of the block itself.
 * No chart moves: the page has no motion, so there is none to reduce.
 */
import { COPY } from './copy';

const c = COPY.compare.charts;
const WORDS = JSON.stringify({
  must: COPY.level.must, should: COPY.level.should, before: c.before, now: c.now, change: c.change, problemsAxis: c.problemsAxis,
  medianAxis: c.medianAxis, timeAxis: c.timeAxis, sizeAxis: c.sizeAxis, metric: c.metric, axis: c.axis, median: c.medianOf(''),
  run: c.colRun, thisRun: c.thisRun,
});

export const CHART_DRAW = `/* sj-charts */
(function () {
  'use strict';
  var Chart = window.SJChart;
  var WORDS = ${WORDS};
  var NARROW = 520; // px of a chart under which a label takes more lines
  var ROW = 56; // px of one page in a chart of before and now
  var MANY_RUNS = 8; // over this many, only this run has its total written and the chart is taller
  var TALL = 380; // px
  var root = document.documentElement;
  var data = null;
  var entries = []; // { canvas, chart, count }

  function read() {
    var block = document.getElementById('sj-charts');
    try { data = JSON.parse(block.textContent); } catch (err) { data = null; }
    return Boolean(data && Array.isArray(data.runs) && Array.isArray(data.pairs) && Array.isArray(data.trends));
  }

  function token(name) { return getComputedStyle(root).getPropertyValue(name).trim(); }

  function palette() {
    return { ink: token('--sj-ink'), muted: token('--sj-muted'), line: token('--sj-line'), ground: token('--sj-bg'), must: token('--sj-chart-must'), should: token('--sj-chart-should') };
  }

  // A long name keeps its start and its end: pages differ at the end more often.
  function fit(text, most) {
    if (text.length <= most) return text;
    var head = Math.ceil((most - 1) / 3);
    return text.slice(0, head) + '\\u2026' + text.slice(text.length - (most - 1 - head));
  }

  function axis(p, title) {
    return { beginAtZero: true, grid: { color: p.line }, border: { color: p.muted }, ticks: { color: p.muted }, title: { display: true, text: title, color: p.muted } };
  }

  // an axis of values with room over the highest one for the number written there
  function valueAxis(p, title) {
    var made = axis(p, title);
    made.grace = '12%';
    return made;
  }

  // many names under a chart are turned and take height from the plot: the block grows with them
  function roomForRuns(canvas) {
    if (data.runs.length > MANY_RUNS) canvas.parentNode.style.height = TALL + 'px';
  }

  // the runs along the bottom: every one is named, turned when they do not fit, this run in bold
  function runAxis(p) {
    return {
      grid: { display: false }, border: { color: p.muted },
      ticks: { color: p.ink, autoSkip: false, maxRotation: 90, font: function (at) { var run = data.runs[at.index]; return { weight: run && run.current ? 'bold' : 'normal' }; } }
    };
  }

  function options(p, scales, label, title, legend) {
    return {
      responsive: true, maintainAspectRatio: false, animation: false, scales: scales, layout: { padding: { top: 16, right: 8 } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: legend, labels: { color: p.ink, boxWidth: 14, boxHeight: 14, padding: 12 } },
        tooltip: { backgroundColor: p.ink, titleColor: p.ground, bodyColor: p.ground, footerColor: p.ground, cornerRadius: 0, displayColors: false, callbacks: { title: title, label: label } }
      }
    };
  }

  // a number over a mark, or under it when below is set; always inside the canvas
  function write(chart, p, text, x, y, below) {
    var context = chart.ctx;
    context.save();
    context.font = 'bold 12px ' + Chart.defaults.font.family;
    var half = context.measureText(text).width / 2 + 2;
    context.fillStyle = p.ink;
    context.textAlign = 'center';
    context.textBaseline = below ? 'top' : 'bottom';
    context.fillText(text, Math.min(Math.max(x, half), chart.width - half), below ? y + 10 : y - 6);
    context.restore();
  }

  function runTitle(items) { return items.length > 0 ? data.runs[items[0].dataIndex].when : ''; }

  function problems(canvas, p) {
    var runs = data.runs;
    // the total over each bar; with many runs, over this run alone
    var totals = { id: 'sjTotals', afterDatasetsDraw: function (chart) {
      var tops = chart.getDatasetMeta(1).data;
      runs.forEach(function (run, i) {
        if (tops[i] && (runs.length <= MANY_RUNS || run.current)) write(chart, p, String(run.must + run.should), tops[i].x, tops[i].y);
      });
    } };
    roomForRuns(canvas);
    var y = valueAxis(p, WORDS.problemsAxis);
    y.stacked = true;
    y.ticks.precision = 0;
    var x = runAxis(p);
    x.stacked = true;
    var sets = [
      { label: WORDS.must, data: runs.map(function (r) { return r.must; }), backgroundColor: p.must, maxBarThickness: 56 },
      { label: WORDS.should, data: runs.map(function (r) { return r.should; }), backgroundColor: p.should, borderColor: p.ground, borderWidth: { bottom: 2 }, maxBarThickness: 56 }
    ];
    return { type: 'bar', data: { labels: runs.map(function (r) { return r.tick; }), datasets: sets }, plugins: [totals],
      options: options(p, { x: x, y: y }, function (item) { return item.dataset.label + ': ' + item.raw; }, runTitle, true) };
  }

  // a line over the runs with a gap where a run has no value, this run as a larger diamond
  function lineSet(p, label, values) {
    return {
      label: label, data: values, borderColor: p.ink, borderWidth: 2, spanGaps: false, backgroundColor: p.ink,
      pointStyle: data.runs.map(function (r) { return r.current ? 'rectRot' : 'circle'; }),
      pointRadius: data.runs.map(function (r) { return r.current ? 7 : 4; }),
      pointHoverRadius: data.runs.map(function (r) { return r.current ? 8 : 6; })
    };
  }

  // the value of this run, written at its point: under it when the line comes down to it, else over it
  function atThisRun(p, texts) {
    return { id: 'sjCurrent', afterDatasetsDraw: function (chart) {
      var points = chart.getDatasetMeta(0).data;
      var values = chart.data.datasets[0].data;
      data.runs.forEach(function (run, i) {
        if (!run.current || !points[i] || values[i] === null) return;
        var falls = i > 0 && values[i - 1] !== null && values[i - 1] > values[i];
        write(chart, p, texts[i], points[i].x, points[i].y, falls);
      });
    } };
  }

  function median(canvas, p) {
    var texts = data.runs.map(function (r) { return r.lcpText; });
    var sets = [lineSet(p, WORDS.medianAxis, data.runs.map(function (r) { return r.lcp; }))];
    roomForRuns(canvas);
    return { type: 'line', data: { labels: data.runs.map(function (r) { return r.tick; }), datasets: sets }, plugins: [atThisRun(p, texts)],
      options: options(p, { x: runAxis(p), y: valueAxis(p, WORDS.medianAxis) }, function (item) { return texts[item.dataIndex]; }, runTitle, false) };
  }

  // the date of this run, for the tooltip of a bar of now
  function nowWhen() {
    var now = data.runs.filter(function (r) { return r.current; })[0];
    return now ? now.when : WORDS.thisRun;
  }

  function pairs(kind) {
    return function (canvas, p) {
      var holder = canvas.closest('[data-run]');
      var set = holder ? data.pairs[Number(holder.getAttribute('data-run'))] : null;
      if (!set || set[kind].length === 0) return null;
      var rows = set[kind];
      canvas.parentNode.style.height = (rows.length * ROW + 90) + 'px';
      var y = {
        grid: { display: false }, border: { color: p.muted },
        ticks: { color: p.ink, autoSkip: false, callback: function (value) {
          var row = rows[value];
          var moved = WORDS.change[row.change] + ' by ' + row.by;
          if (this.chart.width < NARROW) return [fit(row.name, 20), row.where, moved];
          return [fit(row.name, 48), row.where + ', ' + moved];
        } }
      };
      var sets = [
        { label: WORDS.before, data: rows.map(function (r) { return r.before; }), backgroundColor: p.ground, borderColor: p.muted, borderWidth: 2, borderSkipped: false, maxBarThickness: 18 },
        { label: WORDS.now, data: rows.map(function (r) { return r.now; }), backgroundColor: p.ink, maxBarThickness: 18 }
      ];
      var label = function (item) {
        var row = rows[item.dataIndex];
        return item.datasetIndex === 0 ? WORDS.before + ' (' + set.when + '): ' + row.beforeText : WORDS.now + ' (' + nowWhen() + '): ' + row.nowText;
      };
      var title = function (items) { return items.length > 0 ? rows[items[0].dataIndex].name + ' ' + rows[items[0].dataIndex].where : ''; };
      var made = options(p, { x: axis(p, kind === 'time' ? WORDS.timeAxis : WORDS.sizeAxis), y: y }, label, title, true);
      made.indexAxis = 'y';
      made.interaction = { mode: 'index', axis: 'y', intersect: false };
      return { type: 'bar', data: { labels: rows.map(function (r) { return r.name; }), datasets: sets }, options: made };
    };
  }

  function chosenTrend() {
    var select = document.querySelector('[data-chart-select]');
    return data.trends[select ? select.selectedIndex : 0] || data.trends[0];
  }

  // the numbers of the chosen page as a table, newest first: built from elements, so a text stays a text
  function fillTable(trend) {
    var box = document.querySelector('[data-chart-table]');
    if (!box) return;
    var table = document.createElement('table');
    table.className = 'm';
    var cell = function (row, tag, text) {
      var made = document.createElement(tag);
      made.textContent = text;
      row.appendChild(made);
    };
    var head = table.createTHead().insertRow();
    cell(head, 'th', WORDS.run);
    cell(head, 'th', trend.title);
    var body = table.createTBody();
    for (var i = data.runs.length - 1; i >= 0; i--) {
      var row = body.insertRow();
      cell(row, 'td', data.runs[i].when + (data.runs[i].current ? ' (' + WORDS.thisRun + ')' : ''));
      cell(row, 'td', trend.texts[i]);
    }
    box.textContent = '';
    box.appendChild(table);
  }

  function page(canvas, p) {
    var trend = chosenTrend();
    if (!trend) return null;
    canvas.setAttribute('aria-label', trend.text);
    var line = { label: WORDS.median + trend.medianText, data: data.runs.map(function () { return trend.median; }), borderColor: p.muted, backgroundColor: p.muted, borderWidth: 1.5, borderDash: [6, 4], pointStyle: 'line', pointRadius: 0, pointHoverRadius: 0 };
    var label = function (item) { return item.datasetIndex === 0 ? WORDS.metric[trend.metric] + ': ' + trend.texts[item.dataIndex] : WORDS.median + trend.medianText; };
    roomForRuns(canvas);
    var made = options(p, { x: runAxis(p), y: valueAxis(p, WORDS.axis[trend.metric]) }, label, runTitle, true);
    // the legend draws each as its line, solid and dashed
    made.plugins.legend.labels = { color: p.ink, padding: 12, usePointStyle: true, pointStyleWidth: 24, generateLabels: function (chart) {
      return chart.data.datasets.map(function (set, i) {
        return { text: set.label, datasetIndex: i, pointStyle: 'line', strokeStyle: set.borderColor, lineWidth: 2, lineDash: set.borderDash || [], fontColor: p.ink, hidden: !chart.isDatasetVisible(i) };
      });
    } };
    return { type: 'line', data: { labels: data.runs.map(function (r) { return r.tick; }), datasets: [lineSet(p, WORDS.metric[trend.metric], trend.values), line] },
      plugins: [atThisRun(p, trend.texts)], options: made };
  }

  var BUILD = { problems: problems, median: median, time: pairs('time'), size: pairs('size'), page: page };

  function drop(entry) {
    if (entry.chart) entry.chart.destroy();
    entry.chart = null;
  }

  // makes the chart of each canvas that has a size now and none yet; data-drawn counts the drawings of a canvas
  function sync() {
    Chart.defaults.font.family = token('--sj-chart-font');
    entries.forEach(function (entry) {
      if (entry.chart || entry.canvas.parentNode.clientWidth === 0) return;
      var config = BUILD[entry.canvas.getAttribute('data-chart')](entry.canvas, palette());
      if (!config) return;
      entry.chart = new Chart(entry.canvas, config);
      entry.count += 1;
      entry.canvas.setAttribute('data-drawn', String(entry.count));
    });
  }

  function redraw() {
    entries.forEach(drop);
    sync();
  }

  function bindSelect() {
    var select = document.querySelector('[data-chart-select]');
    if (!select) return;
    fillTable(chosenTrend());
    select.addEventListener('change', function () {
      entries.forEach(function (entry) { if (entry.canvas.getAttribute('data-chart') === 'page') drop(entry); });
      fillTable(chosenTrend());
      sync();
    });
  }

  function init() {
    if (!Chart || !read()) return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-chart-holder]'), function (holder) { holder.hidden = false; });
    var history = document.querySelector('[data-part="cmp-history"]');
    if (history && history.querySelector('canvas[data-chart="median"]')) history.classList.add('sj-charted');
    entries = Array.prototype.map.call(document.querySelectorAll('canvas[data-chart]'), function (canvas) { return { canvas: canvas, chart: null, count: 0 }; });
    bindSelect();
    // Day or Night is on the page element; a tab or a comparison is shown by taking its hidden attribute away
    new MutationObserver(redraw).observe(root, { attributes: true, attributeFilter: ['data-mode'] });
    var shown = new MutationObserver(sync);
    Array.prototype.forEach.call(document.querySelectorAll('#compare, #compare [data-compare-run]'), function (el) { shown.observe(el, { attributes: true, attributeFilter: ['hidden'] }); });
    sync();
  }

  // after SCRIPT's own start, which was bound first, has hidden the tabs that are not open
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();`;
