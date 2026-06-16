function isTracingEnabled() {
  const raw = String(
    process.env.LANGSMITH_TRACING ||
    process.env.LANGCHAIN_TRACING_V2 ||
    ""
  ).toLowerCase();

  return raw === "true" || raw === "1" || raw === "yes";
}

function buildLangSmithTraceConfig({ config, runId, mode }) {
  if (!isTracingEnabled()) {
    return {};
  }

  const tags = [
    "qa-framework",
    "langgraph",
    mode || "unknown-mode",
    config.modeProfile || "default-profile",
    config.auth?.enabled ? "auth-enabled" : "auth-disabled"
  ];

  const metadata = {
    run_id: runId,
    project_name: config.projectName,
    base_url: config.baseUrl,
    mode: mode || "unknown",
    mode_profile: config.modeProfile || "default",
    auth_enabled: !!config.auth?.enabled,
    browser: config.execution?.browser || "chromium",
    safe_mode: !!config.actions?.safeMode,
    allow_read_only_actions: !!config.actions?.allowReadOnlyActions,
    allow_form_submission: !!config.actions?.allowFormSubmission,
    report_format: config.reporting?.format || "html"
  };

  return { tags, metadata };
}

function getLangSmithStatusSummary() {
  return {
    enabled: isTracingEnabled(),
    hasApiKey: !!process.env.LANGSMITH_API_KEY,
    project: process.env.LANGSMITH_PROJECT || "default"
  };
}

module.exports = {
  isTracingEnabled,
  buildLangSmithTraceConfig,
  getLangSmithStatusSummary
};