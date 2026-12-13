import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importMod, requireRenderer } from "../../_home.mjs";
const { MAX_MERMAID_CHARS, TYPES, formatLiveProcessMermaid, validateMermaid } = await importMod("herdr-plus-diagrams", "helper/lib.mjs");
const { renderLive } = await importMod("herdr-plus-diagrams", "helper/diagram.mjs");
const { renderPng, withBrowser } = await importMod("herdr-plus-diagrams", "helper/render.mjs");
const { FIXTURES } = await importMod("herdr-plus-diagrams", "helper/tests/fixtures.mjs");

const liveRenderTestDirs = [];
after(() => {
  for (const dir of liveRenderTestDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test("every advertised type has a fixture", () => {
  assert.deepEqual(Object.keys(FIXTURES).sort(), Object.keys(TYPES).sort());
});

test("every advertised type renders locally with the network blocked", { timeout: 180000 }, async (t) => {
  if (!requireRenderer(t)) return;
  const failures = [];
  await withBrowser(async (browser) => {
    for (const [type, src] of Object.entries(FIXTURES)) {
      for (const theme of ["dark", "light"]) {
        try {
          const { png, width, height } = await renderPng(browser, validateMermaid(type, src), theme);
          if (png.length < 500 || width < 50 || height < 20) failures.push(`${type}/${theme}: tiny image ${width}x${height}`);
        } catch (e) {
          failures.push(`${type}/${theme}: ${e.message.split("\n")[0]}`);
        }
      }
    }
  });
  assert.deepEqual(failures, []);
});

test("a syntax error is reported, not rendered", { timeout: 60000 }, async (t) => {
  if (!requireRenderer(t)) return;
  await withBrowser(async (browser) => {
    await assert.rejects(renderPng(browser, "flowchart TD\n  A --> --> B ((("));
  });
});

// These checks from the full rendering test do not require a browser.
test("live-process formatting bounds and mocked image pruning work without Chromium", async () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-diagrams-live-format-"));
  liveRenderTestDirs.push(outRoot);
  const denseTitle = "#\"'&<>:/\\%{}[]()`|https://evil.example/href/javascript:x ".repeat(4);
  const maxGraph = {
    topic: "Max input stress test", currentNode: "node-39",
    nodes: Array.from({ length: 40 }, (_, i) => ({
      id: `node-${i}`, kind: i === 0 ? "goal" : i % 3 === 0 ? "test" : "step",
      status: i === 39 ? "active" : i % 3 === 0 ? "passed" : "done", title: `${i}: ${denseTitle}`,
    })),
    edges: Array.from({ length: 80 }, (_, i) => ({
      id: `edge-${i}`, from: `node-${i % 39}`, to: `node-${(i + 2) % 40}`,
      label: `edge ${i} #\"& https://x.y javascript:z`,
    })),
  };
  const formatted = formatLiveProcessMermaid(maxGraph);
  assert.ok(formatted.mermaid.length <= MAX_MERMAID_CHARS);
  for (let i = 0; i < 40; i++) assert.ok(formatted.mermaid.includes(`class n${i} `));
  assert.doesNotMatch(formatted.mermaid, /#\d+(?=")/);

  const pruneDir = path.join(outRoot, "prune");
  fs.mkdirSync(pruneDir);
  fs.writeFileSync(path.join(pruneDir, "in-progress.png.tmp"), "temp");
  for (let i = 0; i < 4; i++) {
    const result = await renderLive({
      graph: { currentNode: "s0", nodes: [{ id: "s0", kind: "step", status: "done", title: `Step ${i}` }], edges: [] },
      theme: "dark",
    }, {
      liveCacheDir: pruneDir, projectRoot: outRoot, keepImages: 2,
      browserRunner: async (fn) => fn({}),
      render: async () => ({ png: Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0x32,
      ]), width: 100, height: 50 }),
    });
    assert.equal(result.ok, true);
  }
  const remaining = fs.readdirSync(pruneDir);
  assert.equal(remaining.filter((f) => f.endsWith(".png")).length, 2);
  assert.ok(remaining.includes("in-progress.png.tmp"));
  assert.throws(() => formatLiveProcessMermaid(null), /Invalid progress graph/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [] }), /No process milestones/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [{ id: "s0", kind: "mystery", status: "done", title: "X" }] }), /Unknown progress node kind/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [{ id: "s0", kind: "step", status: "weird", title: "X" }] }), /Unknown progress node status/);
  const empty = await renderLive({ graph: { nodes: [] }, theme: "dark" }, {
    liveCacheDir: pruneDir, projectRoot: outRoot, browserRunner: () => assert.fail("empty graph must not launch browser"),
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.stage, "render");
});

test("live-process formatter escapes adversarial labels without Chromium", () => {
  const graph = {
    topic: "Fix https://evil.example/a?x=1&y=2#frag & href=1 javascript:alert(1) %%{init}%% --- #59; 🚀",
    currentNode: "rev1",
    nodes: [
      { id: "g1", kind: "goal", status: "active", title: "Goal: https://evil.example/login?a=1&b=2#top \"quoted\" 'single'" },
      { id: "t1", kind: "tool", status: "done", title: "Read #59; & #quot; <script>alert(1)</script> <b>bold</b>" },
      { id: "p1", kind: "turning_point", status: "done", confidence: "inferred", title: "Pivot\nclick n0 https://x.y\n---\nconfig: {}\n---" },
      { id: "d1", kind: "decision", status: "proposed", confidence: "proposed", title: "Check href HREF=foo & JavaScript:void(0) javascript" },
      { id: "dup1", kind: "step", status: "done", title: "Duplicate step: \"check\" [1] | #59;" },
      { id: "dup2", kind: "step", status: "done", title: "Duplicate step: \"check\" [1] | #59;" },
      { id: "h1", kind: "handoff", status: "done", title: "%%{init: {'theme':'forest'}}%% [a] (b) {c} | `code` \\ 日本語 🚀" },
      { id: "b1", kind: "blocker", status: "blocked", title: "Blocked on naïve café — retry" },
      { id: "test1", kind: "test", status: "failed", title: "Auth check failed: exit 1" },
      { id: "rev1", kind: "review", status: "passed", title: "Final review PASS" },
    ],
    edges: [
      { id: "e1", from: "g1", to: "t1", label: "href https://x.y #59;" },
      { id: "e2", from: "d1", to: "rev1", label: "javascript:bad | %%{init}%% \"q\" ---" },
      { id: "e3", from: "dup1", to: "h1", label: "dup edge: \"ok\" & #59;" },
      { id: "e4", from: "dup2", to: "b1", label: "dup edge: \"ok\" & #59;" },
    ],
  };
  const { mermaid } = formatLiveProcessMermaid(graph);
  assert.ok(validateMermaid("flowchart", mermaid));
  assert.doesNotMatch(mermaid, /\b(href|javascript:|https?:\/\/)/i);
  assert.doesNotMatch(mermaid, /\bjavascript\b/i);
  assert.doesNotMatch(mermaid, /%%\s*\{/);
  assert.doesNotMatch(mermaid, /^\s*click\s/m);
  assert.doesNotMatch(mermaid, /^---/m);
  for (const fragment of ["#35;59#59;", "n0([", "-.->|", "class n9 st_current", "class n7 st_blocked", "class n8 st_failed", "class n3 st_proposed"]) {
    assert.ok(mermaid.includes(fragment), fragment);
  }
});

test("live-process Mermaid formatter escapes adversarial labels, bounds size, and renders locally in dark and light themes", { timeout: 120000 }, async (t) => {
  if (!requireRenderer(t)) return;
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-diagrams-live-render-"));
  liveRenderTestDirs.push(outRoot);
  const liveCacheDir = path.join(outRoot, "live-images");

  const adversarialGraph = {
    topic: "Fix https://evil.example/a?x=1&y=2#frag & href=1 javascript:alert(1) %%{init}%% --- #59; 🚀",
    currentNode: "rev1",
    nodes: [
      { id: "g1", kind: "goal", status: "active", title: "Goal: https://evil.example/login?a=1&b=2#top \"quoted\" 'single'" },
      { id: "t1", kind: "tool", status: "done", title: "Read #59; & #quot; <script>alert(1)</script> <b>bold</b>" },
      { id: "p1", kind: "turning_point", status: "done", confidence: "inferred", title: "Pivot\nclick n0 https://x.y\n---\nconfig: {}\n---" },
      { id: "d1", kind: "decision", status: "proposed", confidence: "proposed", title: "Check href HREF=foo & JavaScript:void(0) javascript" },
      { id: "dup1", kind: "step", status: "done", title: "Duplicate step: \"check\" [1] | #59;" },
      { id: "dup2", kind: "step", status: "done", title: "Duplicate step: \"check\" [1] | #59;" },
      { id: "h1", kind: "handoff", status: "done", title: "%%{init: {'theme':'forest'}}%% [a] (b) {c} | `code` \\ 日本語 🚀" },
      { id: "b1", kind: "blocker", status: "blocked", title: "Blocked on naïve café — retry" },
      { id: "test1", kind: "test", status: "failed", title: "Auth check failed: exit 1" },
      { id: "rev1", kind: "review", status: "passed", title: "Final review PASS" },
    ],
    edges: [
      { id: "e1", from: "g1", to: "t1", label: "href https://x.y #59;" },
      { id: "e2", from: "d1", to: "rev1", label: "javascript:bad | %%{init}%% \"q\" ---" },
      { id: "e3", from: "dup1", to: "h1", label: "dup edge: \"ok\" & #59;" },
      { id: "e4", from: "dup2", to: "b1", label: "dup edge: \"ok\" & #59;" },
    ],
  };

  for (const theme of ["dark", "light"]) {
    const res = await renderLive({ graph: adversarialGraph, theme }, { liveCacheDir, projectRoot: outRoot });
    assert.equal(res.ok, true, `${theme} render should succeed: ${res.error}`);
    assert.equal(res.diagram, true);
    assert.equal(res.type, "flowchart");
    assert.equal(res.theme, theme);
    assert.ok(validateMermaid("flowchart", res.mermaid));
    assert.doesNotMatch(res.mermaid, /\b(href|javascript:|https?:\/\/)/i);
    assert.doesNotMatch(res.mermaid, /\bjavascript\b/i);
    assert.doesNotMatch(res.mermaid, /%%\s*\{/);
    assert.doesNotMatch(res.mermaid, /^\s*click\s/m);
    assert.doesNotMatch(res.mermaid, /^---/m);
    assert.ok(res.mermaid.includes("#35;59#59;"), "literal #59; must be encoded without turning into an entity");
    assert.ok(res.mermaid.includes("n0(["));
    assert.ok(res.mermaid.includes("-.->|"));
    assert.ok(res.mermaid.includes("class n9 st_current"));
    assert.ok(res.mermaid.includes("class n7 st_blocked"));
    assert.ok(res.mermaid.includes("class n8 st_failed"));
    assert.ok(res.mermaid.includes("class n3 st_proposed"));
    const pngPath = path.join(outRoot, res.image);
    assert.ok(pngPath.startsWith(`${liveCacheDir}${path.sep}`));
    assert.ok(fs.existsSync(pngPath));
    assert.ok(fs.statSync(pngPath).size > 500 && res.width >= 50 && res.height >= 20);

    // Same exact source+theme hits local cache without invoking browser.
    const cached = await renderLive({ graph: adversarialGraph, theme }, {
      liveCacheDir,
      projectRoot: outRoot,
      browserRunner: () => assert.fail("cached source+theme must not launch browser"),
    });
    assert.equal(cached.ok, true);
    assert.equal(cached.cached, true);
    assert.equal(cached.image, res.image);
  }

  // Max-input graph (40 nodes + 80 edges with dense escapable characters) fits MAX_MERMAID_CHARS,
  // retains all 40 nodes, never splits an entity, and renders locally in both themes.
  const denseTitle = "#\"'&<>:/\\%{}[]()`|https://evil.example/href/javascript:x ".repeat(4);
  const maxGraph = {
    topic: "Max input stress test",
    currentNode: "node-39",
    nodes: Array.from({ length: 40 }, (_, i) => ({
      id: `node-${i}`,
      kind: i === 0 ? "goal" : i % 3 === 0 ? "test" : "step",
      status: i === 39 ? "active" : i % 3 === 0 ? "passed" : "done",
      title: `${i}: ${denseTitle}`,
    })),
    edges: Array.from({ length: 80 }, (_, i) => ({
      id: `edge-${i}`,
      from: `node-${i % 39}`,
      to: `node-${(i + 2) % 40}`,
      label: `edge ${i} #\"& https://x.y javascript:z`,
    })),
  };
  const formattedMax = formatLiveProcessMermaid(maxGraph);
  assert.ok(formattedMax.mermaid.length <= MAX_MERMAID_CHARS, `expected <= ${MAX_MERMAID_CHARS}, got ${formattedMax.mermaid.length}`);
  for (let i = 0; i < 40; i++) {
    assert.ok(formattedMax.mermaid.includes(`class n${i} `), `node n${i} must be retained`);
  }
  assert.doesNotMatch(formattedMax.mermaid, /#\d+(?=")/, "must never truncate inside an entity");
  for (const theme of ["dark", "light"]) {
    const maxRes = await renderLive({ graph: maxGraph, theme }, { liveCacheDir, projectRoot: outRoot });
    assert.equal(maxRes.ok, true, `max-input ${theme} render failed: ${maxRes.error}`);
    assert.ok(maxRes.width >= 50 && maxRes.height >= 20);
  }

  // Prune retains recent completed PNGs up to keepImages and never deletes .tmp files.
  const pruneDir = path.join(outRoot, "prune");
  fs.mkdirSync(pruneDir, { recursive: true });
  fs.writeFileSync(path.join(pruneDir, "in-progress.png.tmp"), "temp");
  for (let i = 0; i < 4; i++) {
    const r = await renderLive({
      graph: { currentNode: "s0", nodes: [{ id: "s0", kind: "step", status: "done", title: `Step ${i}` }], edges: [] },
      theme: "dark",
    }, {
      liveCacheDir: pruneDir,
      projectRoot: outRoot,
      keepImages: 2,
      browserRunner: async (fn) => fn({}),
      render: async () => ({
        png: Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
          0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
          0x00, 0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0x32,
        ]),
        width: 100,
        height: 50,
      }),
    });
    assert.equal(r.ok, true);
  }
  const remaining = fs.readdirSync(pruneDir);
  assert.equal(remaining.filter((f) => f.endsWith(".png")).length, 2);
  assert.ok(remaining.includes("in-progress.png.tmp"), ".tmp files must not be pruned");

  // Malformed/unclassified graph inputs fail fast rather than rendering as done.
  assert.throws(() => formatLiveProcessMermaid(null), /Invalid progress graph/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [] }), /No process milestones/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [{ id: "s0", kind: "mystery", status: "done", title: "X" }] }), /Unknown progress node kind/);
  assert.throws(() => formatLiveProcessMermaid({ nodes: [{ id: "s0", kind: "step", status: "weird", title: "X" }] }), /Unknown progress node status/);
  const emptyRes = await renderLive({ graph: { nodes: [] }, theme: "dark" }, {
    liveCacheDir,
    projectRoot: outRoot,
    browserRunner: () => assert.fail("empty graph must not launch browser"),
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.stage, "render");
});
