const fs = require("fs");
const path = require("path");
const { warn } = require("./logger");

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Config validation failed: ${message}`);
  }
}

const AI_DEFAULTS = {
  enabled: false,
  provider: "none",
  model: "",
  timeout: 30000,
  confidenceThreshold: 0.6,
  maxPromptChars: 4000,
  cache: true,
  cachePath: "configs/tmp/ai-cache.json",
  circuitBreaker: {
    failureThreshold: 3,
    windowMs: 60000,
  },
  fallbackProvider: "none",
  fallbackModel: "",
  orchestration: {
    enableGraph: true,
    parallelNodes: true,
    tracing: false,
  },
  features: {
    testDataGeneration: true,
    assertionInference: true,
    negativeTestAwareness: true,
    dependencyResolution: true,
    fixtureDiscovery: true,
    selfHealing: true,
    methodInference: true,
    pathResolution: true,
    responseChainIntelligence: true,
    errorRecovery: true,
  },
};

const VALID_PROVIDERS = ["none", "openrouter", "gemini", "ollama", "huggingface", "zenmux", "nvidia"];

/**
 * Applies defaults for the AI config section, merging user-provided values
 * over the defaults. Handles missing ai section entirely (backwards compat).
 * @param {object} config - The full config object (mutated in place)
 * @returns {object} The config with ai section populated
 */
function applyAiDefaults(config) {
  if (!config.ai || typeof config.ai !== "object") {
    config.ai = { ...AI_DEFAULTS };
    return config;
  }

  const ai = config.ai;

  // Apply top-level scalar defaults
  for (const key of Object.keys(AI_DEFAULTS)) {
    if (ai[key] === undefined) {
      ai[key] = typeof AI_DEFAULTS[key] === "object" && AI_DEFAULTS[key] !== null
        ? JSON.parse(JSON.stringify(AI_DEFAULTS[key]))
        : AI_DEFAULTS[key];
    }
  }

  // Apply nested object defaults (circuitBreaker, orchestration, features)
  if (!ai.circuitBreaker || typeof ai.circuitBreaker !== "object") {
    ai.circuitBreaker = { ...AI_DEFAULTS.circuitBreaker };
  } else {
    for (const key of Object.keys(AI_DEFAULTS.circuitBreaker)) {
      if (ai.circuitBreaker[key] === undefined) {
        ai.circuitBreaker[key] = AI_DEFAULTS.circuitBreaker[key];
      }
    }
  }

  if (!ai.orchestration || typeof ai.orchestration !== "object") {
    ai.orchestration = { ...AI_DEFAULTS.orchestration };
  } else {
    for (const key of Object.keys(AI_DEFAULTS.orchestration)) {
      if (ai.orchestration[key] === undefined) {
        ai.orchestration[key] = AI_DEFAULTS.orchestration[key];
      }
    }
  }

  if (!ai.features || typeof ai.features !== "object") {
    ai.features = { ...AI_DEFAULTS.features };
  } else {
    for (const key of Object.keys(AI_DEFAULTS.features)) {
      if (ai.features[key] === undefined) {
        ai.features[key] = AI_DEFAULTS.features[key];
      }
    }
  }

  return config;
}

/**
 * Validates the AI config section. If validation fails, logs a warning
 * and forces ai.enabled = false so the pipeline still works.
 * @param {object} config - The full config object with ai section already defaulted
 * @returns {boolean} true if AI config is valid
 */
function validateAiConfig(config) {
  const ai = config.ai;
  const warnings = [];

  if (typeof ai.confidenceThreshold !== "number" || ai.confidenceThreshold < 0 || ai.confidenceThreshold > 1) {
    warnings.push(`ai.confidenceThreshold must be a number between 0 and 1 (got: ${ai.confidenceThreshold})`);
  }

  if (typeof ai.timeout !== "number" || ai.timeout <= 0) {
    warnings.push(`ai.timeout must be a positive number (got: ${ai.timeout})`);
  }

  if (typeof ai.maxPromptChars !== "number" || ai.maxPromptChars <= 0) {
    warnings.push(`ai.maxPromptChars must be a positive number (got: ${ai.maxPromptChars})`);
  }

  if (!VALID_PROVIDERS.includes(ai.provider)) {
    warnings.push(`ai.provider must be one of: ${VALID_PROVIDERS.join(", ")} (got: "${ai.provider}")`);
  }

  if (warnings.length > 0) {
    for (const w of warnings) {
      warn(`[configLoader] AI config warning: ${w}`);
    }
    warn("[configLoader] AI config validation failed — disabling AI (ai.enabled = false)");
    ai.enabled = false;
    return false;
  }

  return true;
}

function loadConfig(configPath) {
  const fullPath = path.resolve(configPath);
  const text = fs.readFileSync(fullPath, "utf8");
  const config = JSON.parse(text);
  applyAiDefaults(config);
  validateAiConfig(config);
  return config;
}

function validateConfig(config) {
  assert(!!config && typeof config === "object", "config must be an object");
  assert(isNonEmptyString(config.projectName), "projectName is required");
  assert(isNonEmptyString(config.baseUrl), "baseUrl is required");
  assert(
    Array.isArray(config.allowedDomains) && config.allowedDomains.length > 0,
    "allowedDomains must contain at least one domain"
  );

  assert(config.scope && typeof config.scope === "object", "scope block is required");
  assert(
    Number.isInteger(config.scope.maxPagesToExplore) && config.scope.maxPagesToExplore > 0,
    "scope.maxPagesToExplore must be a positive integer"
  );
  assert(
    Number.isInteger(config.scope.maxDepth) && config.scope.maxDepth >= 0,
    "scope.maxDepth must be a non-negative integer"
  );
  assert(Array.isArray(config.scope.includePaths), "scope.includePaths must be an array");
  assert(Array.isArray(config.scope.excludePaths), "scope.excludePaths must be an array");
  assert(
    !config.scope.seedUrls || Array.isArray(config.scope.seedUrls),
    "scope.seedUrls must be an array if provided"
  );

  assert(config.actions && typeof config.actions === "object", "actions block is required");
  assert(config.coverage && typeof config.coverage === "object", "coverage block is required");
  assert(config.execution && typeof config.execution === "object", "execution block is required");
  assert(isNonEmptyString(config.execution.browser), "execution.browser is required");
  assert(typeof config.execution.headless === "boolean", "execution.headless must be boolean");
  assert(
    Number.isInteger(config.execution.timeoutMs) && config.execution.timeoutMs > 0,
    "execution.timeoutMs must be a positive integer"
  );

  if (config.auth?.enabled) {
    assert(isNonEmptyString(config.auth.loginUrl), "auth.loginUrl is required when auth.enabled=true");
    assert(Array.isArray(config.auth.usernameSelectors), "auth.usernameSelectors must be an array");
    assert(Array.isArray(config.auth.passwordSelectors), "auth.passwordSelectors must be an array");
    assert(Array.isArray(config.auth.submitSelectors), "auth.submitSelectors must be an array");

    if (config.auth.otp?.enabled) {
      assert(
        isNonEmptyString(config.auth.otp.mode),
        "auth.otp.mode is required when auth.otp.enabled=true"
      );
      assert(
        Array.isArray(config.auth.otp.inputSelectors),
        "auth.otp.inputSelectors must be an array"
      );
      assert(
        Array.isArray(config.auth.otp.submitSelectors),
        "auth.otp.submitSelectors must be an array"
      );

      if (config.auth.otp.mode === "totp") {
        assert(
          isNonEmptyString(config.auth.otp.secret) || isNonEmptyString(config.auth.otp.secretEnv),
          "For otp.mode=totp, provide auth.otp.secret or auth.otp.secretEnv"
        );
      }

      if (["email", "sms-test-gateway", "bypass-lower-env"].includes(config.auth.otp.mode)) {
        assert(
          config.auth.otp.providerConfig && typeof config.auth.otp.providerConfig === "object",
          `auth.otp.providerConfig is required for otp.mode=${config.auth.otp.mode}`
        );
      }
    }
  }

  return true;
}

module.exports = { loadConfig, validateConfig, applyAiDefaults, validateAiConfig, AI_DEFAULTS, VALID_PROVIDERS };