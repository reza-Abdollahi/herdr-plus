import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const GENERATOR = "agent-diagrams";
export const isSessionID = (id) => typeof id === "string" && /^ses_[a-zA-Z0-9]+$/.test(id);

export function opencodeBin() {
  const local = path.join(os.homedir(), ".opencode", "bin", "opencode");
  return process.env.AGENT_DIAGRAMS_OPENCODE || (fs.existsSync(local) ? local : "opencode");
}

async function api(method, route, body) {
  // Use the same local store as the generator's standalone OpenCode run.
  const args = ["api", method, route];
  if (body !== undefined) args.push("--data", JSON.stringify(body));
  args.push("--standalone");
  const { stdout } = await exec(opencodeBin(), args, { timeout: 8000, maxBuffer: 1024 * 1024 });
  return stdout.trim() ? JSON.parse(stdout) : null;
}

export async function archiveSession(id, request = api) {
  if (!isSessionID(id)) throw new Error("Cannot archive a session without a valid OpenCode session ID.");
  await request("patch", `/api/session/${id}`, { archived: true });
}

export function isGenerationArchive(row) {
  return isSessionID(row?.id) && row.title === GENERATOR && row.agent === GENERATOR &&
    row.time?.archived > 0 && !row.parentID && !row.fork;
}

function safeCost(cost) {
  return Number.isFinite(cost) && cost >= 0 ? cost : null;
}

export async function listArchives(request = api) {
  const rows = new Map();
  const cursors = new Set();
  let route = `/api/session?archived=true&search=${GENERATOR}&parentID=null&limit=100`;
  for (;;) {
    const page = await request("get", route);
    if (!Array.isArray(page?.data)) throw new Error("OpenCode did not return an archive list.");
    for (const row of page.data) {
      if (!isGenerationArchive(row)) continue;
      rows.set(row.id, {
        id: row.id, cost: safeCost(row.cost), at: row.time.created,
        busy: (row.time.busy ?? 0) > (row.time.idle ?? 0),
      });
    }
    const next = page.cursor?.next;
    if (!next || !page.data.length) return [...rows.values()];
    if (cursors.has(next)) throw new Error("OpenCode repeated an archive page.");
    cursors.add(next);
    route = `/api/session?cursor=${encodeURIComponent(next)}`;
  }
}

export async function generationCost(id, request = api) {
  const row = await getArchive(id, request);
  return safeCost(row?.cost);
}

export async function getArchive(id, request = api) {
  if (!isSessionID(id)) return null;
  const response = await request("get", `/api/session/${id}`);
  const row = response?.data ?? response;
  return row?.id === id && isGenerationArchive(row) ? row : null;
}

export async function deleteArchives(ids, protectedIDs = [], request = api) {
  const protectedSet = new Set(protectedIDs);
  const confirmed = new Set(ids.filter(isSessionID));
  // Only act on the confirmed snapshot. Re-query OpenCode to exclude sessions
  // that were opened, unarchived, renamed or deleted after confirmation.
  const current = await listArchives(request);
  const targets = current.filter((row) => confirmed.has(row.id) && !row.busy && !protectedSet.has(row.id));
  let deleted = 0;
  let failed = 0;
  const successful = new Set();
  for (let i = 0; i < targets.length; i += 4) {
    await Promise.all(targets.slice(i, i + 4).map(async ({ id }) => {
      try {
        // Check the specific session again just before deletion.
        const row = await getArchive(id, request);
        if (!row || (row.time.busy ?? 0) > (row.time.idle ?? 0)) return;
        const result = await request("delete", `/api/session/${id}`);
        if (result !== null && result !== true) throw new Error("Deletion not acknowledged");
        successful.add(id);
        deleted++;
      } catch {
        failed++;
      }
    }));
  }
  return {
    deleted, failed, skipped: confirmed.size - deleted - failed,
    sessions: current.filter(({ id }) => !successful.has(id)),
  };
}
