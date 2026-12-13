import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { modPath } from "../../_home.mjs";

test("session readers reject incomplete answers and keep session boundaries", () => {
  const file = modPath("herdr-plus-diagrams", "helper/tests/extractor_cases.py");
  const result = spawnSync("python3", ["-B", file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
