import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const home = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-diagram-tests-"));
export const mods = path.join(home, "mods");
const ids = ["herdr-plus-diagrams", "herdr-plus-file-diagrams", "herdr-plus-change-diagrams"];
fs.mkdirSync(mods);
// Node resolves directory symlinks before evaluating imports and import.meta.url.
// Copies keep sibling resolution and output paths inside the disposable home.
for (const id of ids) {
  const source = path.join(root, id, "mods", id);
  fs.cpSync(source, path.join(mods, id), {
    recursive: true, filter: (p) => path.basename(p) !== "node_modules" && path.basename(p) !== "__pycache__",
  });
}
fs.symlinkSync(path.join(root, "herdr-plus-files/mods/herdr-plus-files"), path.join(mods, "herdr-plus-files"));
const realDeps = path.join(root, "herdr-plus-diagrams/mods/herdr-plus-diagrams/helper/node_modules");
const deps = path.join(mods, "herdr-plus-diagrams/helper/node_modules");
export const hasDependencies = fs.existsSync(realDeps);
if (hasDependencies) {
  fs.symlinkSync(realDeps, deps);
} else {
  // Fail loudly if a supposedly non-rendering test actually tries to render.
  for (const [name, code] of [
    ["puppeteer", 'export default { launch() { throw new Error("puppeteer unavailable"); } };'],
    ["@mermaid-js/mermaid-cli", 'export function renderMermaid() { throw new Error("mermaid-cli unavailable"); }'],
  ]) {
    const dir = path.join(deps, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", main: "index.mjs" }));
    fs.writeFileSync(path.join(dir, "index.mjs"), code);
  }
}
export const modPath = (id, ...parts) => path.join(mods, id, ...parts);
export const importMod = (id, ...parts) => import(pathToFileURL(modPath(id, ...parts)).href);
export function requireRenderer(t) {
  if (!hasDependencies) { t.skip("requires helper/node_modules (npm ci) and Chromium"); return false; }
  return true;
}
process.once("exit", () => fs.rmSync(home, { recursive: true, force: true }));
