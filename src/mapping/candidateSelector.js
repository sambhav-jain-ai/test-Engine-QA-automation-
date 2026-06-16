function blob(testCase) {
  return `${testCase.module || testCase.Module || ''} ${testCase.title || testCase.Title || ''} ${testCase.expectedResult || testCase['Expected Result'] || ''}`.toLowerCase();
}

function expectedVerb(testCase, classification) {
  const text = blob(testCase);
  if (/create|add|new|generate|upload|submit/.test(text)) return 'POST';
  if (/update|edit|change|approve|reject|patch|assign|suspend|block|unblock/.test(text)) return 'PATCH_OR_PUT';
  if (/delete|remove/.test(text)) return 'DELETE';
  if (/download|export/.test(text)) return 'GET_FILE';
  if (classification?.actionType === 'detail-fetch') return 'GET_DETAIL';
  if (classification?.actionType === 'auth-login-otp') return 'AUTH_LOGIN';
  if (classification?.actionType === 'auth-verify-otp') return 'AUTH_VERIFY';
  if (classification?.actionType === 'auth-resend-otp') return 'AUTH_RESEND';
  if (classification?.actionType === 'auth-refresh-token') return 'AUTH_REFRESH';
  return null;
}

function domainKind(testCase) {
  const text = blob(testCase);
  if (/role|permission|rbac|admin users|admin profile/.test(text)) return 'identity-admin';
  if (/booking|reservation|billing|no-show/.test(text)) return 'bookings';
  if (/rider|kyc|compliance|audit/.test(text)) return 'ops';
  if (/vehicle|hub|station|variant|accessor|master|intelli|telematics/.test(text)) return 'catalog';
  if (/notification|campaign/.test(text)) return 'notifications';
  if (/refund|payment|invoice/.test(text)) return 'payments';
  if (/auth|otp|login|logout|password/.test(text)) return 'auth';
  return 'generic';
}

function normalized(candidate) {
  return String(candidate?.normalizedPath || '').toLowerCase();
}

function sample(candidate) {
  return String(candidate?.sampleUrl || '').toLowerCase();
}

function method(candidate) {
  return String(candidate?.method || '').toUpperCase();
}

function isAuthPath(path) {
  return /\/auth\/(me|refresh|public-key|login|verify-otp|resend-otp|logout)/.test(path);
}

function isMetaOrOptionsPath(path) {
  return /\/meta\//.test(path) || /status-options|\/options(\/|$)/.test(path);
}

function isPaginatedList(url) {
  return /(page=|pagesize=|sortby=|sortorder=|limit=)/.test(url);
}

function isMutationExpectation(want) {
  return ['POST', 'PATCH_OR_PUT', 'DELETE'].includes(want);
}

function isAuthExpectation(want) {
  return ['AUTH_LOGIN', 'AUTH_VERIFY', 'AUTH_RESEND', 'AUTH_REFRESH'].includes(want);
}

function hardExclude(testCase, classification, candidate) {
  const path = normalized(candidate);
  const url = sample(candidate);
  const want = expectedVerb(testCase, classification);
  const kind = domainKind(testCase);

  // Never use auth endpoints for non-auth business cases.
  if (!isAuthExpectation(want) && kind !== 'auth' && isAuthPath(path)) return 'auth-endpoint-for-non-auth-case';

  // Never use meta/options endpoints for mutations.
  if (isMutationExpectation(want) && isMetaOrOptionsPath(path)) return 'meta-options-endpoint-for-mutation-case';

  // Never use paginated list endpoints for detail or export.
  if (want === 'GET_DETAIL' && isPaginatedList(url)) return 'paginated-list-for-detail-case';
  if (want === 'GET_FILE' && isPaginatedList(url)) return 'paginated-list-for-export-case';

  // Never use GET for non-auth mutation-style negative cases when better non-GET candidates exist.
  if (/invalid|duplicate|expired|rejected|error|unauthorized|forbidden|denied|fails|conflict|missing|required/.test(blob(testCase))) {
    if (isMutationExpectation(want) && method(candidate) === 'GET' && kind !== 'auth') return 'get-endpoint-for-negative-mutation-case';
  }

  return null;
}

function scoreCandidate(testCase, classification, candidate) {
  const path = normalized(candidate);
  const url = sample(candidate);
  const verb = method(candidate);
  const want = expectedVerb(testCase, classification);
  const kind = domainKind(testCase);
  const exclusion = hardExclude(testCase, classification, candidate);
  if (exclusion) return { score: -1000000, exclusion };

  let score = Number(candidate?.score || 0) * 10;

  if (want === 'POST') score += verb === 'POST' ? 20 : -20;
  if (want === 'PATCH_OR_PUT') score += ['PATCH', 'PUT', 'POST'].includes(verb) ? 20 : -20;
  if (want === 'DELETE') score += verb === 'DELETE' ? 22 : -22;
  if (want === 'GET_DETAIL') score += verb === 'GET' ? 10 : -10;
  if (want === 'GET_FILE') score += verb === 'GET' ? 10 : -10;
  if (want === 'AUTH_LOGIN') score += (/\/auth\/login/.test(path) && verb === 'POST') ? 30 : -30;
  if (want === 'AUTH_VERIFY') score += (/\/auth\/verify-otp/.test(path) && ['POST', 'PUT'].includes(verb)) ? 30 : -30;
  if (want === 'AUTH_RESEND') score += (/\/auth\/resend-otp/.test(path) && ['POST', 'PUT'].includes(verb)) ? 28 : -28;
  if (want === 'AUTH_REFRESH') score += (/\/auth\/refresh/.test(path) && ['POST', 'PUT'].includes(verb)) ? 25 : -25;

  if (kind === 'identity-admin' && /\/identity\/admin\/(roles|permissions|users|profile)/.test(path)) score += 55;
  if (kind === 'auth' && /\/identity\/admin\/auth\//.test(path)) score += 45;
  if (kind === 'bookings' && /\/core\/admin\/(bookings|billing|no-show)/.test(path)) score += 42;
  if (kind === 'payments' && /\/(payment|invoice|refund)/.test(path)) score += 38;
  if (kind === 'catalog' && /\/(catalog|vehicles|hubs|stations|variants|accessories|masters)/.test(path)) score += 40;
  if (kind === 'ops' && /\/(ops|kyc|compliance|audit|pending-actions)/.test(path)) score += 38;
  if (kind === 'notifications' && /\/(notification|campaign)/.test(path)) score += 38;

  if (want === 'GET_DETAIL' && /\/(detail|view|by-id|by-code|timeline|audit|billing|preview)/.test(path)) score += 30;
  if (want === 'GET_FILE' && /\/(export|download|file|csv|xlsx|pdf)/.test(path)) score += 34;
  if (want === 'PATCH_OR_PUT' && /\/(update|patch|approve|reject|assign|suspend|block|escalate)/.test(path)) score += 26;
  if (want == 'DELETE' && /\/(delete|remove)/.test(path)) score += 24;
  if (want === 'POST' && /\/(create|add|new|upload)/.test(path)) score += 26;

  if (isMetaOrOptionsPath(path) && !isAuthExpectation(want)) score -= 25;
  if (isPaginatedList(url) && want === 'GET_DETAIL') score -= 30;
  if (isPaginatedList(url) && want === 'GET_FILE') score -= 28;

  return { score, exclusion: null };
}

function selectBestExecutableCandidate(testCase, classification, resolvedCase) {
  const unique = [resolvedCase?.best, ...(resolvedCase?.candidates || [])]
    .filter(Boolean)
    .filter((c, i, arr) => arr.findIndex((x) => String(x.sampleUrl) === String(c.sampleUrl) && String(x.method) === String(c.method)) === i);

  const ranked = unique.map((candidate) => {
    const assessed = scoreCandidate(testCase, classification, candidate);
    return { candidate, executableScore: assessed.score, exclusion: assessed.exclusion };
  }).sort((a, b) => b.executableScore - a.executableScore);

  const viable = ranked.filter((r) => !r.exclusion && r.executableScore > -999999);
  return { best: viable.length ? viable[0].candidate : null, ranked };
}

module.exports = { selectBestExecutableCandidate };