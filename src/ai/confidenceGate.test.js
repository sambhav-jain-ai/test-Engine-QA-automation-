/**
 * Unit tests for confidenceGate.js
 */

const { computeConfidence } = require('./confidenceGate');

describe('confidenceGate — computeConfidence', () => {
  const defaultContext = {
    title: 'Create a new user',
    steps: 'Send POST request',
    endpoint: '/api/users'
  };

  describe('method scoring', () => {
    it('scores default GET fallthrough at 0.2', () => {
      const output = { type: 'method', value: 'GET', matchType: 'default' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.2);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores fallback matchType at 0.2', () => {
      const output = { type: 'method', value: 'GET', matchType: 'fallback' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.2);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores conflicting hints at 0.4', () => {
      const output = { type: 'method', value: 'POST', matchType: 'keyword', conflicting: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.4);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores single clear path rule match at 0.9', () => {
      const output = { type: 'method', value: 'POST', matchType: 'pathRule' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores single clear match at 0.9', () => {
      const output = { type: 'method', value: 'DELETE', matchType: 'single' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores keyword match at 0.75', () => {
      const output = { type: 'method', value: 'PATCH', matchType: 'keyword' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.75);
      expect(result.shouldInvokeAi).toBe(false);
    });
  });

  describe('body scoring', () => {
    it('scores empty body at 0.1', () => {
      const output = { type: 'body', value: {}, isEmpty: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.1);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores empty object (detected from value) at 0.1', () => {
      const output = { type: 'body', value: {} };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.1);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores generic { name: "test-..." } at 0.3', () => {
      const output = { type: 'body', value: { name: 'test-user-123' }, isGeneric: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.3);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('detects generic body without isGeneric flag', () => {
      const output = { type: 'body', value: { name: 'test-something' } };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.3);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores endpoint-specific body at 0.95', () => {
      const output = { type: 'body', value: { email: 'admin@test.com', password: 'pass123' }, isEndpointSpecific: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.95);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores non-generic non-empty body at 0.8', () => {
      const output = { type: 'body', value: { email: 'user@test.com', phone: '1234567890', role: 'admin' } };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.8);
      expect(result.shouldInvokeAi).toBe(false);
    });
  });

  describe('assertions scoring', () => {
    it('scores only-statusRange assertions at 0.3', () => {
      const output = { type: 'assertions', value: [{ type: 'statusRange', min: 200, max: 299 }], hasOnlyStatusRange: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.3);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores specific field checks at 0.85', () => {
      const output = { type: 'assertions', value: [{ type: 'fieldCheck', field: 'data.id' }], hasSpecificFields: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.85);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('detects specific assertions from value array', () => {
      const output = {
        type: 'assertions',
        value: [
          { type: 'statusRange', min: 200, max: 299 },
          { type: 'fieldCheck', field: 'data.accessToken' }
        ]
      };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.85);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('detects generic-only assertions from value array', () => {
      const output = {
        type: 'assertions',
        value: [
          { type: 'statusRange', min: 200, max: 299 },
          { type: 'statusCode', code: 200 }
        ]
      };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.3);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores empty assertions array at 0.2', () => {
      const output = { type: 'assertions', value: [] };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.2);
      expect(result.shouldInvokeAi).toBe(true);
    });
  });

  describe('pathParams scoring', () => {
    it('scores fallback "1" at 0.1', () => {
      const output = { type: 'pathParams', value: '1', isFallback: true };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.1);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('detects "1" value without isFallback flag', () => {
      const output = { type: 'pathParams', value: '1' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.1);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('scores fixtures-resolved at 0.9', () => {
      const output = { type: 'pathParams', value: 'abc-123-def', resolvedFrom: 'fixtures' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores chain-resolved at 0.9', () => {
      const output = { type: 'pathParams', value: '550e8400-e29b-41d4-a716', resolvedFrom: 'chain' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores responseChain-resolved at 0.9', () => {
      const output = { type: 'pathParams', value: 'user-uuid-456', resolvedFrom: 'responseChain' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });

    it('scores testData-resolved at 0.9', () => {
      const output = { type: 'pathParams', value: '42', resolvedFrom: 'testData' };
      const result = computeConfidence(output, defaultContext);
      expect(result.score).toBe(0.9);
      expect(result.shouldInvokeAi).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('returns 0.0 for null output', () => {
      const result = computeConfidence(null, defaultContext);
      expect(result.score).toBe(0.0);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('returns 0.0 for undefined output', () => {
      const result = computeConfidence(undefined, defaultContext);
      expect(result.score).toBe(0.0);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('handles unknown type gracefully', () => {
      const result = computeConfidence({ type: 'somethingNew' }, defaultContext);
      expect(result.score).toBe(0.5);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('handles missing type gracefully', () => {
      const result = computeConfidence({}, defaultContext);
      expect(result.score).toBe(0.5);
      expect(result.shouldInvokeAi).toBe(true);
    });

    it('uses custom threshold', () => {
      // With default 0.6 threshold, score 0.5 would invoke AI
      const output = { type: 'method', value: 'GET', matchType: 'unknown' };
      const result = computeConfidence(output, defaultContext, 0.4);
      expect(result.score).toBe(0.5);
      expect(result.shouldInvokeAi).toBe(false); // 0.5 >= 0.4 threshold
    });

    it('score is always clamped to [0.0, 1.0]', () => {
      // Even with weird inputs, score should never go out of bounds
      const result = computeConfidence({ type: 'method', value: 'GET', matchType: 'default' }, defaultContext);
      expect(result.score).toBeGreaterThanOrEqual(0.0);
      expect(result.score).toBeLessThanOrEqual(1.0);
    });
  });

  describe('genericity penalization (Req 12.5)', () => {
    it('generic body scores lower than specific body', () => {
      const genericOutput = { type: 'body', value: { name: 'test-user' } };
      const specificOutput = { type: 'body', value: { email: 'john@example.com', phone: '+1234567890', role: 'admin' } };

      const genericResult = computeConfidence(genericOutput, defaultContext);
      const specificResult = computeConfidence(specificOutput, defaultContext);

      expect(genericResult.score).toBeLessThan(specificResult.score);
    });

    it('empty body scores lower than generic body', () => {
      const emptyOutput = { type: 'body', value: {} };
      const genericOutput = { type: 'body', value: { name: 'test-something' } };

      const emptyResult = computeConfidence(emptyOutput, defaultContext);
      const genericResult = computeConfidence(genericOutput, defaultContext);

      expect(emptyResult.score).toBeLessThan(genericResult.score);
    });
  });
});
