function hostnameOf(url) {
  const u = new URL(url);
  return u.hostname;
}

function buildDefaultConfigFromUrl(url) {
  const normalizedUrl = new URL(url).toString();
  const domain = hostnameOf(normalizedUrl);

  return {
    projectName: `Quick QA - ${domain}`,
    modeProfile: "quick-url",
    baseUrl: normalizedUrl,
    allowedDomains: [domain],

    auth: {
      enabled: false,
      loginUrl: "",
      username: "",
      password: "",
      usernameSelectors: [
        "input[type='email']",
        "input[name='email']",
        "input[name='username']",
        "input[placeholder*='mail']",
        "input[placeholder*='Email']",
        "input[placeholder*='username']",
        "input[type='text']"
      ],
      passwordSelectors: ["input[type='password']"],
      submitSelectors: [
        "button[type='submit']",
        "input[type='submit']",
        "button"
      ],
      otp: {
        enabled: false,
        mode: "manual",
        inputSelectors: [
          "input[autocomplete='one-time-code']",
          "input[inputmode='numeric']",
          "input[type='tel']",
          "input[type='text']",
          "input[name='otp']",
          "input[name='code']"
        ],
        submitSelectors: [
          "button[type='submit']",
          "input[type='submit']",
          "button"
        ],
        secret: "",
        secretEnv: "",
        providerConfig: {}
      },
      successUrlContains: "",
      successMessage: "",
      authenticatedSelectors: []
    },

    scope: {
      maxPagesToExplore: 20,
      maxDepth: 2,
      includePaths: ["/"],
      excludePaths: [],
      seedUrls: []
    },

    actions: {
      safeMode: true,
      allowReadOnlyActions: true,
      allowFormSubmission: true,
      allowUpload: false,
      allowDelete: false,
      allowPurchase: false,
      allowPosting: false,
      allowAccountChanges: false
    },

    coverage: {
      testLinks: true,
      testButtons: true,
      testForms: true,
      testMenus: true,
      testModals: true,
      testTabs: true,
      testMediaControls: false
    },

    execution: {
      browser: "chromium",
      headless: false,
      screenshot: true,
      captureConsoleErrors: true,
      captureNetworkFailures: true,
      timeoutMs: 30000,
      logLevel: "info"
    },

    ai: {
      enabled: false,
      provider: "huggingface"
    },

    expectations: {
      noCriticalConsoleErrors: true,
      noBlankPage: true,
      navigationShouldSucceed: true
    },

    reporting: {
      format: "html",
      includeScreenshots: true,
      includeCoverage: true,
      includeSkippedActions: true
    }
  };
}

module.exports = { buildDefaultConfigFromUrl };