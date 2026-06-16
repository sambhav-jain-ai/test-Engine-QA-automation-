const XLSX = require("xlsx");
const fs = require("fs");
const path = require("path");

/**
 * Normalize a raw row from XLSX/CSV into a consistent shape.
 * Handles different capitalization variants of column headers.
 */
function normalizeRow(row) {
  const get = (...keys) => {
    for (const k of keys) {
      if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
    }
    return '';
  };

  return {
    id:             get('id', 'ID', 'Id'),
    module:         get('module', 'Module', 'MODULE'),
    title:          get('title', 'Title', 'TITLE', 'name', 'Name'),
    endpoints:      get('endpoints', 'Endpoints', 'ENDPOINTS', 'endpoint', 'Endpoint'),
    preconditions:  get('preconditions', 'Preconditions', 'PRECONDITIONS', 'pre-conditions', 'Pre-conditions'),
    steps:          get('steps', 'Steps', 'STEPS'),
    testData:       get('testData', 'Test Data', 'test_data', 'TestData', 'data', 'Data'),
    expectedResult: get('expectedResult', 'Expected Result', 'expected_result', 'ExpectedResult', 'Expected', 'expected'),
    actualResult:   get('actualResult', 'Actual Result', 'actual_result', 'ActualResult'),
    status:         get('status', 'Status', 'STATUS'),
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

  const cases = rows
    .map(normalizeRow)
    .filter(r => r.id && String(r.id).trim() !== ''); // skip blank/header rows

  cases.forEach(r => {
    r.sourceFile = file;
    r.sourceSheet = sheetName;
  });

  return cases;
}

module.exports = { loadSuiteCases, normalizeRow };