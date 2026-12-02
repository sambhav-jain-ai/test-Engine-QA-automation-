'use strict';

/**
 * Circuit Breaker for AI provider calls.
 *
 * Disables AI when the provider is clearly unhealthy — 3 consecutive failures
 * within a sliding time window cause the breaker to open. Once open it stays
 * open for the remainder of the run (no half-open recovery).
 *
 * @param {object} [options]
 * @param {number} [options.failureThreshold=3] - Consecutive failures to trip
 * @param {number} [options.windowMs=60000] - Sliding window in milliseconds
 * @returns {{ recordSuccess: () => void, recordFailure: () => void, isOpen: boolean, state: string }}
 */
function createCircuitBreaker({ failureThreshold = 3, windowMs = 60000 } = {}) {
  let state = 'closed'; // 'closed' | 'open'
  let failures = []; // timestamps of consecutive failures within the window

  /**
   * Prune failures that are outside the sliding time window.
   */
  function pruneOldFailures() {
    const now = Date.now();
    const cutoff = now - windowMs;
    failures = failures.filter((ts) => ts > cutoff);
  }

  /**
   * Record a successful AI call. Resets the failure count.
   */
  function recordSuccess() {
    if (state === 'open') return; // once open, stays open
    failures = [];
  }

  /**
   * Record a failed AI call. If consecutive failures within the window reach
   * the threshold, the breaker transitions to open.
   */
  function recordFailure() {
    if (state === 'open') return; // already open, nothing to do

    const now = Date.now();
    failures.push(now);

    // Prune failures outside the window
    pruneOldFailures();

    if (failures.length >= failureThreshold) {
      state = 'open';
    }
  }

  return {
    recordSuccess,
    recordFailure,

    /**
     * Whether the circuit breaker is open (AI should be skipped).
     * @type {boolean}
     */
    get isOpen() {
      return state === 'open';
    },

    /**
     * Current state string: 'closed' or 'open'.
     * @type {string}
     */
    get state() {
      return state;
    },
  };
}

module.exports = { createCircuitBreaker };
