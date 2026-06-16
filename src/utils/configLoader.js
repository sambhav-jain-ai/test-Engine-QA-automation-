const fs = require("fs-extra");
const path = require("path");

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Config validation failed: ${message}`);
  }
}

function loadConfig(configPath) {
  const fullPath = path.resolve(configPath);
  const text = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(text);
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

module.exports = { loadConfig, validateConfig };