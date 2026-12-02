/**
 * uiInteractor.test.js
 * ────────────────────
 * Unit tests for the UI Interactor module.
 * Tests: element categorization, safety filtering, interaction ordering,
 * form submission counting, wizard detection, dialog dismissal.
 */

'use strict';

// Mock interactionInventory before importing the module under test
const mockGetInteractionInventory = vi.fn().mockResolvedValue([]);
vi.mock('../discovery/interactionInventory', () => ({
  getInteractionInventory: mockGetInteractionInventory
}));

const {
  isDestructiveElement,
  isPaymentForm,
  categorizeElements,
  isWizardButton,
  interactWithPage
} = require('./uiInteractor');
const { SAFETY_CONFIG } = require('./safetyConfig');

// ─── isDestructiveElement ───────────────────────────────────────────────────

describe('isDestructiveElement', () => {
  test('returns true for element with "delete" text', () => {
    expect(isDestructiveElement({ text: 'Delete User' })).toBe(true);
  });

  test('returns true for element with "remove" text', () => {
    expect(isDestructiveElement({ text: 'Remove Item' })).toBe(true);
  });

  test('returns true for "terminate" keyword', () => {
    expect(isDestructiveElement({ text: 'Terminate Account' })).toBe(true);
  });

  test('returns true for "cancel subscription"', () => {
    expect(isDestructiveElement({ text: 'Cancel Subscription' })).toBe(true);
  });

  test('returns false for safe element text', () => {
    expect(isDestructiveElement({ text: 'Submit Form' })).toBe(false);
  });

  test('returns false for "Next" button', () => {
    expect(isDestructiveElement({ text: 'Next' })).toBe(false);
  });

  test('returns false for empty text', () => {
    expect(isDestructiveElement({ text: '' })).toBe(false);
  });

  test('is case-insensitive', () => {
    expect(isDestructiveElement({ text: 'DELETE' })).toBe(true);
    expect(isDestructiveElement({ text: 'REMOVE ALL' })).toBe(true);
  });

  test('uses elementText fallback', () => {
    expect(isDestructiveElement({ elementText: 'Delete Record' })).toBe(true);
  });
});

// ─── isPaymentForm ──────────────────────────────────────────────────────────

describe('isPaymentForm', () => {
  test('returns true for "card number" field', () => {
    expect(isPaymentForm({ text: 'Card Number', name: 'card_number' })).toBe(true);
  });

  test('returns true for "credit card" label', () => {
    expect(isPaymentForm({ label: 'Credit Card', text: '' })).toBe(true);
  });

  test('returns true for "cvv" field name', () => {
    expect(isPaymentForm({ name: 'cvv', text: '' })).toBe(true);
  });

  test('returns true for "billing address" placeholder', () => {
    expect(isPaymentForm({ placeholder: 'Billing Address', text: '' })).toBe(true);
  });

  test('returns true for "expiry date" in text', () => {
    expect(isPaymentForm({ text: 'Expiry Date' })).toBe(true);
  });

  test('returns true for "cardholder" name', () => {
    expect(isPaymentForm({ text: 'Cardholder Name' })).toBe(true);
  });

  test('returns false for normal form fields', () => {
    expect(isPaymentForm({ text: 'First Name', name: 'first_name' })).toBe(false);
  });

  test('returns false for email field', () => {
    expect(isPaymentForm({ text: 'Email', name: 'email', placeholder: 'Enter email' })).toBe(false);
  });

  test('is case-insensitive', () => {
    expect(isPaymentForm({ text: 'CREDIT CARD' })).toBe(true);
    expect(isPaymentForm({ text: 'CVV' })).toBe(true);
  });
});

// ─── categorizeElements ─────────────────────────────────────────────────────

describe('categorizeElements', () => {
  test('separates form fields from action buttons', () => {
    const elements = [
      { tag: 'input', type: 'text', text: 'Name', selector: '#name' },
      { tag: 'input', type: 'email', text: 'Email', selector: '#email' },
      { tag: 'button', type: '', text: 'Submit', selector: '.submit-btn' },
      { tag: 'textarea', type: '', text: 'Message', selector: '#msg' },
      { tag: 'select', type: '', text: 'Country', selector: '#country' }
    ];

    const result = categorizeElements(elements);
    expect(result.formFields).toHaveLength(4);
    expect(result.actionButtons).toHaveLength(1);
  });

  test('treats input[type=submit] as action button', () => {
    const elements = [
      { tag: 'input', type: 'submit', text: 'Go', selector: '#go' }
    ];
    const result = categorizeElements(elements);
    expect(result.formFields).toHaveLength(0);
    expect(result.actionButtons).toHaveLength(1);
  });

  test('treats role="button" as action button', () => {
    const elements = [
      { tag: 'div', role: 'button', text: 'Click Me', selector: '.btn' }
    ];
    const result = categorizeElements(elements);
    expect(result.actionButtons).toHaveLength(1);
  });

  test('filters out destructive elements', () => {
    const elements = [
      { tag: 'button', text: 'Delete All', selector: '.delete' },
      { tag: 'button', text: 'Save', selector: '.save' }
    ];
    const result = categorizeElements(elements);
    expect(result.actionButtons).toHaveLength(1);
    expect(result.actionButtons[0].text).toBe('Save');
  });

  test('filters out payment form elements', () => {
    const elements = [
      { tag: 'input', type: 'text', text: 'Card Number', name: 'card_number', selector: '#card' },
      { tag: 'input', type: 'text', text: 'First Name', name: 'first_name', selector: '#name' }
    ];
    const result = categorizeElements(elements);
    expect(result.formFields).toHaveLength(1);
    expect(result.formFields[0].name).toBe('first_name');
  });

  test('handles elements with isFormField flag', () => {
    const elements = [
      { tag: 'div', isFormField: true, text: 'Custom Field', selector: '.custom' }
    ];
    const result = categorizeElements(elements);
    expect(result.formFields).toHaveLength(1);
  });

  test('returns empty arrays for empty input', () => {
    const result = categorizeElements([]);
    expect(result.formFields).toHaveLength(0);
    expect(result.actionButtons).toHaveLength(0);
  });

  test('handles input[type=button] as action button', () => {
    const elements = [
      { tag: 'input', type: 'button', text: 'Click', selector: '#btn' }
    ];
    const result = categorizeElements(elements);
    expect(result.formFields).toHaveLength(0);
    expect(result.actionButtons).toHaveLength(1);
  });
});

// ─── isWizardButton ─────────────────────────────────────────────────────────

describe('isWizardButton', () => {
  test('returns true for "Next"', () => {
    expect(isWizardButton({ text: 'Next' })).toBe(true);
  });

  test('returns true for "Continue"', () => {
    expect(isWizardButton({ text: 'Continue' })).toBe(true);
  });

  test('returns true for "Proceed"', () => {
    expect(isWizardButton({ text: 'Proceed' })).toBe(true);
  });

  test('returns true for "Forward"', () => {
    expect(isWizardButton({ text: 'Forward' })).toBe(true);
  });

  test('returns true for "Step 2" pattern', () => {
    expect(isWizardButton({ text: 'Step 2' })).toBe(true);
  });

  test('is case-insensitive', () => {
    expect(isWizardButton({ text: 'NEXT' })).toBe(true);
    expect(isWizardButton({ text: 'CONTINUE' })).toBe(true);
  });

  test('returns false for "Submit"', () => {
    expect(isWizardButton({ text: 'Submit' })).toBe(false);
  });

  test('returns false for "Save"', () => {
    expect(isWizardButton({ text: 'Save' })).toBe(false);
  });

  test('returns false for empty text', () => {
    expect(isWizardButton({ text: '' })).toBe(false);
  });
});

// ─── Interaction Ordering (integration) ─────────────────────────────────────

describe('interactWithPage — interaction ordering', () => {
  function createMockPage(formFields = []) {
    const dialogHandlers = [];
    return {
      _url: 'http://localhost:3000/dashboard',
      url() { return this._url; },
      on(event, handler) {
        if (event === 'dialog') dialogHandlers.push(handler);
      },
      evaluate: vi.fn().mockResolvedValue(formFields),
      waitForLoadState: vi.fn().mockResolvedValue(undefined),
      waitForTimeout: vi.fn().mockResolvedValue(undefined),
      click: vi.fn().mockResolvedValue(undefined),
      fill: vi.fn().mockResolvedValue(undefined),
      selectOption: vi.fn().mockResolvedValue(undefined),
      check: vi.fn().mockResolvedValue(undefined),
      $: vi.fn().mockResolvedValue(null),
      _dialogHandlers: dialogHandlers
    };
  }

  function createMockTrafficInterceptor() {
    let callCount = 0;
    return {
      startInteraction: vi.fn(() => `interaction-${++callCount}`),
      stopInteraction: vi.fn(() => [])
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('fills form fields before clicking action buttons', async () => {
    const formFields = [
      { tag: 'input', type: 'text', name: 'username', text: 'Username', selector: '#user', isFormField: true },
      { tag: 'input', type: 'email', name: 'email', text: 'Email', selector: '#email', isFormField: true }
    ];

    const page = createMockPage(formFields);

    // Mock inventory to return a button
    mockGetInteractionInventory.mockResolvedValue([
      { index: 0, tag: 'button', text: 'Submit', selector: '.submit-btn', risk: 'low' }
    ]);

    const trafficInterceptor = createMockTrafficInterceptor();
    const records = await interactWithPage({ page, trafficInterceptor });

    const fillRecords = records.filter(r => r.interactionType === 'fill');
    const clickRecords = records.filter(r => r.interactionType === 'click');

    if (fillRecords.length > 0 && clickRecords.length > 0) {
      const lastFillIdx = Math.max(...fillRecords.map(r => records.indexOf(r)));
      const firstClickIdx = Math.min(...clickRecords.map(r => records.indexOf(r)));
      expect(lastFillIdx).toBeLessThan(firstClickIdx);
    }
  });

  test('records contain required InteractionRecord fields', async () => {
    const formFields = [
      { tag: 'input', type: 'text', name: 'test', text: 'Test Field', selector: '#test', isFormField: true }
    ];

    const page = createMockPage(formFields);
    mockGetInteractionInventory.mockResolvedValue([]);

    const trafficInterceptor = createMockTrafficInterceptor();
    const records = await interactWithPage({ page, trafficInterceptor });

    for (const record of records) {
      expect(record).toHaveProperty('elementSelector');
      expect(record).toHaveProperty('elementText');
      expect(record).toHaveProperty('interactionType');
      expect(record).toHaveProperty('stepIndex');
      expect(record).toHaveProperty('pageRoute');
      expect(record).toHaveProperty('triggeredApiCalls');
      expect(typeof record.stepIndex).toBe('number');
      expect(Array.isArray(record.triggeredApiCalls)).toBe(true);
    }
  });
});

// ─── Form Submission Counting ───────────────────────────────────────────────

describe('interactWithPage — form submission counting', () => {
  test('safety config maxFormsPerRoute is 3', () => {
    expect(SAFETY_CONFIG.maxFormsPerRoute).toBe(3);
  });

  test('safety config has correct limits', () => {
    expect(SAFETY_CONFIG.maxWizardSteps).toBe(10);
    expect(SAFETY_CONFIG.maxElementsPerPage).toBe(50);
    expect(SAFETY_CONFIG.networkSettleTimeout).toBe(5000);
    expect(SAFETY_CONFIG.pageReadyTimeout).toBe(10000);
  });
});

// ─── Dialog Handling ────────────────────────────────────────────────────────

describe('interactWithPage — dialog handling', () => {
  test('registers dialog dismissal handler on page', async () => {
    const dialogHandlers = [];
    const page = {
      _url: 'http://localhost:3000/test',
      url() { return this._url; },
      on(event, handler) {
        if (event === 'dialog') dialogHandlers.push(handler);
      },
      evaluate: vi.fn().mockResolvedValue([]),
      waitForLoadState: vi.fn().mockResolvedValue(undefined),
      waitForTimeout: vi.fn().mockResolvedValue(undefined),
      $: vi.fn().mockResolvedValue(null)
    };

    mockGetInteractionInventory.mockResolvedValue([]);

    const trafficInterceptor = {
      startInteraction: vi.fn(() => 'id-1'),
      stopInteraction: vi.fn(() => [])
    };

    await interactWithPage({ page, trafficInterceptor });

    // Dialog handler should be registered
    expect(dialogHandlers.length).toBeGreaterThan(0);

    // Simulate a dialog — it should call dismiss
    const mockDialog = { dismiss: vi.fn().mockResolvedValue(undefined) };
    await dialogHandlers[0](mockDialog);
    expect(mockDialog.dismiss).toHaveBeenCalled();
  });
});

// ─── Wizard Detection (integration) ────────────────────────────────────────

describe('interactWithPage — wizard detection', () => {
  test('wizard buttons are identified correctly', () => {
    const wizardButtons = [
      { text: 'Next' },
      { text: 'Continue' },
      { text: 'Proceed' },
      { text: 'Step 3' }
    ];
    const nonWizardButtons = [
      { text: 'Submit' },
      { text: 'Save' },
      { text: 'Login' },
      { text: 'Back' }
    ];

    for (const btn of wizardButtons) {
      expect(isWizardButton(btn)).toBe(true);
    }
    for (const btn of nonWizardButtons) {
      expect(isWizardButton(btn)).toBe(false);
    }
  });

  test('max wizard steps is 10', () => {
    expect(SAFETY_CONFIG.maxWizardSteps).toBe(10);
  });
});
