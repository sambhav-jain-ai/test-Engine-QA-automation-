const fs = require("fs-extra");
const path = require("path");
const { buildDefaultConfigFromUrl } = require("./defaultConfig");

function slugFromHostname(hostname) {
  return hostname.replace(/[^a-zA-Z0-9.-]/g, "-").replace(/\./g, "-").toLowerCase();
}

function generateConfigFileFromUrl(url, outPath) {
  const config = buildDefaultConfigFromUrl(url);
  config.projectName = `Config QA - ${new URL(url).hostname}`;
  config.modeProfile = "config";

  const fullPath = path.resolve(outPath);
  fs.ensureDirSync(path.dirname(fullPath));
  fs.writeFileSync(fullPath, JSON.stringify(config, null, 2), "utf8");
  return fullPath;
}

function suggestConfigPathFromUrl(url) {
  const hostname = new URL(url).hostname;
  const slug = slugFromHostname(hostname);
  return `./configs/${slug}.json`;
}

module.exports = {
  generateConfigFileFromUrl,
  suggestConfigPathFromUrl
};