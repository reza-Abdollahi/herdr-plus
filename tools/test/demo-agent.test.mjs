import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const source = fileURLToPath(new URL("../demo/fake-agent.sh", import.meta.url));
const sessionId = "a0000000-0000-4000-8000-000000000001";

test("demo fake agent keeps its resume ID in the foreground process arguments", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-plus-demo-agent-"));
  const script = path.join(dir, "fake-agent.sh");
  copyFileSync(source, script);
  chmodSync(script, 0o755);
  const child = spawn(script, ["claude", "working", "Fixture title", "Fixture message", "--resume", sessionId], {
    detached: true,
    stdio: "ignore",
  });
  let observed = "";
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = spawnSync("ps", ["-o", "command=", "-p", String(child.pid)], { encoding: "utf8" });
      if (result.status === 0) observed = result.stdout;
      if (observed.includes("--resume")) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.ok(observed.includes(sessionId), `foreground argv lost the resume ID: ${observed || "<no process>"}`);
  } finally {
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* The process may already have exited. */ }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once("close", resolve);
      setTimeout(resolve, 500);
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
