'use strict';

/**
 * AI Element Resolver — Uses the AI provider to locate DOM elements
 * that cannot be found by standard selectors, given a natural-language
 * description from the test steps.
 *
 * Validates: Requirements R4.3, R4.4, R4.13
 */

// Module-level cache: keyed by (pageURL + description) → CSS selector
const resolverCache = new Map();

/**
 * Take a minimal DOM snapshot of visible elements on the page.
 * Captures up to 100 elements with their tag, id, class, role, and text content.
 *
 * @param {object} page - Playwright page instance
 * @returns {Promise<Array<object>>} Array of element descriptors
 */
async function takeSnapshot(page) {
  try {
    const elements = await page.evaluate(() => {
      const results = [];
      const allElements = document.querySelectorAll(
        'a, button, input, select, textarea, label, h1, h2, h3, h4, h5, h6, ' +
        'span, div, p, li, td, th, nav, form, img, [role], [aria-label]'
      );

      for (const el of allElements) {
        if (results.length >= 100) break;

        // Skip hidden elements
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          continue;
        }

        const descriptor = {
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          class: el.className || null,
          role: el.getAttribute('role') || null,
          text: (el.textContent || '').trim().slice(0, 80) || null,
          ariaLabel: el.getAttribute('aria-label') || null,
          placeholder: el.getAttribute('placeholder') || null,
          name: el.getAttribute('name') || null,
          type: el.getAttribute('type') || null
        };

        results.push(descriptor);
      }

      return results;
    });
    return elements;
  } catch (err) {
    return [];
  }
}

/**
 * Build the AI prompt for element resolution.
 *
 * @param {Array<object>} snapshot - DOM element descriptors
 * @param {string} description - Natural language description of the target element
 * @returns {string} The formatted prompt
 */
function buildPrompt(snapshot, description) {
  const snapshotText = snapshot.map((el, i) => {
    const parts = [`[${i}] <${el.tag}>`];
    if (el.id) parts.push(`id="${el.id}"`);
    if (el.class) parts.push(`class="${el.class}"`);
    if (el.role) parts.push(`role="${el.role}"`);
    if (el.ariaLabel) parts.push(`aria-label="${el.ariaLabel}"`);
    if (el.placeholder) parts.push(`placeholder="${el.placeholder}"`);
    if (el.name) parts.push(`name="${el.name}"`);
    if (el.type) parts.push(`type="${el.type}"`);
    if (el.text) parts.push(`text="${el.text}"`);
    return parts.join(' ');
  }).join('\n');

  return `Given the following page structure (visible elements), provide a single CSS selector that uniquely identifies the element matching this description: "${description}"

Page elements:
${snapshotText}

Instructions:
- Return ONLY a valid CSS selector string (e.g., "#submit-btn", ".login-button", "button[type=submit]")
- Do NOT include any explanation, quotes, or extra text
- If you cannot determine a reliable selector, return "null"
- Prefer selectors using id, then unique class, then attribute selectors
- The selector must match exactly one element on the page`;
}

/**
 * Extract a CSS selector from the AI response text.
 * Strips whitespace, quotes, and validates basic selector format.
 *
 * @param {string} responseText - Raw AI response
 * @returns {string|null} Cleaned selector or null
 */
function extractSelector(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  let selector = responseText.trim();

  // Remove surrounding quotes if present
  if ((selector.startsWith('"') && selector.endsWith('"')) ||
      (selector.startsWith("'") && selector.endsWith("'"))) {
    selector = selector.slice(1, -1).trim();
  }

  // Remove backticks (markdown code formatting)
  if (selector.startsWith('`') && selector.endsWith('`')) {
    selector = selector.slice(1, -1).trim();
  }

  // If AI returned "null" explicitly, treat as no result
  if (selector.toLowerCase() === 'null' || selector === '') {
    return null;
  }

  // Reject selectors that contain spaces before any CSS combinator or operator
  // (likely a natural language sentence rather than a selector)
  if (/^\w+\s+\w+/.test(selector) && !selector.match(/^[a-zA-Z][\w-]*\s*[>~+\[\.:]/)) {
    return null;
  }

  // Basic validation: selector should start with valid CSS chars
  if (!/^[#.\[a-zA-Z*:>~+]/.test(selector)) {
    return null;
  }

  // Reject selectors that are too long (likely AI returned explanation)
  if (selector.length > 200) {
    return null;
  }

  return selector;
}

/**
 * Use AI to locate a DOM element matching a natural-language description.
 *
 * @param {object} opts
 * @param {object} opts.page - Playwright page
 * @param {string} opts.description - Natural language element description (e.g., "Register button")
 * @param {object} opts.aiLayer - AI layer instance
 * @returns {Promise<string|null>} CSS selector or null
 */
async function resolveElement({ page, description, aiLayer }) {
  // Validate inputs
  if (!page || !description || !aiLayer) {
    return null;
  }

  // Check if AI is available
  if (!aiLayer.enabled && !aiLayer.provider) {
    return null;
  }

  // Build cache key from page URL + description
  let pageUrl;
  try {
    pageUrl = page.url();
  } catch (err) {
    pageUrl = 'unknown';
  }
  const cacheKey = `${pageUrl}||${description}`;

  // Check cache first
  if (resolverCache.has(cacheKey)) {
    return resolverCache.get(cacheKey);
  }

  // Take minimal DOM snapshot (up to 100 visible elements)
  const snapshot = await takeSnapshot(page);
  if (snapshot.length === 0) {
    return null;
  }

  // Build prompt and send to AI
  const prompt = buildPrompt(snapshot, description);

  let responseText = null;
  try {
    // Use provider.complete if available (direct provider access)
    if (aiLayer.provider && typeof aiLayer.provider.complete === 'function') {
      const result = await aiLayer.provider.complete(prompt, { temperature: 0.1 });
      if (result && result.success) {
        responseText = result.text;
      }
    } else if (typeof aiLayer.invoke === 'function') {
      // Fallback: use invoke method if available
      responseText = await aiLayer.invoke(prompt);
    }
  } catch (err) {
    // AI unavailable or errored — return null per R4.13
    return null;
  }

  // Extract and validate the selector from AI response
  const selector = extractSelector(responseText);
  if (!selector) {
    return null;
  }

  // Validate the selector exists on the page
  try {
    const element = await page.$(selector);
    if (!element) {
      return null;
    }
  } catch (err) {
    // Invalid selector syntax or page error
    return null;
  }

  // Cache the successful resolution
  resolverCache.set(cacheKey, selector);

  return selector;
}

/**
 * Clear the resolver cache. Useful for testing or between test runs.
 */
function clearCache() {
  resolverCache.clear();
}

/**
 * Get the current cache size. Useful for testing.
 * @returns {number}
 */
function getCacheSize() {
  return resolverCache.size;
}

module.exports = {
  resolveElement,
  clearCache,
  getCacheSize,
  takeSnapshot,
  // Exported for testing internals
  _takeSnapshot: takeSnapshot,
  _buildPrompt: buildPrompt,
  _extractSelector: extractSelector,
  _resolverCache: resolverCache
};
