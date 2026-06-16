function familyForPath(path = '') {
  const normalized = String(path).toLowerCase();
  const families = ['identity', 'core', 'booking', 'payment', 'catalog', 'notification', 'ops'];
  return families.find((f) => normalized.startsWith(`/${f}/`)) || 'unknown';
}

function caseBlob(testCase) {
  return `${testCase.module || testCase.Module || ''} ${testCase.title || testCase.Title || ''} ${testCase.expectedResult || testCase['Expected Result'] || ''}`.toLowerCase();
}

function isNegativeCase(testCase) {
  return /invalid|duplicate|expired|rejected|error|unauthorized|forbidden|denied|fails|rate limit|lock|conflict|missing|required/i.test(caseBlob(testCase));
}

function expectedHttpVerb(testCase, classification) {
  const blob = caseBlob(testCase);
  if (/create|add|new|generate|upload|submit/.test(blob)) return 'POST';
  if (/update|edit|change|approve|reject|patch|assign|suspend|block|unblock/.test(blob)) return 'PATCH_OR_PUT';
  if (/delete|remove/.test(blob)) return 'DELETE';
  if (/download|export/.test(blob)) return 'GET_FILE';
  if (classification?.actionType === 'detail-fetch') return 'GET';
  if (classification?.actionType === 'list-with-filters') return 'GET';
  return null;
}

function detectDomainExpectation(testCase) {
  const blob = caseBlob(testCase);
  if (/role|permission|rbac/.test(blob)) return { familyHint: 'identity', domainHint: 'roles/permissions' };
  if (/booking|reservation|billing/.test(blob)) return { familyHint: 'core', domainHint: 'bookings' };
  if (/refund|payment|invoice/.test(blob)) return { familyHint: 'payment', domainHint: 'refunds/payments' };
  if (/vehicle|hub|model|subscription|accessor/.test(blob)) return { familyHint: 'catalog', domainHint: 'catalog' };
  if (/notification|campaign/.test(blob)) return { familyHint: 'notification', domainHint: 'notifications' };
  if (/pending action|compliance|audit|ops|kyc/.test(blob)) return { familyHint: 'ops', domainHint: 'ops' };
  return { familyHint: null, domainHint: null };
}

function assessMappingQuality(testCase, classification, resolvedCase) {
  const warnings = [];
  const best = resolvedCase?.best || null;
  const score = best?.score || 0;

  if (!best) {
    warnings.push('No mapped endpoint candidate found for this case.');
    return { score: 0, severity: 'high', warnings, family: 'unknown' };
  }

  const family = familyForPath(best.normalizedPath || '');
  const expectation = detectDomainExpectation(testCase);
  const verbExpectation = expectedHttpVerb(testCase, classification);
  const method = String(best.method || '').toUpperCase();
  const path = String(best.normalizedPath || '').toLowerCase();
  const sampleUrl = String(best.sampleUrl || '').toLowerCase();
  const negativeCase = isNegativeCase(testCase);

  if (expectation.familyHint && family !== expectation.familyHint) warnings.push(`Family mismatch: expected ${expectation.familyHint}, mapped ${family}.`);
  if (expectation.domainHint === 'roles/permissions' && /auth\/(refresh|me|login|verify-otp)/.test(path)) warnings.push('Role/permission case mapped to authentication endpoint.');
  if (verbExpectation === 'POST' && method !== 'POST') warnings.push(`Create-style case expected POST but mapped ${method || 'unknown'}.`);
  if (verbExpectation === 'PATCH_OR_PUT' && !['PATCH', 'PUT', 'POST'].includes(method)) warnings.push(`Update-style case expected PATCH/PUT/POST but mapped ${method || 'unknown'}.`);
  if (verbExpectation === 'DELETE' && method !== 'DELETE') warnings.push(`Delete-style case expected DELETE but mapped ${method || 'unknown'}.`);
  if (classification?.actionType === 'detail-fetch' && /(page=|limit=|sortby=|sortorder=|pagesize=)/i.test(sampleUrl)) warnings.push('Detail case mapped to list-style endpoint with pagination query parameters.');
  if (classification?.actionType === 'download-file' && /items|page=|pagesize=|sortby=|sortorder=/.test(sampleUrl)) warnings.push('Download/export case mapped to list endpoint rather than file/export endpoint.');
  if (negativeCase && /status-options|meta|options|auth\/refresh|auth\/me/.test(path)) warnings.push('Negative/validation case mapped to metadata or auth endpoint; likely false fail/pass risk.');
  if (negativeCase && method == 'GET' && ['stateful-update', 'create-resource', 'upload-file'].includes(classification?.actionType)) warnings.push('Negative mutation case mapped to GET endpoint; validation coverage is weak.');

  let severity = 'low';
  if (warnings.length >= 3 || score <= 2) severity = 'high';
  else if (warnings.length >= 1 || score <= 4) severity = 'medium';

  return { score, severity, warnings, family, method, path: best.sampleUrl || best.normalizedPath || '', negativeCase };
}

function evaluateExecutionQuality(testCase, classification, execution, mappingQuality) {
  const warnings = [...(mappingQuality?.warnings || [])];
  const body = execution?.body || {};
  const serialized = JSON.stringify(body).toLowerCase();
  const negativeCase = isNegativeCase(testCase);

  if (mappingQuality?.family === 'identity' && /(roles|permissions)/i.test(`${testCase.title || testCase.Title || ''}`) && /accesstoken|refreshtoken/.test(serialized)) {
    warnings.push('Response looks like auth token payload, not role/permission data.');
  }
  if (classification?.actionType === 'download-file' && execution?.status >= 200 && execution?.status < 300) {
    const contentType = execution?.responseHeaders?.['content-type'] || execution?.responseHeaders?.['Content-Type'] || '';
    if (/application\/json|text\/json/i.test(contentType) || (body && body.data && body.data.items)) warnings.push('Download/export case returned JSON/list payload instead of a file response.');
  }
  if (classification?.actionType === 'detail-fetch' && body?.data?.items && Array.isArray(body.data.items)) warnings.push('Detail case returned list payload (`data.items`) instead of a single-entity detail response.');
  if (negativeCase && execution?.status >= 200 && execution?.status < 300) warnings.push('Negative/validation case received 2xx success response; likely wrong endpoint or weak assertion.');
  return warnings;
}

function softWarningFlags(testCase, classification, execution, mappingQuality, executionWarnings = []) {
  const flags = [];
  const warnings = [...(mappingQuality?.warnings || []), ...(executionWarnings || [])];
  const status = execution?.status || 0;
  const body = execution?.body || {};

  if (status >= 200 && status < 300) {
    if (warnings.some((w) => /Response looks like auth token payload/i.test(w))) flags.push('Suspicious pass: auth token payload returned for a non-auth domain case.');
    if (warnings.some((w) => /Detail case returned list payload/i.test(w))) flags.push('Suspicious pass: detail case returned list payload rather than single entity detail.');
    if (warnings.some((w) => /Download\/export case returned JSON\/list payload/i.test(w))) flags.push('Suspicious pass: export/download case returned JSON list instead of file response.');
    if (warnings.some((w) => /Negative\/validation case received 2xx success response/i.test(w))) flags.push('Suspicious pass: negative/validation case incorrectly received a 2xx success response.');
    if (warnings.some((w) => /Role\/permission case mapped to authentication endpoint/i.test(w))) flags.push('Suspicious pass: role/permission case was executed against an authentication endpoint.');
    if (classification?.actionType === 'detail-fetch' && body?.data?.items) flags.push('Suspicious pass: detail-fetch response contains paginated items list.');
  }

  return flags;
}

function unsafeNegativeWarnings(testCase, classification, mappingQuality) {
  const warnings = [];
  if (!isNegativeCase(testCase)) return warnings;
  const baseWarnings = mappingQuality?.warnings || [];
  if (baseWarnings.some((w) => /metadata or auth endpoint/i.test(w))) warnings.push('Unsafe negative mapping: endpoint is auth/meta/options rather than a validation target.');
  if (baseWarnings.some((w) => /validation coverage is weak/i.test(w))) warnings.push('Unsafe negative mapping: mutation-style negative case mapped to GET endpoint.');
  if (classification?.actionType === 'download-file' && baseWarnings.some((w) => /list endpoint/i.test(w))) warnings.push('Unsafe negative mapping: export case mapped to list endpoint rather than file/export endpoint.');
  return warnings;
}

module.exports = {
  assessMappingQuality,
  evaluateExecutionQuality,
  familyForPath,
  isNegativeCase,
  softWarningFlags,
  unsafeNegativeWarnings
};