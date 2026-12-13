import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = readFileSync(new URL("../mods/herdr-plus-quick-open/search.js", import.meta.url), "utf8");
const { SEARCH } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const find = (root, query, home) => JSON.parse(execFileSync("python3", ["-c", SEARCH, root, query], { encoding: "utf8", env: home ? { ...process.env, HOME: home } : process.env }));

test("searches names and paths, handles exact paths and reports limits", () => {
  const tmp = mkdtempSync(join(tmpdir(), "herdr-quick-open-"));
  try {
    const root = join(tmp, "space with spaces");
    mkdirSync(join(root, "nested"), { recursive: true });
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, "nested", "Résumé File.md"), "hello");
    writeFileSync(join(root, ".hidden", "resume.txt"), "hello");
    writeFileSync(join(root, ".git", "resume.txt"), "ignore");
    writeFileSync(join(tmp, "outside.txt"), "outside");
    symlinkSync(join(root, "nested"), join(root, "link"));
    assert.deepEqual(find(root, "RÉSUMÉ").files, [join(root, "nested", "Résumé File.md")]);
    assert.deepEqual(find(root, "nested/Résumé").files, [join(root, "nested", "Résumé File.md")]);
    assert.deepEqual(find(root, "nested/Résumé File.md").files, [join(root, "nested", "Résumé File.md")]);
    assert.deepEqual(find(root, "../outside.txt").files, [join(tmp, "outside.txt")]);
    assert.deepEqual(find(root, join(tmp, "outside.txt")).files, [join(tmp, "outside.txt")]);
    assert.deepEqual(find(join(tmp, "missing"), join(tmp, "outside.txt")).files, [join(tmp, "outside.txt")]);
    assert.deepEqual(find(root, "resume").files, [join(root, ".hidden", "resume.txt")]);
    assert.deepEqual(find(root, "missing").files, []);
    assert.ok(find(join(tmp, "missing"), "x").error);
    const many = join(root, "many");
    mkdirSync(many);
    for (let i = 0; i < 201; i++) writeFileSync(join(many, `match-${i}.txt`), "");
    const limited = find(root, "match-");
    assert.equal(limited.files.length, 200);
    assert.equal(limited.limited, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("matches partial path components and lists files in exact and partial folders", () => {
  const tmp = mkdtempSync(join(tmpdir(), "herdr-quick-path-"));
  try {
    const root = join(tmp, "workspace");
    const home = join(tmp, "home");
    const skills = join(home, ".agents", "skills");
    const skillA = join(root, "packages", "review-comment-triage", "SKILL.md");
    const skillB = join(root, "review-helper", "skill.md");
    const other = join(root, "review-helper", "notes.txt");
    const externalA = join(skills, "review-comment-triage", "SKILL.md");
    const externalB = join(skills, "code-review", "skill.md");
    for (const file of [skillA, skillB, other, externalA, externalB]) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "test");
    }
    const sorted = (files) => [...files].sort();
    assert.deepEqual(sorted(find(root, "review/skill.md").files), sorted([skillA, skillB]));
    assert.deepEqual(sorted(find(root, "review/").files), sorted([skillA, skillB, other]));
    assert.deepEqual(sorted(find(root, "review-helper").files), sorted([skillB, other]));
    assert.deepEqual(sorted(find(root, "review-helper/").files), sorted([skillB, other]));
    assert.deepEqual(sorted(find(root, `${skills}/review`).files), sorted([externalA, externalB]));
    assert.deepEqual(sorted(find(root, "~/.agents/skills/review", home).files), sorted([externalA, externalB]));
    assert.deepEqual(sorted(find(root, "~/.agents/skills/review/skill.md", home).files), sorted([externalA, externalB]));
    assert.deepEqual(sorted(find(root, `${skills}/review/`).files), sorted([externalA, externalB]));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("lists folders for browsing and matching without hiding files", () => {
  const tmp = mkdtempSync(join(tmpdir(), "herdr-quick-folders-"));
  try {
    const root = join(tmp, "workspace");
    const outer = join(root, "only folders");
    const inner = join(outer, "child folder");
    const nested = join(inner, "leaf");
    mkdirSync(nested, { recursive: true });
    mkdirSync(join(inner, ".git"));
    writeFileSync(join(inner, "note.txt"), "contents");
    symlinkSync(inner, join(outer, "linked folder"));
    const sorted = (files) => [...files].sort();
    assert.deepEqual(sorted(find(root, outer).folders), sorted([inner, join(outer, "linked folder")]));
    assert.deepEqual(find(root, inner).folders, [nested]);
    assert.deepEqual(find(root, inner).files, [join(inner, "note.txt")]);
    assert.ok(find(root, "child fol").folders.includes(inner));
    assert.ok(find(root, `${outer}/child`).folders.includes(inner));
    assert.ok(!find(root, `${outer}/child`).folders.includes(nested));
    assert.ok(!find(root, "only folders/child").folders.includes(nested));
    assert.ok(find(root, "only folders/child/leaf").folders.includes(nested));
    assert.deepEqual(find(root, join(outer, "linked folder") + "/").files, [join(outer, "linked folder", "note.txt")]);
    assert.ok(!find(root, inner).folders.includes(join(inner, ".git")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ranks and highlights exact and partial filename matches", () => {
  const tmp = mkdtempSync(join(tmpdir(), "herdr-quick-fuzzy-"));
  try {
    const root = join(tmp, "workspace");
    mkdirSync(join(root, "agents"), { recursive: true });
    const exact = join(root, "support.md");
    const partial = join(root, "agents", "support.agent.md");
    const unicode = join(root, "agents", "😀support.agent.md");
    for (const file of [exact, partial, unicode]) writeFileSync(file, "");
    const result = find(root, "support.md");
    assert.deepEqual(result.files, [exact, partial, unicode]);
    assert.deepEqual(result.file_matches[exact], [[0, 10]]);
    assert.deepEqual(result.file_matches[partial], [[0, 7], [13, 16]]);
    assert.deepEqual(result.file_matches[unicode], [[2, 9], [15, 18]]);
    const anchored = find(root, `${root}/agents/support.md`);
    assert.deepEqual(anchored.files, [partial, unicode]);
    assert.deepEqual(anchored.file_matches[partial], [[0, 7], [13, 16]]);
    assert.deepEqual(find(root, "support").file_matches[partial], [[0, 7]]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
