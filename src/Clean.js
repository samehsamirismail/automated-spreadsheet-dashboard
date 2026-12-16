/**
 * Cleaning and aggregation logic. Pure functions with no Apps Script calls,
 * so the same file runs in Google Apps Script and in Node for tests.
 */

var COLUMN_TYPES = ['text', 'category', 'number', 'currency', 'percent', 'date', 'boolean', 'skip'];
var AGGREGATIONS = ['sum', 'avg', 'count', 'count_distinct', 'min', 'max'];
var CHART_TYPES = ['column', 'bar', 'line', 'pie'];
var DATE_GRAINS = ['none', 'month', 'quarter', 'year'];
var COUNT_METRIC = '__count__';

function isBlank_(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Converts Arabic-Indic and Persian digits to ASCII digits. */
function normalizeDigits_(s) {
  return s.replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
          .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
          .replace(/\u066B/g, '.').replace(/\u066C/g, ',');
}

function cleanText_(v) {
  if (isBlank_(v)) return '';
  if (v instanceof Date) return dateBucket_(v, 'none');
  return String(v).replace(/\s+/g, ' ').trim();
}

/** Parses "SAR 1,250.50", "(300)", "12%", "1 200", "١٢٣" and similar. Returns null when not a number. */
function parseNumber_(v, isPercent) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (isBlank_(v) || v instanceof Date) return null;
  var s = normalizeDigits_(String(v)).trim();
  if (/^(n\/?a|null|none|-+|—)$/i.test(s)) return null;
  var negative = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s);
  var hasPercent = s.indexOf('%') !== -1;
  s = s.replace(/[^0-9.,eE]/g, '');
  if (s === '') return null;
  // "1.234,56" (comma decimal) vs "1,234.56" (comma thousands)
  var lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot && s.length - lastComma === 3 && lastDot !== -1) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(/,/g, '');
  }
  var n = parseFloat(s);
  if (isNaN(n)) return null;
  if (negative) n = -Math.abs(n);
  if (hasPercent || (isPercent && Math.abs(n) > 1)) n = n / 100;
  return n;
}

var MONTHS_ = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

/**
 * Parses a date. Slash or dot dates are read day first (dd/mm/yyyy), which is the
 * common format in Saudi Arabia, unless the first part is over 12.
 * shortcut: no per-sheet detection of mm/dd/yyyy, add it if US-format sheets show up.
 */
function parseDate_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === 'number') {
    // Sheets/Excel serial day number
    if (v > 20000 && v < 80000) { var e = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000); return makeDate_(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate()); }
    return null;
  }
  if (isBlank_(v)) return null;
  var s = normalizeDigits_(String(v)).trim();
  var m;
  if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) {
    return makeDate_(+m[1], +m[2] - 1, +m[3]);
  }
  if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/))) {
    var a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    return b > 12 ? makeDate_(y, a - 1, b) : makeDate_(y, b - 1, a);
  }
  if ((m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-,]+(\d{4})$/))) {
    var mo = MONTHS_[m[2].slice(0, 3).toLowerCase()];
    return mo === undefined ? null : makeDate_(+m[3], mo, +m[1]);
  }
  if ((m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {
    var mo2 = MONTHS_[m[1].slice(0, 3).toLowerCase()];
    return mo2 === undefined ? null : makeDate_(+m[3], mo2, +m[2]);
  }
  return null;
}

function makeDate_(y, mo, d) {
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
  // Local midnight, so Sheets shows the same calendar day in the spreadsheet's time zone.
  var dt = new Date(y, mo, d);
  return dt.getMonth() === mo ? dt : null;
}

function parseBoolean_(v) {
  if (typeof v === 'boolean') return v;
  var s = cleanText_(v).toLowerCase();
  if (/^(y|yes|true|1|done|active|نعم)$/.test(s)) return true;
  if (/^(n|no|false|0|inactive|لا)$/.test(s)) return false;
  return null;
}

/** Picks the header row: the first row among the first 15 where most cells are non-numeric text. */
function guessHeaderRow_(rows) {
  var best = 0, bestScore = -1;
  for (var i = 0; i < Math.min(rows.length, 15); i++) {
    var filled = rows[i].filter(function (c) { return !isBlank_(c); });
    var texty = filled.filter(function (c) { return typeof c === 'string' && parseNumber_(c) === null && parseDate_(c) === null; });
    var score = texty.length * 2 - (filled.length - texty.length) * 3;
    if (filled.length >= 2 && score > bestScore) { best = i; bestScore = score; }
  }
  return best;
}

/** Removes columns and rows that are completely empty. */
function trimEmpty_(rows) {
  rows = rows.filter(function (r) { return r.some(function (c) { return !isBlank_(c); }); });
  if (!rows.length) return rows;
  var width = Math.max.apply(null, rows.map(function (r) { return r.length; }));
  var keep = [];
  for (var c = 0; c < width; c++) {
    if (rows.some(function (r) { return !isBlank_(r[c]); })) keep.push(c);
  }
  return rows.map(function (r) { return keep.map(function (c) { return r[c] === undefined ? '' : r[c]; }); });
}

/** Turns "  total_SALES amt " into "Total Sales Amt". */
function prettyName_(s) {
  return cleanText_(s).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').toLowerCase()
    .replace(/(^|\s)([a-z])/g, function (_, sp, ch) { return sp + ch.toUpperCase(); }) || 'Column';
}

/** Infers a column type from its values. Used when Claude is not available. */
function inferType_(header, values) {
  var vals = values.filter(function (v) { return !isBlank_(v); });
  if (!vals.length) return 'skip';
  var h = String(header).toLowerCase();
  var count = function (fn) { return vals.filter(function (v) { return fn(v) !== null; }).length / vals.length; };
  if (/date|day|month|time|تاريخ/.test(h) && count(parseDate_) > 0.6) return 'date';
  if (count(function (v) { return typeof v === 'number' ? null : parseDate_(v); }) > 0.8) return 'date';
  if (count(function (v) { return typeof v === 'boolean' ? v : (/^(y|yes|n|no|true|false)$/i.test(cleanText_(v)) ? true : null); }) > 0.9) return 'boolean';
  if (count(function (v) { return parseNumber_(v); }) > 0.8) {
    if (/%|percent|rate|ratio|margin/.test(h) || vals.some(function (v) { return /%/.test(String(v)); })) return 'percent';
    if (/amount|price|cost|revenue|sales|total|value|budget|sar|usd|\$|ريال/.test(h) ||
        vals.some(function (v) { return /[$€£]|sar|usd|ريال/i.test(String(v)); })) return 'currency';
    if (/(^|\s)(id|no|number|code|phone|zip)$/.test(h)) return 'text';
    return 'number';
  }
  var distinct = {};
  vals.forEach(function (v) { distinct[cleanText_(v).toLowerCase()] = true; });
  var n = Object.keys(distinct).length;
  return (n <= 30 && n <= vals.length * 0.6) ? 'category' : 'text';
}

/** Builds a plan without Claude: types from the data, plus a few default KPIs and charts. */
function heuristicPlan(rawRows) {
  var rows = trimEmpty_(rawRows);
  var h = guessHeaderRow_(rows);
  var headers = rows[h] || [];
  var body = rows.slice(h + 1, h + 201);
  var columns = headers.map(function (hd, i) {
    var label = cleanText_(hd) || ('Column ' + (i + 1));
    return { source: label, name: prettyName_(label), type: inferType_(label, body.map(function (r) { return r[i]; })) };
  });
  var by = function (types) { return columns.filter(function (c) { return types.indexOf(c.type) !== -1; }); };
  var metrics = by(['currency', 'number']), cats = by(['category']), dates = by(['date']);
  var kpis = [{ label: 'Records', column: COUNT_METRIC, agg: 'count' }];
  metrics.slice(0, 3).forEach(function (m) { kpis.push({ label: 'Total ' + m.name, column: m.name, agg: 'sum' }); });
  var metric = metrics[0] ? metrics[0].name : COUNT_METRIC;
  var metricAgg = metrics[0] ? 'sum' : 'count';
  var charts = [];
  if (dates[0]) charts.push({ title: (metrics[0] ? metrics[0].name : 'Records') + ' by month', type: 'line', dimension: dates[0].name, metric: metric, agg: metricAgg, date_grain: 'month', limit: 24 });
  cats.slice(0, 3).forEach(function (c, i) {
    charts.push({ title: (metrics[0] ? metrics[0].name : 'Records') + ' by ' + c.name, type: i === 1 ? 'pie' : 'column', dimension: c.name, metric: metric, agg: metricAgg, date_grain: 'none', limit: 10 });
  });
  return { header_row: h + 1, title: 'Dashboard', columns: columns, kpis: kpis, charts: charts, insights: [] };
}

/**
 * Checks a plan (from Claude or elsewhere) against the real data and drops
 * anything that points at a column that does not exist. Fills gaps from the heuristic plan.
 */
function validatePlan(plan, rawRows) {
  var fallback = heuristicPlan(rawRows);
  if (!plan || !plan.columns || !plan.columns.length) return fallback;
  var rows = trimEmpty_(rawRows);
  var h = (plan.header_row | 0) - 1;
  if (h < 0 || h >= rows.length) h = fallback.header_row - 1;
  var headers = rows[h].map(function (x, i) { return cleanText_(x) || ('Column ' + (i + 1)); });
  var used = {};
  var columns = headers.map(function (hd, i) {
    var match = plan.columns.filter(function (c) { return cleanText_(c.source).toLowerCase() === hd.toLowerCase(); })[0];
    var base = fallback.header_row - 1 === h ? fallback.columns[i] : null;
    var name = prettyName_(match && match.name ? match.name : hd);
    while (used[name.toLowerCase()]) name += ' 2';
    used[name.toLowerCase()] = true;
    var type = match && COLUMN_TYPES.indexOf(match.type) !== -1 ? match.type : (base ? base.type : 'text');
    return { source: hd, name: name, type: type };
  });
  var names = {};
  columns.forEach(function (c) { if (c.type !== 'skip') names[c.name.toLowerCase()] = c.name; });
  var resolve = function (n) { return n === COUNT_METRIC ? n : names[String(n || '').toLowerCase()]; };
  var kpis = (plan.kpis || []).filter(function (k) {
    k.column = resolve(k.column);
    return k.column && AGGREGATIONS.indexOf(k.agg) !== -1;
  }).slice(0, 6);
  var charts = (plan.charts || []).filter(function (c) {
    c.dimension = resolve(c.dimension);
    c.metric = resolve(c.metric) || COUNT_METRIC;
    if (c.metric === COUNT_METRIC) c.agg = 'count';
    if (CHART_TYPES.indexOf(c.type) === -1) c.type = 'column';
    if (DATE_GRAINS.indexOf(c.date_grain) === -1) c.date_grain = 'none';
    if (['sum', 'avg', 'count', 'min', 'max'].indexOf(c.agg) === -1) c.agg = 'sum';
    c.limit = Math.max(3, Math.min(c.limit | 0 || 10, 36));
    return c.dimension && c.dimension !== COUNT_METRIC;
  }).slice(0, 6);
  return {
    header_row: h + 1,
    title: cleanText_(plan.title) || fallback.title,
    columns: columns,
    kpis: kpis.length ? kpis : fallback.kpis,
    charts: charts.length ? charts : fallback.charts,
    insights: (plan.insights || []).map(cleanText_).filter(String).slice(0, 5)
  };
}

/**
 * Applies the plan to the raw rows. Returns the clean header, typed rows and a
 * report of what was changed.
 */
function cleanTable(rawRows, plan) {
  var rows = trimEmpty_(rawRows);
  var h = plan.header_row - 1;
  var cols = plan.columns.map(function (c, i) { return { idx: i, name: c.name, type: c.type }; })
    .filter(function (c) { return c.type !== 'skip'; });
  var headerKey = rows[h].map(function (x) { return cleanText_(x).toLowerCase(); }).join('|');
  var report = { inputRows: rows.length - h - 1, emptyRows: 0, headerRepeats: 0, totalRows: 0, duplicates: 0, fixedCells: 0, blankedCells: 0 };
  var seen = {}, out = [];
  var categorySpellings = {};

  rows.slice(h + 1).forEach(function (r) {
    if (r.map(function (x) { return cleanText_(x).toLowerCase(); }).join('|') === headerKey) { report.headerRepeats++; return; }
    var firstText = cleanText_(r.filter(function (c) { return !isBlank_(c); })[0]).toLowerCase();
    if (/^(grand\s+)?(sub)?total\b|^الإجمالي|^المجموع/.test(firstText)) { report.totalRows++; return; }
    var rec = cols.map(function (c) {
      var raw = r[c.idx], val;
      switch (c.type) {
        case 'number': case 'currency': val = parseNumber_(raw, false); break;
        case 'percent': val = parseNumber_(raw, true); break;
        case 'date': val = parseDate_(raw); break;
        case 'boolean': val = parseBoolean_(raw); break;
        default: val = cleanText_(raw);
      }
      if (val === null || val === '') {
        if (!isBlank_(raw)) report.blankedCells++;
        return '';
      }
      if (typeof raw === 'string' && String(val) !== raw && !(val instanceof Date)) report.fixedCells++;
      else if (typeof raw === 'string' && val instanceof Date) report.fixedCells++;
      if (c.type === 'category') {
        var key = val.toLowerCase();
        var counts = categorySpellings[c.idx + ':' + key] = categorySpellings[c.idx + ':' + key] || {};
        counts[val] = (counts[val] || 0) + 1;
      }
      return val;
    });
    if (rec.every(function (v) { return v === ''; })) { report.emptyRows++; return; }
    var key = JSON.stringify(rec);
    if (seen[key]) { report.duplicates++; return; }
    seen[key] = true;
    out.push(rec);
  });

  // Make "riyadh", "Riyadh " and "RIYADH" one category, using the most common spelling.
  cols.forEach(function (c, ci) {
    if (c.type !== 'category') return;
    out.forEach(function (rec) {
      if (rec[ci] === '') return;
      var counts = categorySpellings[c.idx + ':' + rec[ci].toLowerCase()];
      var best = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); })[0];
      if (best !== rec[ci]) { rec[ci] = best; report.fixedCells++; }
    });
  });

  report.outputRows = out.length;
  return { header: cols.map(function (c) { return c.name; }), types: cols.map(function (c) { return c.type; }), rows: out, report: report };
}

function dateBucket_(d, grain) {
  var y = d.getFullYear(), m = d.getMonth();
  if (grain === 'year') return String(y);
  if (grain === 'quarter') return y + ' Q' + (Math.floor(m / 3) + 1);
  if (grain === 'month') return y + '-' + (m < 9 ? '0' : '') + (m + 1);
  return y + '-' + (m < 9 ? '0' : '') + (m + 1) + '-' + (d.getDate() < 10 ? '0' : '') + d.getDate();
}

/** Groups the clean table for one chart. Returns [[dimension, value], ...]. */
function aggregateForChart(table, chart) {
  var di = table.header.indexOf(chart.dimension);
  var mi = chart.metric === COUNT_METRIC ? -1 : table.header.indexOf(chart.metric);
  var isDate = table.types[di] === 'date';
  var groups = {};
  table.rows.forEach(function (r) {
    var d = r[di];
    if (d === '') return;
    var key = isDate ? dateBucket_(d, chart.date_grain || 'month') : String(d);
    var g = groups[key] = groups[key] || { n: 0, sum: 0, vals: 0, min: Infinity, max: -Infinity };
    g.n++;
    if (mi >= 0 && typeof r[mi] === 'number') {
      g.sum += r[mi]; g.vals++;
      g.min = Math.min(g.min, r[mi]); g.max = Math.max(g.max, r[mi]);
    }
  });
  var result = Object.keys(groups).map(function (k) {
    var g = groups[k], v;
    switch (chart.agg) {
      case 'count': v = g.n; break;
      case 'avg': v = g.vals ? g.sum / g.vals : 0; break;
      case 'min': v = g.vals ? g.min : 0; break;
      case 'max': v = g.vals ? g.max : 0; break;
      default: v = g.sum;
    }
    return [k, Math.round(v * 100) / 100];
  });
  if (isDate) {
    result.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    return result.slice(-chart.limit);
  }
  result.sort(function (a, b) { return b[1] - a[1]; });
  if (result.length > chart.limit) {
    var rest = result.slice(chart.limit - 1);
    result = result.slice(0, chart.limit - 1);
    if (chart.agg === 'sum' || chart.agg === 'count') {
      result.push(['Other', Math.round(rest.reduce(function (s, x) { return s + x[1]; }, 0) * 100) / 100]);
    }
  }
  return result;
}

if (typeof module !== 'undefined') {
  module.exports = {
    parseNumber_: parseNumber_, parseDate_: parseDate_, guessHeaderRow_: guessHeaderRow_,
    heuristicPlan: heuristicPlan, validatePlan: validatePlan, cleanTable: cleanTable,
    aggregateForChart: aggregateForChart, COUNT_METRIC: COUNT_METRIC
  };
}
