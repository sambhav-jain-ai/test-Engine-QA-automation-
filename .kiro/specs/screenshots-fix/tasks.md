# Implementation Plan

## Overview

This plan fixes two related defects in TestEngine's codegen pipeline screenshot system: (1) `guessUiRoute()` always returning `'/'` so screenshots show the wrong page, and (2) fragile relative image paths in `codegenReporter.js` that break when served via Express. The implementation follows the exploratory bugfix workflow — write tests first to confirm the bug, preserve existing behavior, then implement the fix.

## Tasks

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Route Derivation Always Returns Root
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate `guessUiRoute()` always returns `'/'` regardless of input
  - **Scoped PBT Approach**: Generate endpoint paths from known route segment pools (`/api`, `/admin`, `/v1`, resource names like `bookings`, `users`, `vehicles`, param placeholders like `/:id`) and assert that `guessUiRoute()` returns a non-root route for parseable endpoints
  - Test that `guessUiRoute('/admin/bookings', 'Booking')` returns a route matching `/bookings` (from Bug Condition in design)
  - Test that `guessUiRoute('/admin/users/:id', 'User Management')` returns `/users`
  - Test that `guessUiRoute('/api/identity/admin/vehicles/export', 'Vehicle')` returns `/vehicles`
  - Property: for all endpoint paths containing a meaningful resource segment after stripping API prefixes, `guessUiRoute()` SHALL return a non-root route derived from that resource
  - Run test on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - `guessUiRoute()` returns `'/'` for all inputs, proving the bug exists)
  - Document counterexamples found (e.g., `guessUiRoute('/admin/bookings', 'Booking')` returns `'/'` instead of `/bookings`)
  - Mark task complete when test is written, run, and failure is documented
  - _Requirements: 1.1, 1.2, 1.4_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Fallback Behavior for Non-Routeable Endpoints
  - **IMPORTANT**: Follow observation-first methodology
  - Observe: `guessUiRoute('', '')` returns `'/'` on unfixed code
  - Observe: `guessUiRoute('/login', 'Auth')` returns `'/'` on unfixed code
  - Observe: `guessUiRoute('/health', '')` returns `'/'` on unfixed code
  - Observe: `guessUiRoute('/', '')` returns `'/'` on unfixed code
  - Observe: `guessUiRoute(null, null)` returns `'/'` on unfixed code (no crash)
  - Observe: `guessUiRoute(undefined, '')` returns `'/'` on unfixed code (no crash)
  - Write property-based test: for all non-routeable inputs (empty strings, null, undefined, root-only paths like `/login`, `/health`, `/`), `guessUiRoute()` returns `'/'` and does not throw
  - Generate random strings that do NOT contain valid resource segments (random characters, single-segment utility paths) and verify return is always `'/'`
  - Verify that the report HTML structure (summary cards, module table, test details layout) is unchanged for non-screenshot elements
  - Verify that `screenshots.json` metadata format is preserved
  - Verify test passes on UNFIXED code
  - _Requirements: 3.1, 3.2, 3.5, 3.6, 3.7_

- [x] 3. Fix for guessUiRoute() always returning '/' and broken report image paths

  - [x] 3.1 Implement route derivation logic in `guessUiRoute()`
    - Replace the `return '/'` stub in `src/codegen/screenshotCapturer.js`
    - Strip known API prefixes: `/api`, `/api/identity`, `/admin`, version segments (`/v1`, `/v2`)
    - Remove HTTP method prefixes if present (e.g., `GET /admin/...`)
    - Remove path parameter segments (`/:id`, `/{vehicleId}`, trailing UUIDs)
    - Remove action suffixes (`/export`, `/template`, `/approve`, `/verify-otp`)
    - Return the primary resource segment as a route (e.g., `/bookings`, `/users`, `/vehicles`)
    - Return `'/'` only when no meaningful route can be derived (preserving fallback)
    - Add `caseModule` fallback: if endpoint parsing yields no route, attempt to derive from module name
    - _Bug_Condition: isBugCondition(input) where guessUiRoute(endpointPath, module) === '/' AND hasRouteableEndpoint_
    - _Expected_Behavior: guessUiRoute() returns non-root route derived from endpoint resource segment_
    - _Preservation: Non-routeable inputs (empty, null, `/login`, `/health`) still return '/'_
    - _Requirements: 2.1, 2.2, 2.4, 3.1_

  - [x] 3.2 Fix image paths in `codegenReporter.js` for HTTP serving
    - In `src/codegen/codegenReporter.js`, replace relative `../evidence/codegen-suite/{runId}/...` paths with absolute `/evidence/codegen-suite/{runId}/...` paths
    - Add inline `<script>` that detects `file://` protocol and rewrites `src` attributes to use `../evidence/...` relative paths for filesystem backward compatibility
    - Verify image `src` attributes resolve correctly when report is served at `http://127.0.0.1:8000/reports/`
    - _Bug_Condition: input.accessMethod === 'http' AND relative paths don't resolve from /reports/_
    - _Expected_Behavior: Image src uses absolute /evidence/ paths that resolve via Express static mount_
    - _Preservation: Filesystem access via file:// protocol still works via fallback script_
    - _Requirements: 2.3, 3.5_

  - [x] 3.3 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Route Derivation Returns Correct UI Routes
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - The test from task 1 encodes the expected behavior (non-root routes for routeable endpoints)
    - When this test passes, it confirms `guessUiRoute()` correctly derives frontend routes from API endpoint paths
    - Run bug condition exploration test from step 1
    - **EXPECTED OUTCOME**: Test PASSES (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.4_

  - [x] 3.4 Verify preservation tests still pass
    - **Property 2: Preservation** - Fallback Behavior Unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run preservation property tests from step 2
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm non-routeable inputs still return `'/'`
    - Confirm report structure, metadata, and live preview behavior unchanged
    - Confirm all tests still pass after fix (no regressions)

- [x] 4. Checkpoint - Ensure all tests pass
  - Run the full test suite to verify both exploration and preservation tests pass
  - Verify `guessUiRoute()` returns correct routes for known test cases (ADM-007 → `/bookings`, ADM-022 → `/users`, ADM-040 → `/vehicles`)
  - Verify report images load when served via Express at `/reports/`
  - Verify report images load when opened from filesystem
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- The exploration test (task 1) is expected to FAIL on unfixed code — this confirms the bug exists. Do not attempt to fix the code until task 3.
- The preservation test (task 2) is expected to PASS on unfixed code — this captures baseline behavior that must be maintained.
- Tasks 1 and 2 MUST be completed before task 3 (the fix implementation).
- The `guessUiRoute()` function is in `src/codegen/screenshotCapturer.js`.
- The report generation is in `src/codegen/codegenReporter.js`.
- Express serves reports at `/reports/` and evidence at `/evidence/` as static directories.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "2"] },
    { "id": 1, "tasks": ["3.1", "3.2"] },
    { "id": 2, "tasks": ["3.3", "3.4"] },
    { "id": 3, "tasks": ["4"] }
  ]
}
```
