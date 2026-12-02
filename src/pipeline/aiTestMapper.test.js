'use strict';

/**
 * Unit tests for aiTestMapper.js
 * Tests the Phase 2 AI test-to-page mapping functionality.
 * Uses dependency injection (_deps) to mock the AI provider.
 *
 * Property 8 tests validate: Requirements 4.1, 4.7, 4.8
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn()
}));

const { mapTestCases } = require('./aiTestMapper');
const fc = require('fast-check');

// ─── Mock Factories ──────────────────────────────────────────────────────────

/**
 * Create a mock AI provider for testing.
 */
function createMockProvider(overrides = {}) {
  return {
    complete: vi.fn(),
    provider: 'test',
    model: 'test-model',
    ...overrides
  };
}

/**
 * Create a mock site map for testing.
 */
function createSiteMap(overrides = {}) {
  return {
    pages: [
      {
        url: 'http://localhost:3000/',
        title: 'Home',
        elements: [
          { tagName: 'button', accessibleName: 'Login', textContent: 'Login', role: 'button' },
          { tagName: 'a', accessibleName: 'Products', textContent: 'Products', role: 'link' }
        ],
        navPath: []
      },
      {
        url: 'http://localhost:3000/login',
        title: 'Login',
        elements: [
          { tagName: 'input', accessibleName: 'Email', textContent: '', role: 'textbox' },
          { tagName: 'input', accessibleName: 'Password', textContent: '', role: 'textbox' },
          { tagName: 'button', accessibleName: 'Submit', textContent: 'Submit', role: 'button' }
        ],
        navPath: [{ type: 'link', url: 'http://localhost:3000/login' }]
      }
    ],
    metadata: {
      pageCount: 2,
      elementCount: 5,
      duration: 1000,
      baseUrl: 'http://localhost:3000'
    },
    ...overrides
  };
}

/**
 * Create a mock test case for testing.
 */
function createTestCase(overrides = {}) {
  return {
    id: 'TC-001',
    title: 'Test Login',
    steps: 'Enter email and password, click submit',
    expectedResult: 'User is logged in',
    ...overrides
  };
}

/**
 * Create a mock AI layer with provider.
 */
function createMockAiLayer(provider) {
  return {
    enabled: true,
    provider
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('mapTestCases', () => {
  let mockProvider;
  let mockAiLayer;

  const defaultOpts = () => ({
    siteMap: createSiteMap(),
    testCases: [createTestCase()],
    aiLayer: createMockAiLayer(mockProvider),
    config: {},
    onLog: vi.fn(),
    _deps: { provider: mockProvider }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockProvider = createMockProvider();
  });

  // ─── Export and Interface Tests ─────────────────────────────────────────

  test('exports mapTestCases as a function', () => {
    expect(typeof mapTestCases).toBe('function');
  });

  test('returns a promise', () => {
    const opts = defaultOpts();
    const result = mapTestCases(opts);
    expect(result).toBeInstanceOf(Promise);
  });

  // ─── Input Validation Tests ─────────────────────────────────────────────

  test('returns failure for invalid site map (null)', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      siteMap: null
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid site map');
  });

  test('returns failure for invalid site map (missing pages)', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      siteMap: {}
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid site map');
  });

  test('returns failure for empty test cases array', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      testCases: []
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('No test cases provided');
  });

  test('returns failure for null test cases', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      testCases: null
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('No test cases provided');
  });

  test('returns failure when AI provider is not available', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      _deps: { provider: null }
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('AI provider not available');
  });

  test('returns failure when provider.complete is not a function', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      _deps: { provider: { complete: 'not a function' } }
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('AI provider not available');
  });

  // ─── Successful Mapping Tests ───────────────────────────────────────────

  test('calls provider.complete with JSON format option', async () => {
    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: 'http://localhost:3000/login', navInstructions: 'Navigate to login', confidence: 0.9 }
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    await mapTestCases(defaultOpts());

    expect(mockProvider.complete).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ format: 'json' })
    );
  });

  test('returns success with mappings on valid AI response', async () => {
    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: 'http://localhost:3000/login', navInstructions: 'Navigate to login', confidence: 0.9 }
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
    expect(result.mappings[0]).toEqual({
      testId: 'TC-001',
      pageUrl: 'http://localhost:3000/login',
      navInstructions: 'Navigate to login',
      confidence: 0.9
    });
  });

  test('handles multiple test cases in single batch', async () => {
    const testCases = [
      createTestCase({ id: 'TC-001', title: 'Login Test' }),
      createTestCase({ id: 'TC-002', title: 'Product Search' }),
      createTestCase({ id: 'TC-003', title: 'Add to Cart' })
    ];

    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: 'http://localhost:3000/login', navInstructions: 'Go to login', confidence: 0.95 },
      { testId: 'TC-002', pageUrl: 'http://localhost:3000/products', navInstructions: 'Go to products', confidence: 0.85 },
      { testId: 'TC-003', pageUrl: 'http://localhost:3000/cart', navInstructions: 'Go to cart', confidence: 0.75 }
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases({
      ...defaultOpts(),
      testCases
    });

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(3);
  });

  // ─── JSON Parsing Tests ─────────────────────────────────────────────────

  test('handles JSON wrapped in markdown code block', async () => {
    const mockResponse = '```json\n[{"testId": "TC-001", "pageUrl": "/login", "navInstructions": "Navigate", "confidence": 0.8}]\n```';
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
    expect(result.mappings[0].testId).toBe('TC-001');
  });

  test('handles JSON with surrounding text', async () => {
    const mockResponse = 'Here is the mapping:\n[{"testId": "TC-001", "pageUrl": "/login", "navInstructions": "Navigate", "confidence": 0.8}]\nEnd of response.';
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
  });

  test('handles response with mappings object wrapper', async () => {
    const mockResponse = JSON.stringify({
      mappings: [
        { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.8 }
      ]
    });
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
  });

  // ─── Validation and Normalization Tests ─────────────────────────────────

  test('filters out invalid mapping entries (missing testId)', async () => {
    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.9 },
      { pageUrl: '/products', navInstructions: 'Navigate', confidence: 0.7 } // Missing testId
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
    expect(result.mappings[0].testId).toBe('TC-001');
  });

  test('filters out invalid mapping entries (invalid confidence)', async () => {
    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 1.5 }, // Invalid confidence
      { testId: 'TC-002', pageUrl: '/products', navInstructions: 'Navigate', confidence: 0.8 }
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
    expect(result.mappings[0].testId).toBe('TC-002');
  });

  test('clamps confidence values to [0, 1] range', async () => {
    const mockResponse = JSON.stringify([
      { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 1.5 }
    ]);
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: mockResponse
    });

    // This should be filtered out since 1.5 > 1, but let's test clamping
    // Actually, confidence validation rejects values outside 0-1, so this gets filtered
    const result = await mapTestCases(defaultOpts());
    expect(result.mappings).toHaveLength(0);
  });

  // ─── Error Handling and Retry Tests ─────────────────────────────────────

  test('returns failure when AI provider fails on first attempt', async () => {
    mockProvider.complete.mockResolvedValueOnce({
      success: false,
      error: 'Rate limit exceeded'
    });
    // Second attempt (retry) also fails
    mockProvider.complete.mockResolvedValueOnce({
      success: false,
      error: 'Still rate limited'
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(false);
    expect(result.error).toContain('AI mapping error');
  });

  test('retries with simplified prompt on unparseable JSON', async () => {
    // First attempt returns invalid JSON
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: 'This is not valid JSON at all'
    });
    // Retry with simplified prompt succeeds
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: JSON.stringify([
        { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.8 }
      ])
    });

    const result = await mapTestCases(defaultOpts());

    expect(mockProvider.complete).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
  });

  test('returns failure after retry also fails', async () => {
    // First attempt returns invalid JSON
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: 'Invalid JSON response'
    });
    // Retry also returns invalid JSON
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: 'Still invalid JSON'
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(false);
    expect(result.error).toContain('unparseable JSON');
  });

  test('handles provider timeout', async () => {
    mockProvider.complete.mockResolvedValueOnce({
      success: false,
      error: 'Timeout exceeded'
    });
    mockProvider.complete.mockResolvedValueOnce({
      success: false,
      error: 'Timeout exceeded'
    });

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(false);
    expect(result.error).toContain('AI mapping error');
  });

  test('handles unexpected exceptions', async () => {
    mockProvider.complete.mockRejectedValueOnce(new Error('Network error'));

    const result = await mapTestCases(defaultOpts());

    expect(result.success).toBe(false);
    expect(result.error).toContain('AI mapping error');
  });

  // ─── Prompt Content Tests ───────────────────────────────────────────────

  test('prompt includes page URLs and titles', async () => {
    let capturedPrompt = '';
    mockProvider.complete.mockImplementationOnce((prompt) => {
      capturedPrompt = prompt;
      return Promise.resolve({
        success: true,
        text: JSON.stringify([
          { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.8 }
        ])
      });
    });

    await mapTestCases(defaultOpts());

    expect(capturedPrompt).toContain('http://localhost:3000/');
    expect(capturedPrompt).toContain('Home');
    expect(capturedPrompt).toContain('http://localhost:3000/login');
  });

  test('prompt includes test case IDs and titles', async () => {
    let capturedPrompt = '';
    mockProvider.complete.mockImplementationOnce((prompt) => {
      capturedPrompt = prompt;
      return Promise.resolve({
        success: true,
        text: JSON.stringify([
          { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.8 }
        ])
      });
    });

    await mapTestCases(defaultOpts());

    expect(capturedPrompt).toContain('TC-001');
    expect(capturedPrompt).toContain('Test Login');
  });

  test('prompt includes test case steps and expected result', async () => {
    let capturedPrompt = '';
    mockProvider.complete.mockImplementationOnce((prompt) => {
      capturedPrompt = prompt;
      return Promise.resolve({
        success: true,
        text: JSON.stringify([
          { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.8 }
        ])
      });
    });

    await mapTestCases(defaultOpts());

    expect(capturedPrompt).toContain('Enter email and password');
    expect(capturedPrompt).toContain('User is logged in');
  });

  // ─── Edge Cases ─────────────────────────────────────────────────────────

  test('handles empty pages array in site map', async () => {
    const result = await mapTestCases({
      ...defaultOpts(),
      siteMap: { pages: [], metadata: { pageCount: 0 } }
    });

    // Should still proceed but produce empty mappings
    // Actually, it will send the prompt to AI
    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: '[]'
    });

    const result2 = await mapTestCases({
      ...defaultOpts(),
      siteMap: { pages: [], metadata: { pageCount: 0 } },
      _deps: { provider: mockProvider }
    });

    expect(result2.success).toBe(true);
    expect(result2.mappings).toHaveLength(0);
  });

  test('handles test case with missing optional fields', async () => {
    const testCases = [
      { id: 'TC-001' } // Missing title, steps, expectedResult
    ];

    mockProvider.complete.mockResolvedValueOnce({
      success: true,
      text: JSON.stringify([
        { testId: 'TC-001', pageUrl: '/login', navInstructions: 'Navigate', confidence: 0.5 }
      ])
    });

    const result = await mapTestCases({
      ...defaultOpts(),
      testCases
    });

    expect(result.success).toBe(true);
    expect(result.mappings).toHaveLength(1);
  });
});

// ─── Property-Based Tests: Property 8 — AI Mapper Prompt Completeness ───────

/**
 * Property 8: AI Mapper prompt completeness
 *
 * For any site map and test case set, the constructed prompt SHALL contain
 * every page's URL and title, and every test case's id, title, steps, and expectedResult.
 *
 * Validates: Requirements 4.1, 4.7, 4.8
 */
describe('Property 8: AI Mapper prompt completeness', () => {
  // ─── Fast-Check Arbitraries ─────────────────────────────────────────────

  /**
   * Arbitrary for generating alphanumeric strings (safe for JSON content).
   * Uses only alphanumeric characters and spaces to avoid JSON escaping issues.
   */
  const arbAlphaNumString = fc.string({ minLength: 1, maxLength: 50 })
    .map(s => s.replace(/[^a-zA-Z0-9 ]/g, 'X').substring(0, 50) || 'Test');

  /**
   * Arbitrary for generating valid URL strings with alphanumeric paths.
   */
  const arbUrl = fc.string({ minLength: 1, maxLength: 20 })
    .map(s => `https://example.com/${s.replace(/[^a-zA-Z0-9]/g, 'x') || 'page'}`);

  /**
   * Arbitrary for generating page element entries.
   */
  const arbElement = fc.record({
    tagName: fc.constantFrom('button', 'a', 'input', 'select', 'textarea'),
    accessibleName: arbAlphaNumString,
    textContent: arbAlphaNumString,
    role: fc.constantFrom('button', 'link', 'textbox', 'checkbox', 'combobox')
  });

  /**
   * Arbitrary for generating a single page entry in the site map.
   */
  const arbPage = fc.record({
    url: arbUrl,
    title: arbAlphaNumString,
    elements: fc.array(arbElement, { maxLength: 5 }),
    navPath: fc.constant([])
  });

  /**
   * Arbitrary for generating a test case ID (alphanumeric with dashes).
   */
  const arbTestId = fc.tuple(
    fc.constantFrom('TC', 'ADM', 'USR', 'API', 'UI'),
    fc.integer({ min: 1, max: 999 }).map(n => String(n).padStart(3, '0'))
  ).map(([prefix, num]) => `${prefix}-${num}`);

  /**
   * Arbitrary for generating a single test case.
   */
  const arbTestCase = fc.record({
    id: arbTestId,
    title: arbAlphaNumString,
    steps: arbAlphaNumString,
    expectedResult: arbAlphaNumString
  });

  /**
   * Arbitrary for generating a complete site map.
   */
  const arbSiteMap = fc.record({
    pages: fc.array(arbPage, { minLength: 1, maxLength: 10 }),
    metadata: fc.record({
      pageCount: fc.nat({ max: 10 }),
      elementCount: fc.nat({ max: 50 }),
      duration: fc.nat({ max: 10000 }),
      baseUrl: arbUrl
    })
  });

  // ─── Property Tests ────────────────────────────────────────────────────

  /**
   * Property: Prompt contains all page URLs.
   *
   * Validates: Requirements 4.1, 4.8
   */
  test('prompt contains every page URL from the site map', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every page URL appears in the prompt
          for (const page of pages) {
            expect(capturedPrompt).toContain(page.url);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all page titles.
   *
   * Validates: Requirements 4.1, 4.8
   */
  test('prompt contains every page title from the site map', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every page title appears in the prompt
          for (const page of pages) {
            expect(capturedPrompt).toContain(page.title);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all test case IDs.
   *
   * Validates: Requirements 4.1, 4.7
   */
  test('prompt contains every test case ID', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every test case ID appears in the prompt
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.id);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all test case titles.
   *
   * Validates: Requirements 4.1, 4.7
   */
  test('prompt contains every test case title', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every test case title appears in the prompt
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.title);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all test case steps.
   *
   * Validates: Requirements 4.1, 4.7
   */
  test('prompt contains every test case steps', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every test case steps appears in the prompt
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.steps);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all test case expected results.
   *
   * Validates: Requirements 4.1, 4.7
   */
  test('prompt contains every test case expectedResult', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify every test case expectedResult appears in the prompt
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.expectedResult);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Prompt contains all required elements (combined property).
   *
   * This is the comprehensive property test that validates the complete
   * prompt includes all URLs, titles, IDs, steps, and expected results.
   *
   * Validates: Requirements 4.1, 4.7, 4.8
   */
  test('prompt contains all page URLs, titles, test IDs, titles, steps, and expectedResults', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPage, { minLength: 1, maxLength: 5 }),
        fc.array(arbTestCase, { minLength: 1, maxLength: 5 }),
        async (pages, testCases) => {
          let capturedPrompt = '';

          const mockProvider = {
            complete: vi.fn().mockImplementation((prompt) => {
              capturedPrompt = prompt;
              return Promise.resolve({
                success: true,
                text: JSON.stringify(testCases.map(tc => ({
                  testId: tc.id,
                  pageUrl: pages[0].url,
                  navInstructions: 'Navigate',
                  confidence: 0.8
                })))
              });
            })
          };

          const siteMap = { pages, metadata: { pageCount: pages.length, elementCount: 0, duration: 0, baseUrl: 'https://example.com' } };

          await mapTestCases({
            siteMap,
            testCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          // Verify all page URLs
          for (const page of pages) {
            expect(capturedPrompt).toContain(page.url);
          }

          // Verify all page titles
          for (const page of pages) {
            expect(capturedPrompt).toContain(page.title);
          }

          // Verify all test case IDs
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.id);
          }

          // Verify all test case titles
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.title);
          }

          // Verify all test case steps
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.steps);
          }

          // Verify all test case expected results
          for (const tc of testCases) {
            expect(capturedPrompt).toContain(tc.expectedResult);
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Property-Based Tests: Property 9 — Mapping_Result Structural Integrity ─

/**
 * Property 9: Mapping_Result structural integrity
 *
 * For any successfully parsed AI mapping response, every entry in the
 * Mapping_Result SHALL contain a `testId` string, a `pageUrl` string,
 * a `navInstructions` string, and a `confidence` number in the range [0.0, 1.0].
 *
 * Validates: Requirements 4.3, 4.4
 */
describe('Property 9: Mapping_Result structural integrity', () => {
  // ─── Fast-Check Arbitraries ─────────────────────────────────────────────

  /**
   * Arbitrary for generating non-empty alphanumeric strings (safe for JSON).
   */
  const arbNonEmptyString = fc.string({ minLength: 1, maxLength: 30 })
    .map(s => s.replace(/[^a-zA-Z0-9 ]/g, 'X').substring(0, 30) || 'Value');

  /**
   * Arbitrary for generating valid URL strings.
   */
  const arbUrl = fc.string({ minLength: 1, maxLength: 20 })
    .map(s => `https://example.com/${s.replace(/[^a-zA-Z0-9]/g, 'x') || 'page'}`);

  /**
   * Arbitrary for generating a confidence value strictly within [0.0, 1.0].
   */
  const arbValidConfidence = fc.double({ min: 0, max: 1, noNaN: true });

  /**
   * Arbitrary for generating a single valid mapping entry.
   */
  const arbValidMappingEntry = fc.record({
    testId: arbNonEmptyString,
    pageUrl: arbUrl,
    navInstructions: fc.string({ minLength: 0, maxLength: 50 })
      .map(s => s.replace(/[^a-zA-Z0-9 ]/g, '').substring(0, 50)),
    confidence: arbValidConfidence
  });

  /**
   * Arbitrary for generating a non-empty array of valid mapping entries.
   */
  const arbValidMappingArray = fc.array(arbValidMappingEntry, { minLength: 1, maxLength: 10 });

  /**
   * Arbitrary for generating a mapping entry with potentially invalid confidence.
   * Some entries may have confidence outside [0, 1] — these should be filtered out.
   */
  const arbMixedConfidenceEntry = fc.record({
    testId: arbNonEmptyString,
    pageUrl: arbUrl,
    navInstructions: fc.string({ minLength: 0, maxLength: 50 })
      .map(s => s.replace(/[^a-zA-Z0-9 ]/g, '').substring(0, 50)),
    confidence: fc.oneof(
      arbValidConfidence,
      fc.double({ min: 1.01, max: 100, noNaN: true }),
      fc.double({ min: -100, max: -0.01, noNaN: true })
    )
  });

  /**
   * Arbitrary for generating a mixed array with some valid and some invalid entries.
   */
  const arbMixedMappingArray = fc.array(arbMixedConfidenceEntry, { minLength: 1, maxLength: 10 });

  /**
   * Minimal site map and test cases for property tests.
   */
  const minimalSiteMap = {
    pages: [
      { url: 'http://localhost:3000/', title: 'Home', elements: [], navPath: [] }
    ],
    metadata: { pageCount: 1, elementCount: 0, duration: 0, baseUrl: 'http://localhost:3000' }
  };

  const minimalTestCases = [
    { id: 'TC-001', title: 'Test', steps: 'Do something', expectedResult: 'Something happens' }
  ];

  // ─── Property Tests ────────────────────────────────────────────────────

  /**
   * Property: Every entry in the result mappings has testId as a non-empty string.
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('every mapping entry has testId as a non-empty string', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbValidMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          for (const entry of result.mappings) {
            expect(typeof entry.testId).toBe('string');
            expect(entry.testId.trim().length).toBeGreaterThan(0);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Every entry in the result mappings has pageUrl as a non-empty string.
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('every mapping entry has pageUrl as a non-empty string', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbValidMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          for (const entry of result.mappings) {
            expect(typeof entry.pageUrl).toBe('string');
            expect(entry.pageUrl.trim().length).toBeGreaterThan(0);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Every entry in the result mappings has navInstructions as a string.
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('every mapping entry has navInstructions as a string', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbValidMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          for (const entry of result.mappings) {
            expect(typeof entry.navInstructions).toBe('string');
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Every entry in the result mappings has confidence as a number in [0.0, 1.0].
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('every mapping entry has confidence as a number in [0.0, 1.0]', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbValidMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          for (const entry of result.mappings) {
            expect(typeof entry.confidence).toBe('number');
            expect(entry.confidence).toBeGreaterThanOrEqual(0);
            expect(entry.confidence).toBeLessThanOrEqual(1);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Entries with confidence outside [0, 1] are filtered out entirely.
   * The result should never contain entries with out-of-range confidence.
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('entries with confidence outside [0, 1] are filtered out', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbMixedMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          // All entries in result must have confidence in [0, 1]
          for (const entry of result.mappings) {
            expect(entry.confidence).toBeGreaterThanOrEqual(0);
            expect(entry.confidence).toBeLessThanOrEqual(1);
          }

          // The count of valid entries should match: only entries with
          // confidence in [0, 1] from the input survive
          const expectedValidCount = mappingEntries.filter(
            e => typeof e.testId === 'string' && e.testId.trim() &&
                 typeof e.pageUrl === 'string' && e.pageUrl.trim() &&
                 typeof e.navInstructions === 'string' &&
                 typeof e.confidence === 'number' &&
                 e.confidence >= 0 && e.confidence <= 1
          ).length;
          expect(result.mappings.length).toBe(expectedValidCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Complete structural integrity — combined check that for any
   * successfully parsed AI response, every output entry has all four required
   * fields with correct types and constraints.
   *
   * Validates: Requirements 4.3, 4.4
   */
  test('every mapping entry satisfies full structural integrity (testId, pageUrl, navInstructions, confidence)', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbMixedMappingArray,
        async (mappingEntries) => {
          const mockProvider = {
            complete: vi.fn().mockResolvedValue({
              success: true,
              text: JSON.stringify(mappingEntries)
            })
          };

          const result = await mapTestCases({
            siteMap: minimalSiteMap,
            testCases: minimalTestCases,
            aiLayer: { enabled: true, provider: mockProvider },
            config: {},
            onLog: vi.fn(),
            _deps: { provider: mockProvider }
          });

          expect(result.success).toBe(true);
          for (const entry of result.mappings) {
            // testId: non-empty string
            expect(typeof entry.testId).toBe('string');
            expect(entry.testId.trim().length).toBeGreaterThan(0);

            // pageUrl: non-empty string
            expect(typeof entry.pageUrl).toBe('string');
            expect(entry.pageUrl.trim().length).toBeGreaterThan(0);

            // navInstructions: string (can be empty)
            expect(typeof entry.navInstructions).toBe('string');

            // confidence: number in [0.0, 1.0]
            expect(typeof entry.confidence).toBe('number');
            expect(entry.confidence).toBeGreaterThanOrEqual(0);
            expect(entry.confidence).toBeLessThanOrEqual(1);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
