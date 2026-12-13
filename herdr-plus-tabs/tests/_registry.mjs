import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildRegistry, collectBlocks, manifestPaths, parseManifest, registrySignature } from "../mods/herdr-plus-tabs/registry.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const realLayout = () => JSON.parse(readFileSync(path.join(repo, "herdr-plus/layouts/herdr-plus.json"), "utf8"));
export function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}
export function registryInputs(layout = realLayout()) {
  const plus = findNode(layout, "tabs").content.props.plus;
  return { blocks: collectBlocks(findNode(layout, "panel-body")), include: plus.include, groups: plus.groups };
}
export function realRegistry() {
  const { blocks, include, groups } = registryInputs();
  const manifests = {};
  for (const id of manifestPaths(blocks, include)) {
    const file = path.join(repo, id, "mods", id, "mod.json");
    if (existsSync(file)) manifests[id] = parseManifest(readFileSync(file, "utf8"), "mod.json");
  }
  return buildRegistry(blocks, manifests, { include, groups });
}
export const realSignature = (() => {
  const { blocks, include, groups } = registryInputs();
  return registrySignature(blocks, include, groups);
})();
