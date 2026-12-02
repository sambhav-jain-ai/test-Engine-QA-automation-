'use strict';

const {
  isVagueValue,
  buildBoundedPrompt,
  interpretStep,
  evaluateSemantic,
  inferNavigationUrl,
  inferValue,
  suggestRecovery,
  _VAGUE_PATTERNS,
  _VALID_ACTIONS,
  _formatSnapshotElement,
  _buildHeader,
  _parseInterpretStepResponse,
  _parseInferValueResponse,
  _parseRecoveryResponse,
  _extractJsonString,
  _parseSemanticResponse,
  _parseNavigationUrlResponse,
  _BODY_TEXT_MAX_CHARS
} = require('./aiTestAssistant');

// ─── Mock Helpers ────────────────────────────────────────────────────────────

function makeElement(overrides = {}) {
  return {
    tag: 'button',
    id: null,
    class: null,
    role: null,
    text: null,
    ariaLabel: null,
    placeholder: null,
    name: null,
    type: null,
    ...overrides
  };
}

describe('aiTestAssistant', () => {
  describe('isVagueValue', () => {
    // Values that SHOULD match (vague/placeholder patterns)
    it('detects "valid" as vague', () => {
      expect(isVagueValue('valid email')).toBe(true);
      expect(isVagueValue('a valid username')).toBe(true);
      expect(isVagueValue('Valid credentials')).toBe(true);
    });

    it('detects "e.g." as vague', () => {
      expect(isVagueValue('e.g. john@example.com')).toBe(true);
      expect(isVagueValue('eg something')).toBe(true);
      expect(isVagueValue('E.G. a value')).toBe(true);
    });

    it('detects "example" as vague', () => {
      expect(isVagueValue('example value')).toBe(true);
      expect(isVagueValue('an Example email')).toBe(true);
    });

    it('detects "any" as vague', () => {
      expect(isVagueValue('any email address')).toBe(true);
      expect(isVagueValue('Any valid phone')).toBe(true);
    });

    it('detects "sample" as vague', () => {
      expect(isVagueValue('sample data')).toBe(true);
      expect(isVagueValue('a Sample text')).toBe(true);
    });

    it('detects "random" as vague', () => {
      expect(isVagueValue('random string')).toBe(true);
      expect(isVagueValue('a Random number')).toBe(true);
    });

    it('detects XXXXX+ patterns as vague', () => {
      expect(isVagueValue('XXX')).toBe(true);
      expect(isVagueValue('XXXXX')).toBe(true);
      expect(isVagueValue('XXXXXXXXXX')).toBe(true);
      expect(isVagueValue('name: XXXXX')).toBe(true);
    });

    it('detects {placeholder} patterns as vague', () => {
      expect(isVagueValue('{email}')).toBe(true);
      expect(isVagueValue('{user_name}')).toBe(true);
      expect(isVagueValue('enter {phone_number}')).toBe(true);
    });

    it('detects <placeholder> patterns as vague', () => {
      expect(isVagueValue('<email>')).toBe(true);
      expect(isVagueValue('<user>')).toBe(true);
      expect(isVagueValue('type <value> here')).toBe(true);
    });

    // Values that should NOT match
    it('does NOT detect "validate" as vague (word boundary check)', () => {
      expect(isVagueValue('validate the form')).toBe(false);
    });

    it('does NOT detect "randomly" as vague (word boundary check)', () => {
      expect(isVagueValue('randomly generated')).toBe(false);
    });

    it('does NOT detect concrete values as vague', () => {
      expect(isVagueValue('john@test.com')).toBe(false);
      expect(isVagueValue('12345')).toBe(false);
      expect(isVagueValue('MyPassword123!')).toBe(false);
      expect(isVagueValue('2024-01-15')).toBe(false);
    });

    it('does NOT match "XX" (less than 3 X chars)', () => {
      expect(isVagueValue('XX')).toBe(false);
    });

    it('returns false for null, undefined, or empty string', () => {
      expect(isVagueValue(null)).toBe(false);
      expect(isVagueValue(undefined)).toBe(false);
      expect(isVagueValue('')).toBe(false);
    });

    it('returns false for non-string values', () => {
      expect(isVagueValue(123)).toBe(false);
      expect(isVagueValue({})).toBe(false);
    });
  });

  describe('buildBoundedPrompt', () => {
    const defaultParts = {
      role: 'You are a UI test assistant.',
      task: 'Interpret the following step.',
      pageUrl: 'http://localhost:3000/dashboard',
      description: 'Click the submit button',
      snapshot: [
        makeElement({ tag: 'button', id: 'submit-btn', role: 'button', text: 'Submit' }),
        makeElement({ tag: 'input', type: 'email', placeholder: 'Enter email', name: 'email' })
      ]
    };

    it('includes role, task, pageUrl, and description in output', () => {
      const result = buildBoundedPrompt(defaultParts, 4000);
      expect(result).toContain('You are a UI test assistant.');
      expect(result).toContain('Interpret the following step.');
      expect(result).toContain('Page URL: http://localhost:3000/dashboard');
      expect(result).toContain('Task: Click the submit button');
    });

    it('includes snapshot elements in output', () => {
      const result = buildBoundedPrompt(defaultParts, 4000);
      expect(result).toContain('Page Elements (DOM Snapshot):');
      expect(result).toContain('[0] <button>');
      expect(result).toContain('id="submit-btn"');
      expect(result).toContain('[1] <input>');
      expect(result).toContain('placeholder="Enter email"');
    });

    it('output length does not exceed maxChars', () => {
      const result = buildBoundedPrompt(defaultParts, 4000);
      expect(result.length).toBeLessThanOrEqual(4000);
    });

    it('truncates snapshot elements from the end when over maxChars', () => {
      // Create a large snapshot
      const largeSnapshot = Array.from({ length: 100 }, (_, i) =>
        makeElement({ tag: 'div', id: `element-${i}`, text: 'Some text content here for this element' })
      );
      const parts = { ...defaultParts, snapshot: largeSnapshot };
      const result = buildBoundedPrompt(parts, 500);

      expect(result.length).toBeLessThanOrEqual(500);
      // Should contain at least the first element but not the last
      expect(result).toContain('[0] <div>');
      expect(result).not.toContain('[99] <div>');
    });

    it('defaults to 4000 maxChars when not specified', () => {
      const largeSnapshot = Array.from({ length: 100 }, (_, i) =>
        makeElement({ tag: 'div', id: `el-${i}`, text: 'A'.repeat(80) })
      );
      const parts = { ...defaultParts, snapshot: largeSnapshot };
      const result = buildBoundedPrompt(parts);

      expect(result.length).toBeLessThanOrEqual(4000);
    });

    it('handles empty snapshot gracefully', () => {
      const parts = { ...defaultParts, snapshot: [] };
      const result = buildBoundedPrompt(parts, 4000);

      expect(result).toContain('Page URL:');
      expect(result).toContain('Task:');
      expect(result).not.toContain('Page Elements (DOM Snapshot):');
    });

    it('handles missing parts gracefully', () => {
      const result = buildBoundedPrompt({}, 4000);
      expect(result).toContain('Page URL:');
      expect(result).toContain('Task:');
    });

    it('truncates description to 200 chars when header itself is too large', () => {
      const longDescription = 'A'.repeat(5000);
      const parts = { ...defaultParts, description: longDescription, snapshot: [] };
      const result = buildBoundedPrompt(parts, 400);

      expect(result.length).toBeLessThanOrEqual(400);
    });

    it('preserves element order from beginning of snapshot', () => {
      const snapshot = Array.from({ length: 50 }, (_, i) =>
        makeElement({ tag: 'span', id: `item-${i}` })
      );
      const parts = { ...defaultParts, snapshot };
      const result = buildBoundedPrompt(parts, 800);

      // First elements should be present
      expect(result).toContain('[0] <span>');
      expect(result).toContain('id="item-0"');
    });

    it('always stays within maxChars regardless of input size', () => {
      // Stress test with very large inputs
      const hugeSnapshot = Array.from({ length: 100 }, (_, i) =>
        makeElement({
          tag: 'div',
          id: `very-long-element-id-${i}-with-extra-stuff`,
          class: `class-a class-b class-c class-d-${i}`,
          role: 'button',
          text: 'This is a very long text content that goes on and on and on and on and repeats',
          ariaLabel: `Label for element number ${i}`,
          placeholder: `Enter value for field ${i}`,
          name: `field_name_${i}`,
          type: 'text'
        })
      );
      const parts = {
        role: 'You are a very detailed and comprehensive UI test execution assistant with many responsibilities.',
        task: 'Interpret this complex multi-step test scenario and determine the best action.',
        pageUrl: 'http://very-long-domain-name.example.com/application/module/submodule/page/detail',
        description: 'Click the submit button in the registration form after filling all required fields with valid data',
        snapshot: hugeSnapshot
      };

      const maxChars = 2000;
      const result = buildBoundedPrompt(parts, maxChars);
      expect(result.length).toBeLessThanOrEqual(maxChars);
    });
  });

  describe('_formatSnapshotElement', () => {
    it('formats a full element descriptor', () => {
      const el = makeElement({
        tag: 'button',
        id: 'submit',
        role: 'button',
        text: 'Submit',
        type: 'submit'
      });
      const result = _formatSnapshotElement(el, 0);
      expect(result).toBe('[0] <button> id="submit" role="button" type="submit" text="Submit"');
    });

    it('omits null fields', () => {
      const el = makeElement({ tag: 'div', text: 'Hello' });
      const result = _formatSnapshotElement(el, 5);
      expect(result).toBe('[5] <div> text="Hello"');
    });
  });

  describe('evaluateSemantic', () => {
    function makeMockAiLayer(response) {
      return {
        provider: {
          complete: async () => response
        }
      };
    }

    const defaultConfig = { ai: { timeout: 5000 } };

    it('returns { matches: true, reason } when AI confirms semantic match', async () => {
      const aiLayer = makeMockAiLayer('{ "matches": true, "reason": "Page shows success message" }');
      const result = await evaluateSemantic(
        aiLayer,
        'User sees success message',
        'Operation completed successfully. Your changes have been saved.',
        'http://localhost:3000/dashboard',
        '',
        defaultConfig
      );
      expect(result).toEqual({ matches: true, reason: 'Page shows success message' });
    });

    it('returns { matches: false, reason } when AI says no match', async () => {
      const aiLayer = makeMockAiLayer('{ "matches": false, "reason": "Page shows error instead of success" }');
      const result = await evaluateSemantic(
        aiLayer,
        'User sees success message',
        'Error: Something went wrong.',
        'http://localhost:3000/dashboard',
        '',
        defaultConfig
      );
      expect(result).toEqual({ matches: false, reason: 'Page shows error instead of success' });
    });

    it('returns null when aiLayer is null', async () => {
      const result = await evaluateSemantic(null, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer.provider is null', async () => {
      const result = await evaluateSemantic({ provider: null }, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns invalid JSON', async () => {
      const aiLayer = makeMockAiLayer('not json at all');
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty string', async () => {
      const aiLayer = makeMockAiLayer('');
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when matches field is not a boolean', async () => {
      const aiLayer = makeMockAiLayer('{ "matches": "yes", "reason": "it matches" }');
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const aiLayer = {
        provider: {
          complete: async () => { throw new Error('Network error'); }
        }
      };
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null on timeout', async () => {
      const aiLayer = {
        provider: {
          complete: () => new Promise((resolve) => setTimeout(() => resolve('{ "matches": true, "reason": "ok" }'), 200))
        }
      };
      const config = { ai: { timeout: 50 } };
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', config);
      expect(result).toBeNull();
    });

    it('truncates body text to 2000 characters', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "matches": true, "reason": "ok" }';
          }
        }
      };
      const longBody = 'A'.repeat(5000);
      await evaluateSemantic(aiLayer, 'expected result', longBody, 'http://localhost', '', defaultConfig);

      // The prompt should contain the truncated body (2000 chars of 'A')
      expect(capturedPrompt).toContain('A'.repeat(2000));
      expect(capturedPrompt).not.toContain('A'.repeat(2001));
    });

    it('includes expected text, page URL, and alert text in prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "matches": true, "reason": "ok" }';
          }
        }
      };
      await evaluateSemantic(
        aiLayer,
        'User registration successful',
        'Welcome! You are now registered.',
        'http://localhost:3000/register',
        'Registration complete!',
        defaultConfig
      );

      expect(capturedPrompt).toContain('User registration successful');
      expect(capturedPrompt).toContain('http://localhost:3000/register');
      expect(capturedPrompt).toContain('Registration complete!');
      expect(capturedPrompt).toContain('Welcome! You are now registered.');
    });

    it('handles AI response wrapped in markdown code blocks', async () => {
      const aiLayer = makeMockAiLayer('```json\n{ "matches": true, "reason": "Semantic match found" }\n```');
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toEqual({ matches: true, reason: 'Semantic match found' });
    });

    it('uses default timeout of 30000ms when config.ai.timeout is not set', async () => {
      let callTime = null;
      const aiLayer = {
        provider: {
          complete: async () => {
            callTime = Date.now();
            return '{ "matches": true, "reason": "ok" }';
          }
        }
      };
      // Pass config without timeout - should use default (won't timeout)
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', {});
      expect(result).toEqual({ matches: true, reason: 'ok' });
    });

    it('returns result with empty reason when reason is missing', async () => {
      const aiLayer = makeMockAiLayer('{ "matches": false }');
      const result = await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(result).toEqual({ matches: false, reason: '' });
    });

    it('calls provider.complete with temperature 0.1', async () => {
      let capturedOpts = null;
      const aiLayer = {
        provider: {
          complete: async (prompt, opts) => {
            capturedOpts = opts;
            return '{ "matches": true, "reason": "ok" }';
          }
        }
      };
      await evaluateSemantic(aiLayer, 'expected', 'body', 'url', '', defaultConfig);
      expect(capturedOpts).toEqual({ temperature: 0.1 });
    });
  });

  describe('_parseSemanticResponse', () => {
    it('parses valid response with matches true', () => {
      const result = _parseSemanticResponse('{ "matches": true, "reason": "It matches semantically" }');
      expect(result).toEqual({ matches: true, reason: 'It matches semantically' });
    });

    it('parses valid response with matches false', () => {
      const result = _parseSemanticResponse('{ "matches": false, "reason": "No match found" }');
      expect(result).toEqual({ matches: false, reason: 'No match found' });
    });

    it('returns null for null input', () => {
      expect(_parseSemanticResponse(null)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_parseSemanticResponse(123)).toBeNull();
    });

    it('returns null for invalid JSON', () => {
      expect(_parseSemanticResponse('not json')).toBeNull();
    });

    it('returns null when matches is not boolean', () => {
      expect(_parseSemanticResponse('{ "matches": "true", "reason": "ok" }')).toBeNull();
      expect(_parseSemanticResponse('{ "matches": 1, "reason": "ok" }')).toBeNull();
    });

    it('allows empty reason string', () => {
      const result = _parseSemanticResponse('{ "matches": true, "reason": "" }');
      expect(result).toEqual({ matches: true, reason: '' });
    });

    it('defaults reason to empty string when missing', () => {
      const result = _parseSemanticResponse('{ "matches": true }');
      expect(result).toEqual({ matches: true, reason: '' });
    });
  });

  describe('inferNavigationUrl', () => {
    function makeMockAiLayer(response) {
      return {
        provider: {
          complete: async () => response
        }
      };
    }

    const defaultConfig = { ai: { timeout: 5000, maxPromptChars: 4000 } };
    const defaultContext = { pageUrl: 'http://localhost:3000/home', description: 'Navigate to dashboard', snapshot: [] };
    const defaultTestCase = { id: 'TC-001', title: 'User navigates to dashboard', preconditions: 'User is logged in', steps: '', testData: '', expectedResult: '' };

    it('returns a valid URL starting with "/" when AI responds correctly', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "/dashboard" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBe('/dashboard');
    });

    it('returns a valid URL starting with "http" when AI responds with a full URL', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "http://localhost:3000/dashboard" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBe('http://localhost:3000/dashboard');
    });

    it('returns a valid "https" URL', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "https://app.example.com/settings" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'settings page', defaultTestCase, defaultConfig);
      expect(result).toBe('https://app.example.com/settings');
    });

    it('returns null when aiLayer is null', async () => {
      const result = await inferNavigationUrl(null, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer.provider is null', async () => {
      const result = await inferNavigationUrl({ provider: null }, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns a URL that does not start with "/" or "http"', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "dashboard" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns an empty URL', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns invalid JSON', async () => {
      const aiLayer = makeMockAiLayer('this is not json');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns JSON without url field', async () => {
      const aiLayer = makeMockAiLayer('{ "path": "/dashboard" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty string', async () => {
      const aiLayer = makeMockAiLayer('');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const aiLayer = {
        provider: {
          complete: async () => { throw new Error('Network error'); }
        }
      };
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null on timeout', async () => {
      const aiLayer = {
        provider: {
          complete: () => new Promise((resolve) => setTimeout(() => resolve('{ "url": "/dashboard" }'), 200))
        }
      };
      const config = { ai: { timeout: 50 } };
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, config);
      expect(result).toBeNull();
    });

    it('uses default timeout of 30000ms when config.ai.timeout is not set', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "/settings" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'settings', defaultTestCase, {});
      expect(result).toBe('/settings');
    });

    it('includes test case title and preconditions in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "url": "/dashboard" }';
          }
        }
      };
      await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(capturedPrompt).toContain('User navigates to dashboard');
      expect(capturedPrompt).toContain('User is logged in');
    });

    it('includes navigation target in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "url": "/admin/users" }';
          }
        }
      };
      await inferNavigationUrl(aiLayer, defaultContext, 'admin users page', defaultTestCase, defaultConfig);
      expect(capturedPrompt).toContain('admin users page');
    });

    it('calls provider.complete with temperature 0.2', async () => {
      let capturedOpts = null;
      const aiLayer = {
        provider: {
          complete: async (prompt, opts) => {
            capturedOpts = opts;
            return '{ "url": "/dashboard" }';
          }
        }
      };
      await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(capturedOpts).toEqual({ temperature: 0.2 });
    });

    it('handles AI response wrapped in markdown code blocks', async () => {
      const aiLayer = makeMockAiLayer('```json\n{ "url": "/reports" }\n```');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'reports', defaultTestCase, defaultConfig);
      expect(result).toBe('/reports');
    });

    it('handles null testCase gracefully', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "/home" }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'home', null, defaultConfig);
      expect(result).toBe('/home');
    });

    it('handles null context gracefully', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "/home" }');
      const result = await inferNavigationUrl(aiLayer, null, 'home', defaultTestCase, defaultConfig);
      expect(result).toBe('/home');
    });

    it('trims whitespace from the returned URL', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "  /dashboard  " }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBe('/dashboard');
    });

    it('rejects URL that is just whitespace', async () => {
      const aiLayer = makeMockAiLayer('{ "url": "   " }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when url field is not a string (number)', async () => {
      const aiLayer = makeMockAiLayer('{ "url": 42 }');
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI response is null/falsy from provider', async () => {
      const aiLayer = makeMockAiLayer(null);
      const result = await inferNavigationUrl(aiLayer, defaultContext, 'dashboard', defaultTestCase, defaultConfig);
      expect(result).toBeNull();
    });
  });

  describe('_parseNavigationUrlResponse', () => {
    it('returns URL starting with /', () => {
      expect(_parseNavigationUrlResponse('{ "url": "/dashboard" }')).toBe('/dashboard');
    });

    it('returns URL starting with http', () => {
      expect(_parseNavigationUrlResponse('{ "url": "http://example.com/page" }')).toBe('http://example.com/page');
    });

    it('returns URL starting with https', () => {
      expect(_parseNavigationUrlResponse('{ "url": "https://example.com/page" }')).toBe('https://example.com/page');
    });

    it('returns null for URL not starting with / or http', () => {
      expect(_parseNavigationUrlResponse('{ "url": "dashboard" }')).toBeNull();
      expect(_parseNavigationUrlResponse('{ "url": "ftp://server/path" }')).toBeNull();
      expect(_parseNavigationUrlResponse('{ "url": "www.example.com" }')).toBeNull();
    });

    it('returns null for empty url string', () => {
      expect(_parseNavigationUrlResponse('{ "url": "" }')).toBeNull();
    });

    it('returns null for null input', () => {
      expect(_parseNavigationUrlResponse(null)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_parseNavigationUrlResponse(123)).toBeNull();
      expect(_parseNavigationUrlResponse({})).toBeNull();
    });

    it('returns null for invalid JSON', () => {
      expect(_parseNavigationUrlResponse('not json')).toBeNull();
    });

    it('returns null when url field is missing', () => {
      expect(_parseNavigationUrlResponse('{ "path": "/dashboard" }')).toBeNull();
    });

    it('returns null when url field is not a string', () => {
      expect(_parseNavigationUrlResponse('{ "url": 123 }')).toBeNull();
      expect(_parseNavigationUrlResponse('{ "url": true }')).toBeNull();
      expect(_parseNavigationUrlResponse('{ "url": null }')).toBeNull();
    });

    it('trims whitespace from the URL', () => {
      expect(_parseNavigationUrlResponse('{ "url": "  /path  " }')).toBe('/path');
    });

    it('handles markdown code block wrapping', () => {
      expect(_parseNavigationUrlResponse('```json\n{ "url": "/admin" }\n```')).toBe('/admin');
    });
  });

  describe('inferValue', () => {
    function makeMockAiLayer(response) {
      return {
        provider: {
          complete: async () => response
        }
      };
    }

    const defaultConfig = { ai: { timeout: 5000, maxPromptChars: 4000 } };
    const defaultContext = { pageUrl: 'http://localhost:3000/register', description: 'Fill registration form', snapshot: [] };

    it('returns a concrete value when AI responds with valid JSON', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "john.doe@example.com" }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBe('john.doe@example.com');
    });

    it('returns a concrete value for a phone field', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "+1-555-123-4567" }');
      const result = await inferValue(aiLayer, defaultContext, 'phone', 'any phone number', defaultConfig);
      expect(result).toBe('+1-555-123-4567');
    });

    it('returns null when aiLayer is null', async () => {
      const result = await inferValue(null, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer.provider is null', async () => {
      const result = await inferValue({ provider: null }, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty string', async () => {
      const aiLayer = makeMockAiLayer('');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns invalid JSON', async () => {
      const aiLayer = makeMockAiLayer('not json at all');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns JSON without value field', async () => {
      const aiLayer = makeMockAiLayer('{ "result": "test@example.com" }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty value string', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "" }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns whitespace-only value', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "   " }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const aiLayer = {
        provider: {
          complete: async () => { throw new Error('Network error'); }
        }
      };
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null on timeout', async () => {
      const aiLayer = {
        provider: {
          complete: () => new Promise((resolve) => setTimeout(() => resolve('{ "value": "test@test.com" }'), 200))
        }
      };
      const config = { ai: { timeout: 50 } };
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', config);
      expect(result).toBeNull();
    });

    it('uses default timeout of 30000ms when config.ai.timeout is not set', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "jane@test.com" }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', {});
      expect(result).toBe('jane@test.com');
    });

    it('includes fieldKey and vagueValue in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "value": "test@test.com" }';
          }
        }
      };
      await inferValue(aiLayer, defaultContext, 'email_address', 'any valid email', defaultConfig);
      expect(capturedPrompt).toContain('email_address');
      expect(capturedPrompt).toContain('any valid email');
    });

    it('includes page URL in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "value": "John" }';
          }
        }
      };
      await inferValue(aiLayer, defaultContext, 'name', 'any name', defaultConfig);
      expect(capturedPrompt).toContain('http://localhost:3000/register');
    });

    it('calls provider.complete with temperature 0.3', async () => {
      let capturedOpts = null;
      const aiLayer = {
        provider: {
          complete: async (prompt, opts) => {
            capturedOpts = opts;
            return '{ "value": "test" }';
          }
        }
      };
      await inferValue(aiLayer, defaultContext, 'name', 'any name', defaultConfig);
      expect(capturedOpts).toEqual({ temperature: 0.3 });
    });

    it('handles AI response wrapped in markdown code blocks', async () => {
      const aiLayer = makeMockAiLayer('```json\n{ "value": "secure_password_123" }\n```');
      const result = await inferValue(aiLayer, defaultContext, 'password', 'valid password', defaultConfig);
      expect(result).toBe('secure_password_123');
    });

    it('trims whitespace from the returned value', async () => {
      const aiLayer = makeMockAiLayer('{ "value": "  trimmed@example.com  " }');
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBe('trimmed@example.com');
    });

    it('returns null when AI response is null from provider', async () => {
      const aiLayer = makeMockAiLayer(null);
      const result = await inferValue(aiLayer, defaultContext, 'email', 'valid email', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when value field is not a string (number)', async () => {
      const aiLayer = makeMockAiLayer('{ "value": 12345 }');
      const result = await inferValue(aiLayer, defaultContext, 'phone', 'any phone', defaultConfig);
      expect(result).toBeNull();
    });

    it('handles context with snapshot elements', async () => {
      let capturedPrompt = '';
      const contextWithSnapshot = {
        pageUrl: 'http://localhost:3000/form',
        description: 'Fill the form',
        snapshot: [
          { tag: 'input', id: 'email-input', type: 'email', placeholder: 'Enter your email', name: 'email' },
          { tag: 'input', id: 'phone-input', type: 'tel', placeholder: 'Phone number', name: 'phone' }
        ]
      };
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "value": "user@test.com" }';
          }
        }
      };
      const result = await inferValue(aiLayer, contextWithSnapshot, 'email', 'valid email', defaultConfig);
      expect(result).toBe('user@test.com');
      expect(capturedPrompt).toContain('email-input');
      expect(capturedPrompt).toContain('Enter your email');
    });
  });

  describe('_parseInferValueResponse', () => {
    it('parses valid response with string value', () => {
      expect(_parseInferValueResponse('{ "value": "john@example.com" }')).toBe('john@example.com');
    });

    it('trims whitespace from value', () => {
      expect(_parseInferValueResponse('{ "value": "  hello  " }')).toBe('hello');
    });

    it('returns null for null input', () => {
      expect(_parseInferValueResponse(null)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_parseInferValueResponse(123)).toBeNull();
      expect(_parseInferValueResponse({})).toBeNull();
    });

    it('returns null for invalid JSON', () => {
      expect(_parseInferValueResponse('not json')).toBeNull();
    });

    it('returns null when value is empty string', () => {
      expect(_parseInferValueResponse('{ "value": "" }')).toBeNull();
    });

    it('returns null when value is whitespace-only', () => {
      expect(_parseInferValueResponse('{ "value": "   " }')).toBeNull();
    });

    it('returns null when value field is missing', () => {
      expect(_parseInferValueResponse('{ "result": "test" }')).toBeNull();
    });

    it('returns null when value is not a string', () => {
      expect(_parseInferValueResponse('{ "value": 123 }')).toBeNull();
      expect(_parseInferValueResponse('{ "value": true }')).toBeNull();
      expect(_parseInferValueResponse('{ "value": null }')).toBeNull();
    });

    it('handles markdown code block wrapping', () => {
      expect(_parseInferValueResponse('```json\n{ "value": "test@mail.com" }\n```')).toBe('test@mail.com');
    });

    it('handles extra text around JSON', () => {
      expect(_parseInferValueResponse('Here is the result: { "value": "hello" }')).toBe('hello');
    });
  });

  describe('interpretStep', () => {
    function makeMockAiLayer(response) {
      return {
        provider: {
          complete: async () => response
        }
      };
    }

    const defaultConfig = { ai: { timeout: 5000, maxPromptChars: 4000 } };
    const defaultContext = {
      pageUrl: 'http://localhost:3000/dashboard',
      description: 'Click the submit button',
      snapshot: [{ tag: 'button', id: 'submit-btn', class: null, role: 'button', text: 'Submit', ariaLabel: null, placeholder: null, name: null, type: 'submit' }]
    };

    it('returns a valid InterpretedAction when AI responds with valid action and target', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#submit-btn", "value": null }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click the submit button', defaultConfig);
      expect(result).toEqual({ action: 'click', target: '#submit-btn', value: null });
    });

    it('returns action with value for fill actions', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "fill", "target": "#email-input", "value": "test@example.com" }');
      const result = await interpretStep(aiLayer, defaultContext, 'Enter email address', defaultConfig);
      expect(result).toEqual({ action: 'fill', target: '#email-input', value: 'test@example.com' });
    });

    it('normalizes action to lowercase', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "Click", "target": "#btn", "value": null }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('accepts all 10 valid action types', async () => {
      const validActions = ['click', 'fill', 'select', 'navigate', 'upload', 'hover', 'scroll', 'wait', 'verify', 'press'];
      for (const action of validActions) {
        const aiLayer = makeMockAiLayer(`{ "action": "${action}", "target": "#element", "value": null }`);
        const result = await interpretStep(aiLayer, defaultContext, `perform ${action}`, defaultConfig);
        expect(result).not.toBeNull();
        expect(result.action).toBe(action);
      }
    });

    it('returns null for unknown action types', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "doubleClick", "target": "#btn", "value": null }');
      const result = await interpretStep(aiLayer, defaultContext, 'Double click the button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when target is empty string', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "", "value": null }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click something', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when target is missing', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click" }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click something', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer is null', async () => {
      const result = await interpretStep(null, defaultContext, 'Click button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer.provider is null', async () => {
      const result = await interpretStep({ provider: null }, defaultContext, 'Click button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns invalid JSON', async () => {
      const aiLayer = makeMockAiLayer('this is not valid json at all');
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty string', async () => {
      const aiLayer = makeMockAiLayer('');
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const aiLayer = {
        provider: {
          complete: async () => { throw new Error('Provider error'); }
        }
      };
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null on timeout', async () => {
      const aiLayer = {
        provider: {
          complete: () => new Promise((resolve) => setTimeout(() => resolve('{ "action": "click", "target": "#btn", "value": null }'), 200))
        }
      };
      const config = { ai: { timeout: 50 } };
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', config);
      expect(result).toBeNull();
    });

    it('uses default timeout of 30000ms when config.ai.timeout is not set', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#btn", "value": null }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', {});
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('trims whitespace from target and value', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "fill", "target": "  #email  ", "value": "  test@test.com  " }');
      const result = await interpretStep(aiLayer, defaultContext, 'Fill email', defaultConfig);
      expect(result).toEqual({ action: 'fill', target: '#email', value: 'test@test.com' });
    });

    it('sets value to null when value is empty string', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#btn", "value": "" }');
      const result = await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('handles AI response wrapped in markdown code blocks', async () => {
      const aiLayer = makeMockAiLayer('```json\n{ "action": "hover", "target": "#menu", "value": null }\n```');
      const result = await interpretStep(aiLayer, defaultContext, 'Hover over menu', defaultConfig);
      expect(result).toEqual({ action: 'hover', target: '#menu', value: null });
    });

    it('calls provider.complete with temperature 0.2', async () => {
      let capturedOpts = null;
      const aiLayer = {
        provider: {
          complete: async (prompt, opts) => {
            capturedOpts = opts;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await interpretStep(aiLayer, defaultContext, 'Click button', defaultConfig);
      expect(capturedOpts).toEqual({ temperature: 0.2 });
    });

    it('includes raw step text, page URL, and snapshot in prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await interpretStep(aiLayer, defaultContext, 'Click the submit button', defaultConfig);
      expect(capturedPrompt).toContain('Click the submit button');
      expect(capturedPrompt).toContain('http://localhost:3000/dashboard');
      expect(capturedPrompt).toContain('submit-btn');
    });

    it('respects maxPromptChars config', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      const config = { ai: { timeout: 5000, maxPromptChars: 500 } };
      const largeContext = {
        pageUrl: 'http://localhost:3000/page',
        description: 'A test step',
        snapshot: Array.from({ length: 50 }, (_, i) => ({ tag: 'div', id: `el-${i}`, class: null, role: null, text: 'Some long text content', ariaLabel: null, placeholder: null, name: null, type: null }))
      };
      await interpretStep(aiLayer, largeContext, 'Do something', config);
      expect(capturedPrompt.length).toBeLessThanOrEqual(500);
    });
  });

  describe('_parseInterpretStepResponse', () => {
    it('parses valid response with known action', () => {
      const result = _parseInterpretStepResponse('{ "action": "click", "target": "#submit-btn", "value": null }');
      expect(result).toEqual({ action: 'click', target: '#submit-btn', value: null });
    });

    it('parses response with value', () => {
      const result = _parseInterpretStepResponse('{ "action": "fill", "target": "#email", "value": "test@test.com" }');
      expect(result).toEqual({ action: 'fill', target: '#email', value: 'test@test.com' });
    });

    it('normalizes action to lowercase', () => {
      const result = _parseInterpretStepResponse('{ "action": "CLICK", "target": "#btn", "value": null }');
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('returns null for unknown action', () => {
      expect(_parseInterpretStepResponse('{ "action": "rightClick", "target": "#btn", "value": null }')).toBeNull();
      expect(_parseInterpretStepResponse('{ "action": "drag", "target": "#element", "value": null }')).toBeNull();
    });

    it('returns null for empty target', () => {
      expect(_parseInterpretStepResponse('{ "action": "click", "target": "", "value": null }')).toBeNull();
    });

    it('returns null for whitespace-only target', () => {
      expect(_parseInterpretStepResponse('{ "action": "click", "target": "   ", "value": null }')).toBeNull();
    });

    it('returns null for missing target field', () => {
      expect(_parseInterpretStepResponse('{ "action": "click" }')).toBeNull();
    });

    it('returns null for null input', () => {
      expect(_parseInterpretStepResponse(null)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_parseInterpretStepResponse(42)).toBeNull();
      expect(_parseInterpretStepResponse({})).toBeNull();
    });

    it('returns null for invalid JSON', () => {
      expect(_parseInterpretStepResponse('not json')).toBeNull();
    });

    it('returns null when action is missing', () => {
      expect(_parseInterpretStepResponse('{ "target": "#btn", "value": null }')).toBeNull();
    });

    it('returns null when action is not a string', () => {
      expect(_parseInterpretStepResponse('{ "action": 123, "target": "#btn", "value": null }')).toBeNull();
    });

    it('treats empty value as null', () => {
      const result = _parseInterpretStepResponse('{ "action": "click", "target": "#btn", "value": "" }');
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('handles markdown code block wrapping', () => {
      const result = _parseInterpretStepResponse('```json\n{ "action": "scroll", "target": "window", "value": null }\n```');
      expect(result).toEqual({ action: 'scroll', target: 'window', value: null });
    });
  });

  describe('_extractJsonString', () => {
    it('extracts JSON starting with {', () => {
      expect(_extractJsonString('{ "key": "value" }')).toBe('{ "key": "value" }');
    });

    it('extracts JSON from markdown code block', () => {
      expect(_extractJsonString('```json\n{ "key": "value" }\n```')).toBe('{ "key": "value" }');
    });

    it('extracts JSON embedded in text', () => {
      const result = _extractJsonString('Here is the result: { "action": "click", "target": "#btn" }');
      expect(result).toContain('"action": "click"');
    });

    it('returns null for null input', () => {
      expect(_extractJsonString(null)).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(_extractJsonString('')).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_extractJsonString(123)).toBeNull();
    });

    it('returns null for text without JSON', () => {
      expect(_extractJsonString('just plain text without any braces')).toBeNull();
    });

    it('handles nested braces correctly', () => {
      const json = '{ "outer": { "inner": "value" } }';
      const result = _extractJsonString(json);
      expect(JSON.parse(result)).toEqual({ outer: { inner: 'value' } });
    });
  });

  describe('suggestRecovery', () => {
    function makeMockAiLayer(response) {
      return {
        provider: {
          complete: async () => response
        }
      };
    }

    const defaultConfig = { ai: { timeout: 5000, maxPromptChars: 4000 } };
    const defaultContext = {
      pageUrl: 'http://localhost:3000/form',
      description: 'Fill the registration form',
      snapshot: [
        { tag: 'button', id: 'submit-btn', class: null, role: 'button', text: 'Submit', ariaLabel: null, placeholder: null, name: null, type: 'submit' },
        { tag: 'button', id: 'alt-submit', class: null, role: 'button', text: 'Save', ariaLabel: null, placeholder: null, name: null, type: 'button' }
      ]
    };
    const defaultFailedStep = { action: 'click', target: '#submit-btn', value: null, raw: 'Click Submit button' };

    it('returns a valid corrective action when AI responds correctly', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#alt-submit", "value": null }');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Element not found: #submit-btn', defaultConfig);
      expect(result).toEqual({ action: 'click', target: '#alt-submit', value: null });
    });

    it('returns corrective action with a different action type', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "hover", "target": "#menu-toggle", "value": null }');
      const failedStep = { action: 'click', target: '#menu-toggle', value: null, raw: 'Click menu toggle' };
      const result = await suggestRecovery(aiLayer, defaultContext, failedStep, 'Element is not visible', defaultConfig);
      expect(result).toEqual({ action: 'hover', target: '#menu-toggle', value: null });
    });

    it('returns corrective action with a value', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "fill", "target": "[name=email]", "value": "user@test.com" }');
      const failedStep = { action: 'fill', target: '#email', value: 'user@test.com', raw: 'Enter email' };
      const result = await suggestRecovery(aiLayer, defaultContext, failedStep, 'Element not found: #email', defaultConfig);
      expect(result).toEqual({ action: 'fill', target: '[name=email]', value: 'user@test.com' });
    });

    it('returns null when aiLayer is null', async () => {
      const result = await suggestRecovery(null, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when aiLayer.provider is null', async () => {
      const result = await suggestRecovery({ provider: null }, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns an invalid action type', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "doubleClick", "target": "#btn", "value": null }');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty target', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "", "value": null }');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns invalid JSON', async () => {
      const aiLayer = makeMockAiLayer('not valid json');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty string', async () => {
      const aiLayer = makeMockAiLayer('');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const aiLayer = {
        provider: {
          complete: async () => { throw new Error('Provider error'); }
        }
      };
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });

    it('returns null on timeout', async () => {
      const aiLayer = {
        provider: {
          complete: () => new Promise((resolve) => setTimeout(() => resolve('{ "action": "click", "target": "#btn", "value": null }'), 200))
        }
      };
      const config = { ai: { timeout: 50 } };
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', config);
      expect(result).toBeNull();
    });

    it('uses default timeout of 30000ms when config.ai.timeout is not set', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#other-btn", "value": null }');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', {});
      expect(result).toEqual({ action: 'click', target: '#other-btn', value: null });
    });

    it('includes error message in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Element not found: #submit-btn', defaultConfig);
      expect(capturedPrompt).toContain('Element not found: #submit-btn');
    });

    it('includes failed step action and target in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error occurred', defaultConfig);
      expect(capturedPrompt).toContain('Action: click');
      expect(capturedPrompt).toContain('Target: #submit-btn');
    });

    it('includes failed step raw text in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(capturedPrompt).toContain('Click Submit button');
    });

    it('includes DOM snapshot elements in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#alt-submit", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(capturedPrompt).toContain('submit-btn');
      expect(capturedPrompt).toContain('alt-submit');
    });

    it('includes page URL in the prompt', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(capturedPrompt).toContain('http://localhost:3000/form');
    });

    it('calls provider.complete with temperature 0.3', async () => {
      let capturedOpts = null;
      const aiLayer = {
        provider: {
          complete: async (prompt, opts) => {
            capturedOpts = opts;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(capturedOpts).toEqual({ temperature: 0.3 });
    });

    it('handles AI response wrapped in markdown code blocks', async () => {
      const aiLayer = makeMockAiLayer('```json\n{ "action": "scroll", "target": "window", "value": null }\n```');
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toEqual({ action: 'scroll', target: 'window', value: null });
    });

    it('respects maxPromptChars config', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "click", "target": "#btn", "value": null }';
          }
        }
      };
      const contextWithLargeSnapshot = {
        pageUrl: 'http://localhost:3000/form',
        description: 'Fill form',
        snapshot: Array.from({ length: 100 }, (_, i) => ({
          tag: 'div', id: `el-${i}`, class: null, role: null,
          text: 'Some content here', ariaLabel: null, placeholder: null, name: null, type: null
        }))
      };
      const config = { ai: { timeout: 5000, maxPromptChars: 800 } };
      await suggestRecovery(aiLayer, contextWithLargeSnapshot, defaultFailedStep, 'Element not found', config);
      expect(capturedPrompt.length).toBeLessThanOrEqual(800);
    });

    it('handles null values in failedStep gracefully', async () => {
      const aiLayer = makeMockAiLayer('{ "action": "click", "target": "#btn", "value": null }');
      const failedStep = { action: null, target: null, value: null, raw: null };
      const result = await suggestRecovery(aiLayer, defaultContext, failedStep, 'Error', defaultConfig);
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('includes failedStep value in prompt when present', async () => {
      let capturedPrompt = '';
      const aiLayer = {
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return '{ "action": "fill", "target": "#field", "value": "test" }';
          }
        }
      };
      const failedStep = { action: 'fill', target: '#email', value: 'user@test.com', raw: 'Enter email user@test.com' };
      await suggestRecovery(aiLayer, defaultContext, failedStep, 'Element not found', defaultConfig);
      expect(capturedPrompt).toContain('Value: user@test.com');
    });

    it('returns null when AI response is null from provider', async () => {
      const aiLayer = makeMockAiLayer(null);
      const result = await suggestRecovery(aiLayer, defaultContext, defaultFailedStep, 'Error', defaultConfig);
      expect(result).toBeNull();
    });
  });

  describe('_parseRecoveryResponse', () => {
    it('parses valid response with known action', () => {
      const result = _parseRecoveryResponse('{ "action": "click", "target": "#alt-btn", "value": null }');
      expect(result).toEqual({ action: 'click', target: '#alt-btn', value: null });
    });

    it('parses response with value', () => {
      const result = _parseRecoveryResponse('{ "action": "fill", "target": "[name=email]", "value": "user@test.com" }');
      expect(result).toEqual({ action: 'fill', target: '[name=email]', value: 'user@test.com' });
    });

    it('normalizes action to lowercase', () => {
      const result = _parseRecoveryResponse('{ "action": "CLICK", "target": "#btn", "value": null }');
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('returns null for unknown action', () => {
      expect(_parseRecoveryResponse('{ "action": "doubleClick", "target": "#btn", "value": null }')).toBeNull();
    });

    it('returns null for empty target', () => {
      expect(_parseRecoveryResponse('{ "action": "click", "target": "", "value": null }')).toBeNull();
    });

    it('returns null for whitespace-only target', () => {
      expect(_parseRecoveryResponse('{ "action": "click", "target": "   ", "value": null }')).toBeNull();
    });

    it('returns null for missing target field', () => {
      expect(_parseRecoveryResponse('{ "action": "click" }')).toBeNull();
    });

    it('returns null for null input', () => {
      expect(_parseRecoveryResponse(null)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_parseRecoveryResponse(42)).toBeNull();
      expect(_parseRecoveryResponse({})).toBeNull();
    });

    it('returns null for invalid JSON', () => {
      expect(_parseRecoveryResponse('not json at all')).toBeNull();
    });

    it('treats empty value as null', () => {
      const result = _parseRecoveryResponse('{ "action": "click", "target": "#btn", "value": "" }');
      expect(result).toEqual({ action: 'click', target: '#btn', value: null });
    });

    it('handles markdown code block wrapping', () => {
      const result = _parseRecoveryResponse('```json\n{ "action": "wait", "target": "#loader", "value": null }\n```');
      expect(result).toEqual({ action: 'wait', target: '#loader', value: null });
    });

    it('accepts all 10 valid action types', () => {
      const validActions = ['click', 'fill', 'select', 'navigate', 'upload', 'hover', 'scroll', 'wait', 'verify', 'press'];
      for (const action of validActions) {
        const result = _parseRecoveryResponse(`{ "action": "${action}", "target": "#element", "value": null }`);
        expect(result).not.toBeNull();
        expect(result.action).toBe(action);
      }
    });
  });
});
