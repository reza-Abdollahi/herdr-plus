#!/usr/bin/env node
// agent-diagrams helper.
//   node diagram.mjs generate <request.json>   -> prints one JSON result line
//   node diagram.mjs progress <request.json>   -> updates one live progress graph
//   node diagram.mjs render-live <request.json>-> renders one live-process graph locally
//   node diagram.mjs clear                     -> deletes the static cache
//   node diagram.mjs archives                  -> lists archived generator sessions
//   node diagram.mjs delete-archives <json>     -> deletes only confirmed archive IDs
//   node diagram.mjs open-session --session ID  -> resumes an existing generation interactively
// The request file is deleted as soon as it is read. Session text never goes into process arguments.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildPrompt, buildSessionSummaryPrompt, cacheKey, formatLiveProcessMermaid, MAX_SESSION_SUMMARY_CHARS,
  buildProgressPrompt, parseProgressPatch, parseReply, parseSessionSummary, pngSize, readableStyles,
  repairPrompt, replyDetails, sha, validateMermaid,
} from "./lib.mjs";
import { DEFAULT_SUMMARY_MODEL as DEFAULT_SUMMARY_MODEL_ID } from "../model.js";
import { archiveSession, deleteArchives, generationCost, GENERATOR, getArchive, isSessionID, listArchives, opencodeBin } from "./archive.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// render.mjs needs puppeteer and mermaid-cli from helper/node_modules. Loading it on demand keeps
// every command that does not draw (archives, model lookup, other mods that import this file) working without them.
let rendererLoad;
export function loadRenderer() {
  rendererLoad ??= import("./render.mjs").catch((error) => {
    rendererLoad = undefined;
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw Object.assign(
      new Error(`Rendering needs the helper's npm packages, which are not installed. Run "npm ci" in ${HERE}. (${error.message.split("\n")[0]})`),
      { stage: "render" },
    );
  });
  return rendererLoad;
}
const renderPng = async (...args) => (await loadRenderer()).renderPng(...args);
const withBrowser = async (...args) => (await loadRenderer()).withBrowser(...args);

const MOD_DIR = path.dirname(HERE);
const MOD_NAME = path.basename(MOD_DIR);
const CACHE = path.join(MOD_DIR, "..", "..", "data", MOD_NAME);
const LIVE_IMAGES_DIR = path.join(MOD_DIR, "..", "..", "data", `${MOD_NAME}-live-images`);
const KEEP = 60;
const KEEP_LIVE_IMAGES = 24;
export const DEFAULT_MODEL = "github-copilot/claude-sonnet-5.5";
export const resolveModel = (model) => model || process.env.AGENT_DIAGRAMS_MODEL || DEFAULT_MODEL;
export const DEFAULT_SUMMARY_MODEL = DEFAULT_SUMMARY_MODEL_ID;
export const resolveSummaryModel = (model) => model || process.env.AGENT_DIAGRAMS_SUMMARY_MODEL || DEFAULT_SUMMARY_MODEL;
const GEN_TIMEOUT_MS = 150000;

// A primary agent with every tool turned off and every permission denied.
const OPENCODE_CONFIG = JSON.stringify({
  agent: {
    [GENERATOR]: {
      mode: "primary",
      description: "Turns an answer into a Mermaid diagram. No tools.",
      tools: { "*": false },
      permission: { "*": "deny" },
    },
  },
});

export function generate(prompt, model, {
  spawnChild = spawn, archive = archiveSession, lookupCost = generationCost, timeout = GEN_TIMEOUT_MS,
} = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "agent-diagrams-"));
  return new Promise((resolve, reject) => {
    const child = spawnChild(opencodeBin(), [
      "run", "--standalone", "--archived", "--title", GENERATOR,
      "--agent", GENERATOR, "-m", model, "--format", "json",
    ], { cwd: work, env: { ...process.env, OPENCODE_CONFIG_CONTENT: OPENCODE_CONFIG }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    let startError = null;
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1000);
    }, timeout);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { startError = e; });
    child.stdin.on("error", () => {}); // Closing or failing to start can break the prompt pipe.
    child.on("close", async (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      try {
        const data = replyDetails(out);
        const sessionId = isSessionID(data.sessionId) ? data.sessionId : null;
        let archiveError = null;
        if (sessionId) {
          try { await archive(sessionId); }
          catch (e) { archiveError = e; }
        }
        const interrupted = data.unfinished > 0 || ((timedOut || code !== 0) && data.cost === null);
        const storedCost = await lookupCost(sessionId).catch(() => null);
        const cost = interrupted ? null : storedCost ?? data.cost;
        const billing = { sessionId, cost, ...(interrupted && data.cost !== null ? { partialCost: data.cost } : {}) };
        if (timedOut || startError || !data.text.trim()) {
          const error = [
            timedOut ? "The model took too long to answer." : startError ? `Cannot start OpenCode: ${startError.message}`
              : data.error || err.trim().split("\n").pop() || `OpenCode exited with code ${code} and no answer.`,
            archiveError && `Could not archive the generation session: ${archiveError.message}`,
          ].filter(Boolean).join("; ");
          throw Object.assign(new Error(error), { billing });
        }
        if (archiveError) {
          throw Object.assign(new Error(`Could not archive the generation session: ${archiveError.message}`), { billing });
        }
        resolve({ text: data.text, ...billing });
      } catch (e) {
        reject(e);
      } finally {
        try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* Preserve the result and billing. */ }
      }
    });
    child.stdin.end(prompt);
  });
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function prune(cacheDir) {
  const files = fs.readdirSync(cacheDir).filter((f) => f.endsWith(".json") && !f.startsWith("."))
    .map((f) => ({ f, st: fs.statSync(path.join(cacheDir, f), { throwIfNoEntry: false }) }))
    .filter((entry) => entry.st)
    .map((entry) => ({ f: entry.f, t: entry.st.mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(KEEP)) {
    const key = f.slice(0, -5);
    for (const g of fs.readdirSync(cacheDir)) if (g.startsWith(key)) fs.rmSync(path.join(cacheDir, g), { force: true });
  }
}

export async function run(req, {
  gen = generate,
  cacheDir = CACHE,
  promptFor = buildPrompt,
  summaryPromptFor = buildSessionSummaryPrompt,
  parseSummary = parseSessionSummary,
  keyFor = cacheKey,
  validate = validateMermaid,
  keepOlderImages = false,
} = {}) {
  const model = resolveModel(req.model);
  const summaryModel = req.scope === "session" ? resolveSummaryModel(req.summaryModel) : null;
  const theme = req.theme === "light" ? "light" : "dark";
  const key = keyFor(req, model, summaryModel);
  fs.mkdirSync(cacheDir, { recursive: true });
  const manifestPath = path.join(cacheDir, `${key}.json`);
  if (!req.force && fs.existsSync(manifestPath)) {
    const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!m.image || fs.existsSync(path.join(MOD_DIR, "..", "..", m.image))) return { ...m, cached: true };
  }

  const attempts = [];
  const callText = async (input, stage, selectedModel) => {
    let response;
    try { response = await gen(input, selectedModel); }
    catch (error) {
      if (error.billing) attempts.push({ ...error.billing, stage, model: selectedModel });
      throw error;
    }
    if (typeof response === "string") response = { text: response };
    if (!response || typeof response.text !== "string") throw new Error("OpenCode did not return text.");
    attempts.push({ sessionId: response.sessionId ?? null, cost: response.cost ?? null, stage, model: selectedModel });
    return response.text;
  };
  const ask = async (input, stage) => parseReply(await callText(input, stage, model));
  let result;
  let summaryChars = null;
  let currentStage = req.scope === "session" ? "summary" : "diagram";
  try {
    // Fail before any model call is made (and paid for) when the diagram could not be drawn anyway.
    await loadRenderer();
    let diagramReq = req;
    if (req.scope === "session") {
      const summaryText = await callText(summaryPromptFor(req), "summary", summaryModel);
      const summary = parseSummary(summaryText);
      const serialized = JSON.stringify(summary);
      if (serialized.length > MAX_SESSION_SUMMARY_CHARS) {
        throw new Error(`The session summary exceeds ${MAX_SESSION_SUMMARY_CHARS} characters; refusing to send it to the diagram model.`);
      }
      summaryChars = serialized.length;
      diagramReq = { ...req, scope: "session-summary", answer: serialized, prompt: "", context: [], summaryModel };
    }
    currentStage = "diagram";
    const prompt = promptFor(diagramReq);
    let reply = await ask(prompt, "diagram");
    if (!reply.diagram) {
      result = { ok: true, diagram: false, reason: reply.reason };
    } else {
      result = await withBrowser(async (browser) => {
        let lastError;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const mermaid = readableStyles(validate(reply.type, reply.mermaid));
            const { png, width, height } = await renderPng(browser, mermaid, theme);
            const suffix = keepOlderImages
              ? `${Date.now().toString(36)}-${process.pid.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
              : Date.now().toString(36);
            const name = `${key}-${suffix}.png`;
            writeAtomic(path.join(cacheDir, name), png);
            const image = path.relative(path.join(MOD_DIR, "..", ".."), path.join(cacheDir, name));
            return { ok: true, diagram: true, title: reply.title, type: reply.type, explanation: reply.explanation, mermaid, image, width, height, repaired: attempt > 0 };
          } catch (e) {
            lastError = e;
            if (attempt === 0) {
              const next = await ask(repairPrompt(prompt, reply.mermaid, e.message), "repair");
              if (!next.diagram) return { ok: true, diagram: false, reason: next.reason };
              reply = next;
            }
          }
        }
        return { ok: false, stage: "render", error: `Could not render the diagram: ${lastError.message}`, mermaid: reply.mermaid, type: reply.type };
      });
    }
  } catch (error) {
    result = { ok: false, stage: error.stage ?? (currentStage === "summary" ? "summary" : "generate"), error: error.message };
  }
  const cost = attempts.length && attempts.every((attempt) => Number.isFinite(attempt.cost))
    ? attempts.reduce((total, attempt) => total + attempt.cost, 0) : null;
  const stageCost = (stage, emptyValue = null) => {
    const matching = attempts.filter((attempt) => attempt.stage === stage);
    if (!matching.length) return emptyValue;
    if (!matching.every((attempt) => Number.isFinite(attempt.cost))) return null;
    return matching.reduce((total, attempt) => total + attempt.cost, 0);
  };
  const costBreakdown = req.scope === "session" ? {
    summary: stageCost("summary"),
    diagram: stageCost("diagram"),
    repair: stageCost("repair", 0),
  } : null;
  result = {
    ...result,
    model,
    ...(summaryModel ? { summaryModel, summaryChars } : {}),
    ...(costBreakdown ? { costBreakdown } : {}),
    key,
    at: Date.now(),
    attempts,
    cost,
  };
  if (result.ok) {
    // Remove the older image for this key unless keepOlderImages is set, then publish the new manifest.
    if (!keepOlderImages) {
      for (const g of fs.readdirSync(cacheDir)) if (g.startsWith(`${key}-`) && result.image && !result.image.endsWith(g)) fs.rmSync(path.join(cacheDir, g), { force: true });
    }
    writeAtomic(manifestPath, JSON.stringify(result));
    prune(cacheDir);
  }
  return result;
}

/** One opt-in live update. Each invocation is a separately archived OpenCode session. */
export async function updateProgress(req, { gen = generate } = {}) {
  const model = resolveSummaryModel(req.summaryModel);
  let prompt;
  try { prompt = buildProgressPrompt(req); }
  catch (error) { return { ok: false, error: error.message, attempts: [] }; }
  let billing = { sessionId: null, cost: null };
  const stagePrefix = req.liveMode === "live-process" ? "process-" : "";
  const attempt = () => ({ ...billing, stage: `${stagePrefix}${req.bootstrap ? "bootstrap" : "progress"}`, model });
  try {
    const response_ = await gen(prompt, model);
    const response = typeof response_ === "string" ? { text: response_ } : response_;
    billing = { sessionId: response?.sessionId ?? null, cost: response?.cost ?? null,
      ...(response?.partialCost == null ? {} : { partialCost: response.partialCost }) };
    if (!response || typeof response.text !== "string") throw new Error("OpenCode did not return text.");
    return { ok: true, patch: parseProgressPatch(response.text, req), attempts: [attempt()] };
  } catch (error) {
    if (error.billing) billing = error.billing;
    return { ok: false, error: error.message, attempts: [attempt()] };
  }
}

function pruneLiveImages(dir, keep = KEEP_LIVE_IMAGES, preserveFile = null) {
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith(".png") && !f.startsWith(".") && f !== preserveFile)
    .map((f) => ({ f, st: fs.statSync(path.join(dir, f), { throwIfNoEntry: false }) }))
    .filter((entry) => entry.st)
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  const limit = preserveFile ? Math.max(0, keep - 1) : keep;
  for (const { f } of files.slice(limit)) {
    fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** Local render-only path for live-process graphs. Never calls a model or touches static cache. */
export async function renderLive(req, {
  liveCacheDir = LIVE_IMAGES_DIR,
  projectRoot = path.join(MOD_DIR, "..", ".."),
  render = renderPng,
  browserRunner = withBrowser,
  keepImages = KEEP_LIVE_IMAGES,
} = {}) {
  const theme = req?.theme === "light" ? "light" : "dark";
  let formatted = null;
  let key = null;
  try {
    formatted = formatLiveProcessMermaid(req?.graph);
    const mermaid = readableStyles(validateMermaid(formatted.type, formatted.mermaid));
    key = sha(JSON.stringify(["live-render-v1", theme, mermaid])).slice(0, 24);
    fs.mkdirSync(liveCacheDir, { recursive: true });
    if (!req?.force) {
      const existing = fs.readdirSync(liveCacheDir)
        .filter((f) => f.startsWith(`${key}-`) && f.endsWith(".png") && !f.startsWith("."))
        .map((f) => ({ f, st: fs.statSync(path.join(liveCacheDir, f), { throwIfNoEntry: false }) }))
        .filter((entry) => entry.st)
        .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)[0];
      if (existing) {
        try {
          const fullPath = path.join(liveCacheDir, existing.f);
          const { width, height } = pngSize(fs.readFileSync(fullPath));
          const now = new Date();
          fs.utimesSync(fullPath, now, now);
          return {
            ok: true,
            diagram: true,
            title: formatted.title,
            type: formatted.type,
            mermaid,
            image: path.relative(projectRoot, fullPath),
            width,
            height,
            key,
            theme,
            at: Math.round(existing.st.mtimeMs),
            cached: true,
          };
        } catch {
          // Corrupt cached PNG: fall through to fresh local render.
        }
      }
    }
    const { png, width, height } = await browserRunner(async (browser) => render(browser, mermaid, theme));
    const suffix = `${Date.now().toString(36)}-${process.pid.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const name = `${key}-${suffix}.png`;
    const fullPath = path.join(liveCacheDir, name);
    writeAtomic(fullPath, png);
    pruneLiveImages(liveCacheDir, keepImages, name);
    return {
      ok: true,
      diagram: true,
      title: formatted.title,
      type: formatted.type,
      mermaid,
      image: path.relative(projectRoot, fullPath),
      width,
      height,
      key,
      theme,
      at: Date.now(),
    };
  } catch (error) {
    return {
      ok: false,
      stage: "render",
      error: `Could not render the diagram: ${error.message}`,
      mermaid: formatted?.mermaid ?? null,
      type: formatted?.type ?? "flowchart",
      key,
      theme,
    };
  }
}

async function main() {
  const [cmd, arg, id] = process.argv.slice(2);
  if (cmd === "open-session") {
    if (arg !== "--session" || !await getArchive(id)) throw new Error("This generation session is no longer archived.");
    const child = spawn(opencodeBin(), ["--standalone", "--session", id], {
      env: { ...process.env, OPENCODE_CONFIG_CONTENT: OPENCODE_CONFIG }, stdio: "inherit",
    });
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => { process.exitCode = code ?? 1; resolve(); });
    });
    return;
  }
  if (cmd === "archives") {
    console.log(JSON.stringify({ ok: true, sessions: await listArchives() }));
    return;
  }
  if (cmd === "clear") {
    fs.rmSync(CACHE, { recursive: true, force: true });
    console.log(JSON.stringify({ ok: true }));
    return;
  }
  if (!["generate", "progress", "render-live", "delete-archives"].includes(cmd) || !arg) throw new Error("Unknown diagram helper command.");
  let req;
  try {
    req = JSON.parse(fs.readFileSync(arg, "utf8"));
  } finally {
    fs.rmSync(arg, { force: true });
  }
  const result = cmd === "generate" ? await run(req)
    : cmd === "progress" ? await updateProgress(req)
      : cmd === "render-live" ? await renderLive(req)
        : { ok: true, ...await deleteArchives(req.ids, req.protectedIDs) };
  console.log(JSON.stringify(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main().catch((e) => {
    if (process.argv[2] === "open-session") {
      console.error(e.message);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: false, stage: process.argv[2] === "render-live" ? "render" : "generate", error: e.message }));
  });
}
