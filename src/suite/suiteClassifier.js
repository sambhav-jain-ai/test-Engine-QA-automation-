function containsAny(text, patterns) {
  return patterns.some((p) => text.includes(p));
}

function classifyTestCase(testCase) {
  const blob = `${testCase.module || testCase.Module || ""} ${testCase.title || testCase.Title || ""} ${testCase.steps || testCase.Steps || ""} ${testCase.expectedResult || testCase["Expected Result"] || ""}`.toLowerCase();

  let executorType = "api";

  if (
    containsAny(blob, [
      "open ",
      "page",
      "click",
      "browser",
      "ui",
      "screen",
      "dashboard view"
    ])
  ) {
    executorType = containsAny(blob, ["call ", "endpoint", "api"])
      ? "hybrid"
      : "ui";
  }

  let actionType = "generic-api";

  if (containsAny(blob, ["login"]) && containsAny(blob, ["otp"])) {
    actionType = "auth-login-otp";
  } else if (containsAny(blob, ["verify otp"])) {
    actionType = "auth-verify-otp";
  } else if (containsAny(blob, ["resend otp"])) {
    actionType = "auth-resend-otp";
  } else if (containsAny(blob, ["refresh token"])) {
    actionType = "auth-refresh-token";
  } else if (containsAny(blob, ["logout"])) {
    actionType = "auth-logout";
  } else if (containsAny(blob, ["get me", "profile"])) {
    actionType = "profile-read-or-update";
  } else if (
    containsAny(blob, [
      "list ",
      "supports pagination",
      "filter",
      "queue",
      "notifications",
      "audit log list",
      "flags list"
    ])
  ) {
    actionType = "list-with-filters";
  } else if (
    containsAny(blob, [
      "detail",
      "returns latest",
      "timeline",
      "documents list",
      "wallet endpoint",
      "review detail",
      "returns grouped"
    ])
  ) {
    actionType = "detail-fetch";
  } else if (
    containsAny(blob, [
      "create ",
      "draft and publish",
      "duplicate role name is rejected"
    ])
  ) {
    actionType = "create-resource";
  } else if (
    containsAny(blob, [
      "update ",
      "patch ",
      "toggle",
      "approve",
      "reject",
      "resolve",
      "escalate",
      "suspend",
      "block and unblock",
      "mark read"
    ])
  ) {
    actionType = "stateful-update";
  } else if (
    containsAny(blob, [
      "upload",
      "multipart",
      "cover image",
      "replace file"
    ])
  ) {
    actionType = "upload-file";
  } else if (
    containsAny(blob, [
      "download",
      "export",
      "template file downloaded",
      "bulk upload template"
    ])
  ) {
    actionType = "download-file";
  } else if (
    containsAny(blob, [
      "injection",
      "sanitized"
    ])
  ) {
    actionType = "security-input-validation";
  } else if (
    containsAny(blob, [
      "missing mandatory",
      "validation error",
      "invalid ",
      "requires reason",
      "duplicate",
      "rejected"
    ])
  ) {
    actionType = "validation-negative";
  } else if (
    containsAny(blob, [
      "idempotent",
      "twice quickly",
      "duplicate state-change"
    ])
  ) {
    actionType = "idempotency-check";
  }

  return {
    executorType,
    actionType,
    routeKey: actionType,
    inferredRisk: executorType === "ui" ? "medium" : "low"
  };
}

module.exports = { classifyTestCase };