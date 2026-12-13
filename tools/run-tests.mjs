#!/usr/bin/env node
// Runs every test in the repo with a throwaway HOME so nothing can resolve to the real Herdr home.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-plus-home-"));
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", HOME: home, HERDR_APP_HOME: path.join(home, ".config", "herdr-app") };

const jobs = [];
const toolTests = fs.readdirSync(path.join(root, "tools/test")).filter((f) => f.endsWith(".test.mjs")).map((f) => path.join("tools/test", f));
if (!only.length || only.includes("tools")) jobs.push({ name: "tools", cwd: root, files: toolTests });
for (const dir of fs.readdirSync(root).filter((d) => d.startsWith("herdr-plus-")).sort()) {
  if (only.length && !only.includes(dir)) continue;
  const tdir = path.join(root, dir, "tests");
  if (!fs.existsSync(tdir)) continue;
  const files = fs.readdirSync(tdir).filter((f) => /\.test\.(mjs|js)$/.test(f)).map((f) => path.join(dir, "tests", f));
  if (files.length) jobs.push({ name: dir, cwd: root, files });
  const py = fs.readdirSync(tdir).filter((f) => /^test_.*\.py$/.test(f));
  if (py.length) jobs.push({ name: `${dir} (python)`, cwd: tdir, python: py });
}

let failed = 0;
for (const job of jobs) {
  const args = job.python ? ["-m", "unittest", ...job.python] : ["--experimental-vm-modules", "--test", ...job.files];
  const r = spawnSync(job.python ? "python3" : process.execPath, args, { cwd: job.cwd, env, encoding: "utf8" });
  const out = `${r.stdout}${r.stderr}`;
  const summary = job.python
    ? (out.match(/Ran \d+ tests?.*|OK.*|FAILED.*/g) ?? []).join(" ")
    : ["tests", "pass", "fail", "skipped"].map((k) => `${k} ${out.match(new RegExp(`ℹ ${k} (\\d+)`))?.[1] ?? "?"}`).join(", ");
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${job.name}: ${summary}`);
  if (r.status !== 0) { failed++; console.log(out.split("\n").filter((l) => /✖|Error|not ok/.test(l)).slice(0, 12).join("\n")); }
}
fs.rmSync(home, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
