#!/usr/bin/env node
// Derived from werlang/herdr-usage-status, MIT. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// Print GitHub Copilot's live premium-request quota as JSON for the
// usage-status mod. Uses the CLI's own SDK, so no AI request is made.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Locate the SDK bundled with GitHub Copilot, then fall back to the CLI's older nested SDK layout. */
function sdkEntry() {
  const appSdk = "/Applications/GitHub Copilot.app/Contents/Resources/copilot-sdk/index.js";
  if (existsSync(appSdk)) return appSdk;

  const cli = execFileSync("which", ["copilot"], { encoding: "utf8" }).trim();
  const root = dirname(realpathSync(cli));
  const packages = join(root, "node_modules", "@github");
  if (existsSync(packages)) {
    for (const name of readdirSync(packages)) {
      if (!name.startsWith("copilot-")) continue;
      const entry = join(packages, name, "copilot-sdk", "index.js");
      if (existsSync(entry)) return entry;
    }
  }
  throw new Error("Copilot SDK not found");
}

/** Pick the quota the user actually spends: premium requests, then chat. */
function premiumQuota(snapshots) {
  const quota = snapshots.premium_interactions ?? snapshots.premium_requests ?? snapshots.chat;
  if (!quota) throw new Error("no Copilot quota snapshot");
  return {
    unlimited: Boolean(quota.isUnlimitedEntitlement),
    entitlement: quota.entitlementRequests ?? 0,
    used: quota.usedRequests ?? 0,
    remaining: quota.remainingPercentage ?? 100,
  };
}

/**
 * Arm a watchdog timer that forces a clean timeout exit if the SDK hangs.
 * @param {number} [ms=20000] - Milliseconds before timing out.
 * @returns {NodeJS.Timeout} The active watchdog timer.
 */
function armWatchdog(ms = 20_000) {
  const timer = setTimeout(() => {
    console.log(JSON.stringify({ ok: false, error: "Copilot quota timed out" }));
    process.exit(0);
  }, ms);
  timer.unref();
  return timer;
}

async function main() {
  const watchdog = armWatchdog(20_000);
  let client;
  try {
    const sdk = await import(pathToFileURL(sdkEntry()).href);
    const cli = execFileSync("which", ["copilot"], { encoding: "utf8" }).trim();
    client = new sdk.CopilotClient({
      mode: "coding-agent",
      runtime: sdk.RuntimeConnection.forSpawnedStdio({ path: cli }),
    });
    await client.start();
    const result = await client.rpc.account.getQuota({});
    console.log(JSON.stringify({ ok: true, premium: premiumQuota(result?.quotaSnapshots ?? {}) }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: String(error?.message ?? error).slice(0, 200) }));
  } finally {
    clearTimeout(watchdog);
    try { await client?.stop(); } catch {}
  }
}

main();
