/**
 * classifiedReporter.test.js
 * ──────────────────────────
 * Tests for the classified HTML reporter module.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { writeClassifiedReport } = require('./classifiedReporter');

// Helper to clean up generated report files
function cleanup(reportPath) {
  try { if (reportPath && fs.existsSync(reportPath)) fs.unlinkSync(reportPath); } catch {}
}

describe('classifiedReporter', () => {
  const runId = 'test-run-001';
  let lastReportPath = null;

  afterEach(() => {
    cleanup(lastReportPath);
    lastReportPath = null;
  });

  describe('writeClassifiedReport', () => {
    test('8.1 exports writeClassifiedReport and returns { reportPath }', () => {
      const result = writeClassifiedReport({
        runId,
        config: {},
        results: [],
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 },
        classifications: []
      });
      lastReportPath = result.reportPath;

      expect(result).toHaveProperty('reportPath');
      expect(typeof result.reportPath).toBe('string');
      expect(result.reportPath).toContain(`report-${runId}.html`);
    });

    test('8.7 report file written to reports/report-{runId}.html', () => {
      const result = writeClassifiedReport({
        runId,
        config: {},
        results: [],
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 },
        classifications: []
      });
      lastReportPath = result.reportPath;

      expect(fs.existsSync(result.reportPath)).toBe(true);
      const expectedDir = path.resolve(process.cwd(), 'reports');
      expect(result.reportPath).toBe(path.join(expectedDir, `report-${runId}.html`));
    });

    test('8.2 produces HTML with classification badges (Backend=green, UI=blue, Mixed=purple)', () => {
      const results = [
        { id: 'TC-001', title: 'Login API', passed: true, failures: [], subResults: [{ method: 'POST', endpoint: '/api/login', status: 200 }] },
        { id: 'TC-002', title: 'Fill form', passed: true, failures: [], stepResults: [{ action: 'click', raw: 'click button', passed: true }], networkCapture: [] },
        { id: 'TC-003', title: 'Mixed test', passed: false, failures: ['endpoint not called'], stepResults: [], networkCapture: [] }
      ];
      const classifications = [
        { id: 'TC-001', label: 'backend', confidence: 0.9, signals: ['endpoint'] },
        { id: 'TC-002', label: 'ui', confidence: 0.85, signals: ['click keyword'] },
        { id: 'TC-003', label: 'mixed', confidence: 0.75, signals: ['endpoint', 'click keyword'] }
      ];
      const summary = { total: 3, passed: 2, failed: 1, skipped: 0, ui: 1, backend: 1, mixed: 1 };

      const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');

      // Check classification badges with correct colors
      expect(html).toContain('cls-badge-backend');
      expect(html).toContain('cls-badge-ui');
      expect(html).toContain('cls-badge-mixed');
      expect(html).toContain('#22c55e'); // green for backend
      expect(html).toContain('#3b82f6'); // blue for UI
      expect(html).toContain('#a855f7'); // purple for mixed
    });

    test('8.3 summary section shows counts and percentages by classification type', () => {
      const summary = { total: 10, passed: 7, failed: 2, skipped: 1, ui: 4, backend: 5, mixed: 1 };
      const classifications = [];
      const results = [];

      const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');

      // Classification Breakdown section exists
      expect(html).toContain('Classification Breakdown');
      // Counts
      expect(html).toContain('>4<'); // ui count
      expect(html).toContain('>5<'); // backend count
      expect(html).toContain('>1<'); // mixed count
      // Percentages
      expect(html).toContain('40.0%'); // ui percentage
      expect(html).toContain('50.0%'); // backend percentage
      expect(html).toContain('10.0%'); // mixed percentage
    });

    test('8.4 UI test results include expandable Network Capture section', () => {
      const results = [
        {
          id: 'TC-010',
          title: 'UI form test',
          passed: true,
          failures: [],
          networkCapture: [
            { method: 'POST', url: 'http://localhost:8091/api/users', status: 201 },
            { method: 'GET', url: 'http://localhost:8091/api/users/1', status: 200 }
          ],
          stepResults: [{ action: 'fill', raw: 'fill name field', passed: true }]
        }
      ];
      const classifications = [{ id: 'TC-010', label: 'ui', confidence: 0.85, signals: ['fill keyword'] }];
      const summary = { total: 1, passed: 1, failed: 0, skipped: 0, ui: 1, backend: 0, mixed: 0 };

      const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');

      expect(html).toContain('Network Capture');
      expect(html).toContain('2 calls');
      expect(html).toContain('POST');
      expect(html).toContain('/api/users');
      expect(html).toContain('201');
      expect(html).toContain('200');
    });

    test('8.5 UI test results include step-by-step execution log', () => {
      const results = [
        {
          id: 'TC-020',
          title: 'Multi-step UI flow',
          passed: true,
          failures: [],
          networkCapture: [],
          stepResults: [
            { action: 'navigate', raw: 'navigate to /dashboard', passed: true },
            { action: 'click', raw: 'click Register button', passed: true },
            { action: 'fill', raw: 'fill email field with test@test.com', passed: false, error: 'Element not found' }
          ]
        }
      ];
      const classifications = [{ id: 'TC-020', label: 'ui', confidence: 0.85, signals: ['navigate keyword'] }];
      const summary = { total: 1, passed: 1, failed: 0, skipped: 0, ui: 1, backend: 0, mixed: 0 };

      const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');

      expect(html).toContain('Step Execution Log');
      expect(html).toContain('3 steps');
      expect(html).toContain('[navigate]');
      expect(html).toContain('[click]');
      expect(html).toContain('[fill]');
      expect(html).toContain('navigate to /dashboard');
      expect(html).toContain('Element not found');
    });

    test('8.6 screenshots embedded as base64 inline with max-width 420px', () => {
      // Create a tiny test PNG file for embedding
      const evidenceDir = path.resolve(process.cwd(), 'evidence', 'codegen-suite', runId);
      fs.mkdirSync(evidenceDir, { recursive: true });

      // Minimal 1x1 PNG (valid PNG header + minimal data)
      const minimalPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      );
      const beforeFile = path.join(evidenceDir, 'TC-030-before.png');
      const failureFile = path.join(evidenceDir, 'TC-030-failure.png');
      fs.writeFileSync(beforeFile, minimalPng);
      fs.writeFileSync(failureFile, minimalPng);

      try {
        const results = [
          {
            id: 'TC-030',
            title: 'Screenshot test',
            passed: false,
            failures: ['step timeout'],
            networkCapture: [],
            stepResults: [{ action: 'click', raw: 'click submit', passed: false, error: 'timeout' }],
            screenshots: { before: beforeFile, failure: failureFile }
          }
        ];
        const classifications = [{ id: 'TC-030', label: 'ui', confidence: 0.85, signals: ['click keyword'] }];
        const summary = { total: 1, passed: 0, failed: 1, skipped: 0, ui: 1, backend: 0, mixed: 0 };

        const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
        lastReportPath = reportPath;

        const html = fs.readFileSync(reportPath, 'utf8');

        // Screenshots embedded as base64
        expect(html).toContain('data:image/png;base64,');
        // Max width constraint
        expect(html).toContain('max-width:420px');
        // Labels present
        expect(html).toContain('Before');
        expect(html).toContain('Failure');
      } finally {
        // Cleanup evidence files
        try { fs.unlinkSync(beforeFile); } catch {}
        try { fs.unlinkSync(failureFile); } catch {}
        try { fs.rmdirSync(evidenceDir); } catch {}
      }
    });

    test('8.6 missing screenshots show placeholder text', () => {
      const results = [
        {
          id: 'TC-040',
          title: 'Missing screenshot test',
          passed: false,
          failures: ['element not found'],
          networkCapture: [],
          stepResults: [],
          screenshots: { before: '/nonexistent/path.png', failure: '/nonexistent/failure.png' }
        }
      ];
      const classifications = [{ id: 'TC-040', label: 'ui', confidence: 0.85, signals: ['keyword'] }];
      const summary = { total: 1, passed: 0, failed: 1, skipped: 0, ui: 1, backend: 0, mixed: 0 };

      const { reportPath } = writeClassifiedReport({ runId, config: {}, results, summary, classifications });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');
      expect(html).toContain('Screenshot not available for this capture point');
    });

    test('empty results still produce a valid report', () => {
      const { reportPath } = writeClassifiedReport({
        runId,
        config: {},
        results: [],
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 },
        classifications: []
      });
      lastReportPath = reportPath;

      expect(fs.existsSync(reportPath)).toBe(true);
      const html = fs.readFileSync(reportPath, 'utf8');
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('Classification Breakdown');
      expect(html).toContain('0.0%');
      expect(html).toContain('No test results to display');
    });

    test('report is a self-contained HTML file with inline CSS', () => {
      const { reportPath } = writeClassifiedReport({
        runId,
        config: {},
        results: [],
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 },
        classifications: []
      });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');
      // Contains inline <style> block
      expect(html).toContain('<style>');
      // No external CSS links
      expect(html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/);
      // No external script references
      expect(html).not.toMatch(/<script[^>]+src=/);
    });

    test('badge dimensions meet minimum 20x14px requirement', () => {
      const { reportPath } = writeClassifiedReport({
        runId,
        config: {},
        results: [],
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 },
        classifications: []
      });
      lastReportPath = reportPath;

      const html = fs.readFileSync(reportPath, 'utf8');
      expect(html).toContain('min-width:20px');
      expect(html).toContain('min-height:14px');
    });
  });
});
