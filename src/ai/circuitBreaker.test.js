/**
 * Unit tests for circuitBreaker.js
 *
 * Validates: Requirements 11.2, 11.3
 * - Circuit breaker disables AI after 3 consecutive failures within 60s
 * - Once open, remains open for the rest of the run
 */

'use strict';

const { createCircuitBreaker } = require('./circuitBreaker');

describe('circuitBreaker — createCircuitBreaker', () => {
  describe('initial state', () => {
    it('starts in closed state', () => {
      const breaker = createCircuitBreaker();
      expect(breaker.state).toBe('closed');
      expect(breaker.isOpen).toBe(false);
    });

    it('accepts default options (no arguments)', () => {
      const breaker = createCircuitBreaker();
      expect(breaker.state).toBe('closed');
    });

    it('accepts custom failureThreshold and windowMs', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 5, windowMs: 30000 });
      expect(breaker.state).toBe('closed');
    });
  });

  describe('recordFailure()', () => {
    it('does not open breaker with fewer than threshold failures', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.state).toBe('closed');
      expect(breaker.isOpen).toBe(false);
    });

    it('opens breaker after exactly threshold failures within the window', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.state).toBe('open');
      expect(breaker.isOpen).toBe(true);
    });

    it('opens breaker with more than threshold failures', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.state).toBe('open');
      expect(breaker.isOpen).toBe(true);
    });

    it('does nothing when breaker is already open', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);

      // Further failures should not throw or change state
      breaker.recordFailure();
      expect(breaker.state).toBe('open');
    });

    it('respects custom threshold of 1', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 1, windowMs: 60000 });
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);
    });

    it('respects custom threshold of 5', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 5, windowMs: 60000 });
      for (let i = 0; i < 4; i++) {
        breaker.recordFailure();
      }
      expect(breaker.isOpen).toBe(false);
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);
    });
  });

  describe('recordSuccess()', () => {
    it('resets failure count when circuit is closed', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordSuccess(); // resets
      breaker.recordFailure();
      breaker.recordFailure();
      // Only 2 consecutive failures after the success, should stay closed
      expect(breaker.state).toBe('closed');
      expect(breaker.isOpen).toBe(false);
    });

    it('does nothing when breaker is already open', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);

      // Success should not close the breaker
      breaker.recordSuccess();
      expect(breaker.state).toBe('open');
      expect(breaker.isOpen).toBe(true);
    });

    it('allows subsequent failures to be tracked after reset', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordSuccess(); // resets
      // Now need 3 fresh consecutive failures to trip
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);
    });
  });

  describe('sliding time window', () => {
    it('does not count failures outside the window', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 100 });

      // Record 2 failures
      breaker.recordFailure();
      breaker.recordFailure();

      // Wait for window to expire, then record 1 more
      return new Promise((resolve) => {
        setTimeout(() => {
          breaker.recordFailure();
          // The first 2 failures should be outside the window now
          // Only 1 failure in-window → stays closed
          expect(breaker.state).toBe('closed');
          expect(breaker.isOpen).toBe(false);
          resolve();
        }, 150);
      });
    });

    it('counts failures that are within the window', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 1000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      // All within 1000ms window
      expect(breaker.isOpen).toBe(true);
    });

    it('trips when failures accumulate within a short window', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 50 });

      // All three failures happen immediately (within 50ms)
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);
    });
  });

  describe('once open, stays open (no half-open recovery)', () => {
    it('remains open regardless of success calls after tripping', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();

      // Many successes should not help
      for (let i = 0; i < 100; i++) {
        breaker.recordSuccess();
      }
      expect(breaker.state).toBe('open');
      expect(breaker.isOpen).toBe(true);
    });

    it('remains open after time passes beyond the window', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 50 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);

      return new Promise((resolve) => {
        setTimeout(() => {
          // Even after the window passes, it stays open
          expect(breaker.state).toBe('open');
          expect(breaker.isOpen).toBe(true);
          resolve();
        }, 100);
      });
    });
  });

  describe('isOpen getter', () => {
    it('returns false when closed', () => {
      const breaker = createCircuitBreaker();
      expect(breaker.isOpen).toBe(false);
    });

    it('returns true when open', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.isOpen).toBe(true);
    });
  });

  describe('state getter', () => {
    it('returns "closed" initially', () => {
      const breaker = createCircuitBreaker();
      expect(breaker.state).toBe('closed');
    });

    it('returns "open" after tripping', () => {
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
      breaker.recordFailure();
      breaker.recordFailure();
      breaker.recordFailure();
      expect(breaker.state).toBe('open');
    });
  });
});
