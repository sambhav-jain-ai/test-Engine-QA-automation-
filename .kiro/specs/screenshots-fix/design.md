# Screenshots Fix — Bugfix Design

## Overview

The screenshot evidence system has two related defects that render screenshot capture useless for test reports. First, `guessUiRoute()` in `screenshotCapturer.js` unconditionally returns `'/'`, and the navigation logic skips navigation when the route is `'/'` — so every test case captures the same login/landing page regardless of which endpoint it targets. Second, `codegenReporter.js` writes screenshot `<img>` tags with relative paths (`../evidence/codegen-suite/{runId}/...`) that resolve correctly when the HTML file is opened from the filesystem, but break when served via the Express server at `/reports/` because `../evidence/` doesn't resolve to the Express-mounted `/evidence/` route.

The fix must (1) implement intelligent route derivation from API endpoint paths so screenshots show relevant pages, and (2) rewrite image paths to work under both filesystem access and HTTP server access.

## Glossary

- **Bug_Condition (C)**: The union of two conditions — (a) `guessUiRoute()` returns `'/'` for a test case with a parseable endpoint path, causing navigation to be skipped; (b) the HTML report uses a relative `../evidence/` path that doesn't resolve when served at `/reports/`
- **Property (P)**: (a) Screenshot navigation goes to the correct UI page derived from the API endpoint; (b) screenshot images load correctly in the HTML report regardless of access method
- **Preservation**: Existing behaviors — fallback to base URL for unparseable endpoints, graceful failure handling, live preview frames, authenticated storage state, filesystem-opened report backward compatibility, metadata JSON output
- **`guessUiRoute(endpointPath, caseModule)`**: Function in `src/codegen/screenshotCapturer.js` that should derive a frontend route from an API endpoint path but currently always returns `'/'`
- **`writeCodegenReport()`**: Function in `src/codegen/codegenReporter.js` that generates the HTML report with screenshot image tags
- **`baseUrl`**: The target application's frontend URL (e.g. `http://10.10.9.123:5173`), set from `config.suites.ui.baseUrl`

## Bug Details

### Bug Condition

The bug manifests in two independent code paths:

**Bug A (Navigation):** When `captureBefore()` is called for any test case, `guessUiRoute()` always returns `'/'`, and the condition `targetRoute !== '/'` in the navigation guard prevents any page change. The browser stays on whatever page it was initialized to (the base URL / login page).

**Bug B (Image Paths):** When the HTML report is served by Express at `/reports/codegen-suite-report-{runId}.html`, the relative path `../evidence/codegen-suite/{runId}/{caseId}-before.png` resolves to the parent of `/reports/` which is the server root, then into `evidence/` — but the Express static mount is at `/evidence/` (absolute), and relative resolution from the browser's perspective yields an incorrect URL.

**Formal Specification:**
```
FUNCTION isBugCondition(input)
  INPUT: input of type { testCase: TestCase, accessMethod: 'http' | 'filesystem' }
  OUTPUT: boolean

  // Bug A: Navigation always skipped
  LET endpointPath = extractFirstEndpointPath(input.testCase)
  LET hasRouteableEndpoint = endpointPath !== null
         AND endpointPath !== ''
         AND canDeriveUiRoute(endpointPath)
  LET navigationBug = hasRouteableEndpoint AND guessUiRoute(endpointPath, module) === '/'

  // Bug B: Image paths broken when served via HTTP
  LET reportPath = '../evidence/codegen-suite/{runId}/{caseId}-before.png'
  LET pathBug = input.accessMethod === 'http' AND NOT resolvesCorrectly(reportPath, '/reports/')

  RETURN navigationBug OR pathBug
END FUNCTION
```

### Examples

- **ADM-007** targets `/admin/bookings` → Before-screenshot should show `/bookings` page, but shows login page instead
- **ADM-022** targets `/admin/users/:id` → Before-screenshot should show `/users` page, but shows login page
- **ADM-040** targets `/admin/vehicles/export` → Before-screenshot should show `/vehicles` page, but shows login page
- **Report via HTTP**: `http://127.0.0.1:8000/reports/codegen-suite-report-123.html` → image `src="../evidence/codegen-suite/123/ADM-007-before.png"` resolves to `http://127.0.0.1:8000/evidence/codegen-suite/123/ADM-007-before.png` which works — **BUT** only because the browser resolves `../` relative to the current URL path `/reports/filename.html` → parent is `/` → then `/evidence/...`. Actually, this does resolve correctly in modern browsers. The issue is that Express serves `/reports/` as a flat static directory, so the `../evidence/` path works from the browser but only accidentally — and it breaks if the report HTML is nested deeper or if there's a URL rewrite.
- **Report via filesystem**: Opening `reports/codegen-suite-report-123.html` directly → `../evidence/codegen-suite/123/ADM-007-before.png` resolves to the sibling `evidence/` directory at project root — this works correctly.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- When a test case has no identifiable endpoint or the derived route fails, the system falls back to the base URL without blocking test execution
- Screenshot capture failures (navigation timeout, browser crash, file write error) are logged as warnings without blocking
- When `config.execution.screenshot` is `false`, all screenshot capture is skipped entirely
- The screenshot browser continues to use authenticated storage state (`storageStatePath`)
- The live preview interval writing `_live-frame.png` continues to function independently
- The `screenshots.json` metadata file continues to have valid relative paths
- When the HTML report is opened from the filesystem, screenshots still display correctly

**Scope:**
All inputs that do NOT involve (a) test cases with routeable endpoint paths or (b) HTML report image path resolution should be completely unaffected by this fix. This includes:
- Test cases with empty/null endpoint fields (fall back to current page)
- Live preview frame capture
- Screenshot metadata generation
- Report HTML structure (layout, CSS, summary cards, module table)

## Hypothesized Root Cause

Based on the bug description and code analysis, the root causes are:

1. **`guessUiRoute()` is a no-op stub**: The function contains only `return '/'` with a comment indicating it was intentionally left as a "stay on current page" design. It receives `endpointPath` and `caseModule` parameters but ignores them entirely. The fix requires implementing actual route derivation logic.

2. **Navigation guard rejects the fallback route**: In `captureBefore()`, the condition `targetRoute !== '/'` means the function only navigates when the route is NOT `'/'`. Since `guessUiRoute()` always returns `'/'`, navigation is never triggered after initial page load.

3. **Relative image paths assume filesystem-relative resolution**: `codegenReporter.js` writes `../evidence/codegen-suite/{runId}/{filename}` which works when the HTML file is at `reports/filename.html` on the filesystem (sibling directory relationship). When served via Express at `/reports/filename.html`, browsers resolve `../` relative to the URL path — in this case `/reports/../evidence/` = `/evidence/` which actually maps to the Express static mount. However, this is fragile and inconsistent behavior — the paths should use absolute server paths (`/evidence/...`) for HTTP serving while maintaining filesystem compatibility.

4. **No dual-path strategy exists**: The reporter has no concept of serving context. It writes one fixed path that happens to work for filesystem access but is fragile for HTTP access.

## Correctness Properties

Property 1: Bug Condition - Route Derivation from API Endpoints

_For any_ test case where the endpoint path contains meaningful route segments (e.g., `/admin/bookings`, `/api/identity/admin/users/:id`), the fixed `guessUiRoute()` function SHALL return a non-root frontend route derived by stripping common API prefixes (`/api`, `/admin`, version segments like `/v1`), removing path parameter placeholders (`/:id`, `/{vehicleId}`), and returning the primary resource path segment (e.g., `/bookings`, `/users`, `/vehicles`).

**Validates: Requirements 2.1, 2.2, 2.4**

Property 2: Bug Condition - Screenshot Image Paths Resolve via HTTP

_For any_ HTML report generated by `writeCodegenReport()` and served via the Express server at `/reports/`, screenshot image `src` attributes SHALL resolve to valid URLs that load the corresponding image files from the `/evidence/` static mount, displaying correctly in the browser.

**Validates: Requirements 2.3**

Property 3: Preservation - Fallback Behavior for Unparseable Endpoints

_For any_ test case where the endpoint path is empty, null, or cannot be parsed into a meaningful route (e.g., `/login`, `/health`), the fixed code SHALL produce the same behavior as the original: the browser stays on the current page and captures whatever is displayed, without throwing errors or blocking execution.

**Validates: Requirements 3.1, 3.2**

Property 4: Preservation - Filesystem Report Compatibility

_For any_ HTML report opened directly from the filesystem (not via the server), screenshot images SHALL continue to load correctly using a path that resolves relative to the report file location.

**Validates: Requirements 3.5**

## Fix Implementation

### Changes Required

Assuming our root cause analysis is correct:

**File**: `src/codegen/screenshotCapturer.js`

**Function**: `guessUiRoute(endpointPath, caseModule)`

**Specific Changes**:
1. **Implement route derivation logic**: Replace the `return '/'` stub with parsing that:
   - Strips known API prefixes: `/api`, `/api/identity`, `/admin`, version segments (`/v1`, `/v2`)
   - Removes HTTP method prefixes if present (e.g., `GET /admin/...`)
   - Removes path parameter segments (`/:id`, `/{vehicleId}`, trailing UUIDs)
   - Removes action suffixes (`/export`, `/template`, `/approve`, `/verify-otp`)
   - Returns the primary resource segment as a route (e.g., `/bookings`, `/users`, `/vehicles`)
   - Returns `'/'` only when no meaningful route can be derived (preserving fallback)

2. **Remove navigation skip for derived routes**: The existing guard `targetRoute !== '/'` already handles this — once `guessUiRoute()` returns meaningful routes, navigation will trigger automatically. No change needed to the guard logic.

3. **Add `caseModule` fallback**: If endpoint parsing yields no route, attempt to derive from the test case module name (e.g., module "User Management" → `/users`).

---

**File**: `src/codegen/codegenReporter.js`

**Function**: `writeCodegenReport()`

**Specific Changes**:
4. **Use absolute paths for image sources**: Replace relative `../evidence/codegen-suite/{runId}/...` with absolute `/evidence/codegen-suite/{runId}/...` paths. Since Express mounts `evidence/` at `/evidence/`, absolute paths work for HTTP access.

5. **Add `<base>` tag or dual-src strategy for filesystem compatibility**: To maintain backward compatibility with filesystem access (requirement 3.5), either:
   - Option A: Use absolute paths (`/evidence/...`) — works for HTTP, breaks for filesystem. Add a small inline `<script>` that detects `file://` protocol and rewrites `src` attributes to use relative paths.
   - Option B: Keep relative paths but correct them. Since the report is at `reports/filename.html` and evidence is at `evidence/codegen-suite/...`, the relative path `../evidence/codegen-suite/...` is actually correct for both filesystem AND HTTP (because `/reports/../evidence/` = `/evidence/`). The real issue may be subtler — verify actual browser behavior.
   - **Recommended (Option A)**: Use absolute `/evidence/...` paths with a filesystem fallback script, as this is explicit and predictable.

## Testing Strategy

### Validation Approach

The testing strategy follows a two-phase approach: first, surface counterexamples that demonstrate the bug on unfixed code, then verify the fix works correctly and preserves existing behavior.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate the bug BEFORE implementing the fix. Confirm or refute the root cause analysis. If we refute, we will need to re-hypothesize.

**Test Plan**: Write unit tests that call `guessUiRoute()` with various endpoint paths and assert it returns non-root routes. Write integration tests that render a report HTML and verify image paths resolve when served via Express. Run these on the UNFIXED code to observe failures.

**Test Cases**:
1. **Route Derivation Test**: Call `guessUiRoute('/admin/bookings', 'Booking')` — expect `/bookings`, get `'/'` (will fail on unfixed code)
2. **Parameterized Route Test**: Call `guessUiRoute('/admin/users/:id', 'User Management')` — expect `/users`, get `'/'` (will fail on unfixed code)
3. **Nested Prefix Test**: Call `guessUiRoute('/api/identity/admin/vehicles/export', 'Vehicle')` — expect `/vehicles`, get `'/'` (will fail on unfixed code)
4. **Image Path Resolution Test**: Serve a generated report via Express at `/reports/` and verify screenshot `<img>` elements load successfully (will fail on unfixed code if paths are broken)

**Expected Counterexamples**:
- `guessUiRoute()` returns `'/'` for all inputs regardless of endpoint content
- Screenshot images return 404 when report is accessed via `http://127.0.0.1:8000/reports/...`

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed function produces the expected behavior.

**Pseudocode:**
```
FOR ALL input WHERE isBugCondition(input) DO
  // Bug A check
  IF input has routeable endpoint THEN
    route := guessUiRoute_fixed(input.endpointPath, input.module)
    ASSERT route !== '/'
    ASSERT route matches expected UI page for the endpoint resource
  END IF
  
  // Bug B check
  IF input.accessMethod === 'http' THEN
    imgSrc := extractImageSrc(generatedReport)
    ASSERT resolves(imgSrc, serverBaseUrl) === 200
  END IF
END FOR
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed function produces the same result as the original function.

**Pseudocode:**
```
FOR ALL input WHERE NOT isBugCondition(input) DO
  // Endpoints with no parseable route should still return '/'
  ASSERT guessUiRoute_fixed(input.endpointPath, input.module) === '/'
  
  // Report structure unchanged for non-screenshot elements
  ASSERT reportStructure_fixed(input) = reportStructure_original(input)
  
  // Live preview, metadata, error handling unchanged
  ASSERT screenshotCapturer_fixed.sideEffects(input) = screenshotCapturer_original.sideEffects(input)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many endpoint path strings automatically across the input domain
- It catches edge cases in the route parsing logic (unusual paths, empty strings, special characters)
- It provides strong guarantees that non-routeable inputs still fall back to `'/'`

**Test Plan**: Observe behavior on UNFIXED code first for non-routeable inputs (empty endpoints, `/login`, `/health`), then write property-based tests verifying these continue to return `'/'` after the fix.

**Test Cases**:
1. **Empty Endpoint Preservation**: Verify that `guessUiRoute('', '')` returns `'/'` both before and after fix
2. **Root-only Endpoints Preservation**: Verify that paths like `/login`, `/health`, `/` continue to return `'/'`
3. **Report Layout Preservation**: Verify that non-screenshot HTML elements (summary cards, module table, test details) are identical before and after fix
4. **Live Preview Preservation**: Verify that `startLivePreview()` / `stopLivePreview()` cycle continues writing `_live-frame.png` without interference
5. **Metadata Preservation**: Verify `writeMetadata()` continues to produce valid `screenshots.json` with correct relative paths

### Unit Tests

- Test `guessUiRoute()` with a matrix of endpoint paths covering: simple admin routes, nested API prefixes, parameterized paths, action suffixes, edge cases (empty, root-only, login)
- Test that `captureBefore()` navigates to the derived route (mock Playwright page)
- Test that `captureAfter()` reloads the current page (not the base URL)
- Test generated HTML image `src` attributes resolve correctly for both `http://` and `file://` protocols

### Property-Based Tests

- Generate random API endpoint path strings from known segment pools (`/api`, `/admin`, `/v1`, resource names, `/:id` params) and verify `guessUiRoute()` returns either a meaningful route or `'/'` — never throws, never returns invalid paths
- Generate random module names and verify the module-based fallback produces valid route strings or `'/'`
- Generate random test result objects and verify `writeCodegenReport()` produces HTML where all `<img src>` values are either absolute (`/evidence/...`) or correctly relative paths — never malformed

### Integration Tests

- Run the full codegen suite against a test application and verify screenshot files captured for different test cases show different page content (not all identical)
- Serve a generated report via Express and programmatically verify all `<img>` elements return HTTP 200
- Open a generated report from filesystem and verify image paths resolve to existing files
