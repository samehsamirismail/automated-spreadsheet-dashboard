/**
 * Asks Claude to read a sample of the messy sheet and return a dashboard plan as JSON.
 * The API key lives in Script Properties (ANTHROPIC_API_KEY), never in the code.
 */

var CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
var DEFAULT_MODEL = 'claude-opus-5-5';
var SAMPLE_ROWS = 60;

var PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['header_row', 'title', 'columns', 'kpis', 'charts', 'insights'],
  properties: {
    header_row: { type: 'integer', description: '1-based row number of the real header row in the sample' },
    title: { type: 'string' },
    columns: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['source', 'name', 'type'],
        properties: {
          source: { type: 'string', description: 'Header text exactly as it appears in the header row' },
          name: { type: 'string', description: 'Short, clean column name' },
          type: { type: 'string', enum: COLUMN_TYPES }
        }
      }
    },
    kpis: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['label', 'column', 'agg'],
        properties: {
          label: { type: 'string' },
          column: { type: 'string', description: 'Clean column name, or __count__ for number of records' },
          agg: { type: 'string', enum: AGGREGATIONS }
        }
      }
    },
    charts: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'type', 'dimension', 'metric', 'agg', 'date_grain', 'limit'],
        properties: {
          title: { type: 'string' },
          type: { type: 'string', enum: CHART_TYPES },
          dimension: { type: 'string', description: 'Clean name of a category, text or date column' },
          metric: { type: 'string', description: 'Clean name of a numeric column, or __count__' },
          agg: { type: 'string', enum: ['sum', 'avg', 'count', 'min', 'max'] },
          date_grain: { type: 'string', enum: DATE_GRAINS },
          limit: { type: 'integer' }
        }
      }
    },
    insights: { type: 'array', items: { type: 'string' } }
  }
};

var SYSTEM_PROMPT = [
  'You turn messy business spreadsheets into a dashboard plan.',
  'You get a sample of the sheet as tab-separated rows, numbered from 1. The sample may contain title rows, notes,',
  'blank rows, repeated headers, total rows, mixed formats, typos and Arabic or English text.',
  '',
  'Return a plan:',
  '- header_row: the row number of the real column header row.',
  '- columns: one entry for every non-empty cell in the header row, in order. Copy the header text exactly into',
  '  "source". Give each a short clean name in Title Case. Pick the type from the values, not only the header.',
  '  Use "skip" for columns with no analytical value (row numbers, notes, fully empty, internal IDs).',
  '  Use "category" for columns with a small set of repeated values, "text" for free text and identifiers.',
  '- kpis: 3 to 6 headline numbers a manager would want first. Use "__count__" with agg "count" for record counts.',
  '- charts: 3 to 6 charts that answer the obvious business questions. Use a date column with line charts and a',
  '  date_grain for trends, category columns for breakdowns (column or bar), and pie only for 6 or fewer groups.',
  '  Refer to columns by their clean names. limit is the max number of groups to show (top N).',
  '- insights: up to 5 short, specific observations about data quality or content you can see in the sample.',
  '  Do not invent figures you cannot see.',
  'Write the title and labels in the same language as the sheet headers.'
].join('\n');

function getClaudeConfig_() {
  var props = PropertiesService.getScriptProperties();
  return { apiKey: props.getProperty('ANTHROPIC_API_KEY'), model: props.getProperty('CLAUDE_MODEL') || DEFAULT_MODEL };
}

/** Builds the sample text Claude sees: the first rows as shown in the sheet. */
function buildSample_(displayRows) {
  return displayRows.slice(0, SAMPLE_ROWS).map(function (r, i) {
    return (i + 1) + '\t' + r.map(function (c) { return String(c).replace(/[\t\n\r]+/g, ' ').slice(0, 80); }).join('\t');
  }).join('\n');
}

/**
 * Calls the Messages API. Returns the parsed plan, or throws with a readable message.
 * Uses structured outputs so the reply is always valid JSON for PLAN_SCHEMA.
 */
function requestPlanFromClaude(displayRows, sheetName) {
  var cfg = getClaudeConfig_();
  if (!cfg.apiKey) throw new Error('No Claude API key set. Use Dashboard > Set Claude API key.');

  var body = {
    model: cfg.model,
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: PLAN_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: 'Sheet name: ' + sheetName + '\nTotal rows in sheet: ' + displayRows.length +
               '\n\nSample:\n' + buildSample_(displayRows)
    }]
  };
  var headers = { 'x-api-key': cfg.apiKey, 'anthropic-version': '2026-10-21' };
  if (cfg.model === DEFAULT_MODEL) {
    // If a safety classifier declines, the API retries on a fallback model inside the same call.
    body.fallbacks = 'default';
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  }

  var res = UrlFetchApp.fetch(CLAUDE_URL, {
    method: 'post', contentType: 'application/json', headers: headers,
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var json = JSON.parse(res.getContentText() || '{}');
  if (code !== 200) {
    var msg = json.error && json.error.message ? json.error.message : res.getContentText().slice(0, 300);
    throw new Error('Claude API error ' + code + ': ' + msg);
  }
  if (json.stop_reason === 'refusal') throw new Error('Claude declined to read this sheet.');
  if (json.stop_reason === 'max_tokens') throw new Error('Claude reply was cut off. Try a smaller sheet.');
  var text = (json.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  return JSON.parse(text);
}
