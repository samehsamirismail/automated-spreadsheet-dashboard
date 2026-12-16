/**
 * Spreadsheet to dashboard: menu, settings and the sheet writing.
 * Run from the sheet with the messy data open: Dashboard > Build dashboard from this sheet.
 */

var CLEAN_SHEET = 'Clean Data';
var DASH_SHEET = 'Dashboard';
var CHART_DATA_SHEET = 'Dashboard Data';
var GENERATED = [CLEAN_SHEET, DASH_SHEET, CHART_DATA_SHEET];

var COLORS = { ink: '#1f2933', muted: '#616e7c', line: '#d9dee5', tileBg: '#f5f7fa', accent: '#2f6fde' };
var SERIES = ['#2f6fde', '#16a394', '#e8833a', '#8a5cd6', '#d64f6b', '#7a8b99'];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Dashboard')
    .addItem('Build dashboard from this sheet', 'buildDashboard')
    .addItem('Build without Claude (rules only)', 'buildDashboardOffline')
    .addSeparator()
    .addItem('Set Claude API key', 'setApiKey')
    .addToUi();
}

function setApiKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Claude API key', 'Paste your Anthropic API key. It is stored in this script\'s properties.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = r.getResponseText().trim();
  if (!key) return;
  PropertiesService.getScriptProperties().setProperty('ANTHROPIC_API_KEY', key);
  ui.alert('Saved.');
}

function buildDashboard() { build_(true); }
function buildDashboardOffline() { build_(false); }

function build_(useClaude) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var source = ss.getActiveSheet();
  if (GENERATED.indexOf(source.getName()) !== -1) {
    SpreadsheetApp.getUi().alert('Open the sheet with your raw data first, then run this again.');
    return;
  }
  var range = source.getDataRange();
  var raw = range.getValues();
  if (raw.length < 2) { SpreadsheetApp.getUi().alert('This sheet has no data to work with.'); return; }

  var plan = null, note = 'Plan made by rules (no Claude).';
  if (useClaude) {
    ss.toast('Claude is reading the sheet...', 'Dashboard', 60);
    try {
      plan = requestPlanFromClaude(range.getDisplayValues(), source.getName());
      note = 'Plan made by Claude (' + getClaudeConfig_().model + ').';
    } catch (e) {
      note = 'Claude was not used: ' + e.message + ' Fell back to rules.';
    }
  }
  plan = validatePlan(plan, raw);

  ss.toast('Cleaning data...', 'Dashboard', 30);
  var table = cleanTable(raw, plan);
  if (!table.rows.length) { SpreadsheetApp.getUi().alert('No usable rows were left after cleaning.'); return; }

  writeCleanSheet_(ss, table);
  writeDashboard_(ss, source.getName(), plan, table, note);
  ss.toast('Done. ' + table.rows.length + ' clean rows.', 'Dashboard', 5);
}

function resetSheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (sh) {
    sh.getCharts().forEach(function (c) { sh.removeChart(c); });
    sh.clear();
    sh.getBandings().forEach(function (b) { b.remove(); });
  } else {
    sh = ss.insertSheet(name);
  }
  return sh;
}

var NUMBER_FORMATS = { currency: '#,##0.00', number: '#,##0.##', percent: '0.0%', date: 'yyyy-mm-dd' };

function writeCleanSheet_(ss, table) {
  var sh = resetSheet_(ss, CLEAN_SHEET);
  var values = [table.header].concat(table.rows);
  sh.getRange(1, 1, values.length, table.header.length).setValues(values);
  table.types.forEach(function (t, i) {
    if (NUMBER_FORMATS[t]) sh.getRange(2, i + 1, table.rows.length, 1).setNumberFormat(NUMBER_FORMATS[t]);
  });
  sh.getRange(1, 1, 1, table.header.length).setFontWeight('bold');
  sh.getRange(1, 1, values.length, table.header.length).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY);
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, table.header.length);
  if (sh.getFilter()) sh.getFilter().remove();
  sh.getRange(1, 1, values.length, table.header.length).createFilter();
}

function colLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

/** KPI formulas point at the Clean Data sheet, so editing clean rows updates the tiles. */
function kpiFormula_(kpi, table) {
  if (kpi.column === COUNT_METRIC) return "=COUNTA('" + CLEAN_SHEET + "'!A2:A)";
  var col = colLetter_(table.header.indexOf(kpi.column) + 1);
  var ref = "'" + CLEAN_SHEET + "'!" + col + '2:' + col;
  var fn = { sum: 'SUM', avg: 'AVERAGE', count: 'COUNTA', count_distinct: 'COUNTUNIQUE', min: 'MIN', max: 'MAX' }[kpi.agg];
  return '=IFERROR(' + fn + '(' + ref + '),0)';
}

function kpiFormat_(kpi, table) {
  if (kpi.column === COUNT_METRIC || kpi.agg === 'count' || kpi.agg === 'count_distinct') return '#,##0';
  var t = table.types[table.header.indexOf(kpi.column)];
  if (t === 'percent') return '0.0%';
  if (t === 'date') return 'yyyy-mm-dd';
  return '#,##0';
}

function writeDashboard_(ss, sourceName, plan, table, note) {
  var dash = resetSheet_(ss, DASH_SHEET);
  var data = resetSheet_(ss, CHART_DATA_SHEET);
  dash.setHiddenGridlines(true);
  dash.setColumnWidths(1, 12, 110);
  dash.setColumnWidth(1, 24);

  // Title block
  dash.getRange('B2').setValue(plan.title).setFontSize(20).setFontWeight('bold').setFontColor(COLORS.ink);
  var r = table.report;
  dash.getRange('B3').setValue('Source: ' + sourceName + '  |  ' + r.outputRows + ' clean rows from ' + r.inputRows +
    '  |  Updated ' + Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm'))
    .setFontColor(COLORS.muted);

  // KPI tiles, two columns wide each
  plan.kpis.forEach(function (k, i) {
    var col = 2 + i * 2;
    dash.getRange(5, col, 1, 2).merge().setValue(k.label).setFontColor(COLORS.muted).setFontSize(10);
    dash.getRange(6, col, 1, 2).merge().setFormula(kpiFormula_(k, table)).setNumberFormat(kpiFormat_(k, table))
      .setFontSize(22).setFontWeight('bold').setFontColor(COLORS.ink);
    dash.getRange(5, col, 2, 2).setBackground(COLORS.tileBg)
      .setBorder(true, true, true, true, false, false, COLORS.line, SpreadsheetApp.BorderStyle.SOLID);
  });
  dash.setRowHeight(6, 44);

  // Charts: data goes to the helper sheet, charts sit on the dashboard in a 2-wide grid
  var dataCol = 1;
  plan.charts.forEach(function (c, i) {
    var rows = aggregateForChart(table, c);
    if (!rows.length) return;
    var metricLabel = c.metric === COUNT_METRIC ? 'Records' : (c.agg === 'sum' ? c.metric : c.agg + ' of ' + c.metric);
    var block = [[c.dimension, metricLabel]].concat(rows);
    var rng = data.getRange(1, dataCol, block.length, 2);
    rng.setValues(block);
    data.getRange(2, dataCol, rows.length, 1).setNumberFormat('@');
    var type = { column: Charts.ChartType.COLUMN, bar: Charts.ChartType.BAR, line: Charts.ChartType.LINE, pie: Charts.ChartType.PIE }[c.type];
    var builder = dash.newChart().setChartType(type).addRange(rng).setNumHeaders(1)
      .setPosition(8 + Math.floor(i / 2) * 20, 2 + (i % 2) * 6, 0, 0)
      .setOption('title', c.title)
      .setOption('width', 640).setOption('height', 360)
      .setOption('legend', { position: c.type === 'pie' ? 'right' : 'none' })
      .setOption('colors', c.type === 'pie' ? SERIES : [SERIES[i % SERIES.length]]);
    if (c.type === 'pie') builder.setOption('pieHole', 0.45);
    dash.insertChart(builder.build());
    dataCol += 3;
  });

  // Notes: what Claude saw and what cleaning changed
  var notesRow = 8 + Math.ceil(plan.charts.length / 2) * 20;
  var lines = [note,
    'Cleaning: ' + r.fixedCells + ' cells normalized, ' + r.blankedCells + ' unreadable cells blanked, ' +
    r.duplicates + ' duplicate rows, ' + r.emptyRows + ' empty rows, ' + r.headerRepeats + ' repeated headers and ' +
    r.totalRows + ' total rows removed.'].concat(plan.insights);
  dash.getRange(notesRow, 2).setValue('Notes').setFontWeight('bold').setFontColor(COLORS.ink);
  dash.getRange(notesRow + 1, 2, lines.length, 1).setValues(lines.map(function (l) { return [l]; }))
    .setFontColor(COLORS.muted).setWrap(false);

  data.hideSheet();
  ss.setActiveSheet(dash);
}
