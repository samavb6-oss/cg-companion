import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = ".output";
const entries = await readdir(root, { withFileTypes: true });
const builds = [];

for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const manifestPath = join(root, entry.name, "manifest.json");
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    builds.push({ name: entry.name, manifest });
  } catch {
    // Ignore non-build directories.
  }
}

if (builds.length < 2) {
  throw new Error(`Expected Chromium and Firefox build directories; found ${builds.length} under ${root}.`);
}

for (const { name, manifest } of builds) {
  if (manifest.name !== "CG Companion") {
    throw new Error(`${name}: unexpected extension name.`);
  }
  if (!manifest.version) {
    throw new Error(`${name}: manifest version is missing.`);
  }
  if (!Array.isArray(manifest.permissions)) {
    throw new Error(`${name}: manifest permissions must be an array.`);
  }
  if (!manifest.permissions.includes("activeTab") || !manifest.permissions.includes("scripting")) {
    throw new Error(`${name}: expected activeTab and scripting permissions.`);
  }
  if (manifest.permissions.some((permission) => ["<all_urls>", "cookies", "history", "webRequest"].includes(permission))) {
    throw new Error(`${name}: unexpected broad or sensitive permission found.`);
  }
  console.log(`Validated ${name}: manifest v${manifest.manifest_version}, extension v${manifest.version}`);
}

console.log(`Validated ${builds.length} browser build manifests.`);
