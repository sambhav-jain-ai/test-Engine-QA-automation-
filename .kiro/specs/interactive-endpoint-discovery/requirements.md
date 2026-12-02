# Requirements Document

## Introduction

Interactive Endpoint Discovery is a new subsystem for TestEngine that actively interacts with a target web application's UI (clicking buttons, filling forms, submitting steps) to discover backend API endpoints from network traffic. It replaces the current passive-only approach in `endpointDiscovery.js` which merely navigates to pages and waits — never triggering real API calls behind interactive elements like multi-step forms.

The system addresses the critical gap where SPAs fronted by CDNs (e.g., CloudFront) serve the frontend from one origin but call backend APIs on a completely different origin. Without active UI interaction, those API calls never fire and the real backend base URL remains undiscovered.

## Glossary

- **Interactive_Discovery_Engine**: The Playwright-based module that navigates to pages, identifies actionable UI elements, interacts with them using synthetic test data, and captures all resulting network traffic (fetch/XHR requests).
- **Page_Navigator**: The component responsible for deriving which frontend route to visit based on test case context (module names, titles, step descriptions) without relying on a hardcoded route map.
- **UI_Interactor**: The component that identifies and interacts with actionable elements (buttons, form fields, links, selectors, file inputs) on a page to trigger backend API calls.
- **Traffic_Interceptor**: The Playwright network listener that captures all fetch/XHR requests during interaction sessions without applying aggressive path-based filtering.
- **API_Origin_Resolver**: The component that analyzes captured network traffic to identify the real backend API base URL, distinguishing it from CDN/frontend/analytics origins.
- **Endpoint_Mapper**: The component that correlates discovered API calls back to specific test cases by analyzing which UI interaction triggered each request and matching that context to test case metadata.
- **Test_Data_Generator**: The component that produces plausible synthetic data for form fields (names, emails, phone numbers, IEC codes) based on field attributes, labels, and input types.
- **Interaction_Session**: A single page visit where the Interactive_Discovery_Engine navigates to a route, interacts with all discoverable UI elements, and records all triggered API calls.
- **Discovery_Result**: The output data structure containing discovered endpoints, the resolved API base URL, and test-case-to-endpoint mappings.

## Requirements

### Requirement 1: Page Route Derivation from Test Case Context

**User Story:** As a QA engineer, I want the discovery engine to automatically determine which frontend pages to visit based on my test case content, so that it navigates to relevant pages without needing a hardcoded route map.

#### Acceptance Criteria

1. WHEN a set of test cases is provided without an Endpoints column, THE Page_Navigator SHALL derive target frontend routes by analyzing the module name, title, and step descriptions of each test case, extracting navigation-relevant keywords and matching them against routes discovered from the live application's navigation elements and anchor tags.
2. WHEN test case titles or steps contain keywords such as "registration", "register", or "sign up", THE Page_Navigator SHALL include the `/register` route in the navigation list, identified by matching the keyword against the text content, href path segments, or aria-labels of discovered navigation links on the target application.
3. THE Page_Navigator SHALL discover available routes by inspecting navigation elements, anchor tags, and client-side router configuration on the target application rather than relying on a hardcoded module-to-route mapping, completing the route inspection within 30 seconds per page visited.
4. IF the Page_Navigator cannot match any test case keyword to a discovered route, THEN THE Page_Navigator SHALL fall back to crawling navigation links from the authenticated landing page, following up to 50 unique internal links and limiting crawl depth to 2 levels from the landing page.
5. WHEN multiple test cases reference the same logical page, THE Page_Navigator SHALL deduplicate routes by normalizing URL paths (removing trailing slashes, lowercasing, and ignoring query parameters) and visit each unique normalized route only once per discovery session.
6. IF the Page_Navigator does not resolve at least one route within 60 seconds of starting derivation, THEN THE Page_Navigator SHALL abort derivation, log a warning via the onLog callback, and return an empty route list so the caller can apply its own fallback strategy.

### Requirement 2: Active UI Interaction

**User Story:** As a QA engineer, I want the discovery engine to actively interact with page elements (click buttons, fill forms, advance through multi-step wizards), so that backend API calls triggered by UI interactions are captured.

#### Acceptance Criteria

1. WHEN the Interactive_Discovery_Engine visits a page, THE UI_Interactor SHALL identify all actionable elements including buttons, submit inputs, form fields, dropdown selectors, radio buttons, checkboxes, and file upload inputs, limited to elements that are visible in the viewport and not disabled, up to a maximum of 50 actionable elements per page.
2. WHEN form fields are identified on the page, THE UI_Interactor SHALL fill them with plausible synthetic test data generated by the Test_Data_Generator before triggering submit actions.
3. WHEN a multi-step wizard or form is detected (e.g., "Next", "Continue", "Proceed" buttons with step indicators), THE UI_Interactor SHALL advance through each step sequentially, filling fields and capturing API calls at each step, up to a maximum of 10 steps per wizard.
4. THE UI_Interactor SHALL interact with elements in a logical order: fill all visible form fields first, then trigger action buttons (submit, continue, next).
5. IF an interaction causes a navigation away from the current page, THEN THE UI_Interactor SHALL record the new URL, continue discovery on the new page, and not attempt to navigate back to the previous page.
6. IF an interaction causes a modal dialog to appear, THEN THE UI_Interactor SHALL interact with actionable elements inside the modal before dismissing it and resuming interaction with the underlying page.
7. WHILE interacting with a page, THE UI_Interactor SHALL wait up to 5 seconds after each interaction for network requests to complete before proceeding to the next interaction.
8. IF an element interaction fails due to the element being obscured, detached from the DOM, or not responding within 5 seconds, THEN THE UI_Interactor SHALL skip that element, log the failure, and proceed to the next actionable element.
9. IF the maximum step count of 10 is reached during wizard advancement without the wizard completing, THEN THE UI_Interactor SHALL stop advancing, log a warning, and proceed to the next discoverable interaction on the page.

### Requirement 3: Comprehensive Network Traffic Capture

**User Story:** As a QA engineer, I want all fetch/XHR network traffic captured during interactions without aggressive filtering, so that API calls to any origin (including different ports, subdomains, or entirely different domains) are discovered.

#### Acceptance Criteria

1. WHILE an Interaction_Session is active, THE Traffic_Interceptor SHALL capture every fetch and XHR request regardless of the request's target origin, including requests that result in network errors or timeouts.
2. THE Traffic_Interceptor SHALL record the HTTP method, full URL, request headers, request body (for POST/PUT/PATCH), response status, response headers (including content-type), and response body for each captured request.
3. THE Traffic_Interceptor SHALL exclude requests for static assets identified by URL file extension matching: `.js`, `.css`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.woff`, `.woff2`, `.ttf`, `.eot`, `.ico`, and `.map`.
4. THE Traffic_Interceptor SHALL exclude analytics and tracking requests by matching the request URL hostname against a configured exclusion list that includes at minimum: `google-analytics.com`, `googletagmanager.com`, `www.facebook.com/tr`, `connect.facebook.net`, `hotjar.com`, `sentry.io`, and `cdn.segment.com`.
5. THE Traffic_Interceptor SHALL NOT filter requests based on whether the URL path contains `/api/` or `/rest/` substrings.
6. WHEN a request targets a different origin than the frontend base URL, THE Traffic_Interceptor SHALL still capture and include that request in the results.
7. IF a captured request fails due to a network error or timeout, THEN THE Traffic_Interceptor SHALL record the request details with a status indicating the failure reason instead of discarding the request.

### Requirement 4: Backend API Origin Resolution

**User Story:** As a QA engineer, I want the discovery engine to automatically identify the real backend API base URL from captured traffic, so that the correct API origin is used for test execution even when the frontend is served from a CDN.

#### Acceptance Criteria

1. WHEN network traffic has been captured, THE API_Origin_Resolver SHALL analyze all unique request origins (defined as scheme + hostname + port) to identify which origin serves the backend API.
2. THE API_Origin_Resolver SHALL distinguish the backend API origin from the frontend/CDN origin by analyzing request characteristics: response content types (application/json), request methods (POST/PUT/PATCH/DELETE), and URL path patterns. An origin SHALL be considered an API candidate only if it has at least 2 requests that return JSON responses or use non-GET HTTP methods.
3. THE API_Origin_Resolver SHALL exclude known non-API origins including analytics services (google-analytics.com, googletagmanager.com), CDN asset domains (origins where more than 90% of responses have static content types such as text/html, text/css, application/javascript, image/*, or font/*), and the frontend SPA origin when it only serves static files.
4. IF multiple candidate API origins are detected, THEN THE API_Origin_Resolver SHALL rank them by the number of non-GET JSON-returning requests and select the origin with the highest count. IF two or more origins are tied with the same count, THEN THE API_Origin_Resolver SHALL select the origin with the highest total request count as the tiebreaker.
5. WHEN a backend API base URL is resolved, THE API_Origin_Resolver SHALL include it in the Discovery_Result so that downstream pipeline components can use it for test execution.
6. IF all captured traffic originates from a single origin, THEN THE API_Origin_Resolver SHALL use that origin as the backend API base URL provided it has at least one JSON-returning response or non-GET request.
7. IF no candidate API origin can be identified after applying exclusion and qualification rules, THEN THE API_Origin_Resolver SHALL leave the `discoveredApiBase` field empty in the Discovery_Result and log a warning indicating that API origin resolution failed.

### Requirement 5: Test Case to Endpoint Mapping

**User Story:** As a QA engineer, I want discovered API calls automatically mapped back to my test cases, so that each test case gets the correct endpoint without manual assignment.

#### Acceptance Criteria

1. WHEN API calls are discovered during interactions, THE Endpoint_Mapper SHALL associate each call with the UI interaction that triggered it by recording the page route, the element interacted with (button text or form identifier), and the step index within any multi-step wizard.
2. WHEN discovery of all pages is complete, THE Endpoint_Mapper SHALL match discovered endpoints to test cases by computing a match score based on: keyword overlap between the test case title/steps and the interaction context, matching page route to test case module, and HTTP method alignment with the action implied by the test case title.
3. WHEN a test case's title or steps mention an action keyword (e.g., "verify IEC", "upload document", "submit registration"), THE Endpoint_Mapper SHALL rank endpoints triggered by UI interactions whose element text or form action contains matching keywords higher than non-matching endpoints by adding a keyword-match bonus to the score.
4. THE Endpoint_Mapper SHALL assign both the endpoint path and the inferred HTTP method to each matched test case. IF the HTTP method cannot be inferred from the test case text or the interaction context, THEN THE Endpoint_Mapper SHALL default to the HTTP method observed in the captured network request.
5. IF no endpoint achieves a match score above the minimum confidence threshold (a normalized score of 0.5 on a 0-to-1 scale), THEN THE Endpoint_Mapper SHALL leave that test case's endpoint field empty rather than assigning an incorrect endpoint.
6. IF multiple discovered endpoints exceed the confidence threshold for a single test case, THEN THE Endpoint_Mapper SHALL assign only the highest-scoring endpoint to that test case.
7. WHEN multiple test cases match the same discovered endpoint, THE Endpoint_Mapper SHALL allow the same endpoint to be assigned to each matching test case independently.

### Requirement 6: Synthetic Test Data Generation

**User Story:** As a QA engineer, I want the discovery engine to generate realistic test data for form interactions, so that forms can be submitted successfully to trigger real backend API calls.

#### Acceptance Criteria

1. WHEN a form field is encountered, THE Test_Data_Generator SHALL generate a value that passes the field's client-side validation by inspecting the field's type attribute, name attribute, label text, placeholder text, and validation pattern, and selecting a value that satisfies all detected constraints.
2. THE Test_Data_Generator SHALL generate valid email addresses in the `@test-discovery.example` domain for email-type fields, 10-digit numeric strings for tel-type fields, strings between 4 and 50 characters prefixed with "TestDiscovery_" for name fields, and syntactically valid values matching the field's `pattern` attribute or known format (e.g., 10-character alphanumeric for IEC codes, 10-character alphanumeric matching `[A-Z]{5}[0-9]{4}[A-Z]` for PAN numbers) for domain-specific fields identified by name or label.
3. THE Test_Data_Generator SHALL respect HTML5 validation attributes (minlength, maxlength, pattern, required, min, max, step) when generating values, producing output whose length is between minlength and maxlength (inclusive), matches the pattern regex, and falls within min/max bounds for numeric fields.
4. WHEN a select or dropdown element is encountered, THE Test_Data_Generator SHALL select the first non-disabled, non-empty option from the available choices.
5. IF a select or dropdown element contains only disabled or empty-value options, THEN THE Test_Data_Generator SHALL skip that field and log a warning indicating no valid option was available.
6. WHEN a file upload input is encountered, THE Test_Data_Generator SHALL provide a valid file of the expected type based on the accept attribute, with a file size no greater than 1 KB.
7. IF a file upload input has no accept attribute, THEN THE Test_Data_Generator SHALL provide a plain text file (.txt) of no greater than 1 KB as the default.
8. THE Test_Data_Generator SHALL mark all generated data as synthetic by using the email domain `@test-discovery.example`, prefixing generated name values with "TestDiscovery_", and including the substring "test" in any free-text field values.
9. IF a form field's type is not recognized and no validation pattern is present, THEN THE Test_Data_Generator SHALL generate a generic alphanumeric string between 8 and 20 characters that satisfies minlength/maxlength if specified.

### Requirement 7: Authentication-Aware Discovery

**User Story:** As a QA engineer, I want the discovery engine to work on both public pages (without login) and authenticated pages (with a bearer token), so that all relevant endpoints are discovered regardless of access requirements.

#### Acceptance Criteria

1. WHEN a bearer token is available from a prior authentication phase, THE Interactive_Discovery_Engine SHALL set the token as a default `Authorization: Bearer <token>` header on the browser context so that all API requests to the resolved backend API origin include the authorization header.
2. WHEN a storage state file exists from a prior authentication, THE Interactive_Discovery_Engine SHALL load the storage state into the browser context before navigation to restore session cookies and localStorage entries from the authenticated session.
3. WHEN visiting a page that does not require authentication (e.g., registration, login), THE Interactive_Discovery_Engine SHALL proceed with navigation and interaction without requiring a bearer token or storage state to be present, and SHALL NOT fail if neither is available.
4. IF a page responds with a redirect to a URL whose path matches `/login` (case-insensitive), THEN THE Interactive_Discovery_Engine SHALL mark that page as requiring authentication, record any API traffic already captured during the redirect, and skip further interaction with that page if no bearer token or storage state is available.
5. WHILE interacting with authenticated pages, THE Interactive_Discovery_Engine SHALL include the `Authorization: Bearer <token>` header only on requests whose origin (scheme, host, and port) matches the resolved backend API origin, and SHALL NOT attach the header to requests targeting other origins.
6. IF an API request returns HTTP 401 during an Interaction_Session, THEN THE Interactive_Discovery_Engine SHALL mark the current page as having an expired or invalid token, log a warning via the `onLog` callback, and continue discovery of remaining pages without retrying the failed page.

### Requirement 8: Integration with Existing Pipeline

**User Story:** As a QA engineer, I want interactive discovery to integrate seamlessly with the existing codegen suite runner, so that it activates automatically when test cases lack an Endpoints column.

#### Acceptance Criteria

1. THE Interactive_Discovery_Engine SHALL expose a function accepting `{ config, runtime, testCases, onLog }` and returning `{ discoveredEndpoints, allApiCalls, discoveredApiBase }`, where each item in `allApiCalls` contains `{ method, path, fullUrl, origin }` so that `matchEndpointsToTestCases` can consume the result without transformation.
2. WHEN `codegenSuiteRunner.js` detects that more than 50% of test cases have an empty or whitespace-only endpoints value (after trimming), THE codegenSuiteRunner SHALL invoke the Interactive_Discovery_Engine instead of the current passive discovery.
3. THE Interactive_Discovery_Engine SHALL complete the full discovery process (all page visits and interactions) within 120 seconds for applications with up to 10 distinct routes visited.
4. IF the Interactive_Discovery_Engine throws an uncaught exception, returns zero items in `allApiCalls`, or exceeds the 120-second timeout, THEN THE codegenSuiteRunner SHALL fall back to the existing passive discovery approach and emit a warning message via the `onLog` callback indicating the failure reason.
5. THE Interactive_Discovery_Engine SHALL emit progress log messages via the `onLog` callback at each stage (page navigation, interaction start, endpoints discovered) for real-time visibility in the frontend console.
6. WHEN the Interactive_Discovery_Engine completes successfully and returns a non-empty `discoveredApiBase`, THE codegenSuiteRunner SHALL update `config.suites.api.baseUrl` with the discovered value before proceeding to test execution.

### Requirement 9: Safety and Non-Destructiveness

**User Story:** As a QA engineer, I want the discovery process to avoid modifying important data on the target application, so that the discovery phase does not corrupt production or QA environment data.

#### Acceptance Criteria

1. THE Interactive_Discovery_Engine SHALL use clearly synthetic and identifiable test data for all form submissions (e.g., email addresses in a `@test-discovery.example` domain, names prefixed with "TestDiscovery_").
2. THE Interactive_Discovery_Engine SHALL avoid clicking elements whose visible text, aria-label, title attribute, or value attribute contains any of the following keywords (matched case-insensitively as whole words or hyphenated compounds): "delete", "remove", "destroy", "purge", "deactivate", "terminate", "cancel subscription", "revoke", "reset", "drop", or "unsubscribe".
3. WHEN a confirmation dialog appears (either a native browser dialog via `window.confirm`/`window.alert`/`window.prompt`, or a custom modal containing confirm/cancel button pairs), THE Interactive_Discovery_Engine SHALL dismiss the dialog without confirming by clicking the cancel/close option for custom modals or returning false for native dialogs.
4. THE Interactive_Discovery_Engine SHALL operate in a single browser context that is discarded after discovery completes, leaving no persistent state on the client side.
5. IF the target page contains payment forms (detected by input fields or labels containing any of the following terms, matched case-insensitively: "card number", "credit card", "debit card", "CVV", "CVC", "expiry date", "expiration date", "cardholder", or "billing address"), THEN THE Interactive_Discovery_Engine SHALL skip interaction with that form entirely.
6. THE Interactive_Discovery_Engine SHALL submit no more than 3 forms per unique page route during a single discovery session to limit the volume of synthetic records created on the target system.

### Requirement 10: Framework-Agnostic Interaction

**User Story:** As a QA engineer, I want the discovery engine to work with any SPA framework (React, Vue, Angular, etc.) and any UI component library, so that it is not limited to a specific technology stack.

#### Acceptance Criteria

1. THE UI_Interactor SHALL identify actionable elements using standard DOM queries (tag names, roles, ARIA attributes, and CSS attribute selectors such as `[type="submit"]`, `[role="button"]`, `[aria-label]`) rather than framework-specific selectors (e.g., React internals, Vue component refs).
2. WHEN a SPA route transition occurs, THE UI_Interactor SHALL wait for the page to reach a ready state — defined as no new DOM mutations for 500 milliseconds and no pending network requests — before scanning for actionable elements, up to a maximum wait of 10 seconds.
3. WHEN a page uses shadow DOM or web components, THE UI_Interactor SHALL traverse open shadow roots to discover actionable elements within them. IF a shadow root is closed (inaccessible), THEN THE UI_Interactor SHALL skip that shadow root, log the skipped element, and continue discovery on the remaining accessible DOM.
4. THE UI_Interactor SHALL trigger interactions using Playwright's built-in action methods (click, fill, selectOption) which simulate real user events rather than directly setting DOM properties.
5. WHEN interacting with custom dropdown components — identified by elements with `role="listbox"`, `role="combobox"`, `aria-expanded` attribute, or a container that reveals a list of options on click — THE UI_Interactor SHALL click to open the dropdown, wait up to 3 seconds for options to render in the DOM, then select an option.
6. IF an element is not interactable within 5 seconds of being detected (e.g., obscured by an overlay or disabled), THEN THE UI_Interactor SHALL skip that element, log it as non-interactable, and proceed to the next actionable element without failing the discovery session.
