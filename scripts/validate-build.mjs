import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = ".output";
const entries = await readdir(root, { withFileTypes: true });
const builds = new Map();

for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const manifestPath = join(root, entry.name, "manifest.json");
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    builds.set(entry.name, manifest);
  } catch {
    // Ignore non-build directories.
  }
}

const chromium = builds.get("chrome-mv3");
const firefoxEntry = [...builds.entries()].find(([name]) => name.startsWith("firefox-mv"));

if (!chromium) {
  throw new Error("Missing the Chromium Manifest V3 build (chrome-mv3).");
}
if (!firefoxEntry) {
  throw new Error("Missing the Firefox build (firefox-mv2 or firefox-mv3).");
}

for (const [name, manifest] of builds) {
  if (manifest.name !== "CG Companion") {
    throw new Error(`${name}: unexpected extension name.`);
  }
  if (!manifest.version) {
    throw new Error(`${name}: manifest version is missing.`);
  }
  if (!Array.isArray(manifest.permissions)) {
    throw new Error(`${name}: manifest permissions must be an array.`);
  }
  for (const required of ["activeTab", "scripting"]) {
    if (!manifest.permissions.includes(required)) {
      throw new Error(`${name}: missing required permission ${required}.`);
    }
  }

  const denied = new Set(["<all_urls>", "cookies", "history", "webRequest", "webRequestBlocking", "debugger", "management"]);
  const declared = [
    ...manifest.permissions,
    ...(manifest.optional_permissions ?? []),
    ...(manifest.host_permissions ?? []),
    ...(manifest.optional_host_permissions ?? []),
  ];
  const unexpected = declared.filter((permission) => denied.has(permission) || permission === "*://*/*" || permission === "http://*/*" || permission === "https://*/*");
  if (unexpected.length) {
    throw new Error(`${name}: unexpected broad or sensitive permissions: ${unexpected.join(", ")}.`);
  }
  console.log(`Validated ${name}: manifest v${manifest.manifest_version}, extension v${manifest.version}`);
}

if (chromium.manifest_version !== 3) {
  throw new Error("Chromium build must use Manifest V3.");
}
const [firefoxName, firefox] = firefoxEntry;
if (![2, 3].includes(firefox.manifest_version)) {
  throw new Error(`${firefoxName}: unsupported Firefox manifest version.`);
}
if (!firefox.browser_specific_settings?.gecko?.id) {
  throw new Error(`${firefoxName}: Firefox Gecko extension ID is missing.`);
}
const dataPermissions = firefox.browser_specific_settings.gecko.data_collection_permissions;
if (!Array.isArray(dataPermissions?.required) || dataPermissions.required.length !== 1 || dataPermissions.required[0] !== "none") {
  throw new Error(`${firefoxName}: Firefox must explicitly declare that it collects no data.`);
}
if (dataPermissions.optional?.length) {
  throw new Error(`${firefoxName}: optional data collection is not part of this project.`);
}

console.log("Validated the Chromium MV3 and Firefox browser builds.");
