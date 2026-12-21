import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const repo = path.resolve(".");

for (const withMain of [false, true]) {
  test(`fresh layout installation routes Markdown links to the viewer (${withMain ? "overlay" : "snapshot"})`, async (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), "herdr-md-install-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    if (withMain) {
      mkdirSync(path.join(home, "layouts"));
      copyFileSync(path.join(repo, "herdr-plus/baseline/main-0.1.21.json"), path.join(home, "layouts/main.json"));
    }
    const result = spawnSync(process.execPath, ["tools/install.mjs", "--home", home, "--layout", "--no-deps"], {
      cwd: repo, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);

    const readJson = (file) => JSON.parse(readFileSync(path.join(home, file), "utf8"));
    const layout = readJson("layouts/herdr-plus.json");
    assert.ok(layout.link_handlers.includes("herdr-plus-md-links"));
    const manifest = readJson("mods/herdr-plus-md-links/mod.json");
    assert.ok(manifest.link_handlers.some((rule) => rule.kind === "file" && rule.pattern === "(?i)\\.(md|markdown)$"));
    assert.ok(manifest.plus.requires.includes("herdr-plus-files"));
    assert.ok(readJson("mods/herdr-plus-files/mod.json"));

    const core = readFileSync(path.join(home, "mods/herdr-plus-md-links/link-core.js"));
    const { createMarkdownHandler } = await import(`data:text/javascript;base64,${core.toString("base64")}`);
    const calls = [];
    const handle = createMarkdownHandler((...args) => calls.push(args), () => "test-viewer");
    assert.equal(handle({
      link: { kind: "file", raw: "docs/guide.md", path: "/workspace/docs/guide.md" },
      source: { cwd: "/workspace", machine: null, space: "space-1" },
    }), "handled");
    assert.equal(calls[0][0], "tab.new");
    assert.equal(calls[0][1].mod, "herdr-plus-files");
    assert.equal(calls[0][1].space, "space-1");
    assert.equal(calls[0][1].props.file.path, "/workspace/docs/guide.md");
  });
}
