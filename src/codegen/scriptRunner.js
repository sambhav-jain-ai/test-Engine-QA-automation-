/**
 * scriptRunner.js
 * ───────────────
 * Writes a generated Playwright script to a temp file, executes it with `node`,
 * reads back the JSON result it wrote, and returns a structured result object.
 *
 * Each test case runs in its own child process — complete isolation.
 */

'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const TMP_SCRIPTS_DIR = path.resolve(process.cwd(), 'configs', 'tmp', 'scripts');

/**
 * Run a generated script string as a child Node.js process.
 *
 * @param {string} scriptSource  - generated JS source code
 * @param {string} caseId        - used for temp file naming
 * @param {string} resultPath    - where the script writes its JSON result
 * @param {number} timeoutMs     - kill after this many ms (default 30s)
 * @returns {Promise<{exitCode, stdout, stderr, result}>}
 */
async function runScript({ scriptSource, caseId, resultPath, timeoutMs = 25000, onLog }) {
  fs.mkdirSync(TMP_SCRIPTS_DIR, { recursive: true });

  const scriptPath = path.join(TMP_SCRIPTS_DIR, `test-${caseId}-${Date.now()}.js`);
  fs.writeFileSync(scriptPath, scriptSource, 'utf8');

  return new Promise((resolve) => {
    const child = spawn('node', [scriptPath], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      const text = chunk.toString();
      stdout += text;
      onLog?.(`  [${caseId}] ${text.trim()}`);
    });

    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      onLog?.(`  [${caseId}][STDERR] ${text.trim()}`);
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      // Clean up temp script
      try { fs.unlinkSync(scriptPath); } catch {}

      // Read result JSON written by the script
      let result = null;
      try {
        if (fs.existsSync(resultPath)) {
          result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
        }
      } catch {}

      if (!result) {
        result = {
          passed: false,
          failures: [killed ? `Timeout after ${timeoutMs}ms` : `Process exited ${code} with no result written`],
          status: 0,
          body: null,
          stdout,
          stderr
        };
      }

      resolve({ exitCode: code ?? 1, stdout, stderr, result, killed });
    });

    child.on('error', err => {
      clearTimeout(timer);
      try { fs.unlinkSync(scriptPath); } catch {}
      resolve({
        exitCode: -1,
        stdout: '',
        stderr: err.message,
        result: { passed: false, failures: [`Spawn error: ${err.message}`], status: 0, body: null },
        killed: false
      });
    });
  });
}

module.exports = { runScript };
