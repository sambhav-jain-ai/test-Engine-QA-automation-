'use strict';

const { generateFieldValue, detectFieldType, constrainLength } = require('./testDataGenerator');

describe('testDataGenerator', () => {
  describe('detectFieldType()', () => {
    it('detects email from input type', () => {
      expect(detectFieldType({ type: 'email' })).toBe('email');
    });

    it('detects tel from input type', () => {
      expect(detectFieldType({ type: 'tel' })).toBe('tel');
    });

    it('detects file from input type', () => {
      expect(detectFieldType({ type: 'file' })).toBe('file');
    });

    it('detects select from input type', () => {
      expect(detectFieldType({ type: 'select' })).toBe('select');
      expect(detectFieldType({ type: 'select-one' })).toBe('select');
    });

    it('detects number from input type', () => {
      expect(detectFieldType({ type: 'number' })).toBe('number');
      expect(detectFieldType({ type: 'range' })).toBe('number');
    });

    it('detects name from field name', () => {
      expect(detectFieldType({ type: 'text', name: 'fullName' })).toBe('name');
      expect(detectFieldType({ type: 'text', name: 'first_name' })).toBe('name');
      expect(detectFieldType({ type: 'text', label: 'User Name' })).toBe('name');
    });

    it('detects IEC code from field name', () => {
      expect(detectFieldType({ type: 'text', name: 'iecCode' })).toBe('iec');
      expect(detectFieldType({ type: 'text', label: 'IEC Number' })).toBe('iec');
    });

    it('detects PAN from field name', () => {
      expect(detectFieldType({ type: 'text', name: 'panNumber' })).toBe('pan');
      expect(detectFieldType({ type: 'text', label: 'PAN Card' })).toBe('pan');
    });

    it('returns unknown for unrecognized fields', () => {
      expect(detectFieldType({ type: 'text', name: 'comments' })).toBe('unknown');
    });
  });

  describe('generateFieldValue() — email', () => {
    it('generates email with @test-discovery.example domain', () => {
      const result = generateFieldValue({ type: 'email' });
      expect(result.strategy).toBe('email-synthetic');
      expect(result.value).toContain('@test-discovery.example');
      expect(result.value).toMatch(/^testdiscovery_/);
    });

    it('respects maxlength for email', () => {
      const result = generateFieldValue({ type: 'email', maxlength: 40 });
      expect(result.value.length).toBeLessThanOrEqual(40);
      expect(result.value).toContain('@test-discovery.example');
    });
  });

  describe('generateFieldValue() — tel', () => {
    it('generates 10-digit numeric string', () => {
      const result = generateFieldValue({ type: 'tel' });
      expect(result.strategy).toBe('tel-10digit');
      expect(result.value).toMatch(/^\d{10}$/);
    });

    it('respects minlength/maxlength', () => {
      const result = generateFieldValue({ type: 'tel', minlength: 12, maxlength: 12 });
      expect(result.value.length).toBe(12);
    });
  });

  describe('generateFieldValue() — name', () => {
    it('generates name with TestDiscovery_ prefix', () => {
      const result = generateFieldValue({ type: 'text', name: 'fullName' });
      expect(result.strategy).toBe('name-synthetic');
      expect(result.value).toMatch(/^TestDiscovery_/);
    });

    it('generates name between 4 and 50 chars', () => {
      const result = generateFieldValue({ type: 'text', name: 'name' });
      expect(result.value.length).toBeGreaterThanOrEqual(4);
      expect(result.value.length).toBeLessThanOrEqual(50);
    });

    it('respects maxlength constraint', () => {
      const result = generateFieldValue({ type: 'text', name: 'name', maxlength: 20 });
      expect(result.value.length).toBeLessThanOrEqual(20);
      expect(result.value).toMatch(/^TestDiscovery_/);
    });
  });

  describe('generateFieldValue() — IEC code', () => {
    it('generates 10-char alphanumeric IEC code', () => {
      const result = generateFieldValue({ type: 'text', name: 'iecCode' });
      expect(result.strategy).toBe('iec-code');
      expect(result.value).toMatch(/^[A-Z0-9]{10}$/);
    });
  });

  describe('generateFieldValue() — PAN', () => {
    it('generates PAN matching [A-Z]{5}[0-9]{4}[A-Z]', () => {
      const result = generateFieldValue({ type: 'text', name: 'panNumber' });
      expect(result.strategy).toBe('pan-format');
      expect(result.value).toMatch(/^[A-Z]{5}[0-9]{4}[A-Z]$/);
    });
  });

  describe('generateFieldValue() — select', () => {
    it('selects first non-disabled non-empty option', () => {
      const result = generateFieldValue({
        type: 'select',
        options: [
          { value: '', disabled: false },
          { value: 'opt1', disabled: true },
          { value: 'opt2', disabled: false }
        ]
      });
      expect(result.strategy).toBe('select-first-valid');
      expect(result.value).toBe('opt2');
    });

    it('returns null when all options are disabled or empty', () => {
      const result = generateFieldValue({
        type: 'select',
        options: [
          { value: '', disabled: false },
          { value: 'opt1', disabled: true }
        ]
      });
      expect(result.strategy).toBe('select-no-valid-option');
      expect(result.value).toBeNull();
    });

    it('handles string options array', () => {
      const result = generateFieldValue({
        type: 'select',
        options: ['', 'first', 'second']
      });
      expect(result.value).toBe('first');
    });
  });

  describe('generateFieldValue() — file', () => {
    it('generates 1KB file with accepted type', () => {
      const result = generateFieldValue({ type: 'file', accept: '.pdf' });
      expect(result.strategy).toBe('file-accepted-type');
      expect(result.value.mimeType).toBe('application/pdf');
      expect(result.value.extension || result.value.name).toContain('.pdf');
      expect(result.value.size).toBe(1024);
    });

    it('generates 1KB plain text file when no accept attribute', () => {
      const result = generateFieldValue({ type: 'file' });
      expect(result.strategy).toBe('file-default-txt');
      expect(result.value.mimeType).toBe('text/plain');
      expect(result.value.name).toContain('.txt');
      expect(result.value.size).toBe(1024);
    });
  });

  describe('generateFieldValue() — number', () => {
    it('generates number within min/max bounds', () => {
      const result = generateFieldValue({ type: 'number', min: 10, max: 20, step: 1 });
      const numValue = Number(result.value);
      expect(numValue).toBeGreaterThanOrEqual(10);
      expect(numValue).toBeLessThanOrEqual(20);
    });

    it('respects step attribute', () => {
      const result = generateFieldValue({ type: 'number', min: 0, max: 100, step: 5 });
      const numValue = Number(result.value);
      expect(numValue % 5).toBe(0);
    });
  });

  describe('generateFieldValue() — unknown (fallback)', () => {
    it('generates 8-20 char alphanumeric string', () => {
      const result = generateFieldValue({ type: 'text', name: 'someField' });
      expect(result.strategy).toBe('unknown-alphanumeric');
      expect(result.value.length).toBeGreaterThanOrEqual(8);
      expect(result.value.length).toBeLessThanOrEqual(20);
    });

    it('includes "test" for synthetic marking', () => {
      const result = generateFieldValue({ type: 'text', name: 'comments' });
      expect(result.value.toLowerCase()).toContain('test');
    });

    it('respects custom minlength/maxlength', () => {
      const result = generateFieldValue({ type: 'text', name: 'code', minlength: 5, maxlength: 10 });
      expect(result.value.length).toBeGreaterThanOrEqual(5);
      expect(result.value.length).toBeLessThanOrEqual(10);
    });
  });

  describe('generateFieldValue() — edge cases', () => {
    it('handles null field', () => {
      const result = generateFieldValue(null);
      expect(result.value).toBeNull();
      expect(result.strategy).toBe('no-field-metadata');
    });

    it('handles empty field object', () => {
      const result = generateFieldValue({});
      expect(result.strategy).toBe('unknown-alphanumeric');
      expect(result.value).toBeDefined();
    });
  });

  describe('constrainLength()', () => {
    it('truncates string exceeding maxlength', () => {
      expect(constrainLength('abcdefgh', undefined, 5)).toBe('abcde');
    });

    it('pads string below minlength', () => {
      const result = constrainLength('ab', 5, undefined);
      expect(result.length).toBe(5);
      expect(result.startsWith('ab')).toBe(true);
    });

    it('returns unchanged when within bounds', () => {
      expect(constrainLength('hello', 3, 10)).toBe('hello');
    });
  });
});
