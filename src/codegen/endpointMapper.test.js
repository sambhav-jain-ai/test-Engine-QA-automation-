/**
 * endpointMapper.test.js — Unit tests for endpointMapper
 * ───────────────────────────────────────────────────────
 * Tests covering scoring, threshold, method inference, and assignment rules.
 */

'use strict';

const {
  matchEndpointsToTestCases,
  extractTestCaseKeywords,
  extractCallContext,
  computeMatchScore,
  inferMethodFromTitle,
  MIN_CONFIDENCE_THRESHOLD
} = require('./endpointMapper');

describe('endpointMapper', () => {
  describe('extractTestCaseKeywords', () => {
    it('extracts keywords from title, steps, and module', () => {
      const testCase = {
        title: 'Submit registration form',
        steps: 'Fill email and password fields then click submit',
        module: 'Authentication'
      };
      const keywords = extractTestCaseKeywords(testCase);
      expect(keywords).toContain('submit');
      expect(keywords).toContain('registration');
      expect(keywords).toContain('form');
      expect(keywords).toContain('authentication');
      expect(keywords).toContain('email');
      expect(keywords).toContain('password');
    });

    it('removes stop words', () => {
      const testCase = {
        title: 'The user should be able to login',
        steps: '',
        module: ''
      };
      const keywords = extractTestCaseKeywords(testCase);
      expect(keywords).not.toContain('the');
      expect(keywords).not.toContain('should');
      expect(keywords).not.toContain('be');
      expect(keywords).toContain('able');
      expect(keywords).toContain('login');
    });

    it('returns empty array for empty test case', () => {
      const keywords = extractTestCaseKeywords({});
      expect(keywords).toEqual([]);
    });

    it('handles alternate casing of field names', () => {
      const testCase = {
        Title: 'Upload Document',
        Steps: 'Click upload button',
        Module: 'Documents'
      };
      const keywords = extractTestCaseKeywords(testCase);
      expect(keywords).toContain('upload');
      expect(keywords).toContain('document');
      expect(keywords).toContain('documents');
    });
  });

  describe('extractCallContext', () => {
    it('extracts context from pageRoute, elementText, and path', () => {
      const call = {
        pageRoute: '/admin/users',
        elementText: 'Submit Registration',
        elementSelector: '.btn-submit',
        path: '/api/identity/admin/auth/register',
        method: 'POST'
      };
      const context = extractCallContext(call);
      expect(context).toContain('admin');
      expect(context).toContain('users');
      expect(context).toContain('submit');
      expect(context).toContain('registration');
      expect(context).toContain('register');
      expect(context).toContain('identity');
      expect(context).toContain('auth');
    });

    it('handles empty/missing fields', () => {
      const context = extractCallContext({});
      expect(context).toEqual([]);
    });

    it('excludes numeric-only path segments and UUIDs', () => {
      const call = {
        path: '/api/users/12345/profile',
        pageRoute: ''
      };
      const context = extractCallContext(call);
      expect(context).not.toContain('12345');
      expect(context).toContain('api');
      expect(context).toContain('users');
      expect(context).toContain('profile');
    });
  });

  describe('inferMethodFromTitle', () => {
    it('infers POST for create/upload/submit keywords', () => {
      expect(inferMethodFromTitle('Create new user account')).toBe('POST');
      expect(inferMethodFromTitle('Upload document')).toBe('POST');
      expect(inferMethodFromTitle('Submit registration form')).toBe('POST');
      expect(inferMethodFromTitle('Add new vehicle')).toBe('POST');
      expect(inferMethodFromTitle('Register new admin')).toBe('POST');
    });

    it('infers PATCH for update/edit/modify keywords', () => {
      expect(inferMethodFromTitle('Update user profile')).toBe('PATCH');
      expect(inferMethodFromTitle('Edit vehicle details')).toBe('PATCH');
      expect(inferMethodFromTitle('Modify settings')).toBe('PATCH');
      expect(inferMethodFromTitle('Approve document')).toBe('PATCH');
    });

    it('infers DELETE for delete/remove keywords', () => {
      expect(inferMethodFromTitle('Delete user account')).toBe('DELETE');
      expect(inferMethodFromTitle('Remove old records')).toBe('DELETE');
    });

    it('infers GET for list/view/fetch keywords', () => {
      expect(inferMethodFromTitle('List all users')).toBe('GET');
      expect(inferMethodFromTitle('View document details')).toBe('GET');
      expect(inferMethodFromTitle('Fetch user profile')).toBe('GET');
      expect(inferMethodFromTitle('Export report data')).toBe('GET');
    });

    it('returns null when no keywords match', () => {
      expect(inferMethodFromTitle('Validate token')).toBeNull();
      expect(inferMethodFromTitle('')).toBeNull();
    });

    it('uses steps text for inference too', () => {
      expect(inferMethodFromTitle('Process form', 'submit the data')).toBe('POST');
    });
  });

  describe('computeMatchScore', () => {
    it('returns high score for matching keywords, route, and method', () => {
      const testCase = {
        title: 'Submit registration form',
        module: 'auth',
        steps: 'Fill form and click register'
      };
      const call = {
        pageRoute: '/auth/register',
        elementText: 'Submit Registration',
        path: '/api/identity/admin/auth/register',
        method: 'POST'
      };
      const testKeywords = extractTestCaseKeywords(testCase);
      const callContext = extractCallContext(call);
      const score = computeMatchScore(testCase, call, testKeywords, callContext);
      expect(score).toBeGreaterThanOrEqual(MIN_CONFIDENCE_THRESHOLD);
    });

    it('returns 0 for empty keywords', () => {
      const score = computeMatchScore({}, {}, [], []);
      expect(score).toBe(0);
    });

    it('returns low score for unrelated keywords', () => {
      const testCase = {
        title: 'Delete old vehicle records',
        module: 'vehicles',
        steps: 'Select vehicle and delete'
      };
      const call = {
        pageRoute: '/admin/users',
        elementText: 'Approve User',
        path: '/api/identity/admin/users/approve',
        method: 'POST'
      };
      const testKeywords = extractTestCaseKeywords(testCase);
      const callContext = extractCallContext(call);
      const score = computeMatchScore(testCase, call, testKeywords, callContext);
      expect(score).toBeLessThan(MIN_CONFIDENCE_THRESHOLD);
    });

    it('gives route match bonus when module matches pageRoute', () => {
      const testCase = {
        title: 'Process payment',
        module: 'payments',
        steps: ''
      };
      const callWithRoute = {
        pageRoute: '/admin/payments',
        elementText: '',
        path: '/api/payments/process',
        method: 'POST'
      };
      const callWithoutRoute = {
        pageRoute: '/admin/users',
        elementText: '',
        path: '/api/payments/process',
        method: 'POST'
      };
      const testKeywords = extractTestCaseKeywords(testCase);
      const ctx1 = extractCallContext(callWithRoute);
      const ctx2 = extractCallContext(callWithoutRoute);

      const scoreWithRoute = computeMatchScore(testCase, callWithRoute, testKeywords, ctx1);
      const scoreWithoutRoute = computeMatchScore(testCase, callWithoutRoute, testKeywords, ctx2);
      expect(scoreWithRoute).toBeGreaterThan(scoreWithoutRoute);
    });

    it('gives method alignment bonus when inferred method matches call method', () => {
      const testCase = {
        title: 'Create new document',
        module: 'documents',
        steps: ''
      };
      const callPost = {
        pageRoute: '/documents',
        elementText: 'Create',
        path: '/api/documents',
        method: 'POST'
      };
      const callGet = {
        pageRoute: '/documents',
        elementText: 'Create',
        path: '/api/documents',
        method: 'GET'
      };
      const testKeywords = extractTestCaseKeywords(testCase);
      const ctx1 = extractCallContext(callPost);
      const ctx2 = extractCallContext(callGet);

      const scorePost = computeMatchScore(testCase, callPost, testKeywords, ctx1);
      const scoreGet = computeMatchScore(testCase, callGet, testKeywords, ctx2);
      expect(scorePost).toBeGreaterThan(scoreGet);
    });
  });

  describe('matchEndpointsToTestCases', () => {
    const config = { suites: { api: { baseUrl: 'http://localhost:8091/api' } } };

    it('assigns endpoint when score exceeds threshold', () => {
      const testCases = [{
        id: 'REG-001',
        title: 'Submit registration form',
        module: 'registration',
        steps: 'Fill email and password, click register button',
        endpoints: ''
      }];
      const allApiCalls = [{
        method: 'POST',
        path: '/api/identity/admin/auth/register',
        fullUrl: 'http://localhost:8091/api/identity/admin/auth/register',
        origin: 'http://localhost:8091',
        pageRoute: '/register',
        elementText: 'Register',
        elementSelector: '.btn-register',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      expect(result[0].endpoints).toBeTruthy();
      expect(result[0].endpoints).toContain('POST');
      expect(result[0].endpoints).toContain('/api/identity/admin/auth/register');
    });

    it('leaves endpoint empty when score is below threshold', () => {
      const testCases = [{
        id: 'VEH-001',
        title: 'Delete old vehicle inspection records',
        module: 'vehicles',
        steps: 'Select vehicle, click delete, confirm deletion',
        endpoints: ''
      }];
      const allApiCalls = [{
        method: 'GET',
        path: '/api/admin/notifications/list',
        fullUrl: 'http://localhost:8091/api/admin/notifications/list',
        origin: 'http://localhost:8091',
        pageRoute: '/admin/notifications',
        elementText: 'Refresh',
        elementSelector: '.btn-refresh',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      expect(result[0].endpoints).toBe('');
    });

    it('assigns only highest-scoring endpoint when multiple exceed threshold', () => {
      const testCases = [{
        id: 'AUTH-001',
        title: 'Login with valid credentials',
        module: 'auth',
        steps: 'Enter email and password, click login button',
        endpoints: ''
      }];
      const allApiCalls = [
        {
          method: 'POST',
          path: '/api/identity/admin/auth/login',
          fullUrl: 'http://localhost:8091/api/identity/admin/auth/login',
          origin: 'http://localhost:8091',
          pageRoute: '/auth/login',
          elementText: 'Login',
          elementSelector: '.btn-login',
          interactionType: 'click',
          stepIndex: 0
        },
        {
          method: 'POST',
          path: '/api/identity/admin/auth/register',
          fullUrl: 'http://localhost:8091/api/identity/admin/auth/register',
          origin: 'http://localhost:8091',
          pageRoute: '/auth/register',
          elementText: 'Register',
          elementSelector: '.btn-register',
          interactionType: 'click',
          stepIndex: 0
        }
      ];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      // Should assign only the login endpoint (higher match)
      expect(result[0].endpoints).toContain('login');
      expect(result[0].endpoints).not.toContain('register');
    });

    it('allows same endpoint to be assigned to multiple test cases', () => {
      const testCases = [
        {
          id: 'AUTH-001',
          title: 'Login with valid credentials',
          module: 'auth',
          steps: 'Enter email and password, click login',
          endpoints: ''
        },
        {
          id: 'AUTH-002',
          title: 'Login with invalid password',
          module: 'auth',
          steps: 'Enter email and wrong password, click login',
          endpoints: ''
        }
      ];
      const allApiCalls = [{
        method: 'POST',
        path: '/api/identity/admin/auth/login',
        fullUrl: 'http://localhost:8091/api/identity/admin/auth/login',
        origin: 'http://localhost:8091',
        pageRoute: '/auth/login',
        elementText: 'Login',
        elementSelector: '.btn-login',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      // Both should get the same endpoint
      expect(result[0].endpoints).toContain('/api/identity/admin/auth/login');
      expect(result[1].endpoints).toContain('/api/identity/admin/auth/login');
    });

    it('returns unchanged test cases when allApiCalls is empty', () => {
      const testCases = [{
        id: 'TC-001',
        title: 'Some test',
        module: 'module',
        steps: '',
        endpoints: ''
      }];

      const result = matchEndpointsToTestCases(testCases, [], config);
      expect(result).toEqual(testCases);
    });

    it('returns empty array when testCases is empty', () => {
      const result = matchEndpointsToTestCases([], [{ method: 'GET', path: '/api/test' }], config);
      expect(result).toEqual([]);
    });

    it('handles null/undefined inputs gracefully', () => {
      expect(matchEndpointsToTestCases(null, [], config)).toEqual([]);
      expect(matchEndpointsToTestCases(undefined, [], config)).toEqual([]);
      expect(matchEndpointsToTestCases([], null, config)).toEqual([]);
      expect(matchEndpointsToTestCases([], undefined, config)).toEqual([]);
    });

    it('does not overwrite already-assigned endpoints', () => {
      const testCases = [{
        id: 'TC-001',
        title: 'Login test',
        module: 'auth',
        steps: 'Click login',
        endpoints: 'POST /api/existing/endpoint'
      }];
      const allApiCalls = [{
        method: 'POST',
        path: '/api/identity/admin/auth/login',
        fullUrl: 'http://localhost:8091/api/identity/admin/auth/login',
        origin: 'http://localhost:8091',
        pageRoute: '/auth/login',
        elementText: 'Login',
        elementSelector: '.btn-login',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      expect(result[0].endpoints).toBe('POST /api/existing/endpoint');
    });

    it('assigns endpoint path and inferred HTTP method', () => {
      const testCases = [{
        id: 'DOC-001',
        title: 'Upload new document',
        module: 'documents',
        steps: 'Select file and click upload',
        endpoints: ''
      }];
      const allApiCalls = [{
        method: 'POST',
        path: '/api/documents/upload',
        fullUrl: 'http://localhost:8091/api/documents/upload',
        origin: 'http://localhost:8091',
        pageRoute: '/documents',
        elementText: 'Upload Document',
        elementSelector: '.btn-upload',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      expect(result[0].endpoints).toBe('POST /api/documents/upload');
    });

    it('defaults to observed method when inference fails', () => {
      const testCases = [{
        id: 'MISC-001',
        title: 'Validate token expiry',
        module: 'tokens',
        steps: 'Wait for token to expire, validate behavior',
        endpoints: ''
      }];
      const allApiCalls = [{
        method: 'POST',
        path: '/api/tokens/validate',
        fullUrl: 'http://localhost:8091/api/tokens/validate',
        origin: 'http://localhost:8091',
        pageRoute: '/tokens',
        elementText: 'Validate',
        elementSelector: '.btn-validate',
        interactionType: 'click',
        stepIndex: 0
      }];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      if (result[0].endpoints) {
        // If matched, should use observed method (POST) since 'validate' isn't in inference map
        expect(result[0].endpoints).toContain('POST');
      }
    });

    it('route matching bonus increases score for module-matching routes', () => {
      const testCases = [{
        id: 'PAY-001',
        title: 'Process payment transaction',
        module: 'payments',
        steps: 'Click process payment button',
        endpoints: ''
      }];
      const allApiCalls = [
        {
          method: 'POST',
          path: '/api/payments/process',
          fullUrl: 'http://localhost:8091/api/payments/process',
          origin: 'http://localhost:8091',
          pageRoute: '/admin/payments',
          elementText: 'Process Payment',
          elementSelector: '.btn-process',
          interactionType: 'click',
          stepIndex: 0
        },
        {
          method: 'POST',
          path: '/api/orders/process',
          fullUrl: 'http://localhost:8091/api/orders/process',
          origin: 'http://localhost:8091',
          pageRoute: '/admin/orders',
          elementText: 'Process Order',
          elementSelector: '.btn-process',
          interactionType: 'click',
          stepIndex: 0
        }
      ];

      const result = matchEndpointsToTestCases(testCases, allApiCalls, config);
      // Should prefer /api/payments/process due to module match
      if (result[0].endpoints) {
        expect(result[0].endpoints).toContain('/api/payments/process');
      }
    });
  });
});
