/**
 * jwtFinder.js — Shared JWT token finder utility
 * ────────────────────────────────────────────────
 * Recursively searches an object for any JWT-shaped string value.
 * Handles non-standard auth response formats like:
 *   { authentication: { token: "eyJ..." } }
 *   { result: { jwt: "eyJ..." } }
 *   { data: { session: { accessToken: "eyJ..." } } }
 */

'use strict';

/**
 * Recursively search an object for a JWT-shaped string.
 * JWTs start with "eyJ" (base64 JSON header) and have at least 2 dots.
 *
 * @param {object} obj - The object to search
 * @param {number} [depth=5] - Maximum recursion depth
 * @returns {string|null} The first JWT found, or null
 */
function findJwtInObject(obj, depth = 5) {
  if (!obj || typeof obj !== 'object' || depth <= 0) return null;
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string' && value.startsWith('eyJ') && value.length > 40) {
      if ((value.match(/\./g) || []).length >= 2) return value;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const found = findJwtInObject(value, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

module.exports = { findJwtInObject };
