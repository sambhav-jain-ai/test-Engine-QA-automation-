/**
 * Bug Condition Exploration Test — Property 1: Route Derivation Always Returns Root
 *
 * **Validates: Requirements 1.1, 1.2, 1.4**
 *
 * This test is EXPECTED TO FAIL on unfixed code, confirming the bug exists.
 * guessUiRoute() currently returns '/' for ALL inputs regardless of endpoint path.
 *
 * Property: For all endpoint paths containing a meaningful resource segment
 * after stripping API prefixes, guessUiRoute() SHALL return a non-root route
 * derived from that resource.
 */

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { guessUiRoute } from './screenshotCapturer.js';

// Known route segment pools for generating realistic endpoint paths
const API_PREFIXES = ['/api', '/api/identity', '/admin', '/api/identity/admin'];
const VERSION_SEGMENTS = ['/v1', '/v2', '/v3', ''];
const RESOURCE_NAMES = ['bookings', 'users', 'vehicles', 'orders', 'payments', 'customers', 'products', 'invoices', 'drivers', 'riders'];
const PARAM_SUFFIXES = ['', '/:id', '/{vehicleId}', '/:userId'];
const ACTION_SUFFIXES = ['', '/export', '/template', '/approve', '/verify-otp'];
const MODULE_NAMES = ['Booking', 'User Management', 'Vehicle', 'Order', 'Payment', 'Customer', 'Product', 'Invoice', 'Driver', 'Rider'];

// Arbitrary that generates realistic API endpoint paths with a known resource
const endpointWithResourceArb = fc.tuple(
  fc.constantFrom(...API_PREFIXES),
  fc.constantFrom(...VERSION_SEGMENTS),
  fc.constantFrom(...RESOURCE_NAMES),
  fc.constantFrom(...PARAM_SUFFIXES),
  fc.constantFrom(...ACTION_SUFFIXES)
).map(([prefix, version, resource, param, action]) => ({
  path: `${prefix}${version}/${resource}${param}${action}`,
  resource
}));

// Arbitrary for module names
const moduleNameArb = fc.constantFrom(...MODULE_NAMES);

describe('Bug Condition Exploration: guessUiRoute() always returns root', () => {

  it('Property: guessUiRoute() returns non-root route for endpoints with meaningful resource segments', () => {
    fc.assert(
      fc.property(
        endpointWithResourceArb,
        moduleNameArb,
        ({ path, resource }, moduleName) => {
          const result = guessUiRoute(path, moduleName);

          // The fixed function should return a route containing the resource name
          // e.g., for '/admin/bookings', it should return '/bookings'
          expect(result).not.toBe('/');
          expect(result).toContain(resource);
        }
      ),
      { numRuns: 100 }
    );
  });

  // Concrete examples from the design document
  it('guessUiRoute("/admin/bookings", "Booking") should return a route matching /bookings', () => {
    const result = guessUiRoute('/admin/bookings', 'Booking');
    expect(result).not.toBe('/');
    expect(result).toContain('bookings');
  });

  it('guessUiRoute("/admin/users/:id", "User Management") should return /users', () => {
    const result = guessUiRoute('/admin/users/:id', 'User Management');
    expect(result).not.toBe('/');
    expect(result).toContain('users');
  });

  it('guessUiRoute("/api/identity/admin/vehicles/export", "Vehicle") should return /vehicles', () => {
    const result = guessUiRoute('/api/identity/admin/vehicles/export', 'Vehicle');
    expect(result).not.toBe('/');
    expect(result).toContain('vehicles');
  });
});
