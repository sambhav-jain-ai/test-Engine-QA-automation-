function inferDependencies(cases) {
  const byId = new Map(cases.map((c) => [c.id || c.ID, c]));
  const keywordAnchors = new Map();

  for (const item of cases) {
    const id = item.id || item.ID;
    const title = `${item.module || item.Module || ""} ${item.title || item.Title || ""}`.toLowerCase();

    if (title.includes("login") && !keywordAnchors.has("login")) {
      keywordAnchors.set("login", id);
    }
    if (title.includes("verify otp") && !keywordAnchors.has("verify otp")) {
      keywordAnchors.set("verify otp", id);
    }
    if (title.includes("refresh token") && !keywordAnchors.has("refresh token")) {
      keywordAnchors.set("refresh token", id);
    }
  }

  return cases.map((item) => {
    const id = item.id || item.ID;
    const preconditions = String(item.preconditions || item.Preconditions || "").toLowerCase();
    const explicitDepends =
      String(item.dependsOn || item["Depends On"] || "")
        .split(/[;,]/)
        .map((v) => v.trim())
        .filter(Boolean);

    const dependencies = new Set();

    for (const dep of explicitDepends) {
      if (byId.has(dep)) dependencies.add(dep);
    }

    if (
      preconditions.includes("logged in") ||
      preconditions.includes("auth token") ||
      preconditions.includes("token available") ||
      preconditions.includes("admin logged in")
    ) {
      if (keywordAnchors.has("login")) dependencies.add(keywordAnchors.get("login"));
    }

    if (
      preconditions.includes("otp generated") ||
      preconditions.includes("otp issued")
    ) {
      if (keywordAnchors.has("login")) dependencies.add(keywordAnchors.get("login"));
    }

    if (preconditions.includes("valid refresh token")) {
      if (keywordAnchors.has("verify otp")) dependencies.add(keywordAnchors.get("verify otp"));
    }

    return {
      ...item,
      id,
      dependencies: Array.from(dependencies)
    };
  });
}

function topoSort(cases) {
  const byId = new Map(cases.map((c) => [c.id || c.ID, c]));
  const inDegree = new Map();
  const edges = new Map();

  for (const item of cases) {
    const id = item.id || item.ID;
    inDegree.set(id, 0);
    edges.set(id, []);
  }

  for (const item of cases) {
    const id = item.id || item.ID;
    const deps = item.dependencies || [];

    for (const dep of deps) {
      if (!byId.has(dep)) continue;
      edges.get(dep).push(id);
      inDegree.set(id, (inDegree.get(id) || 0) + 1);
    }
  }

  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered = [];

  while (queue.length) {
    const id = queue.shift();
    ordered.push(byId.get(id));

    for (const next of edges.get(id) || []) {
      inDegree.set(next, inDegree.get(next) - 1);
      if (inDegree.get(next) === 0) {
        queue.push(next);
      }
    }
  }

  // fallback if cycle or mismatch
  if (ordered.length !== cases.length) {
    return cases;
  }

  return ordered;
}

function resolveCaseOrder(cases) {
  const normalized = inferDependencies(cases);
  return topoSort(normalized);
}

module.exports = { resolveCaseOrder };