import assert from "node:assert/strict";
import { test } from "node:test";
import { activityModel, mermaidSource, sessionCandidates } from "../mods/herdr-plus-activity/model.js";
import { DEFAULT_VIEW, MAX_ZOOM, VIEWER_MIN_ZOOM, fitChart, panChart, resizeChartView, visibleTiles, zoomChart } from "../mods/herdr-plus-activity/chart-view.js";

test("groups activity into mutually exclusive categories and preserves full paths for the list", () => {
  const { counts, files } = activityModel({ session: { cwd: "/project" }, files: [
    { path: "/project/src/a.ts", reads: 2, edits: 1 },
    { path: "/project/notes.md", reads: 1 },
    { path: "/project-other/notes.md", edits: 2 },
  ] });
  assert.deepEqual(counts, { readOnly: 1, changedOnly: 1, both: 1, deleted: 0 });
  assert.deepEqual(files.map((file) => file.path), ["/project/src/a.ts", "/project-other/notes.md", "/project/notes.md"]);
  assert.deepEqual(files.map((file) => [file.label, file.folder, file.weight]), [
    ["src/a.ts", "src", 3], ["/project-other/notes.md", "Outside workspace", 2], ["notes.md", "Workspace root", 1],
  ]);
  assert.match(mermaidSource(files, 2), /^treemap-beta\n"src":::folder\n  "a.ts": 3:::both\n"Outside workspace":::folder\n  "notes.md": 2:::changedOnly/);
  assert.doesNotMatch(mermaidSource(files, 2), /Workspace root/);
});

test("deleted files have their own red category, even if they were also read", () => {
  const { counts, files } = activityModel({ session: { cwd: "/repo" }, files: [
    { path: "/repo/old.ts", reads: 2, edits: 1, deleted: true },
    { path: "/repo/recreated.ts", edits: 2 },
  ] });
  assert.deepEqual(counts, { readOnly: 0, changedOnly: 1, both: 0, deleted: 1 });
  assert.deepEqual(files.map(({ name, category, weight }) => [name, category, weight]), [
    ["old.ts", "deleted", 3], ["recreated.ts", "changedOnly", 2],
  ]);
  const source = mermaidSource(files);
  assert.match(source, /"old\.ts": 3:::deleted/);
  assert.match(source, /classDef deleted fill:#a43d50,stroke:#a43d50,color:#ffffff/);
});

test("keeps filenames with Mermaid syntax or newlines on a single label line", () => {
  const name = 'x"\n%% <y> &';
  const { files } = activityModel({ session: { cwd: "/" }, files: [{ path: `/src/${name}`, reads: 1 }] });
  assert.equal(files[0].name, name);
  assert.equal(mermaidSource(files).split("\n")[2], '  "x”�％％ ‹y› ＆": 1:::readOnly');
  assert.equal(mermaidSource([]), "");
});

test("groups by project, then project-relative folder, while preserving all activity colors", () => {
  const { files } = activityModel({ session: { cwd: "/repo" }, files: [
    { path: "/repo/src/Api/Controllers/Home.cs", reads: 3, project: { key: "src/Api", label: "Api.csproj", folder: "Controllers" } },
    { path: "/repo/src/Api/Program.cs", edits: 2, project: { key: "src/Api", label: "Api.csproj", folder: "." } },
    { path: "/repo/src/Admin/Controllers/Dashboard.cs", reads: 1, edits: 1, project: { key: "src/Admin", label: "Admin.csproj", folder: "Controllers" } },
    { path: "/repo/README.md", reads: 1 },
  ] });
  const source = mermaidSource(files, 80, "projects");
  assert.match(source, /"Api\.csproj":::project\n  "Controllers":::folder\n    "Home\.cs": 3:::readOnly/);
  assert.match(source, /  "Project root":::folder\n    "Program\.cs": 2:::changedOnly/);
  assert.match(source, /"Admin\.csproj":::project\n  "Controllers":::folder\n    "Dashboard\.cs": 2:::both/);
  assert.match(source, /"No project":::project\n  "Workspace root":::folder\n    "README\.md": 1:::readOnly/);
  assert.match(source, /classDef readOnly fill:#28678b,.*color:#ffffff/);
  assert.match(source, /classDef changedOnly fill:#e3bd46,.*color:#251c08/);
  assert.match(source, /classDef both fill:#24754e,.*color:#ffffff/);
  assert.doesNotMatch(mermaidSource(files), /:::project/);
  assert.equal(mermaidSource(files.slice(-1), 80, "projects"), mermaidSource(files.slice(-1)));
});

test("chart zoom preserves the point under the cursor and keeps pan within the viewport", () => {
  const size = { width: 400, height: 300 };
  const viewportPoint = { x: 100, y: 120 };
  const zoomed = zoomChart(DEFAULT_VIEW, 2, size, viewportPoint);
  assert.deepEqual(zoomed, { scale: 2, x: 100, y: 120 });
  assert.deepEqual(panChart(zoomed, -40, 900, size), { scale: 2, x: 0, y: 300 });
  assert.equal(zoomChart(zoomed, 0.1, size, viewportPoint), DEFAULT_VIEW);
  assert.equal(zoomChart(zoomed, 50, size).scale, MAX_ZOOM);
  assert.deepEqual(zoomChart(DEFAULT_VIEW, 1.25, size), { scale: 1.25, x: 50, y: 37.5 });
});

test("magnification projects Mermaid tiles into the viewport without rounding away small regions", () => {
  const regions = [{ x: 0.25, y: 0.25, w: 0.125, h: 0.25, label: "tiny.ts" },
    { x: 0.95, y: 0.95, w: 0.05, h: 0.05, label: "outside.ts" }];
  assert.deepEqual(visibleTiles(regions, { scale: 4, x: 200, y: 120 }, { width: 400, height: 300 }),
    [{ id: 0, x: 200, y: 180, w: 200, h: 300, label: "tiny.ts" }]);
});

test("the diagram dialog fits and centers the chart without stretching it", () => {
  const size = fitChart({ width: 800, height: 300 }, 0.75);
  const tiles = [{ x: 0, y: 0, w: 1, h: 1 }];
  const bounds = (view) => {
    const [{ x, y, w, h }] = visibleTiles(tiles, view, size);
    return [x, y, w, h];
  };
  assert.deepEqual(bounds(DEFAULT_VIEW), [200, 0, 400, 300]);
  assert.deepEqual(bounds(zoomChart(DEFAULT_VIEW, 0.1, size, null, VIEWER_MIN_ZOOM)), [350, 112.5, 100, 75]);
  const zoomed = zoomChart(DEFAULT_VIEW, 3, size, { x: 500, y: 120 });
  assert.deepEqual(zoomed, { scale: 3, x: 400, y: 240 });
  assert.deepEqual(bounds(zoomed), [-400, -240, 1200, 900]);
  const resized = fitChart({ width: 600, height: 450 }, 0.75);
  assert.deepEqual(resizeChartView(zoomed, size, resized), { scale: 3, x: 900, y: 360 });
});

test("selects agent terminals and live descendants in the requested Herdr tab only", () => {
  const panes = [{ tab: "a", terminal: "a1", program: { key: "opencode" } },
    { tab: "b", terminal: "b1", program: { key: "opencode" } }];
  const terms = [{ address: "a1", records: { ses_exact: {}, notify: {} }, created_at: "2026-11-25T00:00:00Z" },
    { address: "a2", parent: "a1", state: "live", program: { key: "shell" } },
    { address: "a3", parent: "a2", state: "live", report: { app: "claude-code" },
      argv: ["claude", "--resume", "11111111-abcd-0000-0000-000000000001"] },
    { address: "b2", parent: "b1", state: "live", program: { key: "copilot" } }];
  assert.deepEqual(sessionCandidates("a", panes, terms, "/project").map(({ terminal, sessionId, isSubagent }) =>
    [terminal, sessionId, isSubagent]), [["a1", "ses_exact", false], ["a3", "11111111-abcd-0000-0000-000000000001", true]]);
});
