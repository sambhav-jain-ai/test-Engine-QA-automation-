'use strict';

const {
  resolveElement,
  clearCache,
  getCacheSize,
  _buildPrompt,
  _extractSelector,
  _resolverCache
} = require('./aiElementResolver');

// ─── Mock Helpers ────────────────────────────────────────────────────────────

function createMockPage({ url = 'http://localhost:3000/dashboard', elements = [], evaluateResult = null } = {}) {
  const mockElements = elements;
  return {
    url: () => url,
    evaluate: async (fn) => {
      // Return the pre-configured snapshot result
      if (evaluateResult !== null) return evaluateResult;
      return mockElements;
    },
    $: async (selector) => {
      // Simulate that selector matches if it's in the "valid" set
      if (!selector || typeof selector !== 'string') return null;
      // By default, simulate all selectors match
      return { tagName: 'BUTTON' };
    }
  };
}

function createMockAiLayer({ enabled = true, response = null, shouldThrow = false } = {}) {
  return {
    enabled,
    provider: enabled ? {
      complete: async (prompt, options) => {
        if (shouldThrow) throw new Error('AI provider error');
        return {
          success: response !== null,
          text: response,
          error: response === null ? 'No response' : null
        };
      }
    } : null
  };
}

describe('aiElementResolver', () => {
  beforeEach(() => {
    clearCache();
  });

  describe('resolveElement', () => {
    // 5.1 Exports resolveElement returning CSS selector or null
    it('returns a CSS selector when AI resolves successfully', async () => {
      const page = createMockPage({
        evaluateResult: [
          { tag: 'button', id: 'register-btn', class: 'btn-primary', role: 'button', text: 'Register', ariaLabel: null, placeholder: null, name: null, type: 'submit' }
        ]
      });
      const aiLayer = createMockAiLayer({ response: '#register-btn' });

      const result = await resolveElement({ page, description: 'Register button', aiLayer });
      expect(result).toBe('#register-btn');
    });

    it('returns null when description is empty', async () => {
      const page = createMockPage();
      const aiLayer = createMockAiLayer({ response: '#btn' });

      const result = await resolveElement({ page, description: '', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when page is null', async () => {
      const aiLayer = createMockAiLayer({ response: '#btn' });
      const result = await resolveElement({ page: null, description: 'button', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when aiLayer is null', async () => {
      const page = createMockPage();
      const result = await resolveElement({ page, description: 'button', aiLayer: null });
      expect(result).toBeNull();
    });

    // 5.2 Takes a minimal DOM snapshot (visible elements up to 100)
    it('sends DOM snapshot to AI via prompt', async () => {
      let capturedPrompt = null;
      const page = createMockPage({
        evaluateResult: [
          { tag: 'button', id: 'submit', class: 'btn', role: 'button', text: 'Submit', ariaLabel: null, placeholder: null, name: null, type: 'submit' },
          { tag: 'input', id: 'email', class: 'form-control', role: null, text: null, ariaLabel: null, placeholder: 'Enter email', name: 'email', type: 'email' }
        ]
      });
      const aiLayer = {
        enabled: true,
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return { success: true, text: '#submit' };
          }
        }
      };

      await resolveElement({ page, description: 'Submit button', aiLayer });

      expect(capturedPrompt).toContain('<button>');
      expect(capturedPrompt).toContain('id="submit"');
      expect(capturedPrompt).toContain('<input>');
      expect(capturedPrompt).toContain('placeholder="Enter email"');
      expect(capturedPrompt).toContain('Submit button');
    });

    // 5.3 Sends snapshot + description to AI with prompt asking for CSS selector
    it('includes the element description in the AI prompt', async () => {
      let capturedPrompt = null;
      const page = createMockPage({
        evaluateResult: [
          { tag: 'a', id: null, class: 'nav-link', role: null, text: 'Home', ariaLabel: null, placeholder: null, name: null, type: null }
        ]
      });
      const aiLayer = {
        enabled: true,
        provider: {
          complete: async (prompt) => {
            capturedPrompt = prompt;
            return { success: true, text: '.nav-link' };
          }
        }
      };

      await resolveElement({ page, description: 'Home navigation link', aiLayer });

      expect(capturedPrompt).toContain('Home navigation link');
      expect(capturedPrompt).toContain('CSS selector');
    });

    // 5.4 Validates returned selector exists on page before returning
    it('returns null when selector does not match any element on page', async () => {
      const page = {
        url: () => 'http://localhost/page',
        evaluate: async () => [
          { tag: 'div', id: 'content', class: null, role: null, text: 'Hello', ariaLabel: null, placeholder: null, name: null, type: null }
        ],
        $: async (selector) => null // Nothing matches
      };
      const aiLayer = createMockAiLayer({ response: '#nonexistent-element' });

      const result = await resolveElement({ page, description: 'Missing element', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when page.$ throws (invalid selector syntax)', async () => {
      const page = {
        url: () => 'http://localhost/page',
        evaluate: async () => [
          { tag: 'div', id: 'x', class: null, role: null, text: 'X', ariaLabel: null, placeholder: null, name: null, type: null }
        ],
        $: async () => { throw new Error('Invalid selector'); }
      };
      const aiLayer = createMockAiLayer({ response: '[invalid[[[' });

      const result = await resolveElement({ page, description: 'Something', aiLayer });
      // extractSelector would reject this pattern, but even if it got through page.$ would throw
      expect(result).toBeNull();
    });

    // 5.5 Returns null if AI is unavailable, returns invalid selector, or element not found
    it('returns null when AI is disabled', async () => {
      const page = createMockPage({
        evaluateResult: [{ tag: 'button', id: 'btn', class: null, role: null, text: 'Click', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = createMockAiLayer({ enabled: false });

      const result = await resolveElement({ page, description: 'Click button', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when AI provider throws an error', async () => {
      const page = createMockPage({
        evaluateResult: [{ tag: 'button', id: 'btn', class: null, role: null, text: 'Click', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = createMockAiLayer({ enabled: true, shouldThrow: true });

      const result = await resolveElement({ page, description: 'Click button', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when AI returns "null" string', async () => {
      const page = createMockPage({
        evaluateResult: [{ tag: 'button', id: 'btn', class: null, role: null, text: 'Click', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = createMockAiLayer({ response: 'null' });

      const result = await resolveElement({ page, description: 'Click button', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty response', async () => {
      const page = createMockPage({
        evaluateResult: [{ tag: 'button', id: 'btn', class: null, role: null, text: 'Click', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = createMockAiLayer({ response: '' });

      const result = await resolveElement({ page, description: 'Click button', aiLayer });
      expect(result).toBeNull();
    });

    it('returns null when snapshot is empty (no elements on page)', async () => {
      const page = createMockPage({ evaluateResult: [] });
      const aiLayer = createMockAiLayer({ response: '#btn' });

      const result = await resolveElement({ page, description: 'Button', aiLayer });
      expect(result).toBeNull();
    });

    // 5.6 Cache keyed by page URL + description
    it('caches successful resolutions and returns from cache on second call', async () => {
      let callCount = 0;
      const page = createMockPage({
        url: 'http://localhost:3000/login',
        evaluateResult: [{ tag: 'button', id: 'login-btn', class: null, role: null, text: 'Login', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = {
        enabled: true,
        provider: {
          complete: async () => {
            callCount++;
            return { success: true, text: '#login-btn' };
          }
        }
      };

      const result1 = await resolveElement({ page, description: 'Login button', aiLayer });
      const result2 = await resolveElement({ page, description: 'Login button', aiLayer });

      expect(result1).toBe('#login-btn');
      expect(result2).toBe('#login-btn');
      expect(callCount).toBe(1); // Only one AI call made
      expect(getCacheSize()).toBe(1);
    });

    it('uses separate cache entries for different descriptions on same page', async () => {
      let callCount = 0;
      const page = createMockPage({
        url: 'http://localhost:3000/form',
        evaluateResult: [
          { tag: 'button', id: 'submit', class: null, role: null, text: 'Submit', ariaLabel: null, placeholder: null, name: null, type: null },
          { tag: 'button', id: 'cancel', class: null, role: null, text: 'Cancel', ariaLabel: null, placeholder: null, name: null, type: null }
        ]
      });
      const aiLayer = {
        enabled: true,
        provider: {
          complete: async (prompt) => {
            callCount++;
            // Check which description was asked about
            if (prompt.includes('"Submit button"')) return { success: true, text: '#submit' };
            return { success: true, text: '#cancel' };
          }
        }
      };

      const result1 = await resolveElement({ page, description: 'Submit button', aiLayer });
      const result2 = await resolveElement({ page, description: 'Cancel button', aiLayer });

      expect(result1).toBe('#submit');
      expect(result2).toBe('#cancel');
      expect(callCount).toBe(2);
      expect(getCacheSize()).toBe(2);
    });

    it('uses separate cache entries for same description on different pages', async () => {
      let callCount = 0;
      const makePage = (url) => ({
        url: () => url,
        evaluate: async () => [
          { tag: 'button', id: 'btn', class: null, role: null, text: 'Go', ariaLabel: null, placeholder: null, name: null, type: null }
        ],
        $: async () => ({ tagName: 'BUTTON' })
      });

      const aiLayer = {
        enabled: true,
        provider: {
          complete: async () => {
            callCount++;
            return { success: true, text: '#btn' };
          }
        }
      };

      const result1 = await resolveElement({ page: makePage('http://localhost/page1'), description: 'Go', aiLayer });
      const result2 = await resolveElement({ page: makePage('http://localhost/page2'), description: 'Go', aiLayer });

      expect(result1).toBe('#btn');
      expect(result2).toBe('#btn');
      expect(callCount).toBe(2); // Different URLs → different cache keys
    });
  });

  describe('_extractSelector', () => {
    it('returns trimmed selector from clean response', () => {
      expect(_extractSelector('#my-button')).toBe('#my-button');
    });

    it('strips surrounding double quotes', () => {
      expect(_extractSelector('"#my-button"')).toBe('#my-button');
    });

    it('strips surrounding single quotes', () => {
      expect(_extractSelector("'.my-class'")).toBe('.my-class');
    });

    it('strips backticks (markdown formatting)', () => {
      expect(_extractSelector('`#submit-btn`')).toBe('#submit-btn');
    });

    it('returns null for "null" text', () => {
      expect(_extractSelector('null')).toBeNull();
      expect(_extractSelector('NULL')).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(_extractSelector('')).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(_extractSelector(null)).toBeNull();
      expect(_extractSelector(undefined)).toBeNull();
      expect(_extractSelector(123)).toBeNull();
    });

    it('returns null for text not starting with valid CSS chars', () => {
      expect(_extractSelector('The selector is #btn')).toBeNull();
    });

    it('returns null for overly long responses (>200 chars)', () => {
      const longSelector = '#' + 'a'.repeat(250);
      expect(_extractSelector(longSelector)).toBeNull();
    });

    it('accepts various valid CSS selector formats', () => {
      expect(_extractSelector('#id')).toBe('#id');
      expect(_extractSelector('.class-name')).toBe('.class-name');
      expect(_extractSelector('[data-testid="x"]')).toBe('[data-testid="x"]');
      expect(_extractSelector('button.primary')).toBe('button.primary');
      expect(_extractSelector('div > span.label')).toBe('div > span.label');
      expect(_extractSelector('*[role="button"]')).toBe('*[role="button"]');
      expect(_extractSelector(':first-child')).toBe(':first-child');
    });
  });

  describe('_buildPrompt', () => {
    it('includes the description in the prompt', () => {
      const prompt = _buildPrompt([], 'Register button');
      expect(prompt).toContain('Register button');
    });

    it('includes element details from snapshot', () => {
      const snapshot = [
        { tag: 'button', id: 'reg', class: 'btn', role: 'button', text: 'Register', ariaLabel: null, placeholder: null, name: null, type: 'submit' }
      ];
      const prompt = _buildPrompt(snapshot, 'Register button');
      expect(prompt).toContain('<button>');
      expect(prompt).toContain('id="reg"');
      expect(prompt).toContain('class="btn"');
      expect(prompt).toContain('role="button"');
      expect(prompt).toContain('text="Register"');
      expect(prompt).toContain('type="submit"');
    });

    it('omits null fields from element lines', () => {
      const snapshot = [
        { tag: 'div', id: null, class: null, role: null, text: 'Hello', ariaLabel: null, placeholder: null, name: null, type: null }
      ];
      const prompt = _buildPrompt(snapshot, 'test');
      expect(prompt).not.toContain('id=');
      expect(prompt).not.toContain('class=');
      expect(prompt).not.toContain('role=');
      expect(prompt).toContain('text="Hello"');
    });

    it('asks for a CSS selector in the prompt', () => {
      const prompt = _buildPrompt([], 'any element');
      expect(prompt).toContain('CSS selector');
    });
  });

  describe('clearCache', () => {
    it('resets the cache to empty', async () => {
      const page = createMockPage({
        evaluateResult: [{ tag: 'button', id: 'btn', class: null, role: null, text: 'X', ariaLabel: null, placeholder: null, name: null, type: null }]
      });
      const aiLayer = createMockAiLayer({ response: '#btn' });

      await resolveElement({ page, description: 'X button', aiLayer });
      expect(getCacheSize()).toBe(1);

      clearCache();
      expect(getCacheSize()).toBe(0);
    });
  });
});
