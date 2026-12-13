import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const layout = JSON.parse(readFileSync(new URL("./layout.json", import.meta.url), "utf8"));
const mod = JSON.parse(readFileSync(new URL("../mods/herdr-plus-md-links/mod.json", import.meta.url), "utf8"));
const coreUrl = `data:text/javascript;base64,${readFileSync(new URL("../mods/herdr-plus-md-links/link-core.js", import.meta.url)).toString("base64")}`;
const { createMarkdownHandler } = await import(coreUrl);

test("herdr-plus routes terminal Markdown links to the viewer handler", () => {
  assert.deepEqual(layout.link_handlers, ["herdr-plus-md-links"]);
});

test("the link handler claims Markdown file links, not web URLs", () => {
  assert.ok(mod.link_handlers.some((rule) => rule.kind === "file" && rule.pattern === "(?i)\\.(md|markdown)$"));
});

test("a local Markdown link opens a focused Better Files viewer tab", () => {
  const calls = [];
  const handleLink = createMarkdownHandler((...args) => calls.push(args), () => "viewer-test-id");
  const result = handleLink({
    link: { kind: "file", raw: "docs/guide.md", path: "/workspace/docs/guide.md" },
    source: { cwd: "/workspace", machine: null, space: "space-1", tab: "tab-1", pane: "pane-1", terminal: "t1" },
  });

  assert.equal(result, "handled");
  assert.deepEqual(calls, [["tab.new", {
    name: "guide.md",
    space: "space-1",
    mod: "herdr-plus-files",
    focus: true,
    props: {
      mode: "viewer",
      viewer: "viewer-test-id",
      space: "space-1",
      file: { path: "/workspace/docs/guide.md", root: "/workspace/docs", on: null },
    },
  }]]);
});

test("a relative remote Markdown path resolves from the clicked terminal's cwd", () => {
  const calls = [];
  const handleLink = createMarkdownHandler((...args) => calls.push(args), () => "remote-viewer");
  const result = handleLink({
    link: { kind: "file", raw: "../docs/Guide.MD", path: null },
    source: { cwd: "/srv/app/current", machine: "buildbox", space: "buildbox/space-1" },
  });

  assert.equal(result, "handled");
  assert.deepEqual(calls[0][1].props.file, {
    path: "/srv/app/docs/Guide.MD",
    root: "/srv/app/docs",
    on: "buildbox",
  });
});

test("non-Markdown, web, and context-free links pass through", () => {
  const calls = [];
  const handleLink = createMarkdownHandler((...args) => calls.push(args), () => "unused");

  assert.equal(handleLink({
    link: { kind: "file", raw: "image.png", path: "/workspace/image.png" },
    source: { cwd: "/workspace", machine: null, space: "space-1" },
  }), "pass");
  assert.equal(handleLink({
    link: { kind: "url", raw: "https://example.com/readme.md", url: "https://example.com/readme.md" },
    source: { cwd: "/workspace", machine: null, space: "space-1" },
  }), "pass");
  assert.equal(handleLink({
    link: { kind: "file", raw: "guide.md", path: null },
    source: { cwd: null, machine: null, space: "space-1" },
  }), "pass");
  assert.equal(handleLink({
    link: { kind: "file", raw: "/workspace/guide.md", path: "/workspace/guide.md" },
    source: { cwd: "/workspace", machine: null, space: null },
  }), "pass");
  assert.deepEqual(calls, []);
});
