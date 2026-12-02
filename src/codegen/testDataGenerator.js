/**
 * testDataGenerator.js
 * ────────────────────
 * Generates plausible synthetic data for form fields during interactive discovery.
 * All generated values are clearly marked as synthetic:
 *   - Emails use `@test-discovery.example` domain
 *   - Names are prefixed with `TestDiscovery_`
 *   - Free-text values include the substring "test"
 *
 * Respects HTML5 validation attributes (minlength, maxlength, pattern, min, max, step).
 */

'use strict';

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Generate a random alphanumeric string of a given length.
 * @param {number} length
 * @returns {string}
 */
function randomAlphanumeric(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * Generate a random numeric string of a given length.
 * @param {number} length
 * @returns {string}
 */
function randomNumeric(length) {
  let result = '';
  for (let i = 0; i < length; i++) {
    result += Math.floor(Math.random() * 10).toString();
  }
  return result;
}

/**
 * Generate a random uppercase letter.
 * @returns {string}
 */
function randomUppercase() {
  return String.fromCharCode(65 + Math.floor(Math.random() * 26));
}

/**
 * Generate a random digit character.
 * @returns {string}
 */
function randomDigit() {
  return Math.floor(Math.random() * 10).toString();
}

/**
 * Check if a field name or label matches a pattern (case-insensitive).
 * @param {string} text
 * @param {RegExp} pattern
 * @returns {boolean}
 */
function fieldMatches(text, pattern) {
  return pattern.test(text || '');
}

/**
 * Clamp a value within min/max bounds.
 * @param {number} value
 * @param {number|undefined} min
 * @param {number|undefined} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (min !== undefined && min !== null && value < min) return min;
  if (max !== undefined && max !== null && value > max) return max;
  return value;
}

/**
 * Ensure a string length is within minlength/maxlength bounds.
 * If the string is too short, pad with alphanumeric chars.
 * If too long, truncate.
 * @param {string} str
 * @param {number|undefined} minlength
 * @param {number|undefined} maxlength
 * @returns {string}
 */
function constrainLength(str, minlength, maxlength) {
  let result = str;
  if (maxlength !== undefined && maxlength !== null && result.length > maxlength) {
    result = result.substring(0, maxlength);
  }
  if (minlength !== undefined && minlength !== null && result.length < minlength) {
    while (result.length < minlength) {
      result += randomAlphanumeric(1);
    }
  }
  return result;
}

// ─── Field Type Detection ───────────────────────────────────────────────────

const NAME_PATTERN = /\b(name|full.?name|first.?name|last.?name|user.?name|display.?name)\b/i;
const IEC_PATTERN = /\b(iec|iec.?code|iec.?number)\b/i;
const PAN_PATTERN = /\b(pan|pan.?number|pan.?card)\b/i;

/**
 * Detect the semantic field type from metadata.
 * @param {object} field
 * @returns {string} One of: 'email', 'tel', 'name', 'iec', 'pan', 'select', 'file', 'number', 'unknown'
 */
function detectFieldType(field) {
  const { type, name, label, placeholder } = field;

  // Explicit HTML input types
  if (type === 'email') return 'email';
  if (type === 'tel') return 'tel';
  if (type === 'file') return 'file';
  if (type === 'select' || type === 'select-one' || type === 'select-multiple') return 'select';
  if (type === 'number' || type === 'range') return 'number';

  // Semantic detection by name/label/placeholder
  const textToCheck = `${name || ''} ${label || ''} ${placeholder || ''}`;

  if (fieldMatches(textToCheck, PAN_PATTERN)) return 'pan';
  if (fieldMatches(textToCheck, IEC_PATTERN)) return 'iec';
  if (fieldMatches(textToCheck, NAME_PATTERN)) return 'name';

  return 'unknown';
}

// ─── Type-Specific Generators ───────────────────────────────────────────────

/**
 * Generate email value.
 * Format: testdiscovery_{random}@test-discovery.example
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateEmail(field) {
  const localPart = 'testdiscovery_' + randomAlphanumeric(8).toLowerCase();
  let value = `${localPart}@test-discovery.example`;

  // Respect maxlength — shorten the random part if needed
  if (field.maxlength && value.length > field.maxlength) {
    const domain = '@test-discovery.example';
    const prefix = 'testdiscovery_';
    const availableLength = field.maxlength - domain.length - prefix.length;
    if (availableLength > 0) {
      value = prefix + randomAlphanumeric(availableLength).toLowerCase() + domain;
    } else {
      // If maxlength is very restrictive, use minimum viable email
      value = `t@test-discovery.example`;
      value = value.substring(0, field.maxlength);
    }
  }

  return { value, strategy: 'email-synthetic' };
}

/**
 * Generate telephone number value.
 * Format: 10-digit numeric string.
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateTel(field) {
  let value = randomNumeric(10);

  // Respect pattern if specified
  if (field.pattern) {
    try {
      const regex = new RegExp(`^${field.pattern}$`);
      // If default doesn't match, try to generate compliant value
      if (!regex.test(value)) {
        // For phone patterns, stay with 10-digit but prefix with valid start
        value = '9' + randomNumeric(9); // Start with 9 for many tel patterns
      }
    } catch (e) {
      // Invalid pattern regex — ignore
    }
  }

  // Respect minlength/maxlength
  value = constrainLength(value, field.minlength, field.maxlength);

  return { value, strategy: 'tel-10digit' };
}

/**
 * Generate name value.
 * Format: TestDiscovery_{random} (4–50 chars total).
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateName(field) {
  const prefix = 'TestDiscovery_';
  const minTotal = Math.max(4, field.minlength || 4);
  const maxTotal = Math.min(50, field.maxlength || 50);

  // Calculate how much random data we need after the prefix
  let randomLength = Math.max(1, minTotal - prefix.length);
  if (prefix.length + randomLength > maxTotal) {
    randomLength = Math.max(1, maxTotal - prefix.length);
  }

  let value = prefix + randomAlphanumeric(randomLength);

  // Ensure within bounds
  if (value.length > maxTotal) {
    value = value.substring(0, maxTotal);
  }
  if (value.length < minTotal) {
    value = value + randomAlphanumeric(minTotal - value.length);
  }

  return { value, strategy: 'name-synthetic' };
}

/**
 * Generate IEC code value.
 * Format: 10-character alphanumeric.
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateIEC(field) {
  let value = randomAlphanumeric(10).toUpperCase();

  // Respect pattern if specified
  if (field.pattern) {
    try {
      const regex = new RegExp(`^${field.pattern}$`);
      if (!regex.test(value)) {
        // Try a few times to get a match, otherwise keep the default
        for (let i = 0; i < 10; i++) {
          const candidate = randomAlphanumeric(10).toUpperCase();
          if (regex.test(candidate)) {
            value = candidate;
            break;
          }
        }
      }
    } catch (e) {
      // Invalid pattern regex — ignore
    }
  }

  // Respect minlength/maxlength
  value = constrainLength(value, field.minlength, field.maxlength);

  return { value, strategy: 'iec-code' };
}

/**
 * Generate PAN value.
 * Format: [A-Z]{5}[0-9]{4}[A-Z] (e.g., ABCDE1234F).
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generatePAN(field) {
  let value = '';
  for (let i = 0; i < 5; i++) value += randomUppercase();
  for (let i = 0; i < 4; i++) value += randomDigit();
  value += randomUppercase();

  // PAN is always 10 chars, but respect constraints if they allow it
  value = constrainLength(value, field.minlength, field.maxlength);

  return { value, strategy: 'pan-format' };
}

/**
 * Generate select value.
 * Strategy: first non-disabled, non-empty option.
 * @param {object} field
 * @returns {{ value: string|null, strategy: string }}
 */
function generateSelect(field) {
  const options = field.options || [];

  for (const option of options) {
    const optValue = typeof option === 'string' ? option : (option.value || '');
    const disabled = typeof option === 'object' ? option.disabled : false;

    if (!disabled && optValue.trim() !== '') {
      return { value: optValue, strategy: 'select-first-valid' };
    }
  }

  // No valid option found — skip
  return { value: null, strategy: 'select-no-valid-option' };
}

/**
 * Generate file value.
 * Returns a file descriptor object representing a 1KB file.
 * @param {object} field
 * @returns {{ value: object, strategy: string }}
 */
function generateFile(field) {
  const accept = field.accept || '';
  let mimeType = 'text/plain';
  let extension = '.txt';
  let content = '';

  if (accept) {
    // Parse the accept attribute to determine file type
    const acceptTypes = accept.split(',').map(t => t.trim().toLowerCase());
    const firstType = acceptTypes[0];

    if (firstType === '.pdf' || firstType === 'application/pdf') {
      mimeType = 'application/pdf';
      extension = '.pdf';
    } else if (firstType === '.jpg' || firstType === '.jpeg' || firstType === 'image/jpeg') {
      mimeType = 'image/jpeg';
      extension = '.jpg';
    } else if (firstType === '.png' || firstType === 'image/png') {
      mimeType = 'image/png';
      extension = '.png';
    } else if (firstType === '.csv' || firstType === 'text/csv') {
      mimeType = 'text/csv';
      extension = '.csv';
    } else if (firstType === '.json' || firstType === 'application/json') {
      mimeType = 'application/json';
      extension = '.json';
    } else if (firstType === '.xml' || firstType === 'application/xml' || firstType === 'text/xml') {
      mimeType = 'application/xml';
      extension = '.xml';
    } else if (firstType === '.doc' || firstType === 'application/msword') {
      mimeType = 'application/msword';
      extension = '.doc';
    } else if (firstType === '.xlsx' || firstType.includes('spreadsheet')) {
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      extension = '.xlsx';
    } else if (firstType.startsWith('image/')) {
      mimeType = firstType;
      extension = '.' + firstType.split('/')[1];
    } else if (firstType.startsWith('.')) {
      extension = firstType;
      mimeType = 'application/octet-stream';
    } else {
      mimeType = firstType;
      extension = '.' + (firstType.split('/')[1] || 'bin');
    }
  }

  // Generate 1KB of content (1024 bytes)
  content = 'test_synthetic_file_content_' + randomAlphanumeric(994);
  // Ensure content is exactly 1024 bytes (pad or trim)
  if (content.length < 1024) {
    content = content + randomAlphanumeric(1024 - content.length);
  } else {
    content = content.substring(0, 1024);
  }

  return {
    value: {
      name: `test_discovery_file${extension}`,
      mimeType,
      content,
      size: 1024
    },
    strategy: accept ? 'file-accepted-type' : 'file-default-txt'
  };
}

/**
 * Generate a number value respecting min, max, and step attributes.
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateNumber(field) {
  const min = field.min !== undefined && field.min !== null ? Number(field.min) : 0;
  const max = field.max !== undefined && field.max !== null ? Number(field.max) : 100;
  const step = field.step !== undefined && field.step !== null ? Number(field.step) : 1;

  // Generate a value within bounds that respects step
  let value;
  if (step > 0) {
    const stepsFromMin = Math.floor((max - min) / step);
    const randomSteps = Math.floor(Math.random() * (stepsFromMin + 1));
    value = min + (randomSteps * step);
  } else {
    value = min + Math.floor(Math.random() * (max - min + 1));
  }

  value = clamp(value, min, max);

  return { value: String(value), strategy: 'number-constrained' };
}

/**
 * Generate unknown/fallback value.
 * Format: 8–20 char alphanumeric with "test" included for synthetic marking.
 * Respects minlength/maxlength if specified.
 * @param {object} field
 * @returns {{ value: string, strategy: string }}
 */
function generateUnknown(field) {
  const minLen = field.minlength || 8;
  const maxLen = field.maxlength || 20;

  // Ensure sane bounds
  const effectiveMin = Math.max(minLen, 4); // Need at least 4 chars for "test"
  const effectiveMax = Math.max(effectiveMin, maxLen);

  // Target length between min and max
  const targetLength = effectiveMin + Math.floor(Math.random() * (effectiveMax - effectiveMin + 1));

  // Build value with "test" embedded for synthetic marking
  const prefix = 'test';
  const remainingLength = Math.max(0, targetLength - prefix.length);
  let value = prefix + randomAlphanumeric(remainingLength);

  // Final length enforcement
  if (value.length > effectiveMax) {
    value = value.substring(0, effectiveMax);
  }
  if (value.length < effectiveMin) {
    value = value + randomAlphanumeric(effectiveMin - value.length);
  }

  // Validate against pattern if specified
  if (field.pattern) {
    try {
      const regex = new RegExp(`^${field.pattern}$`);
      if (!regex.test(value)) {
        // Try to generate a value matching the pattern
        // Simple retry strategy
        for (let i = 0; i < 20; i++) {
          const candidate = 'test' + randomAlphanumeric(targetLength - 4);
          const trimmed = candidate.substring(0, effectiveMax);
          if (regex.test(trimmed)) {
            value = trimmed;
            break;
          }
        }
      }
    } catch (e) {
      // Invalid pattern regex — ignore
    }
  }

  return { value, strategy: 'unknown-alphanumeric' };
}

// ─── Main Export ────────────────────────────────────────────────────────────

/**
 * Generate a synthetic field value based on field metadata.
 *
 * @param {object} field - Field metadata
 * @param {string} [field.type] - Input type (text, email, tel, number, file, select, etc.)
 * @param {string} [field.name] - Field name attribute
 * @param {string} [field.label] - Associated label text
 * @param {string} [field.placeholder] - Placeholder text
 * @param {string} [field.pattern] - Validation pattern regex
 * @param {number} [field.minlength] - Minimum length
 * @param {number} [field.maxlength] - Maximum length
 * @param {number} [field.min] - Minimum value (for number/range)
 * @param {number} [field.max] - Maximum value (for number/range)
 * @param {number} [field.step] - Step value (for number/range)
 * @param {string} [field.accept] - Accepted file types (for file inputs)
 * @param {boolean} [field.required] - Whether the field is required
 * @param {Array} [field.options] - Available options (for select fields)
 * @returns {{ value: string|object|null, strategy: string }}
 */
function generateFieldValue(field) {
  if (!field) {
    return { value: null, strategy: 'no-field-metadata' };
  }

  const fieldType = detectFieldType(field);

  switch (fieldType) {
    case 'email':
      return generateEmail(field);
    case 'tel':
      return generateTel(field);
    case 'name':
      return generateName(field);
    case 'iec':
      return generateIEC(field);
    case 'pan':
      return generatePAN(field);
    case 'select':
      return generateSelect(field);
    case 'file':
      return generateFile(field);
    case 'number':
      return generateNumber(field);
    case 'unknown':
    default:
      return generateUnknown(field);
  }
}

module.exports = {
  generateFieldValue,
  // Exported for testing
  detectFieldType,
  randomAlphanumeric,
  randomNumeric,
  constrainLength
};
