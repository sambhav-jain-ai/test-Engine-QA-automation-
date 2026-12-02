'use strict';

const { classifyTestCase, classifyAll, buildClassificationPrompt, parseAiClassificationResponse, AI_CALL_CAP_PER_BATCH, AI_ESCALATION_THRESHOLD } = require('./testCaseClassifier');

describe('testCaseClassifier', () => {
  describe('classifyTestCase', () => {
    // 1.1 Returns { label, confidence, signals }
    it('returns an object with label, confidence, and signals', () => {
      const result = classifyTestCase({ id: 'TC-001', title: 'Test', steps: '', endpoints: '' });
      expect(result).toHaveProperty('label');
      expect(result).toHaveProperty('confidence');
      expect(result).toHaveProperty('signals');
      expect(Array.isArray(result.signals)).toBe(true);
    });

    // 1.3 Backend classification when endpoints contain path-like strings
    it('classifies as backend when endpoints starts with /', () => {
      const result = classifyTestCase({ id: 'TC-002', title: 'Login API', steps: '', endpoints: '/api/auth/login' });
      expect(result.label).toBe('backend');
      expect(result.confidence).toBe(0.9);
      expect(result.signals.some(s => s.startsWith('endpoint:'))).toBe(true);
    });

    it('classifies as backend when endpoints contain /api/', () => {
      const result = classifyTestCase({ id: 'TC-003', title: 'Fetch users', steps: '', endpoints: 'users /api/v2/users' });
      expect(result.label).toBe('backend');
      expect(result.confidence).toBe(0.9);
    });

    it('classifies as backend when endpoints contain /v1/', () => {
      const result = classifyTestCase({ id: 'TC-004', title: 'API test', steps: '', endpoints: 'endpoint /v1/data' });
      expect(result.label).toBe('backend');
      expect(result.confidence).toBe(0.9);
    });

    it('classifies as backend when endpoints contain HTTP method + path', () => {
      const result = classifyTestCase({ id: 'TC-005', title: 'POST login', steps: '', endpoints: 'POST /auth/login' });
      expect(result.label).toBe('backend');
      expect(result.confidence).toBe(0.9);
    });

    // 1.4 UI classification when steps or title contain UI keywords
    it('classifies as ui when steps contain UI keywords and no endpoints', () => {
      const result = classifyTestCase({ id: 'TC-006', title: 'Login flow', steps: 'Click on login button', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.85);
      expect(result.signals.some(s => s.includes('uiKeywords:'))).toBe(true);
    });

    it('classifies as ui when title contains UI keywords and no endpoints', () => {
      const result = classifyTestCase({ id: 'TC-007', title: 'Navigate to dashboard', steps: '', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.85);
    });

    it('matches UI keywords case-insensitively', () => {
      const result = classifyTestCase({ id: 'TC-008', title: 'Test', steps: 'CLICK the Submit button', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.85);
    });

    it('matches UI keywords as whole words only', () => {
      const result = classifyTestCase({ id: 'TC-009', title: 'Establish connection', steps: 'Verify database entries', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.4); // fallback, no keywords found
    });

    // 1.4 UI classification via testType
    it('classifies as ui when testType is "UI" with empty endpoints', () => {
      const result = classifyTestCase({ id: 'TC-010', title: 'Some test', steps: '', endpoints: '', testType: 'UI' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.85);
    });

    it('classifies as ui when testType is "Functional" (case-insensitive) with empty endpoints', () => {
      const result = classifyTestCase({ id: 'TC-011', title: 'Some test', steps: '', endpoints: '', testType: 'functional' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.85);
    });

    // 1.5 Mixed classification when both signals present
    it('classifies as mixed when endpoints AND UI keywords are present', () => {
      const result = classifyTestCase({ id: 'TC-012', title: 'Click login', steps: 'Click submit and verify', endpoints: '/api/auth/login' });
      expect(result.label).toBe('mixed');
      expect(result.confidence).toBe(0.8);
    });

    it('classifies as mixed when endpoints AND testType UI present', () => {
      const result = classifyTestCase({ id: 'TC-013', title: 'API and UI', steps: '', endpoints: '/api/data', testType: 'UI' });
      expect(result.label).toBe('mixed');
      expect(result.confidence).toBe(0.8);
    });

    // 1.6 Default to ui with confidence 0.4
    it('defaults to ui with confidence 0.4 when no signals detected', () => {
      const result = classifyTestCase({ id: 'TC-014', title: 'Something generic', steps: 'Do something', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.4);
    });

    it('defaults to ui with confidence 0.4 when all fields empty', () => {
      const result = classifyTestCase({ id: 'TC-015', title: '', steps: '', endpoints: '' });
      expect(result.label).toBe('ui');
      expect(result.confidence).toBe(0.4);
    });

    // 1.7 Confidence always between 0.0 and 1.0
    it('confidence is always between 0.0 and 1.0 for backend', () => {
      const result = classifyTestCase({ id: 'TC-016', endpoints: '/api/test' });
      expect(result.confidence).toBeGreaterThanOrEqual(0.0);
      expect(result.confidence).toBeLessThanOrEqual(1.0);
    });

    it('confidence is always between 0.0 and 1.0 for ui', () => {
      const result = classifyTestCase({ id: 'TC-017', title: 'Click button', steps: '', endpoints: '' });
      expect(result.confidence).toBeGreaterThanOrEqual(0.0);
      expect(result.confidence).toBeLessThanOrEqual(1.0);
    });

    it('confidence is always between 0.0 and 1.0 for mixed', () => {
      const result = classifyTestCase({ id: 'TC-018', title: 'Click', steps: '', endpoints: '/api/test' });
      expect(result.confidence).toBeGreaterThanOrEqual(0.0);
      expect(result.confidence).toBeLessThanOrEqual(1.0);
    });

    it('confidence is always between 0.0 and 1.0 for fallback', () => {
      const result = classifyTestCase({ id: 'TC-019', title: '', steps: '', endpoints: '' });
      expect(result.confidence).toBeGreaterThanOrEqual(0.0);
      expect(result.confidence).toBeLessThanOrEqual(1.0);
    });
  });

  describe('classifyAll', () => {
    // 1.2 Returns { classifications, summary }
    it('returns classifications array and summary object', async () => {
      const cases = [
        { id: 'TC-001', title: 'Test', steps: '', endpoints: '/api/login' },
        { id: 'TC-002', title: 'Click button', steps: 'Click submit', endpoints: '' }
      ];
      const result = await classifyAll(cases);
      expect(result).toHaveProperty('classifications');
      expect(result).toHaveProperty('summary');
      expect(Array.isArray(result.classifications)).toBe(true);
      expect(result.classifications.length).toBe(2);
    });

    // 1.8 Summary counts equal total
    it('summary counts (ui + backend + mixed) equal total', async () => {
      const cases = [
        { id: 'TC-001', title: 'Backend test', steps: '', endpoints: '/api/users' },
        { id: 'TC-002', title: 'Click login', steps: 'Click button', endpoints: '' },
        { id: 'TC-003', title: 'Mixed test', steps: 'Navigate to page', endpoints: '/api/data' },
        { id: 'TC-004', title: 'Generic', steps: '', endpoints: '' }
      ];
      const result = await classifyAll(cases);
      const { summary } = result;
      expect(summary.ui + summary.backend + summary.mixed).toBe(summary.total);
      expect(summary.total).toBe(4);
    });

    it('handles empty array', async () => {
      const result = await classifyAll([]);
      expect(result.classifications).toEqual([]);
      expect(result.summary.total).toBe(0);
      expect(result.summary.ui).toBe(0);
      expect(result.summary.backend).toBe(0);
      expect(result.summary.mixed).toBe(0);
    });

    it('skips rows with empty/absent ID', async () => {
      const cases = [
        { id: 'TC-001', title: 'Valid', steps: '', endpoints: '' },
        { id: '', title: 'No ID', steps: '', endpoints: '' },
        { id: '  ', title: 'Whitespace ID', steps: '', endpoints: '' },
        { title: 'Missing ID field', steps: '', endpoints: '' }
      ];
      const result = await classifyAll(cases);
      expect(result.summary.total).toBe(1);
      expect(result.classifications.length).toBe(1);
    });

    it('produces percentage breakdown', async () => {
      const cases = [
        { id: 'TC-001', endpoints: '/api/login', title: '', steps: '' },
        { id: 'TC-002', endpoints: '', title: 'Click button', steps: '' },
        { id: 'TC-003', endpoints: '', title: '', steps: '' }
      ];
      const result = await classifyAll(cases);
      expect(result.summary).toHaveProperty('uiPercent');
      expect(result.summary).toHaveProperty('backendPercent');
      expect(result.summary).toHaveProperty('mixedPercent');
    });

    it('classifies correctly in a mixed batch', async () => {
      const cases = [
        { id: 'TC-001', endpoints: '/api/users', title: 'List users', steps: '' },
        { id: 'TC-002', endpoints: '', title: 'Click login', steps: 'Click the button' },
        { id: 'TC-003', endpoints: '/api/data', title: 'Submit form', steps: 'Fill in form and submit' }
      ];
      const result = await classifyAll(cases);
      expect(result.classifications[0].label).toBe('backend');
      expect(result.classifications[1].label).toBe('ui');
      expect(result.classifications[2].label).toBe('mixed');
      expect(result.summary.backend).toBe(1);
      expect(result.summary.ui).toBe(1);
      expect(result.summary.mixed).toBe(1);
    });
  });

  describe('AI Classification Fallback', () => {
    // 10.1 classifyAll accepts optional aiLayer parameter
    it('classifyAll works without aiLayer (backward compatible)', async () => {
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: '', endpoints: '' }];
      const result = await classifyAll(cases);
      expect(result.classifications.length).toBe(1);
      expect(result.classifications[0].label).toBe('ui');
      expect(result.classifications[0].confidence).toBe(0.4);
    });

    it('classifyAll accepts aiLayer in options parameter', async () => {
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { return { success: true, text: 'backend' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('backend');
      expect(result.classifications[0].confidence).toBe(0.7);
      expect(result.classifications[0].signals).toContain('ai:classified');
    });

    // 10.2 AI is only called when heuristic confidence < 0.5
    it('does not call AI when heuristic confidence >= 0.5', async () => {
      let aiCalled = false;
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { aiCalled = true; return { success: true, text: 'backend' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'API test', steps: '', endpoints: '/api/users' }];
      await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(aiCalled).toBe(false);
    });

    it('calls AI when heuristic confidence < 0.5', async () => {
      let aiCalled = false;
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { aiCalled = true; return { success: true, text: 'ui' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(aiCalled).toBe(true);
    });

    // 10.3 AI prompt includes title, steps, expected result, and test type
    it('AI prompt includes title, steps, expected result, and test type', () => {
      const testCase = {
        id: 'TC-001',
        title: 'Login functionality',
        steps: 'Enter credentials and submit',
        expectedResult: 'User is logged in',
        testType: 'Functional'
      };
      const prompt = buildClassificationPrompt(testCase);
      expect(prompt).toContain('Login functionality');
      expect(prompt).toContain('Enter credentials and submit');
      expect(prompt).toContain('User is logged in');
      expect(prompt).toContain('Functional');
    });

    it('AI prompt handles missing fields gracefully', () => {
      const testCase = { id: 'TC-001', title: 'Test' };
      const prompt = buildClassificationPrompt(testCase);
      expect(prompt).toContain('Test');
    });

    // 10.4 AI response parsed to extract classification label
    it('parseAiClassificationResponse extracts "ui"', () => {
      expect(parseAiClassificationResponse('ui')).toBe('ui');
      expect(parseAiClassificationResponse('UI')).toBe('ui');
      expect(parseAiClassificationResponse('This test is UI-based')).toBe('ui');
    });

    it('parseAiClassificationResponse extracts "backend"', () => {
      expect(parseAiClassificationResponse('backend')).toBe('backend');
      expect(parseAiClassificationResponse('BACKEND')).toBe('backend');
      expect(parseAiClassificationResponse('This is a backend test')).toBe('backend');
    });

    it('parseAiClassificationResponse extracts "mixed"', () => {
      expect(parseAiClassificationResponse('mixed')).toBe('mixed');
      expect(parseAiClassificationResponse('This is a mixed test')).toBe('mixed');
    });

    it('parseAiClassificationResponse returns null for unrecognized', () => {
      expect(parseAiClassificationResponse('')).toBe(null);
      expect(parseAiClassificationResponse(null)).toBe(null);
      expect(parseAiClassificationResponse('something else entirely')).toBe(null);
    });

    // 10.5 If AI is unavailable, heuristic result used as-is
    it('retains heuristic result when AI provider throws', async () => {
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { throw new Error('Circuit breaker tripped'); }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('ui');
      expect(result.classifications[0].confidence).toBe(0.4);
      expect(result.classifications[0].signals).toContain('ai:fallback-error');
    });

    it('retains heuristic result when AI returns unsuccessful response', async () => {
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { return { success: false, text: '', error: 'Provider error' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('ui');
      expect(result.classifications[0].confidence).toBe(0.4);
    });

    it('retains heuristic result when aiLayer is disabled', async () => {
      const mockAiLayer = { enabled: false, provider: null };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('ui');
      expect(result.classifications[0].confidence).toBe(0.4);
    });

    // 10.6 AI call count capped at 10 per classification batch
    it('caps AI calls at 10 per batch', async () => {
      let aiCallCount = 0;
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { aiCallCount++; return { success: true, text: 'backend' }; }
        }
      };
      const cases = Array.from({ length: 15 }, (_, i) => ({
        id: `TC-${i + 1}`, title: 'Generic test', steps: 'Do something', endpoints: ''
      }));
      await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(aiCallCount).toBe(AI_CALL_CAP_PER_BATCH);
    });

    it('AI_CALL_CAP_PER_BATCH is 10', () => {
      expect(AI_CALL_CAP_PER_BATCH).toBe(10);
    });

    it('AI_ESCALATION_THRESHOLD is 0.5', () => {
      expect(AI_ESCALATION_THRESHOLD).toBe(0.5);
    });

    it('stops AI calls on provider error (circuit breaker behavior)', async () => {
      let aiCallCount = 0;
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() {
            aiCallCount++;
            if (aiCallCount === 2) throw new Error('Provider crashed');
            return { success: true, text: 'backend' };
          }
        }
      };
      const cases = Array.from({ length: 5 }, (_, i) => ({
        id: `TC-${i + 1}`, title: 'Generic test', steps: 'Do something', endpoints: ''
      }));
      await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(aiCallCount).toBe(2);
    });

    it('AI classification overrides heuristic label and sets confidence to 0.7', async () => {
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { return { success: true, text: 'mixed' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('mixed');
      expect(result.classifications[0].confidence).toBe(0.7);
    });

    it('does not override when AI returns unrecognized text', async () => {
      const mockAiLayer = {
        enabled: true,
        provider: {
          async complete() { return { success: true, text: 'I cannot determine' }; }
        }
      };
      const cases = [{ id: 'TC-001', title: 'Generic test', steps: 'Do something', endpoints: '' }];
      const result = await classifyAll(cases, { aiLayer: mockAiLayer });
      expect(result.classifications[0].label).toBe('ui');
      expect(result.classifications[0].confidence).toBe(0.4);
    });
  });
});
