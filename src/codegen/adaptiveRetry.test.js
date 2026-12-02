/**
 * adaptiveRetry.test.js — Tests for AI error recovery integration
 * ─────────────────────────────────────────────────────────────────
 * Validates that:
 * - When regex patterns can't fix, AI layer is invoked if available
 * - AI corrected body is used for retry when valid
 * - AI failure/null results in no retry
 * - Feature flags are respected (errorRecovery, selfHealing)
 * - When aiLayer is not provided, behavior is unchanged
 *
 * Requirements: 7.1, 7.3, 7.4
 */

'use strict';

const { analyzeAndCorrect } = require('./adaptiveRetry');

describe('adaptiveRetry — AI error recovery integration', () => {
  const baseOpts = {
    status: 400,
    responseBody: { message: 'Something went wrong with a complex validation rule' },
    requestBody: { name: 'test', email: 'bad' },
    endpointPath: '/api/users',
    method: 'POST',
    config: { suites: { fixtures: {} } }
  };

  describe('without aiLayer (backward compatibility)', () => {
    it('returns correctedBody: null when regex cannot fix', async () => {
      const result = await analyzeAndCorrect(baseOpts);
      expect(result.correctedBody).toBeNull();
      expect(result.reason).toContain('Could not auto-fix');
    });

    it('still corrects with regex patterns when possible (no aiLayer)', async () => {
      const result = await analyzeAndCorrect({
        ...baseOpts,
        responseBody: { message: 'email is required' },
        requestBody: { name: 'test' }
      });
      expect(result.correctedBody).not.toBeNull();
      expect(result.correctedBody.email).toBeDefined();
    });
  });

  describe('with aiLayer and errorRecovery enabled', () => {
    it('invokes AI when regex returns null and AI returns valid body', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: false },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue({
          name: 'test',
          email: 'valid@example.com'
        })
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(mockAiLayer.analyzeErrorForCorrection).toHaveBeenCalledWith({
        status: 400,
        errorBody: baseOpts.responseBody,
        requestBody: baseOpts.requestBody,
        endpoint: '/api/users',
        method: 'POST'
      });
      expect(result.correctedBody).toEqual({ name: 'test', email: 'valid@example.com' });
      expect(result.reason).toBe('AI error recovery');
    });

    it('returns null when AI returns null (no correction available)', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: false },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue(null)
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(mockAiLayer.analyzeErrorForCorrection).toHaveBeenCalled();
      expect(result.correctedBody).toBeNull();
    });

    it('returns null when AI throws an error', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: false },
        analyzeErrorForCorrection: vi.fn().mockRejectedValue(new Error('LLM timeout'))
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(result.correctedBody).toBeNull();
    });

    it('rejects AI response that is an array (not a valid body object)', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: false },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue(['invalid', 'response'])
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(result.correctedBody).toBeNull();
    });
  });

  describe('with aiLayer and selfHealing enabled', () => {
    it('invokes AI when selfHealing is true (even if errorRecovery is false)', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: false, selfHealing: true },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue({ name: 'fixed' })
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(mockAiLayer.analyzeErrorForCorrection).toHaveBeenCalled();
      expect(result.correctedBody).toEqual({ name: 'fixed' });
    });
  });

  describe('with aiLayer but both flags disabled', () => {
    it('does NOT invoke AI when both errorRecovery and selfHealing are false', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: false, selfHealing: false },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue({ name: 'fixed' })
      };

      const result = await analyzeAndCorrect({
        ...baseOpts,
        aiLayer: mockAiLayer
      });

      expect(mockAiLayer.analyzeErrorForCorrection).not.toHaveBeenCalled();
      expect(result.correctedBody).toBeNull();
    });
  });

  describe('AI is not invoked when regex succeeds', () => {
    it('uses regex correction without calling AI', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: true },
        analyzeErrorForCorrection: vi.fn().mockResolvedValue({ name: 'ai-fix' })
      };

      const result = await analyzeAndCorrect({
        status: 400,
        responseBody: { message: 'email is required' },
        requestBody: { name: 'test' },
        endpointPath: '/api/users',
        method: 'POST',
        config: { suites: { fixtures: {} } },
        aiLayer: mockAiLayer
      });

      // Regex handles "email is required" — AI should NOT be called
      expect(mockAiLayer.analyzeErrorForCorrection).not.toHaveBeenCalled();
      expect(result.correctedBody).not.toBeNull();
      expect(result.correctedBody.email).toBeDefined();
    });
  });

  describe('non-validation errors', () => {
    it('does not invoke AI for non-400/422 status codes', async () => {
      const mockAiLayer = {
        featureFlags: { errorRecovery: true, selfHealing: true },
        analyzeErrorForCorrection: vi.fn()
      };

      const result = await analyzeAndCorrect({
        status: 500,
        responseBody: { message: 'Internal server error' },
        requestBody: { name: 'test' },
        endpointPath: '/api/users',
        method: 'POST',
        config: {},
        aiLayer: mockAiLayer
      });

      expect(mockAiLayer.analyzeErrorForCorrection).not.toHaveBeenCalled();
      expect(result.correctedBody).toBeNull();
      expect(result.reason).toBe('Not a validation error');
    });
  });
});
