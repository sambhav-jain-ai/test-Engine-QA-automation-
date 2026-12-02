/**
 * uiInteractor.js
 * ────────────────
 * Actively interacts with page elements in logical order:
 * fill all form fields first, then trigger action buttons.
 * Captures network traffic correlated with each interaction.
 *
 * Requirements: 2.1–2.9, 9.2, 9.3, 9.5, 9.6, 10.1–10.6
 */

'use strict';

const { getInteractionInventory } = require('../discovery/interactionInventory');
const { generateFieldValue } = require('./testDataGenerator');
const { SAFETY_CONFIG } = require('./safetyConfig');

// ─── Constants ──────────────────────────────────────────────────────────────

const DESTRUCTIVE_KEYWORDS = SAFETY_CONFIG.destructiveKeywords;
const PAYMENT_KEYWORDS = SAFETY_CONFIG.paymentFieldKeywords;
const MAX_FORMS_PER_ROUTE = SAFETY_CONFIG.maxFormsPerRoute;
const MAX_WIZARD_STEPS = SAFETY_CONFIG.maxWizardSteps;
const MAX_ELEMENTS_PER_PAGE = SAFETY_CONFIG.maxElementsPerPage;
const NETWORK_SETTLE_TIMEOUT = SAFETY_CONFIG.networkSettleTimeout;
const PAGE_READY_TIMEOUT = SAFETY_CONFIG.pageReadyTimeout;

const WIZARD_BUTTON_PATTERNS = /^(next|continue|proceed|forward|step\s*\d)$/i;

const FORM_FIELD_TAGS = ['input', 'select', 'textarea'];
const FORM_FIELD_TYPES = [
  'text', 'email', 'password', 'tel', 'number', 'url',
  'search', 'date', 'datetime-local', 'month', 'week',
  'time', 'color', 'range', 'file', 'checkbox', 'radio'
];

// ─── Safety Helpers ─────────────────────────────────────────────────────────

/**
 * Check if an element's text matches destructive keywords.
 * @param {object} element - Element with text property
 * @param {object} [safetyConfig] - Safety configuration
 * @returns {boolean}
 */
function isDestructiveElement(element, safetyConfig) {
  const config = safetyConfig || SAFETY_CONFIG;
  const keywords = config.destructiveKeywords || DESTRUCTIVE_KEYWORDS;
  const text = (element.text || element.elementText || '').toLowerCase().trim();
  if (!text) return false;
  return keywords.some(keyword => text.includes(keyword.toLowerCase()));
}

/**
 * Check if an element belongs to a payment form.
 * @param {object} element - Element with text, name, label properties
 * @param {object} [safetyConfig] - Safety configuration
 * @returns {boolean}
 */
function isPaymentForm(element, safetyConfig) {
  const config = safetyConfig || SAFETY_CONFIG;
  const keywords = config.paymentFieldKeywords || PAYMENT_KEYWORDS;
  const textToCheck = [
    element.text || '',
    element.name || '',
    element.label || '',
    element.placeholder || '',
    element.selector || ''
  ].join(' ').toLowerCase();
  return keywords.some(keyword => textToCheck.includes(keyword.toLowerCase()));
}

/**
 * Check if an element is a wizard navigation button.
 * @param {object} element - Element with text property
 * @returns {boolean}
 */
function isWizardButton(element) {
  const text = (element.text || '').trim();
  return WIZARD_BUTTON_PATTERNS.test(text);
}

/**
 * Categorize elements into form fields and action buttons.
 * @param {Array} elements - Array of element descriptors
 * @param {object} [safetyConfig] - Safety configuration
 * @returns {{ formFields: Array, actionButtons: Array }}
 */
function categorizeElements(elements, safetyConfig) {
  const formFields = [];
  const actionButtons = [];

  for (const el of elements) {
    // Skip dangerous elements
    if (isDestructiveElement(el, safetyConfig)) continue;
    if (isPaymentForm(el, safetyConfig)) continue;

    const tag = (el.tag || '').toLowerCase();
    const type = (el.type || '').toLowerCase();
    const role = (el.role || '').toLowerCase();

    // Determine if this is a form field or action button
    if (FORM_FIELD_TAGS.includes(tag) && tag !== 'button') {
      if (tag === 'input') {
        if (type === 'submit' || type === 'button' || type === 'reset') {
          actionButtons.push(el);
        } else {
          formFields.push(el);
        }
      } else {
        // select, textarea
        formFields.push(el);
      }
    } else if (tag === 'button' || role === 'button') {
      actionButtons.push(el);
    } else if (el.isFormField) {
      formFields.push(el);
    } else {
      actionButtons.push(el);
    }
  }

  return { formFields, actionButtons };
}

// ─── Page Scanning ──────────────────────────────────────────────────────────

/**
 * Scan for form fields on the page (input, select, textarea).
 * @param {object} page - Playwright page
 * @returns {Promise<Array>}
 */
async function scanFormFields(page) {
  try {
    return await page.evaluate(() => {
      function getSelector(el) {
        if (el.id) return `#${el.id}`;
        if (el.name) return `${el.tagName.toLowerCase()}[name="${el.name}"]`;
        if (el.getAttribute('data-testid')) {
          return `[data-testid="${el.getAttribute('data-testid')}"]`;
        }
        const tag = el.tagName.toLowerCase();
        const type = el.getAttribute('type');
        if (type) return `${tag}[type="${type}"]`;
        return tag;
      }

      function getLabel(el) {
        if (el.id) {
          const label = document.querySelector(`label[for="${el.id}"]`);
          if (label) return label.textContent.trim();
        }
        const parent = el.closest('label');
        if (parent) return parent.textContent.trim();
        const ariaLabel = el.getAttribute('aria-label');
        if (ariaLabel) return ariaLabel;
        return '';
      }

      const fields = [];
      const selectors = 'input, select, textarea';
      const elements = document.querySelectorAll(selectors);

      // Also check shadow roots
      const shadowHosts = document.querySelectorAll('*');
      const shadowElements = [];
      for (const host of shadowHosts) {
        if (host.shadowRoot) {
          const inner = host.shadowRoot.querySelectorAll(selectors);
          for (const el of inner) shadowElements.push(el);
        }
      }

      const allElements = [...elements, ...shadowElements];

      for (const el of allElements) {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (rect.width === 0 && rect.height === 0) continue;
        if (el.disabled) continue;

        const tag = el.tagName.toLowerCase();
        const type = el.getAttribute('type') || '';
        if (type === 'hidden') continue;
        if (type === 'submit' || type === 'button' || type === 'reset') continue;

        const options = [];
        if (tag === 'select') {
          for (const opt of el.options) {
            options.push({
              value: opt.value,
              text: opt.textContent.trim(),
              disabled: opt.disabled
            });
          }
        }

        fields.push({
          tag,
          type: tag === 'select' ? 'select' : (type || 'text'),
          name: el.name || '',
          label: getLabel(el),
          placeholder: el.placeholder || '',
          selector: getSelector(el),
          pattern: el.getAttribute('pattern') || '',
          minlength: el.getAttribute('minlength') ? parseInt(el.getAttribute('minlength')) : undefined,
          maxlength: el.getAttribute('maxlength') ? parseInt(el.getAttribute('maxlength')) : undefined,
          min: el.getAttribute('min') || undefined,
          max: el.getAttribute('max') || undefined,
          step: el.getAttribute('step') || undefined,
          accept: el.getAttribute('accept') || '',
          required: el.required || false,
          options,
          isFormField: true,
          text: getLabel(el) || el.name || el.placeholder || ''
        });
      }

      return fields.slice(0, 50);
    });
  } catch (err) {
    return [];
  }
}

// ─── Interaction Helpers ────────────────────────────────────────────────────

/**
 * Wait for network requests to settle after an interaction.
 * @param {object} page - Playwright page
 * @param {number} timeout - Max wait time in ms
 */
async function waitForNetworkSettle(page, timeout) {
  try {
    await page.waitForLoadState('networkidle', { timeout });
  } catch (err) {
    // Timeout is acceptable — proceed anyway
  }
}

/**
 * Wait for SPA route transition (no DOM mutations for 500ms + no pending network).
 * @param {object} page - Playwright page
 * @param {number} [maxWait=10000] - Maximum wait in ms
 */
async function waitForSpaTransition(page, maxWait) {
  const timeout = maxWait || PAGE_READY_TIMEOUT;
  try {
    // Wait for network idle + a brief period of DOM stability
    await page.waitForLoadState('networkidle', { timeout });
    await page.waitForTimeout(500);
  } catch (err) {
    // Acceptable — proceed
  }
}

/**
 * Handle custom dropdowns (listbox, combobox, aria-expanded).
 * @param {object} page - Playwright page
 * @param {object} element - Element descriptor
 * @returns {Promise<boolean>} true if handled as dropdown
 */
async function handleCustomDropdown(page, element) {
  const role = (element.role || '').toLowerCase();
  const selector = element.selector;
  if (!selector) return false;

  if (role === 'listbox' || role === 'combobox' || element.ariaExpanded !== undefined) {
    try {
      // Click to open
      await page.click(selector, { timeout: 3000 });
      // Wait for options to render
      await page.waitForTimeout(1000);
      // Try to find and click first option
      const optionSelector = `${selector} [role="option"], [role="listbox"] [role="option"], [aria-expanded="true"] ~ * [role="option"]`;
      const option = await page.$(optionSelector);
      if (option) {
        await option.click();
      }
      return true;
    } catch (err) {
      return false;
    }
  }
  return false;
}

/**
 * Fill a single form field with generated test data.
 * @param {object} page - Playwright page
 * @param {object} field - Field descriptor
 * @returns {Promise<{value: string, interactionType: string}>}
 */
async function fillFormField(page, field) {
  const selector = field.selector;
  if (!selector) return { value: '', interactionType: 'fill' };

  const { value, strategy } = generateFieldValue(field);
  if (value === null) return { value: '', interactionType: 'fill' };

  const tag = (field.tag || '').toLowerCase();
  const type = (field.type || '').toLowerCase();

  try {
    if (tag === 'select' || type === 'select' || type === 'select-one') {
      // Use selectOption for native selects
      if (typeof value === 'string') {
        await page.selectOption(selector, value, { timeout: 5000 });
      }
      return { value: String(value), interactionType: 'select' };
    }

    if (type === 'file') {
      // File upload
      const fileValue = typeof value === 'object' ? value : { name: 'test.txt', mimeType: 'text/plain', content: 'test' };
      try {
        const input = await page.$(selector);
        if (input) {
          await input.setInputFiles({
            name: fileValue.name,
            mimeType: fileValue.mimeType,
            buffer: Buffer.from(fileValue.content || 'test')
          });
        }
      } catch (e) {
        // Skip file upload failures
      }
      return { value: fileValue.name || 'test.txt', interactionType: 'upload' };
    }

    if (type === 'checkbox' || type === 'radio') {
      await page.check(selector, { timeout: 5000 });
      return { value: 'checked', interactionType: 'click' };
    }

    // Default: text-like input or textarea
    await page.fill(selector, String(value), { timeout: 5000 });
    return { value: String(value), interactionType: 'fill' };
  } catch (err) {
    // Element not interactable — skip
    return { value: '', interactionType: 'fill' };
  }
}

/**
 * Click an action button element.
 * @param {object} page - Playwright page
 * @param {object} element - Element descriptor
 * @returns {Promise<boolean>} true if click succeeded
 */
async function clickElement(page, element) {
  const selector = element.selector;
  if (!selector) return false;

  try {
    // Check if it's a custom dropdown first
    const handled = await handleCustomDropdown(page, element);
    if (handled) return true;

    await page.click(selector, { timeout: 5000 });
    return true;
  } catch (err) {
    // Element obscured, detached, or unresponsive
    return false;
  }
}

// ─── Main Interaction Function ──────────────────────────────────────────────

/**
 * Interact with all actionable elements on a page.
 * Order: fill form fields first, then trigger action buttons.
 *
 * @param {object} opts
 * @param {object} opts.page - Playwright page
 * @param {object} opts.trafficInterceptor - Traffic interceptor for correlation
 * @param {object} [opts.safetyConfig] - Safety configuration overrides
 * @param {function} [opts.onLog] - Logging callback
 * @returns {Promise<Array<InteractionRecord>>}
 */
async function interactWithPage({ page, trafficInterceptor, safetyConfig, onLog }) {
  const config = safetyConfig || SAFETY_CONFIG;
  const log = onLog || (() => {});
  const records = [];
  const formSubmissionCount = {};
  let currentStepIndex = 0;

  // Setup dialog handler — dismiss all native dialogs
  page.on('dialog', async (dialog) => {
    try {
      await dialog.dismiss();
    } catch (e) {
      // Dialog already handled
    }
  });

  log('[UI-INTERACTOR] Starting page interaction');

  // Get current page route
  const getRoute = () => {
    try {
      return page.url();
    } catch (e) {
      return '';
    }
  };

  // Scan for elements
  let inventoryElements = [];
  try {
    inventoryElements = await getInteractionInventory(page);
  } catch (err) {
    log('[UI-INTERACTOR] Failed to get interaction inventory: ' + err.message);
  }

  // Scan for form fields separately
  let formFieldElements = [];
  try {
    formFieldElements = await scanFormFields(page);
  } catch (err) {
    log('[UI-INTERACTOR] Failed to scan form fields: ' + err.message);
  }

  // Merge and deduplicate elements (prefer form field data when duplicated)
  const allElements = [...formFieldElements];
  const existingSelectors = new Set(formFieldElements.map(f => f.selector));

  for (const item of inventoryElements) {
    if (!existingSelectors.has(item.selector)) {
      allElements.push(item);
      existingSelectors.add(item.selector);
    }
  }

  // Limit to max elements per page
  const limitedElements = allElements.slice(0, config.maxElementsPerPage || MAX_ELEMENTS_PER_PAGE);

  // Categorize elements
  const { formFields, actionButtons } = categorizeElements(limitedElements, config);

  log(`[UI-INTERACTOR] Found ${formFields.length} form fields and ${actionButtons.length} action buttons`);

  // Phase 1: Fill all form fields first
  for (const field of formFields) {
    const route = getRoute();

    // Start interaction tracking
    let interactionId;
    if (trafficInterceptor && trafficInterceptor.startInteraction) {
      interactionId = trafficInterceptor.startInteraction(field.selector || field.text);
    }

    const { value, interactionType } = await fillFormField(page, field);

    // Wait for network to settle
    await waitForNetworkSettle(page, config.networkSettleTimeout || NETWORK_SETTLE_TIMEOUT);

    // Stop interaction tracking and get triggered calls
    let triggeredApiCalls = [];
    if (trafficInterceptor && trafficInterceptor.stopInteraction) {
      triggeredApiCalls = trafficInterceptor.stopInteraction(interactionId) || [];
    }

    if (value) {
      records.push({
        elementSelector: field.selector || '',
        elementText: field.text || field.label || field.name || '',
        interactionType,
        stepIndex: currentStepIndex,
        pageRoute: route,
        triggeredApiCalls
      });
    }
  }

  // Phase 2: Click action buttons
  for (const button of actionButtons) {
    const route = getRoute();

    // Check form submission limit per route
    const routeKey = route;
    if (!formSubmissionCount[routeKey]) {
      formSubmissionCount[routeKey] = 0;
    }

    // If this looks like a form submit button, check limits
    const buttonText = (button.text || '').toLowerCase();
    const isSubmitLike = /submit|save|send|create|add|register|sign.?up|log.?in/i.test(buttonText);
    if (isSubmitLike) {
      if (formSubmissionCount[routeKey] >= (config.maxFormsPerRoute || MAX_FORMS_PER_ROUTE)) {
        log(`[UI-INTERACTOR] Skipping submit — max forms per route reached for: ${routeKey}`);
        continue;
      }
    }

    // Start interaction tracking
    let interactionId;
    if (trafficInterceptor && trafficInterceptor.startInteraction) {
      interactionId = trafficInterceptor.startInteraction(button.selector || button.text);
    }

    const urlBeforeClick = getRoute();
    const clicked = await clickElement(page, button);

    if (clicked) {
      // Wait for network to settle
      await waitForNetworkSettle(page, config.networkSettleTimeout || NETWORK_SETTLE_TIMEOUT);

      // Track form submissions
      if (isSubmitLike) {
        formSubmissionCount[routeKey] = (formSubmissionCount[routeKey] || 0) + 1;
      }

      // Detect wizard transition
      const urlAfterClick = getRoute();
      if (isWizardButton(button) && urlAfterClick !== urlBeforeClick) {
        currentStepIndex++;
        if (currentStepIndex < (config.maxWizardSteps || MAX_WIZARD_STEPS)) {
          // Wait for SPA transition
          await waitForSpaTransition(page, config.pageReadyTimeout || PAGE_READY_TIMEOUT);
        }
      }
    }

    // Stop interaction tracking and get triggered calls
    let triggeredApiCalls = [];
    if (trafficInterceptor && trafficInterceptor.stopInteraction) {
      triggeredApiCalls = trafficInterceptor.stopInteraction(interactionId) || [];
    }

    if (clicked) {
      records.push({
        elementSelector: button.selector || '',
        elementText: button.text || '',
        interactionType: 'click',
        stepIndex: currentStepIndex,
        pageRoute: route,
        triggeredApiCalls
      });
    }
  }

  // Handle wizard steps (detect and advance through multi-step flows)
  if (currentStepIndex > 0 && currentStepIndex < (config.maxWizardSteps || MAX_WIZARD_STEPS)) {
    log(`[UI-INTERACTOR] Wizard detected — advanced ${currentStepIndex} steps`);
  }

  // Handle modals if any appeared during interaction
  try {
    const modalSelector = '[role="dialog"], [aria-modal="true"], .modal, .modal-dialog';
    const modal = await page.$(modalSelector);
    if (modal) {
      log('[UI-INTERACTOR] Modal detected — interacting with modal content');
      // Try to find dismiss/close button in modal
      const closeBtn = await page.$(`${modalSelector} [aria-label="Close"], ${modalSelector} button:has-text("Close"), ${modalSelector} button:has-text("Cancel"), ${modalSelector} .close`);
      if (closeBtn) {
        await closeBtn.click().catch(() => {});
      }
    }
  } catch (err) {
    // Modal handling is best-effort
  }

  log(`[UI-INTERACTOR] Completed with ${records.length} interaction records`);
  return records;
}

// ─── Exports ────────────────────────────────────────────────────────────────

module.exports = {
  interactWithPage,
  // Exported for testing
  isDestructiveElement,
  isPaymentForm,
  categorizeElements,
  isWizardButton,
  scanFormFields,
  fillFormField,
  clickElement
};
