'use strict';

/**
 * uiTestExecutor.js
 * ─────────────────
 * Core module that drives Playwright to execute UI-classified test cases
 * by following parsed step actions from the Excel test suite.
 *
 * Validates: Requirements R4.1, R4.2, R4.8, R4.9, R4.10, R4.11, R4.12
 */

const { resolveElement, _takeSnapshot: takeSnapshot } = require('./aiElementResolver');
const { isVagueValue, inferValue, interpretStep, inferNavigationUrl, evaluateSemantic, suggestRecovery } = require('./aiTestAssistant');

// ─── Module-Level AI State ───────────────────────────────────────────────────
// Set at the start of executeUiTest so nested helpers can access the AI layer
// without threading it through every function signature.
let _currentAiLayer = null;
let _currentConfig = null;

// ─── Constants ───────────────────────────────────────────────────────────────

const PER_STEP_TIMEOUT_MS = 15000;
const STABILITY_WAIT_MS = 500;
const MAX_STABILITY_WAIT_MS = 5000;

// ─── Test Data Parsing ───────────────────────────────────────────────────────

/**
 * Parse the Test Data column into key-value pairs.
 * Supports formats: "key=value and key2=value2", "key=value\nkey2=value2"
 *
 * @param {string} testDataStr - Raw test data string
 * @returns {Array<{key: string, value: string}>}
 */
function parseTestData(testDataStr) {
  if (!testDataStr || typeof testDataStr !== 'string') return [];

  // Split by newline or " and " separator
  const pairs = testDataStr
    .split(/\r?\n|\s+and\s+/i)
    .map(s => s.trim())
    .filter(s => s.length > 0);

  const results = [];
  for (const pair of pairs) {
    // Try equals separator first (key=value)
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      results.push({
        key: pair.slice(0, eqIdx).trim(),
        value: pair.slice(eqIdx + 1).trim()
      });
      continue;
    }
    // Try colon separator (key: value) — common in XLSX test data
    const colonIdx = pair.indexOf(':');
    if (colonIdx > 0) {
      results.push({
        key: pair.slice(0, colonIdx).trim(),
        value: pair.slice(colonIdx + 1).trim()
      });
      continue;
    }
  }
  return results;
}

// ─── Element Resolution ──────────────────────────────────────────────────────

/**
 * Attempt to locate a DOM element using standard selectors (text, role, label, placeholder).
 * Falls back to AI element resolver if standard selectors fail.
 *
 * @param {object} page - Playwright Page
 * @param {string} target - Element description from step
 * @param {object|null} aiLayer - AI layer instance
 * @param {function} onLog - Log callback
 * @returns {Promise<import('playwright').ElementHandle|null>}
 */
async function findElement(page, target, aiLayer, onLog) {
  if (!target) return null;

  // Clean target: strip articles and filler words for better matching
  const cleanTarget = target
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+(button|card|link|field|input|element|option)$/i, '')
    .trim();

  // Strategy 1: Try text-based selector (exact match first)
  try {
    const byText = await page.locator(`text="${target}"`).first().elementHandle({ timeout: 2000 });
    if (byText) return byText;
  } catch { /* no match */ }

  // Strategy 1b: Try with cleaned target (without articles/noise)
  if (cleanTarget !== target) {
    try {
      const byClean = await page.locator(`text="${cleanTarget}"`).first().elementHandle({ timeout: 2000 });
      if (byClean) return byClean;
    } catch { /* no match */ }
  }

  // Strategy 1c: Try has-text (contains) for partial matches
  try {
    const byContains = await page.locator(`button:has-text("${cleanTarget}"), a:has-text("${cleanTarget}"), [role="button"]:has-text("${cleanTarget}"), div:has-text("${cleanTarget}")`).first().elementHandle({ timeout: 2000 });
    if (byContains) return byContains;
  } catch { /* no match */ }

  // Strategy 2: Try role-based selectors (button, link, textbox, etc.)
  const roleGuesses = inferRoles(target);
  for (const { role, name } of roleGuesses) {
    try {
      const byRole = await page.locator(`role=${role}[name="${name}"]`).first().elementHandle({ timeout: 1500 });
      if (byRole) return byRole;
    } catch { /* no match */ }
  }

  // Strategy 3: Try placeholder selector
  try {
    const byPlaceholder = await page.locator(`[placeholder*="${target}" i]`).first().elementHandle({ timeout: 1500 });
    if (byPlaceholder) return byPlaceholder;
  } catch { /* no match */ }

  // Strategy 4: Try label association
  try {
    const byLabel = await page.locator(`label:has-text("${target}") + input, label:has-text("${target}") + select, label:has-text("${target}") + textarea`).first().elementHandle({ timeout: 1500 });
    if (byLabel) return byLabel;
  } catch { /* no match */ }

  // Strategy 5: Try aria-label
  try {
    const byAria = await page.locator(`[aria-label*="${target}" i]`).first().elementHandle({ timeout: 1500 });
    if (byAria) return byAria;
  } catch { /* no match */ }

  // Strategy 6: Fallback to AI element resolver
  if (aiLayer) {
    onLog(`[AI] Standard selectors failed for "${target}", trying AI resolver...`);
    const selector = await resolveElement({ page, description: target, aiLayer });
    if (selector) {
      try {
        const byAi = await page.locator(selector).first().elementHandle({ timeout: 2000 });
        if (byAi) return byAi;
      } catch { /* AI selector didn't work */ }
    }
    onLog(`[AI] AI resolver could not find element for "${target}"`);
  }

  return null;
}

/**
 * Infer possible ARIA roles from an element description.
 * @param {string} target
 * @returns {Array<{role: string, name: string}>}
 */
function inferRoles(target) {
  const lower = target.toLowerCase();
  const roles = [];
  const name = target.replace(/\b(button|link|field|input|dropdown|menu|checkbox|radio|tab)\b/gi, '').trim();

  if (lower.includes('button') || lower.includes('submit') || lower.includes('btn')) {
    roles.push({ role: 'button', name });
  }
  if (lower.includes('link') || lower.includes('href')) {
    roles.push({ role: 'link', name });
  }
  if (lower.includes('field') || lower.includes('input') || lower.includes('textbox')) {
    roles.push({ role: 'textbox', name });
  }
  if (lower.includes('checkbox')) {
    roles.push({ role: 'checkbox', name });
  }
  if (lower.includes('radio')) {
    roles.push({ role: 'radio', name });
  }
  if (lower.includes('dropdown') || lower.includes('select') || lower.includes('combobox')) {
    roles.push({ role: 'combobox', name });
  }
  if (lower.includes('tab')) {
    roles.push({ role: 'tab', name });
  }

  // Default: try button and link with full target as name
  if (roles.length === 0) {
    roles.push({ role: 'button', name: target });
    roles.push({ role: 'link', name: target });
  }

  return roles;
}

// ─── Action Execution ────────────────────────────────────────────────────────

/**
 * Execute a single action on an element.
 *
 * @param {object} page - Playwright Page
 * @param {object} step - StepAction { action, target, value, raw }
 * @param {import('playwright').ElementHandle|null} element
 * @param {object} testData - Parsed test data key-value pairs
 * @param {function} onLog
 * @returns {Promise<void>}
 */
async function executeAction(page, step, element, testData, onLog) {
  switch (step.action) {
    case 'click':
      if (!element) throw new Error(`Element not found: "${step.target}"`);
      {
        const urlBeforeClick = page.url();
        await element.click({ timeout: PER_STEP_TIMEOUT_MS });
        // Wait for SPA navigation (critical for SPAs like React/Angular/Vue)
        await waitForSPANavigation(page, urlBeforeClick);
      }
      break;

    case 'fill': {
      if (!element) throw new Error(`Element not found: "${step.target}"`);
      let fillValue = step.value || resolveTestDataValue(step.target, testData) || '';

      // AI value inference for vague placeholders (Requirement 4.1, 4.2, 4.3, 4.4)
      if (fillValue && isVagueValue(fillValue) && _currentAiLayer) {
        try {
          const snapshot = await takeSnapshot(page);
          const context = { pageUrl: page.url(), description: step.target || step.raw || '', snapshot };
          const inferred = await inferValue(_currentAiLayer, context, step.target || '', fillValue, _currentConfig);
          if (inferred) {
            onLog(`[AI] Value inference for "${step.target}": "${fillValue}" → "${inferred}"`);
            fillValue = inferred;
          } else {
            onLog(`[AI] Value inference returned null for "${step.target}", using original: "${fillValue}"`);
          }
        } catch (err) {
          onLog(`[AI] Value inference error for "${step.target}": ${err.message}`);
        }
      }

      await element.fill(fillValue);
      break;
    }

    case 'select': {
      if (!element) throw new Error(`Element not found: "${step.target}"`);
      const selectValue = step.value || '';
      // Try native select first, fall back to clicking the option
      try {
        await element.selectOption({ label: selectValue });
      } catch {
        // Custom dropdown — click the element then find and click the option
        await element.click();
        await page.waitForTimeout(300);
        try {
          await page.locator(`text="${selectValue}"`).first().click({ timeout: 5000 });
        } catch {
          await page.locator(`[role="option"]:has-text("${selectValue}")`).first().click({ timeout: 5000 });
        }
      }
      break;
    }

    case 'navigate': {
      let url = resolveNavigationUrl(step.target, page.url());

      // AI navigation fallback: if the original target is not a path or full URL, try AI (Requirement 5.2)
      const targetIsResolvable = /^https?:\/\//i.test(step.target) || step.target.startsWith('/');
      if (!targetIsResolvable && _currentAiLayer) {
        try {
          const snapshot = await takeSnapshot(page);
          const context = { pageUrl: page.url(), description: step.target || step.raw || '', snapshot };
          const aiUrl = await inferNavigationUrl(_currentAiLayer, context, step.target, null, _currentConfig);
          if (aiUrl && (aiUrl.startsWith('/') || aiUrl.startsWith('http'))) {
            url = aiUrl.startsWith('http') ? aiUrl : resolveNavigationUrl(aiUrl, page.url());
            onLog(`[AI-Nav] AI resolved navigation URL: ${url}`);
          } else if (aiUrl) {
            onLog(`[AI-Nav] AI returned invalid URL (must start with / or http): "${aiUrl}" — using algorithmic fallback`);
          }
        } catch (err) {
          onLog(`[AI-Nav] AI navigation inference failed: ${err.message} — using algorithmic fallback`);
        }
      }

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PER_STEP_TIMEOUT_MS });
      break;
    }

    case 'upload': {
      const fileInput = element || await page.$('input[type="file"]');
      if (!fileInput) throw new Error(`File input not found for: "${step.target}"`);

      // Determine the file path to upload
      let filePath = step.value || '';

      // If no real file path (empty, or looks like a description rather than a path), generate a dummy file
      if (!filePath || !filePath.includes('.') || !require('fs').existsSync(filePath)) {
        filePath = await generateDummyUploadFile(fileInput, step.target, onLog);
      }

      if (filePath) {
        await fileInput.setInputFiles(filePath);
        onLog(`[Upload] Uploaded file: ${require('path').basename(filePath)}`);
      } else {
        onLog(`[Upload] ⚠ Could not generate or find file for: "${step.target}"`);
      }
      break;
    }

    case 'hover':
      if (!element) throw new Error(`Element not found: "${step.target}"`);
      await element.hover();
      break;

    case 'scroll':
      if (element) {
        await element.scrollIntoViewIfNeeded();
      } else {
        await page.evaluate(() => window.scrollBy(0, 300));
      }
      break;

    case 'wait':
      // Wait for some condition — try waiting for text/element appearance
      try {
        await page.waitForSelector(`text="${step.target}"`, { timeout: PER_STEP_TIMEOUT_MS });
      } catch {
        // If text-based wait fails, just wait a fixed time
        await page.waitForTimeout(2000);
      }
      break;

    case 'verify':
      // Verify steps are handled in the expected-result evaluation phase
      // But we can do a quick check here for visibility
      onLog(`[Verify] Checking: ${step.target}`);
      break;

    case 'press':
      if (element) {
        await element.press(step.value || step.target || 'Enter');
      } else {
        await page.keyboard.press(step.value || step.target || 'Enter');
      }
      break;

    default:
      // Smart handling for unrecognized natural-language steps
      // AI fallback: attempt AI interpretation before heuristic (only if enabled)
      const aiInterpretEnabled = _currentAiLayer && _currentAiLayer.featureFlags && _currentAiLayer.featureFlags.methodInference !== false;
      if (aiInterpretEnabled) {
        onLog(`[AI] Unknown step — consulting AI for interpretation: "${step.raw}"`);
        try {
          const snapshot = await takeSnapshot(page);
          const context = {
            pageUrl: page.url(),
            description: step.raw,
            snapshot
          };
          const interpreted = await interpretStep(_currentAiLayer, context, step.raw, _currentConfig);

          if (interpreted && interpreted.action && interpreted.target) {
            onLog(`[AI] Interpreted as: ${interpreted.action} → "${interpreted.target}"${interpreted.value ? ` (value: "${interpreted.value}")` : ''}`);
            // Dispatch the interpreted action via recursive call
            // Pass null as _currentAiLayer temporarily to prevent infinite recursion
            const savedAiLayer = _currentAiLayer;
            _currentAiLayer = null;
            try {
              const interpretedStep = {
                action: interpreted.action,
                target: interpreted.target,
                value: interpreted.value || null,
                raw: step.raw
              };
              await executeAction(page, interpretedStep, element, testData, onLog);
            } finally {
              _currentAiLayer = savedAiLayer;
            }
            break;
          } else {
            onLog(`[AI] AI returned no valid interpretation — falling back to heuristic`);
          }
        } catch (err) {
          onLog(`[AI] AI interpretation failed: ${err.message} — falling back to heuristic`);
        }
      }
      // Fallback: infer the intended action from the step description
      await executeUnknownStep(page, step, testData, onLog);
      break;
  }
}

/**
 * Handle an unrecognized/natural-language step by inferring the action from context.
 * Uses the step description + test data to decide: fill fields, click buttons, or skip.
 *
 * @param {object} page - Playwright Page
 * @param {object} step - { action, target, value, raw }
 * @param {Array<{key: string, value: string}>} testData - Parsed test data
 * @param {function} onLog
 */
async function executeUnknownStep(page, step, testData, onLog) {
  const raw = (step.raw || step.target || '').toLowerCase();

  // Detect "leave blank" / "do not" / "without" — these are negative tests (don't interact)
  if (raw.includes('leave') && raw.includes('blank') ||
      raw.includes('do not') || raw.includes('don\'t') ||
      raw.includes('without') || raw.includes('skip')) {
    onLog(`[Smart] Negative step detected — no interaction needed: "${step.raw}"`);
    return;
  }

  // Detect "enter" / "input" / "provide" / "type" without explicit target field
  const isEnterAction = /^(?:enter|input|provide|type|set|specify|fill)\b/i.test(raw);
  if (isEnterAction && testData.length > 0) {
    onLog(`[Smart] Fill action inferred — using test data to fill fields`);
    for (const { key, value } of testData) {
      if (!value || value === 'empty' || value === 'null' || value === 'N/A') continue;
      // Try to find and fill a matching field
      const filled = await tryFillField(page, key, value, onLog);
      if (filled) onLog(`[Smart]   ✓ Filled "${key}" with "${value}"`);
    }
    return;
  }

  // Detect "submit" / "continue" / "proceed" / "save" / "next" — click a button
  const isSubmitAction = /(?:submit|continue|proceed|save|next|confirm|complete|accept|register)\b/i.test(raw);
  if (isSubmitAction) {
    onLog(`[Smart] Submit action inferred — looking for submit button`);
    const submitBtn = await findSubmitButton(page);
    if (submitBtn) {
      await submitBtn.click({ timeout: PER_STEP_TIMEOUT_MS });
      onLog(`[Smart]   ✓ Clicked submit button`);
    } else {
      onLog(`[Smart]   ⚠ No submit button found`);
    }
    return;
  }

  // Detect "select X" without "from Y" (already handled by parser for "select X from Y")
  const selectMatch = raw.match(/^(?:select|choose|pick)\s+(.+)/i);
  if (selectMatch) {
    const optionText = selectMatch[1].trim();
    onLog(`[Smart] Select action inferred — looking for option "${optionText}"`);
    try {
      // Try clicking on text that matches the option
      await page.locator(`text="${optionText}"`).first().click({ timeout: 5000 });
      onLog(`[Smart]   ✓ Selected "${optionText}"`);
      return;
    } catch {
      // Try radio buttons or checkboxes with matching labels
      try {
        await page.locator(`label:has-text("${optionText}"), [aria-label*="${optionText}" i]`).first().click({ timeout: 3000 });
        onLog(`[Smart]   ✓ Clicked label "${optionText}"`);
        return;
      } catch { /* fall through */ }
    }
  }

  // Detect upload-related steps
  if (/upload|attach|browse/i.test(raw)) {
    onLog(`[Smart] Upload action inferred — looking for file input`);
    const fileInput = await page.$('input[type="file"]');
    if (fileInput) {
      const dummyPath = await generateDummyUploadFile(fileInput, step.raw, onLog);
      if (dummyPath) {
        await fileInput.setInputFiles(dummyPath);
        onLog(`[Smart]   ✓ Uploaded dummy file`);
      }
    } else {
      onLog(`[Smart]   ⚠ No file input found on page`);
    }
    return;
  }

  // Default: if we have test data, try to fill it. Otherwise just log.
  if (testData.length > 0) {
    onLog(`[Smart] Unknown step — attempting to fill test data fields: "${step.raw}"`);
    for (const { key, value } of testData) {
      if (!value || value === 'empty' || value === 'null' || value === 'N/A') continue;
      await tryFillField(page, key, value, onLog);
    }
  } else {
    onLog(`[Smart] Unknown step with no test data — skipping: "${step.raw}"`);
  }
}

/**
 * Try to fill a form field matching the given key with the given value.
 * Attempts multiple selector strategies.
 *
 * @param {object} page - Playwright Page
 * @param {string} key - Field name/label to search for
 * @param {string} value - Value to fill
 * @param {function} onLog
 * @returns {Promise<boolean>} whether the field was filled
 */
async function tryFillField(page, key, value, onLog) {
  // Strategy 1: label text
  try {
    const el = page.locator(`label:has-text("${key}") + input, label:has-text("${key}") + select, label:has-text("${key}") + textarea, label:has-text("${key}") input, label:has-text("${key}") select`).first();
    if (await el.isVisible({ timeout: 1500 })) {
      const tag = await el.evaluate(e => e.tagName.toLowerCase());
      if (tag === 'select') {
        await el.selectOption({ label: value }).catch(() => el.selectOption(value));
      } else {
        await el.fill(value);
      }
      return true;
    }
  } catch { /* no match */ }

  // Strategy 2: placeholder text
  try {
    const el = page.locator(`[placeholder*="${key}" i]`).first();
    if (await el.isVisible({ timeout: 1500 })) {
      await el.fill(value);
      return true;
    }
  } catch { /* no match */ }

  // Strategy 3: aria-label
  try {
    const el = page.locator(`[aria-label*="${key}" i]`).first();
    if (await el.isVisible({ timeout: 1500 })) {
      await el.fill(value);
      return true;
    }
  } catch { /* no match */ }

  // Strategy 4: name attribute
  try {
    const el = page.locator(`[name*="${key}" i]`).first();
    if (await el.isVisible({ timeout: 1500 })) {
      await el.fill(value);
      return true;
    }
  } catch { /* no match */ }

  return false;
}

/**
 * Generate a dummy file for upload when no real file path is available.
 * Inspects the file input's `accept` attribute to determine the file type.
 *
 * @param {object} fileInput - Playwright ElementHandle for the file input
 * @param {string} description - Step target description (e.g., "IEC certificate")
 * @param {function} onLog
 * @returns {Promise<string|null>} Path to the generated dummy file
 */
async function generateDummyUploadFile(fileInput, description, onLog) {
  const { generateTestFile } = require('./testFileGenerator');

  // Get the accept attribute to determine what file type is needed
  let accept = '';
  try {
    accept = await fileInput.getAttribute('accept') || '';
  } catch { /* no accept attribute */ }

  const descLower = (description || '').toLowerCase();

  // Use smart file generator based on step description
  const generated = generateTestFile(description, '');

  if (generated) {
    onLog(`[Upload] Generated test file: ${require('path').basename(generated.filePath)} (${generated.mimeType})`);
    return generated.filePath;
  }

  // Fallback: generate based on accept attribute
  const { generatePDF, generateJPG, generatePNG } = require('./testFileGenerator');

  if (accept.includes('image') || accept.includes('.jpg') || accept.includes('.png')) {
    const filePath = accept.includes('.png') ? generatePNG() : generateJPG();
    onLog(`[Upload] Generated image file based on accept="${accept}"`);
    return filePath;
  }

  // Default: PDF
  const filePath = generatePDF('Test document for automated upload');
  onLog(`[Upload] Generated default PDF file`);
  return filePath;
}

/**
 * Find the most likely submit/continue button on the page.
 * @param {object} page - Playwright Page
 * @returns {Promise<import('playwright').Locator|null>}
 */
async function findSubmitButton(page) {
  const candidates = [
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Continue")',
    'button:has-text("Next")',
    'button:has-text("Submit")',
    'button:has-text("Proceed")',
    'button:has-text("Save")',
    'button:has-text("Register")',
    'button:has-text("Confirm")',
    '[role="button"]:has-text("Continue")',
    '[role="button"]:has-text("Next")',
    '[role="button"]:has-text("Submit")',
  ];

  for (const selector of candidates) {
    try {
      const el = page.locator(selector).first();
      if (await el.isVisible({ timeout: 1000 })) {
        return el;
      }
    } catch { /* not found */ }
  }
  return null;
}

/**
 * Resolve a test data value for a given field target.
 * Matches key against the target description using case-insensitive substring matching.
 *
 * @param {string} target - Element description/label
 * @param {Array<{key: string, value: string}>} testData
 * @returns {string|null}
 */
function resolveTestDataValue(target, testData) {
  if (!testData || testData.length === 0 || !target) return null;
  const lowerTarget = target.toLowerCase();

  for (const { key, value } of testData) {
    const lowerKey = key.toLowerCase();
    // Match if key is substring of target or target is substring of key
    if (lowerTarget.includes(lowerKey) || lowerKey.includes(lowerTarget)) {
      return value;
    }
  }
  return null;
}

/**
 * Resolve a navigation URL (relative or absolute).
 * @param {string} target - URL or page name from step
 * @param {string} currentUrl - Current page URL
 * @returns {string}
 */
function resolveNavigationUrl(target, currentUrl) {
  // If it looks like a full URL, use it directly
  if (/^https?:\/\//i.test(target)) return target;
  // If it starts with /, treat as absolute path
  if (target.startsWith('/')) {
    try {
      const base = new URL(currentUrl);
      if (base.origin && base.origin !== 'null') {
        return `${base.origin}${target}`;
      }
    } catch { /* fall through */ }
    return target;
  }
  // Try building from current page origin
  try {
    const base = new URL(currentUrl);
    if (base.origin && base.origin !== 'null') {
      return `${base.origin}/${target}`;
    }
  } catch { /* fall through */ }
  // Cannot resolve — return target as-is (will likely fail but won't crash)
  return target;
}

// ─── Page Stability ──────────────────────────────────────────────────────────

/**
 * Wait for page stability: no in-flight network requests for 500ms
 * and no DOM mutations for 500ms, subject to a max 5s wait.
 *
 * @param {object} page - Playwright Page
 */
async function waitForStability(page) {
  try {
    await page.waitForLoadState('networkidle', { timeout: MAX_STABILITY_WAIT_MS });
  } catch { /* timeout is acceptable */ }
  // Additional DOM settle wait
  await page.waitForTimeout(STABILITY_WAIT_MS);
}

/**
 * Wait for SPA navigation/route change after a click action.
 * Detects URL changes, new content loading, or DOM mutations.
 * Critical for SPAs where clicking "Continue" triggers client-side routing.
 *
 * @param {object} page - Playwright Page
 * @param {string} urlBefore - URL before the click
 * @param {number} [timeout] - Max wait time in ms (default 5000)
 */
async function waitForSPANavigation(page, urlBefore, timeout = 5000) {
  const startTime = Date.now();

  // Wait for either URL change or network activity indicating new content
  try {
    await Promise.race([
      // Wait for URL to change (SPA route transition)
      page.waitForURL((url) => url.toString() !== urlBefore, { timeout }),
      // Wait for network requests (new page content loading)
      page.waitForResponse(resp => resp.status() === 200 && !resp.url().includes('google-analytics'), { timeout: timeout / 2 }).catch(() => null),
      // Fallback: just wait a bit for DOM to settle
      page.waitForTimeout(2000)
    ]);
  } catch { /* timeout is fine — URL might not change for validation-only clicks */ }

  // Extra DOM settle time for SPA frameworks (React/Vue/Angular render cycle)
  await page.waitForTimeout(500);

  // If URL changed, wait for the new page to stabilize
  const urlAfter = page.url();
  if (urlAfter !== urlBefore) {
    await waitForStability(page);
  }
}

// ─── Expected Result Evaluation ──────────────────────────────────────────────

/**
 * Evaluate pass/fail by comparing Expected Result text against the page state.
 * Checks: visible text content, element visibility, current URL, toast/alert text.
 *
 * @param {object} page - Playwright Page
 * @param {string} expectedResult - Expected result text from test case
 * @param {function} onLog
 * @returns {Promise<{passed: boolean, reason: string}>}
 */
async function evaluateExpectedResult(page, expectedResult, onLog) {
  if (!expectedResult || typeof expectedResult !== 'string' || expectedResult.trim().length === 0) {
    return { passed: true, reason: 'No expected result defined — treated as pass' };
  }

  const expected = expectedResult.trim();
  const checks = [];

  // Get page state once for all checks
  let bodyText = '';
  try {
    bodyText = await page.evaluate(() => document.body?.innerText || '');
  } catch { /* page might be closed */ }
  const currentUrl = page.url();

  // Extract quoted strings from expected result — these are likely literal messages to check
  const quotedStrings = [];
  const quoteMatches = expected.match(/['"]([^'"]+)['"]/g);
  if (quoteMatches) {
    quoteMatches.forEach(m => quotedStrings.push(m.slice(1, -1)));
  }

  // Check quoted strings first (most specific)
  for (const quoted of quotedStrings) {
    if (bodyText.toLowerCase().includes(quoted.toLowerCase())) {
      return { passed: true, reason: `Expected message found: "${quoted}"` };
    }
    // Also check toasts/alerts for error messages
    try {
      const alertEl = await page.$('[role="alert"], .toast, .notification, .alert, [class*="error"], [class*="toast"], .Toastify__toast');
      if (alertEl) {
        const alertText = await alertEl.innerText().catch(() => '');
        if (alertText.toLowerCase().includes(quoted.toLowerCase())) {
          return { passed: true, reason: `Expected message in alert: "${quoted}"` };
        }
      }
    } catch { /* ignore */ }
  }
  if (quotedStrings.length > 0) checks.push('quoted-strings');

  // Split by semicolons — treat as multiple expected conditions (ANY match = pass)
  const clauses = expected.split(/[;]/).map(s => s.trim()).filter(s => s.length > 0);

  for (const clause of clauses) {
    const clauseLower = clause.toLowerCase();

    // Check if clause text appears on page
    if (bodyText.toLowerCase().includes(clauseLower)) {
      return { passed: true, reason: `Expected clause found in page: "${clause}"` };
    }

    // Check for "Error:" prefix — look for error/validation messages
    if (clauseLower.startsWith('error:') || clauseLower.includes('error') || clauseLower.includes('validation')) {
      const errorText = clause.replace(/^error:\s*/i, '').replace(/^['"]|['"]$/g, '').trim();
      if (errorText && bodyText.toLowerCase().includes(errorText.toLowerCase())) {
        return { passed: true, reason: `Error message found: "${errorText}"` };
      }
      // Check form validation messages
      try {
        const validationEls = await page.$$('[class*="error"], [class*="invalid"], [role="alert"], .field-error, .form-error, .validation-message, .help-block');
        for (const el of validationEls) {
          const text = await el.innerText().catch(() => '');
          if (text.toLowerCase().includes(errorText.toLowerCase())) {
            return { passed: true, reason: `Validation message found: "${text}"` };
          }
        }
      } catch { /* ignore */ }
    }

    // Check URL-based expectations ("navigates to X", "redirected to X")
    const navMatch = clauseLower.match(/(?:navigate|redirect|go|move)\w*\s+to\s+(.+)/);
    if (navMatch) {
      const target = navMatch[1].replace(/['"]/g, '').trim();
      if (currentUrl.toLowerCase().includes(target.toLowerCase())) {
        return { passed: true, reason: `Navigation confirmed — URL contains: "${target}"` };
      }
    }

    // Check "X is displayed" / "X is shown" / "X is visible"
    const visMatch = clause.match(/(.+?)\s+(?:is|are)\s+(?:displayed|shown|visible)/i);
    if (visMatch) {
      const elementDesc = visMatch[1].trim();
      try {
        const visible = await page.locator(`text="${elementDesc}"`).first().isVisible({ timeout: 1500 });
        if (visible) return { passed: true, reason: `"${elementDesc}" is visible` };
      } catch { /* not found */ }
    }

    // Check "cannot proceed" / "button disabled" type expectations
    if (clauseLower.includes('cannot proceed') || clauseLower.includes('can\'t proceed') || clauseLower.includes('disabled')) {
      // Look for disabled submit/next button
      try {
        const disabledBtn = await page.$('button[disabled], button.disabled, [role="button"][aria-disabled="true"]');
        if (disabledBtn) {
          return { passed: true, reason: 'Submit button is disabled — user cannot proceed' };
        }
      } catch { /* ignore */ }
    }
  }
  checks.push('clauses');

  // Final fallback: check full expected text
  if (bodyText.toLowerCase().includes(expected.toLowerCase())) {
    return { passed: true, reason: `Full expected text found in page` };
  }
  checks.push('full-text');

  // Check URL for expected text directly
  if (currentUrl.toLowerCase().includes(expected.toLowerCase())) {
    return { passed: true, reason: `Expected text found in URL: "${currentUrl}"` };
  }

  // Check URL for page-level keywords
  const urlKeywords = ['redirect', 'navigate', 'page', 'step', 'dashboard', 'home', 'login', 'register'];
  const hasUrlKeyword = urlKeywords.some(kw => expected.toLowerCase().includes(kw));
  if (hasUrlKeyword) {
    const pathMatch = expected.match(/(?:to|at|on)\s+(?:the\s+)?["']?([/\w-]+)["']?/i);
    if (pathMatch) {
      const expectedPath = pathMatch[1].toLowerCase();
      if (currentUrl.toLowerCase().includes(expectedPath)) {
        return { passed: true, reason: `URL contains expected path: "${expectedPath}"` };
      }
    }
  }

  onLog(`[Eval] Expected result not matched. Checked: ${checks.join(', ')}`);

  // AI semantic evaluation as final fallback
  if (_currentAiLayer && _currentAiLayer.provider) {
    onLog(`[AI-Eval] Algorithmic evaluation failed — trying AI semantic evaluation...`);
    try {
      const prompt = `You are evaluating whether a UI test's expected result has been achieved.

Current page URL: ${currentUrl}
Visible page content (first 500 chars): ${bodyText.substring(0, 500)}

Expected result: "${expected}"

Question: Based on the page content and URL, has the expected result been achieved? Consider semantic equivalence — the exact text doesn't need to appear literally, but the meaning/behavior should match.

Respond with ONLY a JSON object: {"passed": true/false, "reason": "brief explanation"}`;

      const result = await _currentAiLayer.provider.complete(prompt, { format: 'json', temperature: 0.1, maxTokens: 200 });
      if (result.success && result.text) {
        try {
          const parsed = JSON.parse(result.text);
          if (parsed && typeof parsed.passed === 'boolean') {
            if (parsed.passed) {
              onLog(`[AI-Eval] ✓ AI determined result matches: ${parsed.reason || 'semantic match'}`);
              return { passed: true, reason: parsed.reason || 'AI semantic evaluation: matched' };
            } else {
              onLog(`[AI-Eval] ✗ AI also determined no match: ${parsed.reason || ''}`);
            }
          }
        } catch { /* JSON parse failed */ }
      }
    } catch (err) {
      onLog(`[AI-Eval] ⚠ AI evaluation failed: ${err.message}`);
    }
  }

  return { passed: false, reason: `Expected result not found: "${expected}"` };
}

// ─── Test Data Form Fill ─────────────────────────────────────────────────────

/**
 * Map Test Data column key=value pairs to form fields using label/placeholder matching.
 *
 * @param {object} page - Playwright Page
 * @param {Array<{key: string, value: string}>} testData - Parsed key-value pairs
 * @param {object|null} aiLayer - AI layer for fallback
 * @param {function} onLog
 * @returns {Promise<Array<{key: string, filled: boolean, error: string|null}>>}
 */
async function fillTestData(page, testData, aiLayer, onLog) {
  const results = [];

  for (const { key, value } of testData) {
    let filled = false;
    let error = null;

    // AI value inference for vague placeholders (Requirement 4.1, 4.2, 4.3, 4.4)
    let fillValue = value;
    if (fillValue && isVagueValue(fillValue) && _currentAiLayer) {
      try {
        const snapshot = await takeSnapshot(page);
        const context = { pageUrl: page.url(), description: key, snapshot };
        const inferred = await inferValue(_currentAiLayer, context, key, fillValue, _currentConfig);
        if (inferred) {
          onLog(`[AI] Value inference for "${key}": "${fillValue}" → "${inferred}"`);
          fillValue = inferred;
        } else {
          onLog(`[AI] Value inference returned null for "${key}", using original: "${fillValue}"`);
        }
      } catch (err) {
        onLog(`[AI] Value inference error for "${key}": ${err.message}`);
      }
    }

    // Try matching by label text
    try {
      const byLabel = await page.locator(`label:has-text("${key}") + input, label:has-text("${key}") + select, label:has-text("${key}") + textarea`).first().elementHandle({ timeout: 2000 });
      if (byLabel) {
        await byLabel.fill(fillValue);
        filled = true;
      }
    } catch { /* no match */ }

    // Try matching by placeholder
    if (!filled) {
      try {
        const byPlaceholder = await page.locator(`[placeholder*="${key}" i]`).first().elementHandle({ timeout: 1500 });
        if (byPlaceholder) {
          await byPlaceholder.fill(fillValue);
          filled = true;
        }
      } catch { /* no match */ }
    }

    // Try matching by name attribute
    if (!filled) {
      try {
        const byName = await page.locator(`[name*="${key}" i]`).first().elementHandle({ timeout: 1500 });
        if (byName) {
          await byName.fill(fillValue);
          filled = true;
        }
      } catch { /* no match */ }
    }

    // Try matching by aria-label
    if (!filled) {
      try {
        const byAria = await page.locator(`[aria-label*="${key}" i]`).first().elementHandle({ timeout: 1500 });
        if (byAria) {
          await byAria.fill(fillValue);
          filled = true;
        }
      } catch { /* no match */ }
    }

    // Fallback to AI resolver
    if (!filled && aiLayer) {
      onLog(`[TestData] AI fallback for field "${key}"`);
      const selector = await resolveElement({ page, description: `${key} input field`, aiLayer });
      if (selector) {
        try {
          await page.locator(selector).first().fill(fillValue);
          filled = true;
        } catch { /* AI selector failed */ }
      }
    }

    if (!filled) {
      error = `Could not find form field for key "${key}"`;
      onLog(`[TestData] ${error}`);
    }

    results.push({ key, filled, error });
  }

  return results;
}

// ─── Screenshot Capture ──────────────────────────────────────────────────────

/**
 * Capture a screenshot on step failure.
 * @param {object} page - Playwright Page
 * @param {string} testCaseId - Test case ID
 * @param {number} stepNumber - Step index
 * @returns {Promise<Buffer|null>} Screenshot buffer or null
 */
async function captureScreenshot(page, testCaseId, stepNumber) {
  try {
    const screenshot = await page.screenshot({ fullPage: false });
    return screenshot;
  } catch {
    return null;
  }
}

// ─── Main Executor ───────────────────────────────────────────────────────────

/**
 * Execute a single UI test case in the browser.
 *
 * @param {object} opts
 * @param {object} opts.page - Authenticated Playwright page
 * @param {object} opts.testCase - Normalized row from suiteLoader
 * @param {Array<StepAction>} opts.steps - Parsed step actions
 * @param {object|null} opts.trafficInterceptor - Network capture instance (optional)
 * @param {object|null} opts.aiLayer - AI inference layer (optional)
 * @param {object} opts.config - Suite config
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<UiTestResult>}
 */
async function executeUiTest({ page, testCase, steps, trafficInterceptor, aiLayer, config, onLog }) {
  const log = typeof onLog === 'function' ? onLog : () => {};
  const testCaseId = testCase.id || 'unknown';
  const perTestTimeout = config?.execution?.timeoutMs || 90000;

  // Store AI layer and config at module level for use by nested helpers
  _currentAiLayer = aiLayer || null;
  _currentConfig = config || null;

  const result = {
    testCaseId,
    passed: false,
    failures: [],
    steps: [],
    networkCapture: [],
    screenshots: []
  };

  // Parse test data
  const testData = parseTestData(testCase.testData);

  // ─── Step 1: Navigate to starting URL ────────────────────────────────────
  let startUrl = extractStartUrl(testCase, config);

  // AI navigation fallback: if extractStartUrl returned null/empty and AI is available (Requirement 5.1)
  if (!startUrl && _currentAiLayer) {
    try {
      const snapshot = await takeSnapshot(page);
      const context = {
        pageUrl: page.url(),
        description: testCase.preconditions || testCase.title || '',
        snapshot
      };
      const aiUrl = await inferNavigationUrl(_currentAiLayer, context, testCase.title || '', testCase, _currentConfig);
      if (aiUrl && (aiUrl.startsWith('/') || aiUrl.startsWith('http'))) {
        const baseUrl = config?.base?.baseUrl || config?.baseUrl || config?.suites?.ui?.baseUrl || '';
        startUrl = aiUrl.startsWith('/') ? `${baseUrl}${aiUrl}` : aiUrl;
        log(`[AI-Nav] AI resolved start URL: ${startUrl}`);
      } else if (aiUrl) {
        log(`[AI-Nav] AI returned invalid URL (must start with / or http): "${aiUrl}" — skipping`);
      }
    } catch (err) {
      log(`[AI-Nav] AI navigation inference failed: ${err.message}`);
    }
  }

  // Final fallback: if still no URL, use baseUrl so the test at least reaches the target site
  if (!startUrl) {
    const baseUrl = config?.base?.baseUrl || config?.baseUrl || config?.suites?.ui?.baseUrl || '';
    if (baseUrl) startUrl = baseUrl;
  }

  if (startUrl) {
    log(`[Nav] Navigating to starting URL: ${startUrl}`);
    try {
      await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: PER_STEP_TIMEOUT_MS });
      await waitForStability(page);
      // Screenshot after navigation for debugging
      if (config?.execution?.screenshot !== false) {
        try {
          const fs = require('fs');
          const path = require('path');
          const evidenceDir = path.resolve(__dirname, '../../evidence/ui-steps');
          fs.mkdirSync(evidenceDir, { recursive: true });
          const filename = `${testCaseId}-navigation.png`;
          await page.screenshot({ path: path.join(evidenceDir, filename), fullPage: true });
          log(`[Screenshot] Post-navigation: evidence/ui-steps/${filename}`);
          log(`[Nav] Current URL: ${page.url()}`);
          log(`[Nav] Page title: ${await page.title()}`);
        } catch {}
      }
    } catch (err) {
      log(`[Nav] Navigation failed: ${err.message}`);
      result.failures.push({ step: 0, error: `Navigation to ${startUrl} failed: ${err.message}` });
    }
  }

  // ─── Dismiss overlays/chatbots that may block interactions ─────────────────
  try {
    // Close chatbot overlays, cookie banners, or popups that cover content
    const dismissSelectors = [
      '.cgi-chatbot__chips-close',
      '.chatbot-close', 
      '[class*="chatbot"] button[aria-label="close"]',
      '[class*="cookie"] button',
      '.modal-close',
      'button[aria-label="Close"]',
      '[class*="overlay"] button.close'
    ];
    for (const selector of dismissSelectors) {
      const closeBtn = await page.$(selector);
      if (closeBtn) {
        await closeBtn.click({ force: true }).catch(() => {});
        await page.waitForTimeout(300);
        log(`[Overlay] Dismissed overlay: ${selector}`);
      }
    }
  } catch { /* ignore overlay dismissal errors */ }

  // ─── Step 2: Fill test data into form fields (before steps if data exists) ─
  if (testData.length > 0 && steps.length > 0 && !stepsContainFillActions(steps)) {
    log(`[TestData] Mapping ${testData.length} test data values to form fields`);
    await fillTestData(page, testData, aiLayer, log);
  }

  // ─── Step 3: Execute each step ──────────────────────────────────────────────
  const testStartTime = Date.now();

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepNumber = i + 1;
    const stepResult = {
      stepNumber,
      action: step.action,
      target: step.target,
      raw: step.raw,
      status: 'pending',
      error: null,
      networkCalls: [],
      screenshotBuffer: null,
      duration: 0
    };

    // Per-step flag: ensures AI error recovery is attempted at most once (Requirement 7.5)
    let recoveryAttempted = false;

    // Check per-test-case timeout
    if (Date.now() - testStartTime > perTestTimeout) {
      log(`[Timeout] Per-test-case timeout (${perTestTimeout}ms) reached at step ${stepNumber}`);
      stepResult.status = 'skipped';
      stepResult.error = `Test case timeout (${perTestTimeout}ms) reached`;
      result.steps.push(stepResult);
      result.failures.push({ step: stepNumber, error: stepResult.error });
      // Capture timeout screenshot
      const screenshot = await captureScreenshot(page, testCaseId, stepNumber);
      if (screenshot) {
        result.screenshots.push({ step: stepNumber, type: 'timeout', buffer: screenshot });
        stepResult.screenshotBuffer = screenshot;
      }
      // Skip remaining steps but don't abort the test (continue to evaluation)
      for (let j = i + 1; j < steps.length; j++) {
        result.steps.push({
          stepNumber: j + 1,
          action: steps[j].action,
          target: steps[j].target,
          raw: steps[j].raw,
          status: 'skipped',
          error: 'Skipped due to test case timeout',
          networkCalls: [],
          screenshotBuffer: null,
          duration: 0
        });
      }
      break;
    }

    log(`[Step ${stepNumber}/${steps.length}] ${step.action}: ${step.target || step.raw}`);
    const stepStart = Date.now();

    // Capture before-step screenshot for debugging
    const screenshotEnabled = config?.execution?.screenshot !== false;
    if (screenshotEnabled) {
      try {
        const fs = require('fs');
        const path = require('path');
        const evidenceDir = path.resolve(__dirname, '../../evidence/ui-steps');
        fs.mkdirSync(evidenceDir, { recursive: true });
        const filename = `${testCaseId}-step${stepNumber}-before.png`;
        await page.screenshot({ path: path.join(evidenceDir, filename), fullPage: true });
        log(`[Screenshot] Saved: evidence/ui-steps/${filename}`);
      } catch (screenshotErr) {
        // Non-critical — continue even if screenshot fails
      }
    }

    try {
      // Start interaction correlation
      let interactionId = null;
      if (trafficInterceptor) {
        interactionId = trafficInterceptor.startInteraction({
          trigger: `Step ${stepNumber}: ${step.action} ${step.target}`,
          pageUrl: page.url()
        });
      }

      // Wrap step execution in per-step timeout
      await Promise.race([
        executeStepWithResolution(page, step, testData, aiLayer, log),
        createTimeout(PER_STEP_TIMEOUT_MS, `Step ${stepNumber} timed out after ${PER_STEP_TIMEOUT_MS}ms`)
      ]);

      // Wait for page stability after interaction
      await waitForStability(page);

      // Stop interaction correlation
      if (trafficInterceptor) {
        trafficInterceptor.stopInteraction();
        if (interactionId) {
          stepResult.networkCalls = trafficInterceptor.getCallsForInteraction(interactionId);
        }
      }

      stepResult.status = 'passed';
      stepResult.duration = Date.now() - stepStart;
    } catch (err) {
      stepResult.status = 'failed';
      stepResult.error = err.message;
      stepResult.duration = Date.now() - stepStart;

      // Stop interaction correlation even on failure
      if (trafficInterceptor) {
        trafficInterceptor.stopInteraction();
      }

      // Capture screenshot on failure
      const screenshot = await captureScreenshot(page, testCaseId, stepNumber);
      if (screenshot) {
        result.screenshots.push({ step: stepNumber, type: 'failure', buffer: screenshot });
        stepResult.screenshotBuffer = screenshot;
      }

      // ─── AI Error Recovery (Requirements 7.1–7.6, 10.3) ──────────────────
      // Attempt AI-suggested corrective action once per failed step
      const selfHealingEnabled = _currentAiLayer && _currentAiLayer.featureFlags && _currentAiLayer.featureFlags.selfHealing !== false;
      if (selfHealingEnabled && !recoveryAttempted) {
        recoveryAttempted = true;
        log(`[AI-Recovery] Step ${stepNumber} failed — consulting AI for recovery suggestion...`);
        try {
          const snapshot = await takeSnapshot(page);
          const context = {
            pageUrl: page.url(),
            description: step.raw || step.target || '',
            snapshot
          };
          const failedStep = {
            action: step.action,
            target: step.target,
            value: step.value || null,
            raw: step.raw
          };
          const corrective = await suggestRecovery(_currentAiLayer, context, failedStep, err.message, _currentConfig);

          if (corrective && corrective.action && corrective.target) {
            log(`[AI-Recovery] AI suggests: ${corrective.action} → "${corrective.target}"${corrective.value ? ` (value: "${corrective.value}")` : ''}`);
            // Retry the step once with the AI-suggested corrective action
            try {
              const correctedStep = {
                action: corrective.action,
                target: corrective.target,
                value: corrective.value || null,
                raw: step.raw
              };
              const correctedElement = await findElement(page, corrective.target, _currentAiLayer, log);
              await executeAction(page, correctedStep, correctedElement, testData, log);

              // Retry succeeded — override step result to passed
              stepResult.status = 'passed';
              stepResult.error = null;
              log(`[AI-Recovery] ✓ Recovery successful for step ${stepNumber}`);
            } catch (retryErr) {
              // Retry failed — keep original error, log the attempt
              stepResult.status = 'failed';
              stepResult.error = err.message; // Keep original error
              log(`[AI-Recovery] ✗ Recovery retry failed: ${retryErr.message} — keeping original error`);
            }
          } else {
            log(`[AI-Recovery] AI returned no corrective action — step remains failed`);
          }
        } catch (recoveryErr) {
          log(`[AI-Recovery] ⚠ AI recovery call failed: ${recoveryErr.message} — step remains failed`);
        }
      }

      // Only push failure if step is still marked as failed after recovery attempt
      if (stepResult.status === 'failed') {
        result.failures.push({ step: stepNumber, error: err.message });
        log(`[Step ${stepNumber}] FAILED: ${err.message}`);
      }
    }

    result.steps.push(stepResult);
    // Continue to next step regardless of failure (R4.9)
  }

  // ─── Step 3.5: Smart submit — if test data was filled and no click/submit step exists ──
  const hasClickOrSubmitStep = steps.some(s => s.action === 'click' || 
    (s.action === 'unknown' && /submit|continue|proceed|next|save|confirm/i.test(s.raw)));
  if (testData.length > 0 && !hasClickOrSubmitStep) {
    log('[Smart] Test data present but no submit step — looking for submit button');
    try {
      const submitBtn = await findSubmitButton(page);
      if (submitBtn) {
        await submitBtn.click({ timeout: PER_STEP_TIMEOUT_MS });
        await waitForStability(page);
        log('[Smart]   ✓ Clicked submit/continue button');
        result.steps.push({
          stepNumber: steps.length + 1,
          action: 'click',
          target: 'submit button (auto)',
          raw: '[Auto] Click submit/continue',
          status: 'passed',
          error: null,
          networkCalls: [],
          screenshotBuffer: null,
          duration: 0
        });
      }
    } catch (err) {
      log(`[Smart]   ⚠ Auto-submit failed: ${err.message}`);
    }
  }

  // ─── Step 4: Collect network capture ────────────────────────────────────────
  if (trafficInterceptor) {
    result.networkCapture = trafficInterceptor.getAllCalls();
  }

  // ─── Step 5: Evaluate expected result ───────────────────────────────────────
  const { passed, reason } = await evaluateExpectedResult(page, testCase.expectedResult, log);

  // AI Semantic Evaluation Fallback (Requirement 6)
  let finalPassed = passed;
  let finalReason = reason;
  if (!passed && _currentAiLayer && testCase.expectedResult) {
    log('[AI-Eval] Algorithmic evaluation failed — trying AI semantic evaluation...');
    try {
      const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      const truncatedBody = (bodyText || '').slice(0, 2000);
      const alertText = await getAlertText(page);
      const aiResult = await evaluateSemantic(
        _currentAiLayer,
        testCase.expectedResult,
        truncatedBody,
        page.url(),
        alertText,
        _currentConfig
      );
      if (aiResult && aiResult.matches === true) {
        finalPassed = true;
        finalReason = `[AI] ${aiResult.reason}`;
        log(`[AI-Eval] ✓ AI semantic match: ${aiResult.reason}`);
      } else {
        log('[AI-Eval] ✗ AI also determined no match');
      }
    } catch (err) {
      log(`[AI-Eval] ⚠ AI evaluation failed: ${err.message}`);
    }
  }

  result.passed = finalPassed;

  if (!finalPassed) {
    result.failures.push({ step: 'evaluation', error: finalReason });
  }

  log(`[Result] Test case ${testCaseId}: ${result.passed ? 'PASSED' : 'FAILED'} — ${finalReason}`);

  return result;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Extract text from alert/toast elements on the page.
 * Checks common toast/alert selectors and returns combined text content.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<string>}
 */
async function getAlertText(page) {
  try {
    const alertText = await page.evaluate(() => {
      const selectors = '[role="alert"], .toast, .Toastify__toast, [class*="toast"], .notification, .alert';
      const elements = document.querySelectorAll(selectors);
      if (elements.length === 0) return '';
      return Array.from(elements)
        .map(el => el.innerText || el.textContent || '')
        .filter(t => t.trim().length > 0)
        .join(' | ');
    });
    return alertText || '';
  } catch {
    return '';
  }
}

/**
 * Execute a single step: resolve element then perform action.
 */
async function executeStepWithResolution(page, step, testData, aiLayer, onLog) {
  // For actions that need an element, resolve it first
  const needsElement = ['click', 'fill', 'select', 'hover', 'upload'].includes(step.action);

  let element = null;
  if (needsElement) {
    element = await findElement(page, step.target, aiLayer, onLog);
    // For fill actions, also check if test data provides the value
    if (step.action === 'fill' && !step.value) {
      const dataValue = resolveTestDataValue(step.target, testData);
      if (dataValue) {
        step = { ...step, value: dataValue };
      }
    }
  }

  await executeAction(page, step, element, testData, onLog);
}

/**
 * Extract the starting URL from test case preconditions or config.
 */
function extractStartUrl(testCase, config) {
  // Resolve the base URL from config (supports multiple config shapes)
  const baseUrl = config?.base?.baseUrl || config?.baseUrl || config?.suites?.ui?.baseUrl || '';

  // Check preconditions for a URL
  const preconditions = testCase.preconditions || '';
  const urlMatch = preconditions.match(/https?:\/\/[^\s,;]+/i);
  if (urlMatch) return urlMatch[0];

  // Check preconditions for a path-like reference (e.g., "User is on /register page")
  const pathMatch = preconditions.match(/(?:navigate|go|open|is\s+on|at)\s+(?:to\s+)?([/][\w/-]+)/i);
  if (pathMatch) {
    return `${baseUrl}${pathMatch[1]}`;
  }

  // Check preconditions for a named page reference (e.g., "navigate to registration page")
  const namedPageMatch = preconditions.match(/(?:navigate|go|open)\s+(?:to\s+)?([/\w-]+)/i);
  if (namedPageMatch && namedPageMatch[1] !== 'to') {
    return `${baseUrl}${namedPageMatch[1].startsWith('/') ? '' : '/'}${namedPageMatch[1]}`;
  }

  // No deterministic URL found — return null to let AI infer from context
  // The AI navigation fallback in executeUiTest will handle this
  return null;
}

/**
 * Check if steps already contain fill actions (to avoid double-filling from test data).
 */
function stepsContainFillActions(steps) {
  return steps.some(s => s.action === 'fill');
}

/**
 * Create a promise that rejects after a timeout.
 */
function createTimeout(ms, message) {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(message)), ms);
  });
}

module.exports = {
  executeUiTest,
  // Exported for testing
  parseTestData,
  findElement,
  executeAction,
  evaluateExpectedResult,
  fillTestData,
  waitForStability,
  extractStartUrl,
  resolveTestDataValue,
  inferRoles,
  resolveNavigationUrl,
  captureScreenshot
};
