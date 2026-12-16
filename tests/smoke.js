// Runs the full Apps Script flow (menu action -> Claude call -> sheets) against mocked
// Google services, to catch wiring mistakes. Run with: node tests/smoke.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const csv = fs.readFileSync(path.join(__dirname, '../samples/messy_sales.csv'), 'utf8');
const raw = csv.trim().split('\n').map(l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).slice(0, 8).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '')));

const calls = [];
// Chainable stub: every method call is logged and returns the stub again.
function stub(name, overrides = {}) {
  return new Proxy(function () {}, {
    get(_, prop) {
      if (prop in overrides) return overrides[prop];
      if (prop === 'forEach') return () => {};
      return (...args) => { calls.push(name + '.' + String(prop)); return stub(name + '.' + String(prop)); };
    }
  });
}
const source = stub('source', {
  getName: () => 'Raw Export',
  getDataRange: () => ({ getValues: () => raw, getDisplayValues: () => raw }),
});
const sheets = {};
const ss = stub('ss', {
  getActiveSheet: () => source,
  getSheetByName: () => null,
  insertSheet: (n) => (sheets[n] = stub(n, { getFilter: () => null })),
  getSpreadsheetTimeZone: () => 'Asia/Riyadh',
});
let request;
const plan = {
  header_row: 3, title: 'Sales H1 2026',
  columns: [{ source: 'order id', name: 'Order ID', type: 'skip' }, { source: 'Amount (SAR)', name: 'Amount', type: 'currency' }],
  kpis: [{ label: 'Revenue', column: 'Amount', agg: 'sum' }],
  charts: [{ title: 'By region', type: 'pie', dimension: 'Region', metric: 'Amount', agg: 'sum', date_grain: 'none', limit: 6 }],
  insights: ['Sample insight']
};
const ctx = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => ({ alert: (m) => { throw new Error('alert: ' + m); } }), BandingTheme: {}, BorderStyle: {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'ANTHROPIC_API_KEY' ? 'test-key' : null) }) },
  UrlFetchApp: { fetch: (url, opts) => { request = { url, opts }; return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(plan) }] }) }; } },
  Charts: { ChartType: { COLUMN: 'c', BAR: 'b', LINE: 'l', PIE: 'p' } },
  Utilities: { formatDate: () => '2026-12-16 12:00' },
  console,
};
vm.createContext(ctx);
for (const f of ['Clean.js', 'Claude.js', 'Code.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), ctx, { filename: f });

ctx.buildDashboard();
const body = JSON.parse(request.opts.payload);
assert.strictEqual(request.url, 'https://api.anthropic.com/v1/messages');
assert.strictEqual(body.model, 'claude-opus-5-5');
assert.strictEqual(body.output_config.format.type, 'json_schema');
assert.ok(body.messages[0].content.includes('Sample:'));
assert.ok(sheets['Clean Data'] && sheets['Dashboard'] && sheets['Dashboard Data']);
assert.ok(calls.includes('Dashboard.insertChart'));
console.log('smoke ok: ' + calls.length + ' sheet calls, request ' + request.opts.payload.length + ' bytes');
