#!/usr/bin/env node
// Derived from werlang/herdr-usage-status, MIT. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// Print OpenRouter spend and credit as JSON for the usage-status mod.
//
// Reads the OpenRouter API key OpenCode stored (the SQLite `credential` table,
// then the legacy auth.json, then OPENROUTER_API_KEY), then asks two endpoints:
//   /api/v1/key     - this key's monthly limit, spend, remaining and reset time
//   /api/v1/credits - the account's purchased credits and total usage
// The key never leaves this process and is never printed.
//
// Node, not Python: the python.org build on this machine has no CA bundle, so
// urllib fails TLS while Node's fetch verifies the chain normally.

import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://openrouter.ai/api/v1";
const CACHE_PATH = join(dirname(fileURLToPath(import.meta.url)), ".cache-openrouter.json");
const CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;
const HEADERS = { Accept: "application/json", "User-Agent": "herdr-usage-status" };

/** OpenCode's data folder, following XDG on Linux. */
function dataHome() {
  const root = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return process.env.OPENCODE_DATA || join(root, "opencode");
}

/** The active OpenRouter key from OpenCode's SQLite credential table. */
function keyFromDb(path) {
  if (!existsSync(path)) return null;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db
        .prepare(
          "select json_extract(value, '$.key') as key from credential " +
            "where integration_id = 'openrouter' and active = 1 " +
            "and json_extract(value, '$.type') = 'key' " +
            "order by time_updated desc limit 1",
        )
        .get();
      return row?.key || null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** The key from the older auth.json layout. */
function keyFromAuthJson() {
  try {
    const entry = JSON.parse(readFileSync(join(homedir(), ".local", "share", "opencode", "auth.json"), "utf8"));
    return entry?.openrouter?.key || null;
  } catch {
    return null;
  }
}

function apiKey() {
  return (
    process.env.OPENROUTER_API_KEY ||
    keyFromDb(join(dataHome(), "opencode.db")) ||
    keyFromAuthJson() ||
    (() => {
      throw new Error("OpenRouter API key not found");
    })()
  );
}

async function fetchJson(token, path) {
  const response = await fetch(`${API}/${path}`, { headers: { ...HEADERS, Authorization: `Bearer ${token}` } });
  if (!response.ok) throw Object.assign(new Error(`OpenRouter ${path} failed (${response.status})`), { status: response.status });
  return response.json();
}

/** Keep finite numbers, dropping booleans and strings the API may send. */
const number = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Flatten the two responses into the fields the meter draws. */
function summarize(keyBody, creditsBody) {
  const key = keyBody?.data ?? {};
  const budget = key.effective_budget ?? key.budgets?.[0] ?? {};
  const limit = number(budget.limit_usd) ?? number(key.limit);
  const spent = number(budget.spend_usd) ?? number(key.usage);
  const remaining = number(budget.remaining_usd) ?? number(key.limit_remaining);
  const summary = {
    limit,
    spent,
    remaining,
    unlimited: limit === null,
    resets_at: budget.resets_at ?? key.limit_reset ?? null,
  };
  const credits = creditsBody?.data ?? {};
  const total = number(credits.total_credits);
  if (total !== null) {
    summary.credits_total = total;
    summary.credits_used = number(credits.total_usage);
  }
  return summary;
}

function readCache() {
  try {
    const cached = JSON.parse(readFileSync(CACHE_PATH, "utf8"));
    if (Date.now() - Number(cached.fetched_at ?? 0) <= CACHE_MAX_AGE) return cached;
  } catch {}
  return null;
}

function writeCache(summary, fetchedAt) {
  try {
    writeFileSync(CACHE_PATH, JSON.stringify({ fetched_at: fetchedAt, ...summary }));
  } catch {}
}

async function main() {
  const started = Date.now();
  try {
    const token = apiKey();
    const keyBody = await fetchJson(token, "key");
    const creditsBody = await fetchJson(token, "credits").catch(() => ({}));
    const summary = summarize(keyBody, creditsBody);
    const fetchedAt = started / 1000;
    writeCache(summary, fetchedAt);
    console.log(JSON.stringify({ ok: true, fetched_at: fetchedAt, ...summary }));
  } catch (error) {
    const warning = String(error?.message ?? error).slice(0, 200);
    const cached = readCache();
    console.log(JSON.stringify(cached ? { ok: true, cached: true, warning, ...cached } : { ok: false, error: warning }));
  }
}

main();
