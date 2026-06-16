# Bugfix Requirements Document

## Introduction

The screenshot capturer (`screenshotCapturer.js`) is supposed to take screenshots showing the relevant frontend page for each test case during autonomous API test runs. Currently, the browser stays on the base URL (login/home page) for all screenshots because the `guessUiRoute()` function always returns `'/'`. A previous implementation tried to derive frontend routes from API endpoint paths algorithmically (e.g., `/api/core/admin/bookings` → `/admin/bookings`), which produced incorrect URLs because frontend routes don't follow API path conventions. The fix is to replace the route-guessing logic with a real navigation crawler that discovers actual frontend routes by clicking navigation elements after authentication.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the screenshot capturer initializes THEN the system navigates to the base URL and stays there for every subsequent screenshot, regardless of which test case or module is being executed

1.2 WHEN `guessUiRoute()` is called with any endpoint path and module THEN the system always returns `'/'`, causing all before/after screenshots to show the same page (the landing page after login)

1.3 WHEN a test case belongs to a specific module (e.g., "Bookings", "Vehicles", "Users") THEN the system does not navigate to the corresponding frontend page, resulting in screenshots that provide no visual context for the test being run

1.4 WHEN the previous hardcoded route mapping was used (API path → frontend route) THEN the system produced incorrect URLs because frontend routing structures vary between applications and do not mirror API endpoint paths

### Expected Behavior (Correct)

2.1 WHEN the screenshot capturer initializes and authentication completes THEN the system SHALL crawl the frontend by clicking visible navigation elements (sidebar links, nav buttons, menu items) and record each resulting URL

2.2 WHEN the navigation crawler discovers routes THEN the system SHALL build a map associating page labels/identifiers with their discovered URLs, making this map available for the screenshot capture phase

2.3 WHEN a test case's module or endpoint matches a discovered route (by label, path keyword, or module name) THEN the system SHALL navigate the screenshot browser to that discovered URL before taking the "before" screenshot

2.4 WHEN no discovered route matches the current test case THEN the system SHALL remain on the current page (graceful fallback) rather than attempting to guess or derive a URL from the API path

2.5 WHEN the navigation crawler clicks a link THEN the system SHALL wait for the page to stabilize (network idle, no spinners) before recording the URL and proceeding to the next navigation element

### Unchanged Behavior (Regression Prevention)

3.1 WHEN authentication is performed via `uiAuth.js` THEN the system SHALL CONTINUE TO authenticate the browser using the existing storage state mechanism before any navigation crawling begins

3.2 WHEN `captureBefore()` is called THEN the system SHALL CONTINUE TO save screenshots to the evidence directory using the existing naming convention (`{caseId}-before.png`)

3.3 WHEN `captureAfter()` is called THEN the system SHALL CONTINUE TO reload the current page and capture after/failure screenshots using the existing naming convention (`{caseId}-after.png` or `{caseId}-failure.png`)

3.4 WHEN the live preview feature is active THEN the system SHALL CONTINUE TO capture periodic frame screenshots to `_live-frame.png`

3.5 WHEN the screenshot metadata is written THEN the system SHALL CONTINUE TO produce the same `screenshots.json` format with `beforePath`, `afterPath`, and `timestamp` fields

3.6 WHEN API test execution occurs (endpoint parsing, script generation, script running) THEN the system SHALL CONTINUE TO function independently of the screenshot browser — API tests use endpoints from the XLSX Endpoints column, not from discovered UI routes

3.7 WHEN the screenshot capturer fails to initialize or the crawler encounters errors THEN the system SHALL CONTINUE TO allow the API test run to proceed without blocking (graceful degradation)

---

## Bug Condition

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type ScreenshotRequest (contains caseId, module, endpoints, baseUrl)
  OUTPUT: boolean
  
  // The bug triggers for ALL screenshot requests because guessUiRoute() always returns '/'
  // The defect is that no navigation happens — the browser never visits module-specific pages
  RETURN X.baseUrl IS NOT EMPTY AND X.module IS NOT EMPTY
END FUNCTION
```

## Property Specification

```pascal
// Property: Fix Checking — Screenshots show relevant pages
FOR ALL X WHERE isBugCondition(X) DO
  discoveredRoutes ← crawlNavigation(X.baseUrl)
  matchedRoute ← findMatchingRoute(discoveredRoutes, X.module, X.endpoints)
  screenshot ← captureBefore'(X)
  IF matchedRoute EXISTS THEN
    ASSERT screenshot.pageUrl = matchedRoute.url
  ELSE
    ASSERT screenshot.pageUrl = lastNavigatedUrl  // graceful fallback
  END IF
END FOR
```

## Preservation Goal

```pascal
// Property: Preservation Checking — API tests and auth unaffected
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT F(X) = F'(X)
END FOR

// Specifically:
// - Authentication flow unchanged
// - Screenshot file naming unchanged
// - Evidence directory structure unchanged
// - API test execution pipeline unchanged
// - Report generation unchanged
```
