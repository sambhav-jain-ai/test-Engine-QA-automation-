/**
 * stepParser.test.js
 * ──────────────────
 * Unit tests for the step parser module.
 */

'use strict';

const { parseSteps } = require('./stepParser');

describe('stepParser - parseSteps', () => {
  // ─── 3.1 Exports parseSteps returning Array<StepAction> ───

  it('returns an empty array for null/undefined/empty input', () => {
    expect(parseSteps(null)).toEqual([]);
    expect(parseSteps(undefined)).toEqual([]);
    expect(parseSteps('')).toEqual([]);
    expect(parseSteps('   ')).toEqual([]);
  });

  it('returns an array of StepAction objects', () => {
    const result = parseSteps('Click on the Submit button');
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]).toHaveProperty('action');
    expect(result[0]).toHaveProperty('target');
    expect(result[0]).toHaveProperty('value');
    expect(result[0]).toHaveProperty('raw');
  });

  // ─── 3.2 Splits multi-line text ───

  describe('splitting', () => {
    it('splits by newlines', () => {
      const text = 'Click on Login\nEnter admin in Username\nPress Submit';
      const result = parseSteps(text);
      expect(result).toHaveLength(3);
    });

    it('splits by numbered lists', () => {
      const text = '1. Click on Login\n2. Enter admin in Username\n3. Press Submit';
      const result = parseSteps(text);
      expect(result).toHaveLength(3);
    });

    it('splits by bullet points (dash)', () => {
      const text = '- Click on Login\n- Enter admin in Username\n- Press Submit';
      const result = parseSteps(text);
      expect(result).toHaveLength(3);
    });

    it('splits by bullet points (asterisk)', () => {
      const text = '* Click on Login\n* Enter admin in Username';
      const result = parseSteps(text);
      expect(result).toHaveLength(2);
    });

    it('splits by bullet points (bullet character)', () => {
      const text = '• Click on Login\n• Enter admin in Username';
      const result = parseSteps(text);
      expect(result).toHaveLength(2);
    });

    it('handles inline numbered lists (1. foo 2. bar)', () => {
      const text = '1. Click Login 2. Enter admin in Username 3. Press Submit';
      const result = parseSteps(text);
      expect(result).toHaveLength(3);
    });
  });

  // ─── 3.3 Recognizes click actions ───

  describe('click actions', () => {
    it('recognizes "click on"', () => {
      const result = parseSteps('Click on the Register button');
      expect(result[0].action).toBe('click');
      expect(result[0].target).toBe('the Register button');
    });

    it('recognizes "click the"', () => {
      const result = parseSteps('Click the Submit button');
      expect(result[0].action).toBe('click');
      expect(result[0].target).toBe('Submit button');
    });

    it('recognizes "press"', () => {
      const result = parseSteps('Press the Login button');
      expect(result[0].action).toBe('click');
      expect(result[0].target).toBe('the Login button');
    });

    it('recognizes "tap"', () => {
      const result = parseSteps('Tap the menu icon');
      expect(result[0].action).toBe('click');
      expect(result[0].target).toBe('the menu icon');
    });

    it('is case-insensitive', () => {
      const result = parseSteps('CLICK ON the button');
      expect(result[0].action).toBe('click');
    });
  });

  // ─── 3.4 Recognizes fill actions ───

  describe('fill actions', () => {
    it('recognizes "enter X in Y"', () => {
      const result = parseSteps('Enter admin@test.com in Email field');
      expect(result[0].action).toBe('fill');
      expect(result[0].target).toBe('Email field');
      expect(result[0].value).toBe('admin@test.com');
    });

    it('recognizes "type X into Y"', () => {
      const result = parseSteps('Type password123 into Password field');
      expect(result[0].action).toBe('fill');
      expect(result[0].target).toBe('Password field');
      expect(result[0].value).toBe('password123');
    });

    it('recognizes "fill X in Y"', () => {
      const result = parseSteps('Fill John in the Name input');
      expect(result[0].action).toBe('fill');
      expect(result[0].target).toBe('the Name input');
      expect(result[0].value).toBe('John');
    });

    it('recognizes "input X in Y"', () => {
      const result = parseSteps('Input 12345 in ZIP code');
      expect(result[0].action).toBe('fill');
      expect(result[0].target).toBe('ZIP code');
      expect(result[0].value).toBe('12345');
    });

    it('recognizes "fill in X with Y"', () => {
      const result = parseSteps('Fill in the email field with test@example.com');
      expect(result[0].action).toBe('fill');
      expect(result[0].target).toBe('the email field');
      expect(result[0].value).toBe('test@example.com');
    });
  });

  // ─── 3.5 Recognizes select actions ───

  describe('select actions', () => {
    it('recognizes "select X from Y"', () => {
      const result = parseSteps('Select Admin from the Role dropdown');
      expect(result[0].action).toBe('select');
      expect(result[0].target).toBe('the Role dropdown');
      expect(result[0].value).toBe('Admin');
    });

    it('recognizes "choose X in Y"', () => {
      const result = parseSteps('Choose English in Language selector');
      expect(result[0].action).toBe('select');
      expect(result[0].target).toBe('Language selector');
      expect(result[0].value).toBe('English');
    });

    it('recognizes "select X in Y"', () => {
      const result = parseSteps('Select USD in currency dropdown');
      expect(result[0].action).toBe('select');
      expect(result[0].target).toBe('currency dropdown');
      expect(result[0].value).toBe('USD');
    });
  });

  // ─── 3.6 Recognizes navigate actions ───

  describe('navigate actions', () => {
    it('recognizes "navigate to"', () => {
      const result = parseSteps('Navigate to the Settings page');
      expect(result[0].action).toBe('navigate');
      expect(result[0].target).toBe('the Settings page');
    });

    it('recognizes "go to"', () => {
      const result = parseSteps('Go to http://localhost:3000/dashboard');
      expect(result[0].action).toBe('navigate');
      expect(result[0].target).toBe('http://localhost:3000/dashboard');
    });

    it('recognizes "open"', () => {
      const result = parseSteps('Open the admin panel');
      expect(result[0].action).toBe('navigate');
      expect(result[0].target).toBe('the admin panel');
    });
  });

  // ─── 3.7 Recognizes upload actions ───

  describe('upload actions', () => {
    it('recognizes "upload X to Y"', () => {
      const result = parseSteps('Upload report.pdf to the Documents section');
      expect(result[0].action).toBe('upload');
      expect(result[0].target).toBe('the Documents section');
      expect(result[0].value).toBe('report.pdf');
    });

    it('recognizes "attach file X to Y"', () => {
      const result = parseSteps('Attach file image.png to the Avatar upload');
      expect(result[0].action).toBe('upload');
      expect(result[0].target).toBe('the Avatar upload');
      expect(result[0].value).toBe('image.png');
    });

    it('recognizes "attach file" alone', () => {
      const result = parseSteps('Attach file');
      expect(result[0].action).toBe('upload');
    });
  });

  // ─── 3.8 Recognizes verify actions ───

  describe('verify actions', () => {
    it('recognizes "verify"', () => {
      const result = parseSteps('Verify the success message is displayed');
      expect(result[0].action).toBe('verify');
      expect(result[0].target).toBe('the success message is displayed');
    });

    it('recognizes "check"', () => {
      const result = parseSteps('Check that the user is redirected to dashboard');
      expect(result[0].action).toBe('verify');
      expect(result[0].target).toBe('that the user is redirected to dashboard');
    });

    it('recognizes "ensure"', () => {
      const result = parseSteps('Ensure the form is submitted successfully');
      expect(result[0].action).toBe('verify');
      expect(result[0].target).toBe('the form is submitted successfully');
    });

    it('recognizes "confirm"', () => {
      const result = parseSteps('Confirm the notification appears');
      expect(result[0].action).toBe('verify');
      expect(result[0].target).toBe('the notification appears');
    });

    it('recognizes "validate"', () => {
      const result = parseSteps('Validate that error message shows');
      expect(result[0].action).toBe('verify');
      expect(result[0].target).toBe('that error message shows');
    });
  });

  // ─── 3.9 Every StepAction has a non-empty raw field ───

  describe('raw field', () => {
    it('every action has a non-empty raw field', () => {
      const text = '1. Navigate to login page\n2. Enter admin in username\n3. Click Submit\n4. Verify dashboard loaded';
      const result = parseSteps(text);
      for (const step of result) {
        expect(step.raw).toBeTruthy();
        expect(step.raw.length).toBeGreaterThan(0);
      }
    });

    it('raw field contains the original step text', () => {
      const result = parseSteps('Click on the big red button');
      expect(result[0].raw).toBe('Click on the big red button');
    });
  });

  // ─── 3.10 Returns at least one StepAction for any non-empty input ───

  describe('unknown action fallback', () => {
    it('returns unknown action for unrecognized patterns', () => {
      const result = parseSteps('Do something weird and magical');
      expect(result).toHaveLength(1);
      expect(result[0].action).toBe('unknown');
      expect(result[0].target).toBe('Do something weird and magical');
      expect(result[0].raw).toBe('Do something weird and magical');
    });

    it('returns at least one StepAction for any non-empty input', () => {
      const result = parseSteps('xyz123');
      expect(result.length).toBeGreaterThanOrEqual(1);
    });

    it('handles mixed recognized and unrecognized steps', () => {
      const text = 'Click Login\nDo a backflip\nVerify success';
      const result = parseSteps(text);
      expect(result).toHaveLength(3);
      expect(result[0].action).toBe('click');
      expect(result[1].action).toBe('unknown');
      expect(result[2].action).toBe('verify');
    });
  });

  // ─── Additional edge cases ───

  describe('edge cases', () => {
    it('handles wait actions', () => {
      const result = parseSteps('Wait for the page to load');
      expect(result[0].action).toBe('wait');
      expect(result[0].target).toBe('the page to load');
    });

    it('handles hover actions', () => {
      const result = parseSteps('Hover over the profile icon');
      expect(result[0].action).toBe('hover');
      expect(result[0].target).toBe('the profile icon');
    });

    it('handles scroll actions', () => {
      const result = parseSteps('Scroll to the bottom of the page');
      expect(result[0].action).toBe('scroll');
      expect(result[0].target).toBe('the bottom of the page');
    });

    it('handles scroll down without target', () => {
      const result = parseSteps('Scroll down');
      expect(result[0].action).toBe('scroll');
    });

    it('value is null for actions that do not use it', () => {
      const result = parseSteps('Click on Submit');
      expect(result[0].value).toBeNull();
    });
  });
});
