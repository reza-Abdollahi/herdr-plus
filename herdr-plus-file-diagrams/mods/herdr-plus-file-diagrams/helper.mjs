#!/usr/bin/env node
// file-diagrams helper:
//   node helper.mjs model
//   node helper.mjs generate --file <abs-path> --theme <dark|light> --model <id>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveModel, run } from "../herdr-plus-diagrams/helper/diagram.mjs";
import { fileCacheKey, filePrompt, parseCliArgs, readFileSnapshot } from "./file-lib.mjs";
import { validateModelId } from "./model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HERDR_HOME = path.resolve(HERE, "..", "..");
export const FILE_CACHE_DIR = path.join(HERDR_HOME, "data", "herdr-plus-file-diagrams");

export function resolveConfiguredModel() {
  const model = resolveModel();
  const check = validateModelId(model);
  if (!check.ok) throw new Error(check.error);
  return check.model;
}

export async function generateFileDiagram({ file, theme = "dark", model }, { gen, cacheDir = FILE_CACHE_DIR, readSnapshot = readFileSnapshot } = {}) {
  const modelCheck = validateModelId(model);
  if (!modelCheck.ok) throw new Error(modelCheck.error);
  const snapshot = readSnapshot(file);
  return run(
    {
      basename: snapshot.basename,
      content: snapshot.content,
      contentHash: snapshot.contentHash,
      theme: theme === "light" ? "light" : "dark",
      model: modelCheck.model,
    },
    {
      ...(gen ? { gen } : {}),
      cacheDir,
      promptFor: filePrompt,
      keyFor: fileCacheKey,
      keepOlderImages: true,
    },
  );
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.cmd === "model") {
    console.log(JSON.stringify({ ok: true, model: resolveConfiguredModel() }));
    return;
  }
  const result = await generateFileDiagram(parsed);
  console.log(JSON.stringify(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main().catch((e) => {
    console.log(JSON.stringify({ ok: false, stage: "input", error: String(e?.message ?? e) }));
  });
}
