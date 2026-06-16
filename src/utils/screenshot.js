const fs = require("fs-extra");
const path = require("path");

async function ensureEvidenceDir() {
  const dir = path.resolve("evidence");
  await fs.ensureDir(dir);
  return dir;
}

async function saveScreenshot(page, name) {
  const evidenceDir = await ensureEvidenceDir();
  const file = path.join(evidenceDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

module.exports = { saveScreenshot, ensureEvidenceDir };