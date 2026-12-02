/**
 * stepParser.js
 * ─────────────
 * Parses the free-text "Steps" column from an Excel test case row into
 * structured action objects (StepAction) that the UI executor can interpret.
 *
 * Handles:
 *  - Multi-line text split by newlines, numbered lists (1. 2. 3.), or bullet points (-, *, •)
 *  - Action recognition: click, fill, select, navigate, upload, wait, verify, hover, scroll, press
 *  - Unrecognized steps default to action: 'unknown'
 *
 * StepAction = {
 *   action: 'click'|'fill'|'select'|'navigate'|'upload'|'wait'|'verify'|'hover'|'scroll'|'press'|'unknown',
 *   target: string,
 *   value: string|null,
 *   raw: string
 * }
 */

'use strict';

/**
 * Split raw steps text into individual step lines.
 * Handles newlines, numbered lists, and bullet points.
 */
function splitSteps(stepsText) {
  // First split by newlines
  let lines = stepsText.split(/\r?\n/);

  // Further split any line that contains multiple numbered items inline
  // e.g. "1. Do X 2. Do Y 3. Do Z"
  const expanded = [];
  for (const line of lines) {
    // Check if line has inline numbered items (e.g., "1. foo 2. bar")
    const inlineNumbered = line.split(/(?=\d+\.\s)/);
    if (inlineNumbered.length > 1) {
      expanded.push(...inlineNumbered);
    } else {
      expanded.push(line);
    }
  }

  // Clean each line: strip leading bullets, numbers, whitespace
  const cleaned = expanded
    .map(line => line.replace(/^\s*(?:[-*•]|\d+\.)\s*/, '').trim())
    .filter(line => line.length > 0);

  return cleaned;
}

/**
 * Action pattern matchers — ordered by specificity.
 * Each entry: { test: RegExp, action: string, extract: function(match, raw) → { target, value } }
 */
const ACTION_PATTERNS = [
  // Navigate actions: "navigate to", "go to", "open"
  {
    test: /^(?:navigate\s+to|go\s+to|open)\s+(.+)/i,
    action: 'navigate',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  // Upload actions: "upload X to Y", "attach file X to Y", "attach file"
  {
    test: /^(?:upload|attach\s+file)\s+(.+?)\s+(?:to|in|into)\s+(.+)/i,
    action: 'upload',
    extract: (match) => ({ target: match[2].trim(), value: match[1].trim() })
  },
  {
    test: /^(?:upload|attach\s+file)\s+(.+)/i,
    action: 'upload',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  {
    test: /^attach\s+file$/i,
    action: 'upload',
    extract: () => ({ target: 'file input', value: null })
  },
  // Select actions: "select X from Y", "choose X in Y", "choose X from Y", "select X in Y"
  {
    test: /^(?:select|choose)\s+(.+?)\s+(?:from|in|into)\s+(.+)/i,
    action: 'select',
    extract: (match) => ({ target: match[2].trim(), value: match[1].trim() })
  },
  // Fill actions: "enter/type/fill/input X in/into Y"
  {
    test: /^(?:enter|type|fill|input)\s+(.+?)\s+(?:in|into|on|to)\s+(.+)/i,
    action: 'fill',
    extract: (match) => ({ target: match[2].trim(), value: match[1].trim() })
  },
  // Fill actions alternative: "fill in X with Y" or "fill X with Y"
  {
    test: /^fill\s+(?:in\s+)?(.+?)\s+with\s+(.+)/i,
    action: 'fill',
    extract: (match) => ({ target: match[1].trim(), value: match[2].trim() })
  },
  // Click actions: "click on", "click the", "click", "press", "tap"
  {
    test: /^(?:click\s+on|click\s+the|click)\s+(.+)/i,
    action: 'click',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  {
    test: /^(?:press|tap)\s+(.+)/i,
    action: 'click',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  // Verify actions: "verify", "check", "ensure", "confirm", "validate"
  {
    test: /^(?:verify|check|ensure|confirm|validate)\s+(.+)/i,
    action: 'verify',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  // Wait actions: "wait for", "wait until"
  {
    test: /^(?:wait\s+for|wait\s+until)\s+(.+)/i,
    action: 'wait',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  // Hover actions: "hover over", "hover on"
  {
    test: /^hover\s+(?:over|on)\s+(.+)/i,
    action: 'hover',
    extract: (match) => ({ target: match[1].trim(), value: null })
  },
  // Scroll actions: "scroll to", "scroll down", "scroll up"
  {
    test: /^scroll\s+(?:to|down\s+to|up\s+to|down|up)\s*(.+)?/i,
    action: 'scroll',
    extract: (match) => ({ target: (match[1] || 'page').trim(), value: null })
  },
];

/**
 * Parse a single step line into a StepAction.
 * @param {string} stepLine - A single cleaned step line
 * @returns {StepAction}
 */
function parseOneLine(stepLine) {
  for (const pattern of ACTION_PATTERNS) {
    const match = stepLine.match(pattern.test);
    if (match) {
      const { target, value } = pattern.extract(match);
      return {
        action: pattern.action,
        target,
        value,
        raw: stepLine
      };
    }
  }

  // Unrecognized pattern
  return {
    action: 'unknown',
    target: stepLine,
    value: null,
    raw: stepLine
  };
}

/**
 * Parse multi-line steps text into an array of StepAction objects.
 *
 * @param {string} stepsText - Raw text from Steps column (may be multi-line, numbered)
 * @returns {Array<StepAction>}
 */
function parseSteps(stepsText) {
  if (!stepsText || typeof stepsText !== 'string' || stepsText.trim().length === 0) {
    return [];
  }

  const lines = splitSteps(stepsText);

  if (lines.length === 0) {
    // Non-empty input but only whitespace/bullets with no content — treat whole text as unknown
    return [{
      action: 'unknown',
      target: stepsText.trim(),
      value: null,
      raw: stepsText.trim()
    }];
  }

  return lines.map(line => parseOneLine(line));
}

module.exports = { parseSteps };
