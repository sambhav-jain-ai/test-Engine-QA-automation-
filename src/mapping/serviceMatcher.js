function firstMatch(haystack, patterns) {
  return patterns.find((p) => haystack.includes(p)) || null;
}

/**
 * Infer a service family for a test case by analyzing its text content.
 * Uses generic keyword-to-family mapping that works across any application.
 * The families represent abstract functional categories, not app-specific domains.
 */
function familyForCase(testCase) {
  const blob = `${testCase.module || testCase.Module || ''} ${testCase.title || testCase.Title || ''} ${testCase.expectedResult || testCase['Expected Result'] || ''}`.toLowerCase();

  // Generic functional categories applicable to any web application
  const families = [
    { family: 'auth', patterns: ['login', 'otp', 'auth', 'token', 'logout', 'permission', 'role', 'session', 'password', 'signup', 'register'] },
    { family: 'financial', patterns: ['refund', 'invoice', 'payment', 'charge', 'settlement', 'billing', 'subscription', 'price', 'fee', 'tax'] },
    { family: 'resource', patterns: ['create', 'add', 'new', 'update', 'edit', 'delete', 'remove', 'list', 'view', 'detail'] },
    { family: 'notification', patterns: ['notification', 'campaign', 'message', 'email', 'sms', 'alert', 'push'] },
    { family: 'admin', patterns: ['dashboard', 'profile', 'settings', 'config', 'report', 'export', 'import', 'audit'] },
    { family: 'search', patterns: ['search', 'filter', 'query', 'find', 'lookup', 'browse'] }
  ];

  for (const row of families) {
    if (firstMatch(blob, row.patterns)) return row.family;
  }

  return 'general';
}

function scoreService(testCase, service) {
  const blob = `${testCase.module || testCase.Module || ''} ${testCase.title || testCase.Title || ''} ${testCase.expectedResult || testCase['Expected Result'] || ''}`.toLowerCase();
  let score = 0;
  const path = `${service.normalizedPath || ''}`.toLowerCase();

  const family = familyForCase(testCase);
  if (path.startsWith(`/${family}/`)) score += 4;

  const tokens = blob.split(/[^a-z0-9]+/).filter(Boolean);
  for (const token of tokens) {
    if (token.length >= 4 && path.includes(token)) score += 1;
  }

  if (/list|all|show|view|load|get/.test(blob) && service.method === 'GET') score += 1;
  if (/create|add|new/.test(blob) && service.method === 'POST') score += 1;
  if (/update|edit|change|approve|reject|toggle/.test(blob) && ['PATCH', 'PUT', 'POST'].includes(service.method)) score += 1;

  return score;
}

function matchCasesToServices(cases, serviceCatalog) {
  return cases.map((testCase) => {
    const ranked = serviceCatalog
      .map((service) => ({ service, score: scoreService(testCase, service) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);

    return {
      id: testCase.id || testCase.ID,
      module: testCase.module || testCase.Module,
      title: testCase.title || testCase.Title,
      inferredFamily: familyForCase(testCase),
      candidates: ranked.slice(0, 5).map((row) => ({
        score: row.score,
        method: row.service.method,
        normalizedPath: row.service.normalizedPath,
        sampleUrl: row.service.samples?.[0]?.url || null,
        triggers: row.service.triggers || []
      }))
    };
  });
}

module.exports = { matchCasesToServices, familyForCase };