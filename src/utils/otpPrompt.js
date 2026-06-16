/**
 * otpPrompt.js — Unified OTP Input Handler
 * ──────────────────────────────────────────
 * Provides a single `askOtp(message)` function that works in three modes:
 *
 * 1. **Callback (in-process server)**: When a callback is registered via
 *    `setOtpCallback()`, uses it to signal the server directly (no stdout parsing).
 *    This is the mode used by the unified pipeline running in-process.
 *
 * 2. **File-based (child process)**: When OTP_MODE=file env var is set, signals the
 *    server that OTP is needed via stdout, then polls for the user's response submitted
 *    via the web frontend.
 *
 * 3. **Terminal (direct execution)**: Falls back to readline for when the agent
 *    is run directly via `node src/agent-codegen-suite.js` without the server.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

// In-process OTP callback — set by the server when running pipeline in-process
let _otpCallback = null;

/**
 * Register a callback for in-process OTP requests.
 * The callback receives (message) and must return a Promise<string> with the OTP.
 *
 * @param {function|null} cb - Callback function: (message) => Promise<string>
 */
function setOtpCallback(cb) {
  _otpCallback = cb;
}

/**
 * Ask the user for an OTP code.
 * Priority: callback (in-process) → file-based (child process) → terminal.
 *
 * @param {string} [message='Enter OTP code'] - Prompt message
 * @returns {Promise<string>} The OTP string entered by the user
 */
async function askOtp(message = 'Enter OTP code') {
  // Priority 1: In-process callback (unified pipeline running inside server)
  if (_otpCallback && typeof _otpCallback === 'function') {
    return _otpCallback(message);
  }

  // Priority 2: File-based (child process spawned by server)
  const mode = process.env.OTP_MODE;
  if (mode === 'file') {
    return askOtpViaFile(message);
  }

  // Priority 3: Terminal (direct execution without server)
  return askOtpViaTerminal(message);
}

/**
 * File-based OTP: signal the parent server process and wait for the web UI response.
 */
async function askOtpViaFile(message) {
  const runId = process.env.OTP_RUN_ID || 'unknown';
  const tmpDir = process.env.OTP_TMP_DIR || path.resolve(process.cwd(), 'configs', 'tmp');

  const responseFile = path.join(tmpDir, `otp-response-${runId}.txt`);

  // Clean up any stale response file
  try { fs.unlinkSync(responseFile); } catch {}

  // Signal the server via stdout (server watches for this marker)
  process.stdout.write(`__OTP_NEEDED__${message}\n`);

  // Poll for the response file (server writes it when user submits OTP in the UI)
  const POLL_INTERVAL = 500;   // check every 500ms
  const MAX_WAIT = 300000;     // 5 minutes max wait
  const startTime = Date.now();

  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      try {
        if (fs.existsSync(responseFile)) {
          const otp = fs.readFileSync(responseFile, 'utf8').trim();
          clearInterval(timer);
          // Clean up
          try { fs.unlinkSync(responseFile); } catch {}
          resolve(otp);
        } else if (Date.now() - startTime > MAX_WAIT) {
          clearInterval(timer);
          reject(new Error('OTP timeout: no response received within 5 minutes'));
        }
      } catch (err) {
        // File system error — keep polling
      }
    }, POLL_INTERVAL);
  });
}

/**
 * Terminal-based OTP: classic readline prompt for direct execution.
 */
function askOtpViaTerminal(message) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question(`\n🔑 ${message}: `, (answer) => {
      rl.close();
      resolve((answer || '').trim());
    });
  });
}

module.exports = { askOtp, setOtpCallback };
