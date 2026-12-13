import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveWriteHome, isLiveHome, guardedPath, LIVE_HOME } from "../lib/guard.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hp-guard-"));

test("refuses the live home", () => {
  assert.throws(() => resolveWriteHome({ home: LIVE_HOME }), /live Herdr home/);
  assert.throws(() => resolveWriteHome({ home: path.join(LIVE_HOME, "mods") }), /live Herdr home/);
  assert.throws(() => resolveWriteHome({ env: { HERDR_APP_HOME: LIVE_HOME } }), /live Herdr home/);
});

test("refuses a symlink that points into a Herdr-shaped home", () => {
  const dir = tmp();
  const fake = path.join(dir, 'fake');
  fs.mkdirSync(path.join(fake, 'layouts'), { recursive: true });
  fs.writeFileSync(path.join(fake, 'herdr.d.ts'), '');
  fs.writeFileSync(path.join(fake, 'layouts/main.json'), '{}');
  const link = path.join(dir, "alias");
  fs.symlinkSync(fake, link);
  assert.equal(isLiveHome(link), true);
  assert.throws(() => resolveWriteHome({ home: link }), /live Herdr home/);
});

test("allows live home only with explicit consent", () => {
  assert.equal(resolveWriteHome({ home: LIVE_HOME, iMeanLive: true }), LIVE_HOME);
});

test("requires an explicit home", () => {
  assert.throws(() => resolveWriteHome({ env: {} }), /No Herdr home/);
});

test("accepts a temp home", () => {
  const dir = tmp();
  assert.equal(resolveWriteHome({ home: dir }), dir);
  assert.equal(isLiveHome(dir), false);
});

test("recognizes a Herdr home by its contents and protects descendants", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'layouts'));
  fs.writeFileSync(path.join(dir, 'herdr.d.ts'), '');
  fs.writeFileSync(path.join(dir, 'layouts', 'main.json'), '{}');
  assert.throws(() => resolveWriteHome({ home: dir }), /live Herdr home/);
  assert.equal(isLiveHome(path.join(dir, 'mods', 'anything')), true);
});

test("recognizes a configured Herdr home with shipped mods", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'mods', 'sheet-tabs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'herdr.d.ts'), '');
  assert.throws(() => resolveWriteHome({ env: { HERDR_APP_HOME: dir } }), /live Herdr home/);
});

test("HOME override does not hide the account's real Herdr home", () => {
  assert.equal(isLiveHome(path.join(os.userInfo().homedir, '.config', 'herdr-app')), true);
});

test("guardedPath blocks traversal and writes the audit log", () => {
  const dir = tmp();
  const log = path.join(dir, "audit.log");
  const env = { HERDR_PLUS_AUDIT: log };
  assert.throws(() => guardedPath(dir, "../escape.txt", { env }), /outside/);
  const p = guardedPath(dir, "mods/a/main.js", { env });
  assert.equal(p, path.join(dir, "mods/a/main.js"));
  assert.match(fs.readFileSync(log, "utf8"), /mods\/a\/main\.js/);
});
