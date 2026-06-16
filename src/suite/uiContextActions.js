const { safeUrl, pageLooksBroken, rememberStableUiContext } = require('./uiStateGuard');

function normalize(text) {
  return String(text || '').toLowerCase().trim();
}

function safeNameKey(testCase) {
  return `${testCase?.module || testCase?.Module || ''} ${testCase?.title || testCase?.Title || ''}`.toLowerCase();
}

function caseUiPlan(testCase) {
  const combined = safeNameKey(testCase);
  if (/admin roles|admin users|admin profile|rbac|admin permissions/.test(combined)) {
    return {
      route: '/administration',
      menuLabels: ['Administration', 'Roles', 'Users', 'Permissions', 'Profile'],
      contextualButtons: ['Create Role', 'Add Role', 'Permissions', 'Users']
    };
  }
  if (/admin bookings|billing|refund|admin no-show/.test(combined)) {
    return {
      route: '/bookings',
      menuLabels: ['Bookings', 'Billing', 'Refunds', 'No-Show'],
      contextualButtons: ['Filters', 'Export', 'Bookings']
    };
  }
  if (/admin riders/.test(combined)) {
    return {
      route: '/riders',
      menuLabels: ['Riders'],
      contextualButtons: ['Filters', 'Riders']
    };
  }
  if (/admin kyc|admin compliance|admin audit logs/.test(combined)) {
    return {
      route: '/pending-actions',
      menuLabels: ['Pending Actions', 'KYC', 'Compliance', 'Audit Logs'],
      contextualButtons: ['Filters', 'Pending Actions']
    };
  }
  if (/admin stations|admin hubs|admin vehicles|admin hub images|admin vehicle images|admin vehicle documents|admin variant images|admin accessories|admin masters|admin intellicar|admin telematics/.test(combined)) {
    return {
      route: '/vehicles',
      menuLabels: ['Vehicles', 'Stations', 'Hubs', 'Accessories', 'Masters', 'Telematics'],
      contextualButtons: ['Create', 'Upload', 'Filters', 'Vehicles']
    };
  }
  if (/admin notifications|admin campaigns/.test(combined)) {
    return {
      route: '/notifications',
      menuLabels: ['Notifications', 'Campaigns'],
      contextualButtons: ['Create', 'Notifications', 'Campaigns']
    };
  }
  if (/admin reports/.test(combined)) {
    return {
      route: '/invoices',
      menuLabels: ['Reports', 'Invoices'],
      contextualButtons: ['Export', 'Reports']
    };
  }
  if (/admin dashboard/.test(combined)) {
    return {
      route: '/dashboard',
      menuLabels: ['Dashboard'],
      contextualButtons: ['Dashboard']
    };
  }
  return { route: null, menuLabels: [], contextualButtons: [] };
}

async function existsVisible(locator) {
  try {
    const count = await locator.count();
    if (!count) return false;
    return await locator.first().isVisible().catch(() => false);
  } catch {
    return false;
  }
}

async function clickFirstVisible(page, candidates) {
  for (const locator of candidates) {
    try {
      if (await existsVisible(locator)) {
        await locator.first().click({ timeout: 2000 }).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
        return true;
      }
    } catch {}
  }
  return false;
}

function labelLocators(page, text) {
  const escaped = String(text).replace(/"/g, '\"');
  return [
    page.getByRole('link', { name: new RegExp(`^${text}$`, 'i') }),
    page.getByRole('button', { name: new RegExp(`^${text}$`, 'i') }),
    page.getByText(new RegExp(`^${text}$`, 'i')),
    page.locator(`[href*="${escaped.toLowerCase().replace(/\s+/g, '-')}"]`),
    page.locator(`[data-testid*="${escaped.toLowerCase().replace(/\s+/g, '-')}"]`),
    page.locator(`text=${text}`)
  ];
}

async function navigateThroughMenu(page, plan) {
  for (const label of plan.menuLabels || []) {
    const clicked = await clickFirstVisible(page, labelLocators(page, label));
    if (clicked) return { clicked: true, label };
  }
  return { clicked: false, label: null };
}

async function openContextualUi(page, plan, phase) {
  const actions = [];
  // Only use lightweight contextual clicks before screenshots, not destructive actions.
  const allowedLabels = (plan.contextualButtons || []).filter(Boolean);
  for (const label of allowedLabels) {
    const clicked = await clickFirstVisible(page, labelLocators(page, label));
    if (clicked) {
      actions.push(label);
      break;
    }
  }
  return actions;
}

async function directGoto(page, target, config) {
  if (!target) return { ok: false, actualUrl: safeUrl(page.url(), null), reason: 'no-target' };
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: config?.execution?.timeoutMs || 30000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  const actualUrl = safeUrl(page.url(), null);
  if (!actualUrl) return { ok: false, actualUrl: null, reason: 'no-actual-url' };
  const login = /\/login(\/|$)/i.test(actualUrl);
  const broken = await pageLooksBroken(page).catch(() => false);
  return { ok: !login && !broken, actualUrl, reason: login ? 'login-redirect' : (broken ? 'broken-page' : null) };
}

async function materializeCaseUiContext(page, testCase, config, state, phase) {
  const plan = caseUiPlan(testCase);
  const currentUrl = safeUrl(page?.url?.(), null);
  if (!page || !plan.route) return { route: null, actualUrl: currentUrl, via: 'no-plan', menuClicked: null, contextualActions: [] };

  const baseUrl = config?.suites?.ui?.baseUrl || config?.baseUrl || currentUrl || '';
  const target = safeUrl(plan.route.startsWith('http') ? plan.route : new URL(plan.route, baseUrl).toString(), null);
  let actualUrl = currentUrl;
  let via = 'direct';
  let menuClicked = null;

  const firstTry = await directGoto(page, target, config);
  actualUrl = firstTry.actualUrl || actualUrl;

  if (!firstTry.ok || /\/dashboard(\/|$)/i.test(actualUrl) && !/\/dashboard(\/|$)/i.test(plan.route)) {
    // We reached dashboard or a broken page instead of the intended area. Try UI-based navigation from a stable page.
    const menuNav = await navigateThroughMenu(page, plan);
    if (menuNav.clicked) {
      via = 'menu-click';
      menuClicked = menuNav.label;
      actualUrl = safeUrl(page.url(), actualUrl);
    } else {
      via = firstTry.ok ? 'direct-fallback' : `direct-failed-${firstTry.reason || 'unknown'}`;
    }
  }

  const contextualActions = await openContextualUi(page, plan, phase).catch(() => []);
  actualUrl = safeUrl(page.url(), actualUrl);
  await rememberStableUiContext(page, config, state).catch(() => {});
  return { route: target, actualUrl, via, menuClicked, contextualActions };
}

module.exports = { caseUiPlan, materializeCaseUiContext };