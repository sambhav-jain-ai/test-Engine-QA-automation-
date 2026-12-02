const XLSX = require("xlsx");
const fs = require("fs");
const path = require("path");

/**
 * Normalize a raw row from XLSX/CSV into a consistent shape.
 * Handles different capitalization variants of column headers.
 *
 * Uses fuzzy matching: if exact key names aren't found, searches for column
 * headers that CONTAIN the keyword (case-insensitive). This handles cases like
 * "Test Case Title" matching "title", or "Test Steps" matching "steps".
 *
 * If no ID column is found by name, uses the FIRST column value as the ID
 * (common pattern: spreadsheets where column A contains IDs but the header
 * is non-standard or contains instructions).
 */
function normalizeRow(row, columnKeys) {
  // Exact match first, then fuzzy (contains) match
  const get = (...keys) => {
    // 1. Try exact match
    for (const k of keys) {
      if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
    }
    // 2. Try fuzzy: find a column header that contains one of the keywords
    const rowKeys = columnKeys || Object.keys(row);
    for (const keyword of keys) {
      const kw = keyword.toLowerCase();
      for (const col of rowKeys) {
        const colLower = col.toLowerCase();
        // Match if the column header contains the keyword as a whole word
        // e.g. "Test Case Title" contains "title", "Test Steps" contains "steps"
        if (colLower === kw) continue; // already tried exact
        if (colLower.includes(kw) && row[col] !== undefined && row[col] !== null && row[col] !== '') {
          return row[col];
        }
      }
    }
    return '';
  };

  // For ID: try standard names first, then fall back to the first column value
  let id = get('id', 'ID', 'Id', 'Test Case ID', 'Case ID', 'TC ID', 'No', 'S.No', '#');
  if (!id && columnKeys && columnKeys.length > 0) {
    // Use the first column's value as ID (common when header is non-standard)
    const firstCol = columnKeys[0];
    const val = row[firstCol];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      id = String(val).trim();
    }
  }

  return {
    id,
    module:         get('module', 'Module', 'MODULE'),
    title:          get('title', 'Title', 'TITLE', 'name', 'Name'),
    endpoints:      get('endpoints', 'Endpoints', 'ENDPOINTS', 'endpoint', 'Endpoint'),
    preconditions:  get('preconditions', 'Preconditions', 'PRECONDITIONS', 'pre-conditions', 'Pre-conditions'),
    steps:          get('steps', 'Steps', 'STEPS'),
    testData:       get('testData', 'Test Data', 'test_data', 'TestData', 'data', 'Data'),
    expectedResult: get('expectedResult', 'Expected Result', 'expected_result', 'ExpectedResult', 'Expected', 'expected'),
    actualResult:   get('actualResult', 'Actual Result', 'actual_result', 'ActualResult'),
    status:         get('status', 'Status', 'STATUS'),
    testType:       get('testType', 'Test Type', 'test_type', 'TestType', 'Type'),
    priority:       get('priority', 'Priority', 'PRIORITY'),
    // preserve original row for any other columns
    _raw: row
  };
}

function loadSuiteCases(dir) {
  const files = fs.readdirSync(dir)
    .filter(f => /\.(xlsx|xls|csv)$/i.test(f));

  if (files.length === 0) return [];

  // Only load the MOST RECENT file (by modification time).
  // Multiple uploads accumulate in the directory; we only want the latest one.
  const latest = files
    .map(f => ({ name: f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0];

  const file = latest.name;
  const filePath = path.join(dir, file);
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });

  // Extract column keys once (from the first row) to pass to normalizeRow
  const columnKeys = rows.length > 0 ? Object.keys(rows[0]) : [];

  const cases = [];
  let current = null;

  for (const r of rows) {
    const normalized = normalizeRow(r, columnKeys);
    const hasId = normalized.id && String(normalized.id).trim() !== '';

    if (hasId) {
      // New test case row — push previous if exists, start new
      if (current) cases.push(current);
      current = normalized;
    } else if (current) {
      // Continuation row (no ID) — merge steps, test data, expected result into current case
      if (normalized.steps) {
        current.steps = current.steps
          ? current.steps + '\n' + normalized.steps
          : normalized.steps;
      }
      if (normalized.testData && !current.testData) {
        current.testData = normalized.testData;
      }
      if (normalized.expectedResult && !current.expectedResult) {
        current.expectedResult = normalized.expectedResult;
      }
      if (normalized.preconditions && !current.preconditions) {
        current.preconditions = normalized.preconditions;
      }
    }
    // Skip rows with no ID and no current context (headers, blank rows)
  }
  // Push the last case
  if (current) cases.push(current);

  cases.forEach(r => {
    r.sourceFile = file;
    r.sourceSheet = sheetName;
  });

  return cases;
}

module.exports = { loadSuiteCases, normalizeRow };