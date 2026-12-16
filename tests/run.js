// Run with: node tests/run.js
// Loads src/Clean.js and checks the cleaning on samples/messy_sales.csv.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../src/Clean.js');

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }

test('parseNumber_ handles messy formats', () => {
  assert.strictEqual(C.parseNumber_('SAR 12,500.00'), 12500);
  assert.strictEqual(C.parseNumber_('(500)'), -500);
  assert.strictEqual(C.parseNumber_('7.5%'), 0.075);
  assert.strictEqual(C.parseNumber_('5', true), 0.05);
  assert.strictEqual(C.parseNumber_('1.234,56'), 1234.56);
  assert.strictEqual(C.parseNumber_('١٨٬٥٠٠'), 18500);
  assert.strictEqual(C.parseNumber_('n/a'), null);
  assert.strictEqual(C.parseNumber_('Riyadh'), null);
});

test('parseDate_ reads day-first and named months', () => {
  const ymd = d => d && [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
  assert.strictEqual(ymd(C.parseDate_('05/01/2026')), '2026-1-5');
  assert.strictEqual(ymd(C.parseDate_('2026-01-09')), '2026-1-9');
  assert.strictEqual(ymd(C.parseDate_('14 Feb 2026')), '2026-2-14');
  assert.strictEqual(ymd(C.parseDate_('Apr 2 2026')), '2026-4-2');
  assert.strictEqual(ymd(C.parseDate_('12/25/2026')), '2026-12-25');
  assert.strictEqual(C.parseDate_('31/02/2026'), null);
  assert.strictEqual(C.parseDate_('hello'), null);
});

const raw = parseCsv(fs.readFileSync(path.join(__dirname, '../samples/messy_sales.csv'), 'utf8'));

test('heuristic plan finds the header and column types', () => {
  const plan = C.heuristicPlan(raw);
  assert.strictEqual(plan.header_row, 3); // row 3 after empty rows are dropped
  const types = Object.fromEntries(plan.columns.map(c => [c.name, c.type]));
  assert.strictEqual(types['Order Date'], 'date');
  assert.strictEqual(types['Region'], 'category');
  assert.strictEqual(types['Amount (sar)'], 'currency');
  assert.strictEqual(types['Discount'], 'percent');
  assert.strictEqual(types['Paid?'], 'boolean');
  assert.ok(plan.charts.length >= 2);
});

test('cleanTable removes junk rows and normalizes values', () => {
  const plan = C.validatePlan(null, raw);
  const t = C.cleanTable(raw, plan);
  assert.strictEqual(t.rows.length, 11);
  assert.strictEqual(t.report.duplicates, 1);
  assert.strictEqual(t.report.headerRepeats, 1);
  assert.strictEqual(t.report.totalRows, 1);
  const region = t.header.indexOf('Region');
  assert.deepStrictEqual([...new Set(t.rows.map(r => r[region]))].sort(), ['Dammam', 'Jeddah', 'Riyadh']);
  const amount = t.header.indexOf('Amount (sar)');
  assert.strictEqual(t.rows[0][amount], 12500);
  assert.strictEqual(t.rows.find(r => r[0] === '1006')[amount], ''); // n/a blanked
  const cat = t.header.indexOf('Product Category');
  assert.deepStrictEqual([...new Set(t.rows.map(r => r[cat]))].sort(), ['Hardware', 'Services', 'Software']);
});

test('validatePlan keeps a Claude plan and drops bad references', () => {
  const claudePlan = {
    header_row: 3, title: 'Sales H1 2026',
    columns: [
      { source: 'order id', name: 'Order ID', type: 'skip' },
      { source: 'Order Date', name: 'Date', type: 'date' },
      { source: 'REGION', name: 'Region', type: 'category' },
      { source: 'sales_rep', name: 'Sales Rep', type: 'category' },
      { source: 'Product Category', name: 'Category', type: 'category' },
      { source: 'Amount (SAR)', name: 'Amount', type: 'currency' },
      { source: 'Discount', name: 'Discount', type: 'percent' },
      { source: 'Paid?', name: 'Paid', type: 'boolean' }
    ],
    kpis: [{ label: 'Revenue', column: 'Amount', agg: 'sum' }, { label: 'Ghost', column: 'Nope', agg: 'sum' }],
    charts: [
      { title: 'Revenue by month', type: 'line', dimension: 'Date', metric: 'Amount', agg: 'sum', date_grain: 'month', limit: 12 },
      { title: 'By region', type: 'pie', dimension: 'region', metric: 'Amount', agg: 'sum', date_grain: 'none', limit: 6 },
      { title: 'Broken', type: 'column', dimension: 'Missing', metric: 'Amount', agg: 'sum', date_grain: 'none', limit: 5 }
    ],
    insights: ['One duplicate order (1005).']
  };
  const plan = C.validatePlan(claudePlan, raw);
  assert.strictEqual(plan.kpis.length, 1);
  assert.strictEqual(plan.charts.length, 2);
  const t = C.cleanTable(raw, plan);
  assert.ok(!t.header.includes('Order ID'));
  const byMonth = C.aggregateForChart(t, plan.charts[0]);
  assert.deepStrictEqual(byMonth.map(r => r[0]), ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  assert.strictEqual(byMonth[0][1], 12500 + 8200 + 4300);
  const byRegion = C.aggregateForChart(t, plan.charts[1]);
  assert.strictEqual(byRegion[0][0], 'Riyadh');
  assert.strictEqual(byRegion[0][1], 12500 + 8200 + 6750 + 18500);
});

console.log(passed + ' tests passed');
