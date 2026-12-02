const fs = require("fs");
const path = require("path");
const { askOtp } = require("../utils/otpPrompt");

/**
 * Recursively search a response object for a JWT-shaped string.
 * Handles non-standard auth responses like { authentication: { token: "eyJ..." } }
 */
function findJwtInResponse(obj, depth = 5) {
  if (!obj || typeof obj !== 'object' || depth <= 0) return null;
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string' && value.startsWith('eyJ') && value.length > 40) {
      if ((value.match(/\./g) || []).length >= 2) return value;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const found = findJwtInResponse(value, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

async function firstVisible(page, selectors = [], timeout = 8000) {
  for (const selector of selectors) {
    try {
      const locator = page.locator(selector).first();
      await locator.waitFor({ state: "visible", timeout });
      return locator;
    } catch {}
  }
  return null;
}

async function maybeClick(page, selectors = []) {
  const target = await firstVisible(page, selectors, 8000);
  if (target) {
    await target.click();
    return true;
  }
  return false;
}

function normalizeOtp(rawOtp) {
  const digits = String(rawOtp || "").replace(/\D/g, "");
  return digits;
}

async function enterOtpCode(page, otp, config) {
  const normalizedOtp = normalizeOtp(otp);

  if (!normalizedOtp) {
    throw new Error("UI auth failed: OTP is empty after normalization");
  }

  // Preferred selectors from config
  const configuredSelectors = config.auth?.otp?.inputSelectors || [];

  // Common OTP digit-box patterns
  const fallbackDigitSelectors = [
    "input[autocomplete='one-time-code']",
    "input[inputmode='numeric']",
    "input[maxlength='1']",
    "input[type='tel']",
    "input[name*='otp']",
    "input[name*='code']"
  ];

  // Try to find all visible candidate inputs
  let otpBoxes = [];
  const selectorPool = [...configuredSelectors, ...fallbackDigitSelectors];

  for (const selector of selectorPool) {
    try {
      const all = page.locator(selector);
      const count = await all.count();

      if (count > 1) {
        const visibleBoxes = [];
        for (let i = 0; i < count; i += 1) {
          const candidate = all.nth(i);
          try {
            if (await candidate.isVisible()) {
              visibleBoxes.push(candidate);
            }
          } catch {}
        }

        if (visibleBoxes.length >= 2) {
          otpBoxes = visibleBoxes;
          break;
        }
      }
    } catch {}
  }

  // Case 1: OTP is split into multiple boxes
  if (otpBoxes.length >= 2) {
    const digits = normalizedOtp.split("");
    const limit = Math.min(digits.length, otpBoxes.length);

    for (let i = 0; i < limit; i += 1) {
      await otpBoxes[i].click();
      await otpBoxes[i].fill("");
      await otpBoxes[i].type(digits[i], { delay: 50 });
    }

    // If OTP length does not match visible boxes, fail early
    if (normalizedOtp.length !== otpBoxes.length) {
      throw new Error(
        `UI auth failed: OTP length ${normalizedOtp.length} does not match visible OTP boxes ${otpBoxes.length}`
      );
    }

    return;
  }

  // Case 2: single OTP input
  const singleOtpInput = await firstVisible(page, selectorPool, 5000);
  if (singleOtpInput) {
    await singleOtpInput.click();
    await singleOtpInput.fill("");
    await singleOtpInput.type(normalizedOtp, { delay: 50 });
    return;
  }

  throw new Error("UI auth failed: OTP input box(es) not found");
}

async function readTokenArtifacts(page) {
  return await page.evaluate(() => {
    const out = {
      cookies: document.cookie || "",
      localStorage: {},
      sessionStorage: {}
    };

    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        out.localStorage[key] = localStorage.getItem(key);
      }
    } catch {}

    try {
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const key = sessionStorage.key(i);
        out.sessionStorage[key] = sessionStorage.getItem(key);
      }
    } catch {}

    return out;
  });
}

function pickBearerToken(artifacts) {
  const bags = [artifacts.localStorage || {}, artifacts.sessionStorage || {}];
  const preferredKeys = [
    /access.?token/i,
    /^token$/i,
    /auth/i,
    /jwt/i,
    /bearer/i
  ];

  for (const bag of bags) {
    const entries = Object.entries(bag);

    for (const re of preferredKeys) {
      const match = entries.find(
        ([key, value]) =>
          re.test(key) &&
          typeof value === "string" &&
          value.length > 10
      );

      if (match) return match[1];
    }
  }

  return null;
}

async function ensureAuthSucceeded(page, config, timeout) {
  const successUrlPart = config.auth?.successUrlContains || "";
  const authenticatedSelectors = config.auth?.authenticatedSelectors || [];

  // Give the app more time after submit / OTP submit before checking success
  await page.waitForTimeout(6000);

  // 1) URL-based success check
  if (successUrlPart) {
    try {
      await page.waitForURL(
        (url) => url.toString().includes(successUrlPart),
        { timeout: 15000 }
      );
      return true;
    } catch {}
  }

  // 2) Selector-based success check
  if (authenticatedSelectors.length) {
    for (const selector of authenticatedSelectors) {
      try {
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: "visible", timeout: 10000 });
        return true;
      } catch {}
    }
  }

  // 3) Check for obvious OTP/login validation errors
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (/OTP must be a 6-digit code/i.test(bodyText)) {
    throw new Error("UI auth failed: OTP was not entered correctly");
  }
  if (/invalid otp|incorrect otp|expired otp|verification failed/i.test(bodyText)) {
    throw new Error("UI auth failed: OTP verification failed");
  }

  // 4) If still on login page and no success signal found, fail
  const currentUrl = page.url();
  if (/\/login/i.test(currentUrl)) {
    throw new Error("UI auth failed: still on login/OTP page after OTP submit");
  }

  // 5) If URL changed away from login, consider it success
  return true;
}
async function authenticateViaUi({ browser, config, runId }) {
  const timeout = config.execution?.timeoutMs || 60000;
  const context = await browser.newContext({
    ignoreHTTPSErrors: true
  });

  // Set a generous default timeout for all Playwright actions on this context
  context.setDefaultTimeout(Math.max(timeout, 60000));

  const page = await context.newPage();

  // ── Intercept network responses to capture bearer tokens ──────────────────
  let interceptedToken = '';
  page.on('response', async (response) => {
    try {
      const url = response.url();
      const status = response.status();
      if (status >= 200 && status < 300) {
        const contentType = response.headers()['content-type'] || '';
        if (contentType.includes('application/json')) {
          const body = await response.json().catch(() => null);
          if (body) {
            // Look for token in standard response patterns
            const token = body.accessToken || body.access_token || body.token ||
              body.data?.accessToken || body.data?.access_token || body.data?.token ||
              body.data?.tokens?.accessToken || body.data?.tokens?.access_token;
            if (token && typeof token === 'string' && token.length > 20) {
              interceptedToken = token;
            }
            // Recursive JWT finder for non-standard responses (e.g. { authentication: { token: "eyJ..." } })
            if (!interceptedToken) {
              const jwt = findJwtInResponse(body);
              if (jwt) interceptedToken = jwt;
            }
          }
        }
      }
    } catch {}
  });

  const loginUrl = config.auth?.loginUrl || config.baseUrl;
  const username =
    config.auth?.username || config.suites?.credentials?.admin?.username;
  const password =
    config.auth?.password || config.suites?.credentials?.admin?.password;

  await page.goto(loginUrl, {
    waitUntil: "domcontentloaded",
    timeout: Math.max(timeout, 60000)  // at least 60s for slow networks
  });

  // Extra wait after navigation — give SPA frameworks time to hydrate and render
  await page.waitForTimeout(2000);

  // For SPAs with hash routing (e.g. /#/login), navigate to the login hash if not already there
  const currentUrl = page.url();
  if (!currentUrl.includes('/login') && !currentUrl.includes('#/login')) {
    // Try common SPA login routes
    const spaLoginPaths = ['/#/login', '/login', '#/login'];
    for (const hashPath of spaLoginPaths) {
      try {
        const loginTarget = loginUrl.replace(/\/?$/, '') + hashPath;
        await page.goto(loginTarget, { waitUntil: 'domcontentloaded', timeout: 10000 });
        await page.waitForTimeout(2000);
        // Check if we now have a login form
        const hasForm = await page.locator('input[type="password"], input[name="password"]').first().isVisible().catch(() => false);
        if (hasForm) break;
      } catch { /* try next */ }
    }
  }

  // Wait for network to settle (SPA hydration)
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1000);

  const userInput = await firstVisible(
    page,
    config.auth?.usernameSelectors || [],
    15000
  );
  if (!userInput) {
    throw new Error("UI auth failed: username/email input not found");
  }
  await userInput.fill(String(username || ""));

  const passInput = await firstVisible(
    page,
    config.auth?.passwordSelectors || [],
    15000  // increased from 10s for SPA rendering
  );
  if (!passInput) {
    // Fallback: try getByLabel for Angular Material / shadowed inputs
    try {
      const labeledPass = page.getByLabel(/password/i).first();
      if (await labeledPass.isVisible({ timeout: 5000 })) {
        await labeledPass.fill(String(password || ""));
      } else {
        throw new Error("UI auth failed: password input not found");
      }
    } catch {
      throw new Error("UI auth failed: password input not found");
    }
  } else {
    await passInput.fill(String(password || ""));
  }

  const submitted = await maybeClick(page, config.auth?.submitSelectors || []);
  if (!submitted) {
    throw new Error("UI auth failed: submit button not found");
  }

  if (config.auth?.otp?.enabled) {
    const otp = await askOtp("Enter OTP code for suite login");
    await enterOtpCode(page, otp, config);

    const otpSubmitted = await maybeClick(
      page,
      config.auth?.otp?.submitSelectors ||
        config.auth?.submitSelectors ||
        []
    );

    if (!otpSubmitted) {
      throw new Error("UI auth failed: OTP submit button not found");
    }
  }

try {
  await ensureAuthSucceeded(page, config, timeout);
} catch (err) {
  const reportsDir = path.resolve(process.cwd(), "reports");
  fs.mkdirSync(reportsDir, { recursive: true });

  const failureShot = path.join(reportsDir, `ui-auth-failure-${runId}.png`);
  const failureHtml = path.join(reportsDir, `ui-auth-failure-${runId}.html`);

  await page.screenshot({ path: failureShot, fullPage: true }).catch(() => {});
  const html = await page.content().catch(() => "");
  fs.writeFileSync(failureHtml, html, "utf8");

  throw new Error(
    `${err.message}\nSaved auth failure screenshot: ${failureShot}\nSaved auth failure HTML: ${failureHtml}`
  );
}


  const authArtifacts = await readTokenArtifacts(page);
  let bearerToken = pickBearerToken(authArtifacts);

  // Fallback: use intercepted token from network responses if localStorage/sessionStorage didn't have one
  if (!bearerToken && interceptedToken) {
    bearerToken = interceptedToken;
  }

  const reportsDir = path.resolve(process.cwd(), "reports");
  fs.mkdirSync(reportsDir, { recursive: true });

  const storageStatePath = path.join(
    reportsDir,
    `suite-storage-state-${runId}.json`
  );

  await context.storageState({ path: storageStatePath });

  return {
    context,
    page,
    storageStatePath,
    bearerToken,
    authArtifacts,
    finalUrl: page.url(),
    title: await page.title()
  };
}

module.exports = { authenticateViaUi };