let currentLevel = "info";

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

function setLogLevel(level = "info") {
  const normalized = String(level || "").toLowerCase();
  if (LEVELS[normalized]) {
    currentLevel = normalized;
  }
}

function shouldLog(level) {
  return LEVELS[level] >= LEVELS[currentLevel];
}

function stamp(level, message) {
  return `[${level.toUpperCase()}] [${new Date().toISOString()}] ${message}`;
}

function debug(message) {
  if (shouldLog("debug")) {
    console.log(stamp("debug", message));
  }
}

function info(message) {
  if (shouldLog("info")) {
    console.log(stamp("info", message));
  }
}

function warn(message) {
  if (shouldLog("warn")) {
    console.warn(stamp("warn", message));
  }
}

function error(message) {
  if (shouldLog("error")) {
    console.error(stamp("error", message));
  }
}

module.exports = {
  setLogLevel,
  debug,
  info,
  warn,
  error
};