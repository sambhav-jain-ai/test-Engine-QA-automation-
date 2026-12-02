/**
 * Safety configuration constants for the Interactive Discovery Engine.
 *
 * These guard-rails prevent destructive actions, limit resource consumption,
 * and enforce timeouts during automated UI exploration.
 *
 * Referenced by: Requirements 9.2, 9.5, 9.6
 */

const SAFETY_CONFIG = {
  // Keywords indicating destructive/irreversible actions (Req 9.2)
  destructiveKeywords: [
    'delete', 'remove', 'destroy', 'purge', 'deactivate',
    'terminate', 'cancel subscription', 'revoke', 'reset',
    'drop', 'unsubscribe'
  ],

  // Keywords identifying payment-related form fields to skip (Req 9.5)
  paymentFieldKeywords: [
    'card number', 'credit card', 'debit card', 'cvv', 'cvc',
    'expiry date', 'expiration date', 'cardholder', 'billing address'
  ],

  // Maximum forms to submit per unique page route (Req 9.6)
  maxFormsPerRoute: 3,

  // Maximum wizard/multi-step form pages to traverse
  maxWizardSteps: 10,

  // Maximum actionable elements to interact with per page
  maxElementsPerPage: 50,

  // Time (ms) to wait for network activity to settle after an action
  networkSettleTimeout: 5000,

  // Time (ms) to wait for a page to reach ready state after navigation
  pageReadyTimeout: 10000,

  // Absolute maximum time (ms) for an entire discovery session
  globalTimeout: 120000
};

module.exports = { SAFETY_CONFIG };
