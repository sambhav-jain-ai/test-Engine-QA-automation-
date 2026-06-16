/**
 * Run Schemathesis property-based API tests against a synthesized OpenAPI spec.
 * Requires Schemathesis installed locally (uvx/pip) or Docker.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function commandExists(cmd, args = ['--version']) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { shell: true, stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

async function resolveSchemathesisCommand() {
  const candidates = [
    { cmd: 'uvx', args: ['schemathesis', '--version'], runPrefix: ['uvx', 'schemathesis'] },
    { cmd: 'schemathesis', args: ['--version'], runPrefix: ['schemathesis'] },
    { cmd: 'python', args: ['-m', 'schemathesis', '--version'], runPrefix: ['python', '-m', 'schemathesis'] },
    { cmd: 'py', args: ['-m', 'schemathesis', '--version'], runPrefix: ['py', '-m', 'schemathesis'] }
  ];

  for (const candidate of candidates) {
    if (await commandExists(candidate.cmd, candidate.args)) {
      return { type: 'native', prefix: candidate.runPrefix };
    }
  }

  if (await commandExists('docker', ['--version'])) {
    const daemonOk = await commandExists('docker', ['info']);
    if (daemonOk) return { type: 'docker', prefix: ['docker'] };
  }

  return null;
}

function buildDockerArgs({ specPath, baseUrl, reportPath, maxExamples, checks, headers }) {
  const specMount = path.dirname(specPath);
  const specFile = path.basename(specPath);
  const reportMount = path.dirname(reportPath);
  const reportFile = path.basename(reportPath);

  const args = [
    'run', '--rm',
    '-v', `${specMount}:/specs:ro`,
    '-v', `${reportMount}:/reports`,
    'schemathesis/schemathesis:stable',
    'run', `/specs/${specFile}`,
    `--base-url=${baseUrl}`,
    `--report-junit-path=/reports/${reportFile}`,
    `--max-examples=${maxExamples}`,
    `--checks=${checks}`
  ];

  for (const [key, value] of Object.entries(headers || {})) {
    args.push('-H', `${key}: ${value}`);
  }

  return args;
}

function buildNativeArgs(prefix, { specPath, baseUrl, reportPath, maxExamples, checks, headers }) {
  const args = [
    ...prefix,
    'run', specPath,
    `--base-url=${baseUrl}`,
    `--report-junit-path=${reportPath}`,
    `--max-examples=${maxExamples}`,
    `--checks=${checks}`
  ];

  for (const [key, value] of Object.entries(headers || {})) {
    args.push('-H', `${key}: ${value}`);
  }

  return args;
}

function runProcess(command, args, runId, onLine, useShell = false) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: useShell,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      text.split('\n').filter(Boolean).forEach((line) => onLine?.(`[schemathesis] ${line}`));
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      text.split('\n').filter(Boolean).forEach((line) => onLine?.(`[schemathesis:stderr] ${line}`));
    });

    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });

    child.on('error', (err) => {
      onLine?.(`[schemathesis] spawn error: ${err.message}`);
      resolve({ exitCode: -1, stdout, stderr: err.message });
    });
  });
}

async function runSchemathesis({
  specPath,
  config = {},
  runId,
  onLine,
  reportsDir
}) {
  const settings = config.upgrade?.schemathesis || config.discovery?.schemathesis || {};
  if (settings.enabled === false) {
    return { skipped: true, reason: 'disabled', exitCode: 0 };
  }

  if (!specPath || !fs.existsSync(specPath)) {
    return { skipped: true, reason: 'missing_spec', exitCode: 0 };
  }

  const outDir = reportsDir || path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(outDir, { recursive: true });

  const baseUrl = settings.baseUrl
    || config.suites?.api?.baseUrl
    || config.discovery?.apiBaseUrl
    || config.baseUrl;

  const reportPath = path.join(outDir, `schemathesis-${runId}.xml`);
  const maxExamples = Number(settings.maxExamples) > 0 ? Number(settings.maxExamples) : 20;
  const checks = settings.checks || 'not_a_server_error,status_code_conformance';
  const headers = {
    ...(config.suites?.api?.headers || {}),
    ...(settings.headers || {})
  };

  const resolved = await resolveSchemathesisCommand();
  if (!resolved) {
    onLine?.('[schemathesis] Not installed — skip with: pip install schemathesis OR docker pull schemathesis/schemathesis:stable');
    return { skipped: true, reason: 'not_installed', exitCode: 0 };
  }

  onLine?.(`[schemathesis] Running against ${specPath}`);
  onLine?.(`[schemathesis] Base URL: ${baseUrl}`);
  onLine?.(`[schemathesis] Runner: ${resolved.type}`);

  let command;
  let args;
  const useShell = process.platform === 'win32' && resolved.type === 'native';

  if (resolved.type === 'docker') {
    command = 'docker';
    args = buildDockerArgs({ specPath, baseUrl, reportPath, maxExamples, checks, headers });
  } else {
    command = resolved.prefix[0];
    args = buildNativeArgs(resolved.prefix, { specPath, baseUrl, reportPath, maxExamples, checks, headers });
  }

  const result = await runProcess(command, args, runId, onLine, useShell);

  if (resolved.type === 'docker' && result.exitCode !== 0 && /cannot find the file specified|failed to connect/i.test(result.stderr)) {
    onLine?.('[schemathesis] Docker daemon unavailable — install schemathesis locally: pip install schemathesis');
    return { skipped: true, reason: 'docker_unavailable', exitCode: 0 };
  }

  const summaryPath = path.join(outDir, `schemathesis-${runId}.summary.json`);
  fs.writeFileSync(summaryPath, JSON.stringify({
    runId,
    exitCode: result.exitCode,
    specPath,
    baseUrl,
    reportPath: fs.existsSync(reportPath) ? reportPath : null,
    maxExamples,
    checks,
    skipped: false
  }, null, 2), 'utf8');

  return {
    skipped: false,
    exitCode: result.exitCode,
    reportPath: fs.existsSync(reportPath) ? reportPath : null,
    summaryPath
  };
}

module.exports = {
  resolveSchemathesisCommand,
  runSchemathesis
};
