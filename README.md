# Automated spreadsheet dashboard

A Google Sheets script that takes a messy sheet and builds a clean data tab and a dashboard tab from it. Claude reads a sample of the sheet and decides what each column is, which headline numbers matter and which charts to draw. The script then does the cleaning and builds the dashboard inside the same spreadsheet.

## What it does

Open the sheet with your raw data and choose Dashboard > Build dashboard from this sheet. The script will:

1. Send the first 60 rows (as displayed) to Claude, which returns a plan: where the real header row is, a clean name and type for each column, 3 to 6 KPIs, 3 to 6 charts, and a few notes on what it saw.
2. Check that plan against the real data and drop anything that points at a column that does not exist.
3. Clean every row and write the result to a `Clean Data` tab with proper number, date and percent formats, a filter and frozen headers.
4. Build a `Dashboard` tab with KPI tiles, native Sheets charts and a notes section that lists what the cleaning changed.

The cleaning handles title rows above the header, blank rows and columns, repeated header rows, "Total" rows, exact duplicate rows, numbers stored as text ("SAR 12,500.00", "(500)", "7.5%", "1.234,56"), Arabic-Indic digits, mixed date formats ("05/01/2026", "2026-01-09", "14 Feb 2026"), yes/no columns, and category values that differ only by case or spacing ("riyadh ", "RIYADH", "Riyadh").

KPI tiles are formulas on the `Clean Data` tab, so they update if you edit clean rows. Charts are built from a hidden `Dashboard Data` tab and refresh when you run the build again.

If no API key is set, or the Claude call fails, the script falls back to a rules-only plan and says so in the notes. You can also pick Build without Claude (rules only) from the menu.

## Setup

You need a Google account and an Anthropic API key from https://console.anthropic.com.

### Option 1: paste into the sheet

1. Open the spreadsheet and go to Extensions > Apps Script.
2. Create three script files named `Clean`, `Claude` and `Code`, and paste in the contents of `src/Clean.js`, `src/Claude.js` and `src/Code.js`.
3. In Project Settings, tick "Show appsscript.json manifest file in editor", then replace its contents with `src/appsscript.json`.
4. Save, go back to the sheet and reload it. A Dashboard menu appears.
5. Choose Dashboard > Set Claude API key and paste your key. Google will ask you to authorize the script the first time.

### Option 2: push with clasp

```bash
npm install -g @google/clasp
clasp login
cp .clasp.json.example .clasp.json   # then put your script ID in it
clasp push
```

The script ID is in the Apps Script editor under Project Settings.

## Configuration

Script Properties (Apps Script editor > Project Settings > Script Properties):

| Property | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Required for the Claude plan. Set it from the menu. |
| `CLAUDE_MODEL` | Optional. Defaults to `claude-opus-5-5`. |

The default model call uses low effort to keep it fast, structured outputs so the plan is always valid JSON, and the API's server-side fallback in case a safety classifier declines the request.

## Data privacy

The first 60 rows of the sheet are sent to the Anthropic API to make the plan. The full data set is cleaned inside Google Apps Script and is not sent anywhere. Do not run the Claude option on data your organization does not allow you to send to an external API; use the rules-only option instead.

## Try it

`samples/messy_sales.csv` is a deliberately messy sales export. Import it into a new Google Sheet (File > Import) and run the build.

## Tests

The cleaning logic is plain JavaScript and runs in Node:

```bash
npm test
```

`tests/run.js` checks parsing and cleaning against the sample file. `tests/smoke.js` runs the whole menu action against mocked Google services and a mocked Claude reply.

## Files

| Path | Contents |
| --- | --- |
| `src/Code.js` | Menu, API key prompt, writing the clean tab and the dashboard |
| `src/Claude.js` | Prompt, JSON schema and the Messages API call |
| `src/Clean.js` | Header detection, type inference, cleaning and chart aggregation |
| `src/appsscript.json` | Apps Script manifest and permissions |

## Known limits

Dates written with slashes are read day first (dd/mm/yyyy) unless the first part is over 12. A sheet in US month-first format will have some dates swapped. The script works on one table per sheet; side-by-side tables in one tab are read as one table.
