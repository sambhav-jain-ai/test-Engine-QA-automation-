# Rate Limiting & Test Count Explosion - Root Cause & Fix

## Issue Report
- **Expected**: 29 test cases from XLSX
- **Actual**: 518 test executions
- **Errors**: 429 (rate limit), 400 (bad request), 404 (not found)
- **Pass Rate**: 34.75% (180/518)

## Root Causes

### 1. Multi-Endpoint Test Cases
Many test cases in the XLSX have **multiple comma-separated endpoints** in the `Endpoints` column. Each endpoint is treated as a separate test execution.

**Example breakdown from report:**
- "Admin Auth" module: 63 executions (likely 9 test cases × 7 endpoints avg)
- "Admin Bookings": 63 executions (9 test cases × 7 endpoints)
- "Admin Riders": 35 executions
- Total: 518 endpoint executions from 29 test case rows

**Why this happens:**
```javascript
// endpointParser.js splits on commas/newlines
const parts = rawCell
  .split(/,(?![^{]*})|\n/)  // ← creates array of endpoints
  .map(p => p.trim())
  .filter(Boolean);

return parts.map(rawPath => { ... }); // ← each becomes separate test
```

### 2. Aggressive Pacing (300ms)
The original 300ms delay between endpoint requests was **way too fast** for the API's rate limit.

```javascript
// OLD: codegenSuiteRunner.js
await new Promise(r => setTimeout(r, 300)); // ← Too fast!
```

Result: 429 errors, connection issues, rate limit exhaustion.

### 3. Missing Request Bodies
The `buildRequestBody()` function had a critical bug:
- It was using placeholder values like `__USERNAME__` and `__PASSWORD__`
- These got filtered out by its own validation logic
- POST requests for login were sent with **empty bodies**
- API responded with 400: "Email/username and password are required"

**Example from report:**
```json
{
  "success": false,
  "message": "Email/username and password are required",
  "error": { "code": "MISSING_CREDENTIALS" }
}
```

## Fixes Applied

### Fix 1: Increased Endpoint Pacing (300ms → 2000ms)
**File:** `src/codegen/codegenSuiteRunner.js`

```javascript
// NEW: 2-second delay between endpoints
await new Promise(r => setTimeout(r, 2000));
```

**Impact:** Reduces rate limit errors (429) by slowing down request velocity.

### Fix 2: Added Test Case Pacing (1000ms)
**File:** `src/codegen/codegenSuiteRunner.js`

```javascript
// NEW: 1-second delay between test cases
if (i < ordered.length - 1) {
  await new Promise(r => setTimeout(r, 1000));
}
```

**Impact:** Further reduces API pressure, allows backend to recover between test case batches.

### Fix 3: Fixed Request Body Generation
**File:** `src/codegen/scriptGenerator.js`

**Changes:**
1. `buildRequestBody()` now accepts `config` parameter
2. Extracts actual credentials from config instead of using placeholders
3. Improved heuristics for auth-related endpoints

```javascript
// NEW: Extract real credentials
const username = config?.auth?.username || config?.base?.auth?.username || '';
const password = config?.auth?.password || config?.base?.auth?.password || '';

if (/login/.test(blob) && !/verify|otp/.test(blob)) {
  return { email: username, password: password }; // ← Real values!
}

if (/verify.?otp/.test(blob)) {
  return { otp: '123456', temp_token: 'PLACEHOLDER_TEMP_TOKEN' };
}

if (/user/.test(blob) && /create|add/.test(blob)) {
  return { 
    email: `test-${Date.now()}@example.com`, 
    fullName: 'Test User', 
    password: 'Test@123' 
  };
}
```

**Impact:** 
- POST/PATCH requests now send proper request bodies
- Login tests will authenticate correctly
- Reduces 400 errors caused by missing required fields

## Expected Improvements

After these fixes, running the same 29 test cases should result in:

1. **Same test count** (518 executions) — this is expected because multi-endpoint rows are by design
2. **Fewer 429 errors** — slower pacing respects rate limits
3. **Fewer 400 errors** — proper request bodies with credentials
4. **Higher pass rate** — legitimate tests should pass now that auth works

## Test Count Explanation

**The 518 executions are NOT a bug.** Here's why:

If your XLSX has rows like:
```
ADM-028 | Test multi-step booking | /api/bookings/{id}, /api/bookings/{id}/approve, /api/bookings/{id}/complete
```

This **intentionally** generates 3 separate API tests because:
- Each endpoint needs independent verification
- Each may have different expected status codes
- Each may require different assertions
- The test case is documenting a multi-step workflow

**To reduce test count:** Remove comma-separated endpoints from your XLSX and keep one endpoint per row.

## Next Steps

1. **Restart server**: `npm start`
2. **Re-run the same test suite**
3. **Compare new report**:
   - Check pass rate improvement
   - Verify 429 errors reduced
   - Confirm login tests (ADM-001, ADM-002) now pass with proper auth

## Additional Tuning (If Needed)

If 429 errors persist, you can increase delays further:

**Endpoint pacing (currently 2s):**
```javascript
// src/codegen/codegenSuiteRunner.js:85
await new Promise(r => setTimeout(r, 3000)); // Increase to 3s
```

**Test case pacing (currently 1s):**
```javascript
// src/codegen/codegenSuiteRunner.js:143
await new Promise(r => setTimeout(r, 2000)); // Increase to 2s
```

**Calculation:**
- 29 test cases × 18 endpoints avg = 522 requests
- At 2s per endpoint + 1s per test case: ~17 minutes total runtime
- At 3s per endpoint + 2s per test case: ~26 minutes total runtime

Choose based on your API's rate limit policy.
