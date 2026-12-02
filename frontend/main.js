/**
 * main.js — TestEngine Frontend Logic
 * =====================================
 * Handles all UI interactions and API communication with the local server.
 *
 * TWO RUN MODES:
 *   1. "Run Suite from XLSX" → POST /api/v1/run-xlsx-suite
 *      4-step pipeline: Discovery → Upgrade → Map → Execute XLSX test cases
 *
 *
 * UPLOAD FLOW:
 *   Select/drop XLSX → Upload button appears → click Upload → file saved on server
 *   → "Run Suite from XLSX" button becomes active
 */

const API_BASE = window.location.origin;

// Tracks whether a file has been uploaded this session
let fileUploaded = false;

// ─── Validation Utilities ─────────────────────────────────────────────────────

/**
 * Check if a URL is valid (must be http:// or https://).
 * @param {string} url
 * @returns {boolean}
 */
function isValidUrl(url) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Show inline validation errors next to their respective fields.
 * @param {Array<{field: string, message: string}>} errors
 */
function showValidationErrors(errors) {
    for (const { field, message } of errors) {
        const el = document.getElementById(field);
        if (!el) continue;

        // Find the closest parent container to append error below
        const container = el.closest('section') || el.closest('div') || el.parentElement;

        // Add red border to the input/field
        const inputWrapper = el.closest('.border') || el;
        inputWrapper.classList.add('border-error', 'ring-2', 'ring-error/30');
        inputWrapper.setAttribute('data-validation-error', 'true');

        // Create error message element
        const errorDiv = document.createElement('div');
        errorDiv.className = 'validation-error flex items-center gap-1 mt-1 px-2 py-1 text-error font-label-md text-[12px] animate-pulse';
        errorDiv.innerHTML = `<span class="material-symbols-outlined text-[16px]">error</span> ${message}`;
        errorDiv.setAttribute('data-validation-error', 'true');

        // Insert after the input container
        const inputContainer = el.closest('.flex') || el.closest('.border') || el;
        inputContainer.parentElement.insertBefore(errorDiv, inputContainer.nextSibling);
    }

    // Auto-clear after 5 seconds
    setTimeout(clearValidationErrors, 5000);
}

/**
 * Clear all inline validation errors.
 */
function clearValidationErrors() {
    // Remove error messages
    document.querySelectorAll('[data-validation-error="true"]').forEach(el => {
        if (el.classList.contains('validation-error')) {
            el.remove();
        } else {
            el.classList.remove('border-error', 'ring-2', 'ring-error/30');
            el.removeAttribute('data-validation-error');
        }
    });
}

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {

    // Single unified run button
    document.getElementById('run-unified-btn')?.addEventListener('click', () => executeRun('unified'));

    // Clear validation errors on input change
    document.getElementById('target-url')?.addEventListener('input', clearValidationErrors);
    document.getElementById('backend-api-url')?.addEventListener('input', clearValidationErrors);

    // Screenshot toggle — show warning when enabled
    const ssToggle = document.getElementById('screenshot-toggle');
    const ssWarning = document.getElementById('screenshot-warning');
    if (ssToggle && ssWarning) {
        ssToggle.addEventListener('change', () => {
            ssWarning.classList.toggle('hidden', !ssToggle.checked);
        });
    }

    // Dual URL — backend API field is always visible (no toggle needed)

    // File upload zone
    setupDropzone();

    // Upload button
    document.getElementById('upload-btn')?.addEventListener('click', uploadFile);

    // Remove file button
    document.getElementById('remove-file-btn')?.addEventListener('click', removeFile);
});

// ─── Dropzone Setup ───────────────────────────────────────────────────────────
function setupDropzone() {
    const dropzone  = document.getElementById('dropzone');
    const fileInput = document.getElementById('suite-file-input');
    if (!dropzone || !fileInput) return;

    // Click → open file picker
    dropzone.addEventListener('click', () => fileInput.click());

    // File selected via picker
    fileInput.addEventListener('change', (e) => {
        if (e.target.files[0]) onFileSelected(e.target.files[0]);
    });

    // Drag-and-drop
    ['dragenter', 'dragover'].forEach(ev => {
        dropzone.addEventListener(ev, (e) => {
            e.preventDefault();
            dropzone.classList.add('bg-secondary/5', 'border-secondary');
        });
    });
    ['dragleave', 'drop'].forEach(ev => {
        dropzone.addEventListener(ev, (e) => {
            e.preventDefault();
            dropzone.classList.remove('bg-secondary/5', 'border-secondary');
            if (ev === 'drop' && e.dataTransfer.files[0]) {
                onFileSelected(e.dataTransfer.files[0]);
            }
        });
    });
}

// ─── File Selected ────────────────────────────────────────────────────────────
function onFileSelected(file) {
    const label     = document.getElementById('dropzone-label');
    const uploadBtn = document.getElementById('upload-btn');
    const status    = document.getElementById('upload-status');

    const validExt = /\.(xlsx|xls|csv)$/i.test(file.name);
    if (!validExt) {
        if (label) label.textContent = `❌ Invalid file: ${file.name} — use .xlsx, .xls, or .csv`;
        return;
    }

    const sizeKB = (file.size / 1024).toFixed(1);
    if (label)     label.textContent = `📎 ${file.name} (${sizeKB} KB) — click Upload to send to server`;
    if (status)    { status.classList.add('hidden'); status.textContent = ''; }
    if (uploadBtn) uploadBtn.classList.remove('hidden');

    // Store file reference for upload
    window._pendingFile = file;
    fileUploaded = false; // reset — user selected a new file
}

// ─── Upload XLSX to Server ────────────────────────────────────────────────────
async function uploadFile() {
    const file      = window._pendingFile;
    const uploadBtn = document.getElementById('upload-btn');
    const status    = document.getElementById('upload-status');
    const label     = document.getElementById('dropzone-label');

    if (!file) { alert('No file selected.'); return; }

    // UI: uploading state
    if (uploadBtn) { uploadBtn.disabled = true; uploadBtn.textContent = 'Uploading…'; }
    if (status)    { status.classList.remove('hidden'); status.textContent = 'Sending file to server…'; status.className = 'text-[11px] font-label-md px-3 py-2 rounded-lg bg-surface-container text-outline'; }

    try {
        const formData = new FormData();
        formData.append('suite_file', file);

        const res  = await fetch(`${API_BASE}/api/v1/upload-suite`, { method: 'POST', body: formData });
        const data = await res.json();

        if (res.ok && data.success) {
            if (label)     label.textContent = `✅ ${data.filename} — ready to run`;
            if (uploadBtn) { uploadBtn.textContent = '✅ Uploaded'; uploadBtn.classList.replace('bg-secondary', 'bg-on-tertiary-container/20'); uploadBtn.classList.add('text-on-tertiary-container'); }
            if (status)    { status.textContent = `File saved on server as: ${data.filename}`; status.className = 'text-[11px] font-label-md px-3 py-2 rounded-lg bg-on-tertiary-container/10 text-on-tertiary-container'; status.classList.remove('hidden'); }
            fileUploaded = true;
            // Show remove button
            const removeBtn = document.getElementById('remove-file-btn');
            if (removeBtn) removeBtn.classList.remove('hidden');
        } else {
            throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
        }
    } catch (err) {
        if (label)     label.textContent = `❌ Upload error: ${err.message}`;
        if (status)    { status.textContent = `Error: ${err.message}`; status.className = 'text-[11px] font-label-md px-3 py-2 rounded-lg bg-error/10 text-error'; status.classList.remove('hidden'); }
        if (uploadBtn) { uploadBtn.disabled = false; uploadBtn.textContent = '↑ Upload to Server'; uploadBtn.classList.replace('bg-on-tertiary-container/20', 'bg-secondary'); uploadBtn.classList.remove('text-on-tertiary-container'); uploadBtn.classList.add('text-on-secondary'); }
        fileUploaded = false;
    }
}

// ─── Remove Uploaded File ─────────────────────────────────────────────────────
async function removeFile() {
    const label     = document.getElementById('dropzone-label');
    const uploadBtn = document.getElementById('upload-btn');
    const status    = document.getElementById('upload-status');
    const removeBtn = document.getElementById('remove-file-btn');

    try {
        const res  = await fetch(`${API_BASE}/api/v1/upload-suite`, { method: 'DELETE' });
        const data = await res.json();

        if (res.ok && data.success) {
            if (label)     label.textContent = 'Drop .xlsx / .csv here, or click to browse';
            if (uploadBtn) { uploadBtn.classList.add('hidden'); uploadBtn.disabled = false; uploadBtn.textContent = '↑ Upload to Server'; uploadBtn.className = 'hidden w-full py-2 rounded-lg bg-secondary text-on-secondary font-label-md hover:bg-secondary/90 transition-colors'; }
            if (status)    { status.textContent = ''; status.classList.add('hidden'); }
            if (removeBtn) removeBtn.classList.add('hidden');
            fileUploaded = false;
            window._pendingFile = null;
        } else {
            throw new Error(data.error || 'Delete failed');
        }
    } catch (err) {
        if (status) { status.textContent = `Remove failed: ${err.message}`; status.className = 'text-[11px] font-label-md px-3 py-2 rounded-lg bg-error/10 text-error'; status.classList.remove('hidden'); }
    }
}

// ─── Main Run Handler ─────────────────────────────────────────────────────────
async function executeRun(mode) {
    const targetUrl  = document.getElementById('target-url')?.value.trim()  || '';
    const backendUrl = document.getElementById('backend-api-url')?.value.trim() || '';
    const username   = document.getElementById('username')?.value.trim()    || '';
    const password   = document.getElementById('password')?.value           || '';

    // ── Pre-flight Validation (instant, blocks execution) ──
    clearValidationErrors();
    const errors = [];

    // 1. URL validation — must be a valid http/https URL
    if (!targetUrl) {
        errors.push({ field: 'target-url', message: 'Please enter a Target Environment URL' });
    } else if (!isValidUrl(targetUrl)) {
        errors.push({ field: 'target-url', message: 'Invalid URL format — must start with http:// or https://' });
    }

    // 2. Backend URL validation (optional, but if provided must be valid)
    if (backendUrl && !isValidUrl(backendUrl)) {
        errors.push({ field: 'backend-api-url', message: 'Invalid Backend API URL format — must start with http:// or https://' });
    }

    // 3. XLSX/CSV file must be uploaded — hard stop
    if (!fileUploaded) {
        errors.push({ field: 'dropzone', message: 'Please upload an Excel (.xlsx) or CSV file before running' });
    }

    // Show errors and stop execution
    if (errors.length > 0) {
        showValidationErrors(errors);
        return;
    }

    // ── Gather payload ──
    const screenshotsEnabled = document.getElementById('screenshot-toggle')?.checked || false;
    const aiBatchSize = parseInt(document.getElementById('ai-batch-size')?.value || '55', 10);
    const payload = {
        target_url:  targetUrl,
        backend_url: backendUrl || undefined,
        auth:        { username, password },
        screenshots: screenshotsEnabled,
        aiBatchSize
    };

    const endpoint  = mode === 'unified'  ? '/api/v1/run-unified'
                    : mode === 'codegen' ? '/api/v1/run-codegen'
                    : '/api/v1/run-xlsx-suite';
    const modeLabel = mode === 'unified'  ? '🚀 Unified Pipeline (UI Crawl → API Test → AI Retry)'
                    : mode === 'codegen' ? '🤖 Autonomous Codegen Suite (Endpoints → Scripts → Execute)'
                    : '📊 XLSX Suite (Discovery → Upgrade → Map → Execute)';

    // ── UI: loading state ──
    const btnId = mode === 'unified'  ? 'run-unified-btn'
                : mode === 'codegen' ? 'run-codegen-btn'
                : 'run-suite-btn';
    const btn   = document.getElementById(btnId);
    const savedHTML = btn?.innerHTML || '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `
            <div class="relative z-10 flex items-center justify-center gap-md">
                <span class="material-symbols-outlined text-2xl animate-spin">sync</span>
                <span class="font-headline-md font-bold">${mode === 'codegen' ? 'Generating & Running…' : mode === 'suite' ? 'Running Suite…' : 'Running Test…'}</span>
            </div>`;
    }

    // Show console
    const consolePanel = document.getElementById('console-panel');
    const consoleText  = document.getElementById('console-text');
    if (consolePanel) consolePanel.classList.remove('hidden');
    if (consoleText)  consoleText.textContent = `${modeLabel}\nConnecting to ${API_BASE}…\n\n`;

    // Show pipeline steps for suite or unified mode
    const stepsDiv = document.getElementById('pipeline-steps');
    if ((mode === 'suite' || mode === 'unified') && stepsDiv) {
        stepsDiv.classList.remove('hidden');
        if (mode === 'unified') {
            // 3-phase layout
            stepsDiv.className = stepsDiv.className.replace(/grid-cols-\d/g, '');
            stepsDiv.classList.add('grid', 'grid-cols-3', 'gap-sm');
            stepsDiv.setAttribute('data-mode', 'unified');
            setStep(1, 'waiting'); setStep(2, 'waiting'); setStep(3, 'waiting');
            const step4 = document.getElementById('step-4');
            if (step4) step4.classList.add('hidden');
        } else {
            // 4-step legacy layout
            stepsDiv.className = stepsDiv.className.replace(/grid-cols-\d/g, '');
            stepsDiv.classList.add('grid', 'grid-cols-4', 'gap-sm');
            stepsDiv.setAttribute('data-mode', 'suite');
            const step4 = document.getElementById('step-4');
            if (step4) step4.classList.remove('hidden');
            setStep(1, 'waiting'); setStep(2, 'waiting'); setStep(3, 'waiting'); setStep(4, 'waiting');
        }
    } else if (stepsDiv) {
        stepsDiv.classList.add('hidden');
    }

    // Hide old report link
    const linkContainer = document.getElementById('report-link-container');
    if (linkContainer) linkContainer.classList.add('hidden');

    try {
        // 1. Start the run
        const startRes = await fetch(`${API_BASE}${endpoint}`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(payload)
        });

        if (!startRes.ok) {
            const err = await startRes.json().catch(() => ({ error: `HTTP ${startRes.status}` }));
            throw new Error(err.error || `Server returned ${startRes.status}`);
        }

        const { runId, poll_url, message } = await startRes.json();
        appendConsole(consoleText, `✅ ${message}\nRun ID: ${runId}\n\nLive logs:\n${'─'.repeat(50)}\n`);

        // Start live preview polling
        startPreviewPolling(runId);

        // 2. Poll logs with pipeline step tracking
        await pollLogs(runId, poll_url, consoleText, mode);

        // 3. Final completion check
        const completion = await fetch(`${API_BASE}/api/v1/complete/${runId}`)
            .then(r => r.json())
            .catch(() => ({ done: false }));

        if (completion.done) {
            // Stop live preview
            stopPreviewPolling();
            // Update pipeline steps to done
            if (mode === 'suite' && completion.steps) {
                setStep(1, 'done');
                setStep(2, completion.steps.upgrade === 0 ? 'done' : 'done');
                setStep(3, completion.steps.mapping === 0 ? 'done' : 'done');
                setStep(4, completion.steps.suite === 0 ? 'done' : 'active');
            }

            const allPassed = completion.exitCode === 0;
            const statusLine = allPassed
                ? '✅ ALL TESTS COMPLETE — PASSED'
                : `⚠️  Run complete (exit code: ${completion.exitCode})`;

            appendConsole(consoleText, `\n${'═'.repeat(50)}\n${statusLine}`);

            if (mode === 'suite' && completion.steps) {
                appendConsole(consoleText,
                    `\n  Step 1 Discovery : exit ${completion.steps.discovery}` +
                    `\n  Step 2 Upgrade   : exit ${completion.steps.upgrade}` +
                    `\n  Step 3 Mapping   : exit ${completion.steps.mapping}` +
                    `\n  Step 4 Suite     : exit ${completion.steps.suite}`
                );
            }

            if (completion.upgrade?.bruno?.dir) {
                appendConsole(consoleText, `\n📦 Bruno collection ready — open in Bruno: ${completion.upgrade.bruno.dir}`);
            }
            if (completion.upgrade?.openapi?.json) {
                appendConsole(consoleText, `\n📘 OpenAPI spec: ${completion.upgrade.openapi.json}`);
            }

            if (completion.report_url) {
                appendConsole(consoleText, `\n📄 Report: ${API_BASE}${completion.report_url}`);
                showReportLink(completion.report_url);
            } else {
                appendConsole(consoleText, '\n\u26a0\ufe0f  No report file was generated. Check the terminal for errors.');
            }

            // Update console badge
            const badge = document.getElementById('console-badge');
            if (badge) {
                badge.innerHTML = allPassed
                    ? '<span class="material-symbols-outlined text-[14px]">check_circle</span><span class="font-label-md text-[10px] uppercase text-on-tertiary-container">Done</span>'
                    : '<span class="material-symbols-outlined text-[14px]">check_circle</span><span class="font-label-md text-[10px] uppercase text-on-tertiary-container">Done</span>';
                badge.className = allPassed
                    ? 'px-3 py-1 bg-on-tertiary-container/10 text-on-tertiary-container rounded-full flex items-center gap-1'
                    : 'px-3 py-1 bg-on-tertiary-container/10 text-on-tertiary-container rounded-full flex items-center gap-1';
            }

        }

    } catch (err) {
        stopPreviewPolling();
        const isValidationError = err.message.includes('required') || err.message.includes('valid URL') || err.message.includes('Upload');
        if (isValidationError) {
            appendConsole(consoleText,
                `\n❌ VALIDATION ERROR\n${'─'.repeat(40)}\n${err.message}\n`
            );
            // Also show inline error
            showValidationErrors([{ field: 'target-url', message: err.message }]);
        } else {
            appendConsole(consoleText,
                `\n❌ CONNECTION ERROR\n${'─'.repeat(40)}\n` +
                `Could not reach the TestEngine server.\n\n` +
                `Make sure it is running:\n` +
                `  npm start\n\n` +
                `Expected server at: ${API_BASE}\n\nError: ${err.message}`
            );
        }
        const badge = document.getElementById('console-badge');
        if (badge) {
            badge.innerHTML = '<span class="material-symbols-outlined text-[14px]">error</span><span class="font-label-md text-[10px] uppercase">Error</span>';
            badge.className = 'px-3 py-1 bg-error/10 text-error rounded-full flex items-center gap-1';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = savedHTML; }
    }
}

// ─── Log Poller ───────────────────────────────────────────────────────────────
async function pollLogs(runId, pollUrl, textEl, mode) {
    let seen      = 0;
    const MAX     = 5400;   // 5400 × 2s = 180 min max (handles 500+ test suites)
    const INTERVAL = 2000;

    for (let i = 0; i < MAX; i++) {
        await sleep(INTERVAL);

        try {
            // Fetch new log lines
            const res  = await fetch(`${API_BASE}${pollUrl}?since=${seen}`);
            if (!res.ok) continue;
            const data = await res.json();

            if (data.lines?.length) {
                seen = data.total;
                const newText = data.lines.join('\n');
                appendConsole(textEl, newText);

                // Update pipeline step indicators from log content
                if (mode === 'suite') updateStepsFromLogs(newText);
            }

            // Check completion
            const done = await fetch(`${API_BASE}/api/v1/complete/${runId}`)
                .then(r => r.json())
                .catch(() => ({ done: false }));
            if (done.done) break;

        } catch { /* network hiccup — keep polling */ }
    }
}

// ─── Pipeline Step Updater ────────────────────────────────────────────────────
function updateStepsFromLogs(text) {
    // Unified pipeline phases
    if (text.includes('PHASE 1 / 3') || text.includes('UI Crawl & Discovery')) {
        setStep(1, 'active'); setStep(2, 'waiting'); setStep(3, 'waiting');
    }
    if (text.includes('PHASE 2 / 3') || text.includes('API Testing + Deep Crawl')) {
        setStep(1, 'done'); setStep(2, 'active'); setStep(3, 'waiting');
    }
    if (text.includes('PHASE 3 / 3') || text.includes('AI Retry')) {
        setStep(1, 'done'); setStep(2, 'done'); setStep(3, 'active');
    }
    if (text.includes('PIPELINE COMPLETE')) {
        setStep(1, 'done'); setStep(2, 'done'); setStep(3, 'done');
    }

    // Legacy 4-step pipeline
    if (text.includes('STEP 1 / 4') || text.includes('Discovery (Playwright + Crawl4AI')) {
        setStep(1, 'active'); setStep(2, 'waiting'); setStep(3, 'waiting'); setStep(4, 'waiting');
    }
    if (text.includes('STEP 2 / 4') || text.includes('API Intelligence') || text.includes('[UPGRADE]')) {
        setStep(1, 'done'); setStep(2, 'active'); setStep(3, 'waiting'); setStep(4, 'waiting');
    }
    if (text.includes('STEP 3 / 4') || text.includes('Mapping XLSX')) {
        setStep(1, 'done'); setStep(2, 'done'); setStep(3, 'active'); setStep(4, 'waiting');
    }
    if (text.includes('STEP 4 / 4') || text.includes('Running XLSX test')) {
        setStep(1, 'done'); setStep(2, 'done'); setStep(3, 'done'); setStep(4, 'active');
    }
    if (text.includes('ALL STEPS COMPLETE')) {
        setStep(1, 'done'); setStep(2, 'done'); setStep(3, 'done'); setStep(4, 'done');
    }
}

function setStep(num, state) {
    const el = document.getElementById(`step-${num}`);
    if (!el) return;
    el.className = el.className.replace(/step-\w+/, '');
    if (state === 'active')  el.classList.add('step-active');
    if (state === 'done')    el.classList.add('step-done');
    if (state === 'waiting') el.classList.add('step-waiting');
    el.classList.add('border', 'rounded-lg', 'p-sm', 'text-center');
}

// ─── Report Link ──────────────────────────────────────────────────────────────
function showReportLink(reportUrl) {
    const container = document.getElementById('report-link-container');
    const link      = document.getElementById('report-link');
    if (container) container.classList.remove('hidden');
    if (link)      link.href = `${API_BASE}${reportUrl}`;
}

// ─── Console Helpers ──────────────────────────────────────────────────────────
function appendConsole(el, text) {
    if (!el) return;
    el.textContent += text + '\n';

    // Trim old lines to prevent DOM from getting too heavy (keep last 3000 lines)
    const MAX_CONSOLE_LINES = 3000;
    const lines = el.textContent.split('\n');
    if (lines.length > MAX_CONSOLE_LINES) {
        el.textContent = '... (earlier output trimmed) ...\n' + lines.slice(-MAX_CONSOLE_LINES).join('\n');
    }

    const parent = el.parentElement;
    if (parent) parent.scrollTop = parent.scrollHeight;
}

// ─── Utility ─────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── Live Preview ────────────────────────────────────────────────────────────
let previewPollInterval = null;
let activeRunId = null;
let otpPollInterval = null;

function startPreviewPolling(runId) {
    activeRunId = runId;
    const panel       = document.getElementById('preview-panel');
    const frame       = document.getElementById('preview-frame');
    const placeholder = document.getElementById('preview-placeholder');
    const caseInfo    = document.getElementById('preview-case');
    const urlInfo     = document.getElementById('preview-url');
    const badge       = document.getElementById('preview-badge');

    if (panel) panel.classList.remove('hidden');
    if (placeholder) placeholder.style.display = 'flex';
    if (frame) frame.style.display = 'none';
    if (urlInfo) urlInfo.textContent = document.getElementById('target-url')?.value || '';

    // Poll for frames every 1.5 seconds
    previewPollInterval = setInterval(async () => {
        try {
            const resp = await fetch(`${API_BASE}/api/v1/preview/${runId}/frame`, { cache: 'no-store' });
            if (resp.status === 200) {
                const blob = await resp.blob();
                const url  = URL.createObjectURL(blob);

                if (frame) {
                    frame.src = url;
                    frame.style.display = 'block';
                }
                if (placeholder) placeholder.style.display = 'none';
                if (badge) {
                    badge.innerHTML = '<span class="material-symbols-outlined text-[14px] text-green-600">radio_button_checked</span><span class="font-label-md text-[10px] uppercase text-green-700">Live</span>';
                }
            } else {
                // 204 = no frame available yet
            }
        } catch {
            // Network error — keep trying
        }
    }, 1500);

    // Start OTP polling
    startOtpPolling(runId);
}

function stopPreviewPolling() {
    if (previewPollInterval) {
        clearInterval(previewPollInterval);
        previewPollInterval = null;
    }
    stopOtpPolling();
    const badge = document.getElementById('preview-badge');
    if (badge) {
        badge.innerHTML = '<span class="material-symbols-outlined text-[14px]">stop_circle</span><span class="font-label-md text-[10px] uppercase text-outline">Stopped</span>';
    }
    activeRunId = null;
}

// ─── OTP Modal Logic ─────────────────────────────────────────────────────────
function startOtpPolling(runId) {
    // Poll server every 2s to see if OTP is needed
    otpPollInterval = setInterval(async () => {
        try {
            const res = await fetch(`${API_BASE}/api/v1/otp/${runId}`);
            if (!res.ok) return;
            const data = await res.json();
            if (data.needed) {
                // Stop polling while modal is open
                clearInterval(otpPollInterval);
                otpPollInterval = null;
                showOtpModal(runId, data.message);
            }
        } catch {}
    }, 2000);
}

function stopOtpPolling() {
    if (otpPollInterval) {
        clearInterval(otpPollInterval);
        otpPollInterval = null;
    }
    hideOtpModal();
}

function showOtpModal(runId, message) {
    const modal = document.getElementById('otp-modal');
    const msgEl = document.getElementById('otp-modal-message');
    const boxes = document.querySelectorAll('#otp-boxes input');
    const submitBtn = document.getElementById('otp-submit-btn');

    if (!modal) return;

    if (msgEl) msgEl.textContent = message || 'Enter the verification code sent to your email';

    // Clear all boxes
    boxes.forEach(b => { b.value = ''; b.disabled = false; });

    modal.classList.remove('hidden');

    // Focus first box
    if (boxes[0]) boxes[0].focus();

    // Setup auto-advance between boxes
    boxes.forEach((box, idx) => {
        box.oninput = (e) => {
            const val = e.target.value.replace(/\D/g, '');
            e.target.value = val.slice(0, 1);
            if (val && idx < boxes.length - 1) {
                boxes[idx + 1].focus();
            }
            // Auto-submit when all 6 digits entered
            const full = Array.from(boxes).map(b => b.value).join('');
            if (full.length === 6) {
                submitOtp(runId);
            }
        };
        box.onkeydown = (e) => {
            if (e.key === 'Backspace' && !box.value && idx > 0) {
                boxes[idx - 1].focus();
            }
            if (e.key === 'Enter') {
                submitOtp(runId);
            }
        };
        // Handle paste — distribute digits across boxes
        box.onpaste = (e) => {
            e.preventDefault();
            const pasted = (e.clipboardData.getData('text') || '').replace(/\D/g, '');
            for (let i = 0; i < Math.min(pasted.length, boxes.length); i++) {
                boxes[i].value = pasted[i];
            }
            // Focus the next empty box or last box
            const nextEmpty = Array.from(boxes).findIndex(b => !b.value);
            if (nextEmpty >= 0) boxes[nextEmpty].focus();
            else boxes[boxes.length - 1].focus();
            // Auto-submit if all filled
            if (pasted.length >= 6) {
                submitOtp(runId);
            }
        };
    });

    // Submit button
    if (submitBtn) {
        submitBtn.onclick = () => submitOtp(runId);
    }
}

async function submitOtp(runId) {
    const boxes = document.querySelectorAll('#otp-boxes input');
    const otp = Array.from(boxes).map(b => b.value).join('');

    if (otp.length < 4) {
        // Not enough digits — shake the boxes
        const container = document.getElementById('otp-boxes');
        if (container) {
            container.style.animation = 'none';
            container.offsetHeight; // trigger reflow
            container.style.animation = 'shake 0.3s ease';
        }
        return;
    }

    const submitBtn = document.getElementById('otp-submit-btn');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="material-symbols-outlined text-[18px] animate-spin">sync</span> Verifying…';
    }

    // Disable boxes
    boxes.forEach(b => b.disabled = true);

    try {
        const res = await fetch(`${API_BASE}/api/v1/otp/${runId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ otp })
        });

        const data = await res.json();

        if (res.ok && data.success) {
            hideOtpModal();
            // Resume OTP polling in case another OTP is needed later (e.g., re-auth in Phase 3)
            if (activeRunId) startOtpPolling(activeRunId);
            // Append to console
            const consoleText = document.getElementById('console-text');
            appendConsole(consoleText, `\n🔑 OTP submitted successfully\n`);
        } else {
            // Show error — let user retry
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]">check_circle</span> Verify OTP';
            }
            boxes.forEach(b => { b.disabled = false; b.value = ''; });
            if (boxes[0]) boxes[0].focus();
        }
    } catch (err) {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]">check_circle</span> Verify OTP';
        }
        boxes.forEach(b => b.disabled = false);
    }
}

function hideOtpModal() {
    const modal = document.getElementById('otp-modal');
    if (modal) modal.classList.add('hidden');
}
