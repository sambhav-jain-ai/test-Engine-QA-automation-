const fs = require("fs");
const path = require("path");

const CHECKPOINT_DIR = path.resolve(process.cwd(), "cache", "checkpoints");

function ensureCheckpointDir() {
  fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
}

function getCheckpointPath(runId) {
  ensureCheckpointDir();
  return path.join(CHECKPOINT_DIR, `${runId}.json`);
}

function serializableState(state = {}) {
  const {
    runtime, // never persist browser/context objects
    ...rest
  } = state;
  return rest;
}

function saveCheckpointSnapshot(runId, currentState = {}, patch = {}, nextNode = "authenticate") {
  ensureCheckpointDir();

  const merged = {
    ...serializableState(currentState),
    ...patch,
    runId,
    resumeFrom: nextNode,
    checkpointSavedAt: new Date().toISOString(),
    checkpointVersion: 1
  };

  const filePath = getCheckpointPath(runId);
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), "utf8");
  return filePath;
}

function loadCheckpointSnapshot(runId) {
  const filePath = getCheckpointPath(runId);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Checkpoint not found for runId=${runId} at ${filePath}`);
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function deleteCheckpointSnapshot(runId) {
  const filePath = getCheckpointPath(runId);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

module.exports = {
  CHECKPOINT_DIR,
  ensureCheckpointDir,
  getCheckpointPath,
  saveCheckpointSnapshot,
  loadCheckpointSnapshot,
  deleteCheckpointSnapshot
};