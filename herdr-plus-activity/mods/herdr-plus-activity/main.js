import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import {
  appHome, checking, closeOverlay, exec, focused, layout, openOverlay, panes, props,
  readTextFile, run, setShared, settings, shared, spaces, terminals, theme, window,
} from "herdr";
import { activityModel, GROUPS, MAP_LIMIT, mermaidSource, sessionCandidates } from "./model.js";
import {
  DEFAULT_VIEW, INLINE_MIN_ZOOM, MAX_ZOOM, VIEWER_MIN_ZOOM, fitChart, panChart, resizeChartView, tileLabel, visibleTiles, zoomChart,
} from "./chart-view.js";

const MOD = "herdr-plus-activity";
const GROUPING_KEY = `${MOD}.projectGrouping`;
const POLL = 8000;
const ZOOM_STEP = 1.25;
const ZOOM_TIP = "Pinch or Ctrl/⌘ + scroll to zoom. Drag or scroll to pan.";
// Herdr creates a separate view for each dialog. Keep transcript-derived data
// and tile geometry in memory and pass only a handoff ID through the host.
let expansion;
let diagramExpansion;
let remoteExtractor;
let remoteMetadata;
const JSON5 = "json5-0.13.0-py3-none-any.whl.b64";
const REMOTE_PROJECTS = `
import sys, tempfile
from pathlib import Path
payload, source, metadata, json5 = sys.argv[1:]
with tempfile.TemporaryDirectory(prefix="herdr-projects-") as temporary:
    root = Path(temporary)
    (root / "project_metadata.py").write_text(metadata, encoding="utf-8")
    (root / "${JSON5}").write_text(json5, encoding="ascii")
    sys.path.insert(0, temporary)
    sys.argv = ["extract_session_changes.py", payload]
    exec(compile(source, sys.argv[0], "exec"), {"__name__": "__main__"})
`;

// The layout names the block that hosts this mod (for example "session-file-activity"); that id is not the mod id.
function slotPath(node, trail = []) {
  if (!node) return null;
  const here = [...trail, node];
  if (node.content?.mod === MOD) return here;
  for (const child of node.children ?? []) {
    const found = slotPath(child, here);
    if (found) return found;
  }
  return null;
}

async function getJson(program, args, options) {
  const result = await exec(program, args, options);
  if (result.code !== 0) throw new Error((result.stderr || `Python exited (${result.code})`).trim());
  const data = JSON.parse(result.stdout);
  if (data.error) throw new Error(data.error);
  return data;
}

async function extract({ candidates, preferredTerminal, machine, groupBy }) {
  const directory = `${appHome()}/mods/herdr-plus-edits`;
  const path = `${directory}/extract_session_changes.py`;
  const payload = JSON.stringify({ mode: "fileActivity", scope: "focused", candidates, preferredTerminal, groupBy });
  let args = [path, payload];
  if (machine) {
    remoteExtractor ??= await readTextFile(path);
    if (groupBy === "projects") {
      remoteMetadata ??= await Promise.all(["project_metadata.py", JSON5].map((name) => readTextFile(`${directory}/${name}`)));
      args = ["-c", REMOTE_PROJECTS, payload, remoteExtractor, ...remoteMetadata];
    } else {
      args = ["-c", remoteExtractor, payload];
    }
  }
  return getJson("python3", ["-B", ...args], { on: machine, timeout: 30000 });
}

function button(id, title, action, t, active = false) {
  return stroke(div().id(id).px(7).py(4).rounded(RADIUS.sm).bg(active ? t.selected : t.raised).text_color(t.foreground), t, active)
    .hover((el) => el.bg(t.hover)).cursor_pointer().on_click(action).child(title);
}

function grouping(space) {
  return shared(GROUPING_KEY)?.[space] === true ? "projects" : "folders";
}

function setGrouping(space, groupBy) {
  const preferences = { ...shared(GROUPING_KEY) };
  if (groupBy === "projects") preferences[space] = true;
  else delete preferences[space];
  setShared(GROUPING_KEY, preferences);
}

export default class SessionFileActivity extends View {
  init(given, cx) {
    const options = given?.overlay ? given : props();
    this.overlay = options?.overlay;
    this.chartView = DEFAULT_VIEW;
    this.diagramOnly = Boolean(this.overlay && options?.mode === "diagram");
    if (this.diagramOnly) {
      this.viewportSize = { width: 720, height: 480 };
      if (diagramExpansion && diagramExpansion.id === options.diagramExpansion) {
        const { chart, source, chartView, size } = diagramExpansion;
        diagramExpansion = undefined;
        this.chart = chart;
        this.source = source;
        this.chartView = resizeChartView(chartView, size, this.chartSize());
      }
      return;
    }
    this.lastAgent = this.overlay ? options?.activityAgent : null;
    this.innerWidth = this.overlay ? 700 : 320;
    this.key = null;
    this.files = [];
    this.source = "";
    if (this.overlay && expansion && expansion.id === options?.activityExpansion) {
      this.initialSnapshot = expansion.snapshot;
      expansion = undefined;
    }
    if (!checking()) {
      cx.timer.every(POLL, (cx) => {
        if (window()?.visible && this.shown()) this.update(cx, true);
      });
    }
  }

  shown() {
    if (this.overlay) return true;
    const path = slotPath(layout());
    return Boolean(path && path.every((node, i) => !node.hidden && (node.type !== "stack" || node.active === path[i + 1]?.id)));
  }

  openFullSize() {
    if (this.overlay || !this.shown()) return;
    const { key, preferredTerminal } = this.context();
    const tab = focused()?.tab;
    const activityAgent = tab && preferredTerminal ? { tab, terminal: preferredTerminal } : null;
    const options = { activityAgent };
    if (this.key === key && this.result) {
      const { viewKey, result, resultSpace, resultMachine, files, counts, source, projectChart, chartView, innerWidth } = this;
      const chart = this.chartSource === source ? this.chart : null;
      const id = Math.random().toString(36).slice(2);
      expansion = { id, snapshot: { key, viewKey, result, resultSpace, resultMachine, files, counts, source, projectChart, chart, chartView, innerWidth } };
      options.activityExpansion = id;
    }
    let dialog;
    try {
      dialog = openOverlay({ mod: MOD, kind: "dialog", width: 0.94, height: 0.94, props: options });
    } finally {
      if (!dialog && expansion?.id === options.activityExpansion) expansion = undefined;
    }
    if (dialog) run("layout.hide", { id: "panel" });
  }

  openFile(file) {
    const path = file.path;
    if (!path) return;
    const slash = path.lastIndexOf("/");
    const root = slash > 0 ? path.slice(0, slash) : "/";
    const space = this.resultSpace;
    const machine = this.resultMachine;
    openOverlay({
      mod: "herdr-plus-files", kind: "dialog", width: 0.9, height: 0.9,
      props: {
        mode: "viewer", viewer: `activity-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        space, file: { path, root, on: machine },
      },
    });
  }

  openDiagram() {
    const { chart, source, chartView } = this;
    if (this.diagramOnly || !chart || !source || this.chartSource !== source) return;
    const id = Math.random().toString(36).slice(2);
    diagramExpansion = { id, chart, source, chartView, size: this.chartSize() };
    let dialog;
    try {
      dialog = openOverlay({ mod: MOD, kind: "dialog", width: 0.9, height: 0.9,
        props: { mode: "diagram", diagramExpansion: id } });
    } finally {
      if (!dialog && diagramExpansion?.id === id) diagramExpansion = undefined;
    }
  }

  chartSize() {
    if (this.diagramOnly) return fitChart(this.viewportSize, this.chart.ratio);
    return { width: this.innerWidth, height: Math.max(1, Math.round(this.innerWidth * this.chart.ratio)) };
  }

  measureViewport({ width, height }, cx) {
    const zoom = settings().zoom || 1;
    width = Math.round(width / zoom);
    height = Math.round(height / zoom);
    if (width <= 0 || height <= 0 || (width === this.viewportSize.width && height === this.viewportSize.height)) return;
    const from = this.chartSize();
    this.viewportSize = { width, height };
    this.chartView = resizeChartView(this.chartView, from, this.chartSize());
    this.drag = null;
    cx.notify();
  }

  resizeChart(width) {
    const ratio = width / this.innerWidth;
    const { scale, x, y } = this.chartView;
    this.chartView = { scale, x: x * ratio, y: y * ratio };
    this.drag = null;
    this.innerWidth = width;
  }

  context() {
    const focus = focused();
    const tab = focus?.tab;
    const space = spaces().find((s) => s.id === focus?.space);
    const candidates = tab ? sessionCandidates(tab, panes(), terminals(), space?.folder) : [];
    const roots = candidates.filter((c) => !c.isSubagent);
    if (roots.some((c) => c.terminal === focus?.terminal)) this.lastAgent = { tab, terminal: focus.terminal };
    const preferredTerminal = this.lastAgent?.tab === tab && roots.some((c) => c.terminal === this.lastAgent.terminal)
      ? this.lastAgent.terminal : roots[0]?.terminal;
    const machine = space?.machine ?? null;
    const groupBy = grouping(focus?.space);
    const key = JSON.stringify([tab, machine, preferredTerminal, groupBy, candidates.map((c) => [
      c.terminal, c.parentTerminal, c.provider, c.sessionId, c.sessionId ? null : [c.cwd, c.titles],
    ])]);
    const viewKey = JSON.stringify([tab, machine, preferredTerminal, roots.find((c) => c.terminal === preferredTerminal)?.sessionId, groupBy]);
    return { key, viewKey, candidates, preferredTerminal, space: focus?.space, machine, groupBy };
  }

  update(cx, poll = false) {
    const context = this.context();
    if (this.initialSnapshot) {
      const snapshot = this.initialSnapshot;
      this.initialSnapshot = null;
      if (snapshot.key === context.key) {
        const width = this.innerWidth;
        Object.assign(this, snapshot);
        this.resizeChart(width);
        this.hasCandidates = context.candidates.length > 0;
        if (this.chart) this.chartSource = this.reusedChartSource = this.source;
      }
    }
    const changed = context.key !== this.key;
    if (!changed && (!poll || this.loading)) return;
    if (changed) {
      this.key = context.key;
      this.result = null;
      this.files = [];
      this.source = "";
      this.projectChart = false;
      this.chart = null;
      this.chartSource = null;
      this.reusedChartSource = null;
      if (this.viewKey !== context.viewKey) this.chartView = DEFAULT_VIEW;
      this.viewKey = context.viewKey;
      this.drag = null;
      this.chartKey = null;
      this.chartError = null;
      this.chartRequest = null;
      this.copied = false;
    }
    this.hasCandidates = context.candidates.length > 0;
    this.error = null;
    if (!this.hasCandidates) {
      this.loading = false;
      return;
    }
    const request = (this.request = {});
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const data = await extract(context);
        if (this.request !== request || this.key !== context.key) return;
        this.result = data;
        this.resultSpace = context.space;
        this.resultMachine = context.machine;
        ({ files: this.files, counts: this.counts } = activityModel(data));
        this.projectChart = context.groupBy === "projects" && this.files.slice(0, MAP_LIMIT).some((file) => file.project);
        const source = mermaidSource(this.files, MAP_LIMIT, context.groupBy);
        if (source !== this.source) this.copied = false;
        this.source = source;
      } catch (error) {
        if (this.request !== request || this.key !== context.key) return;
        this.error = String(error.message ?? error).split("\n").at(-1);
      } finally {
        if (this.request === request && this.key === context.key) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  draw(cx) {
    const source = this.source;
    // Transferred geometry is normalized; this viewport can redraw it natively
    // at its own size without asking Mermaid to lay out the same files again.
    if (source === this.reusedChartSource) return;
    this.reusedChartSource = null;
    if (!source) return;
    const width = Math.max(240, Math.min(960, Math.floor(this.innerWidth / 32) * 32));
    const height = (this.overlay ? 385 : 280) + (this.projectChart ? 90 : 0);
    const chartKey = `${width}:${height}:${source}`;
    if (this.chartKey === chartKey) return;
    this.chartKey = chartKey;
    this.chartError = null;
    const request = (this.chartRequest = {});
    const arg = JSON.stringify({ source, width, height });
    cx.spawn(async (cx) => {
      try {
        const chart = await getJson("python3", [`${appHome()}/mods/${MOD}/render_mermaid.py`, arg], { timeout: 16000 });
        if (this.chartRequest !== request) return;
        this.chart = chart;
        this.chartSource = source;
        this.drag = null;
      } catch (error) {
        if (this.chartRequest !== request) return;
        this.chartError = String(error.message ?? error).split("\n").at(-1);
      }
      cx.notify();
    });
  }

  copyButton(t, id = "copy", source = this.source) {
    return button(id, this.copied === source ? "Copied" : "Copy Mermaid", (_e, cx) => {
      cx.write_to_clipboard(source);
      this.copied = source;
      cx.notify();
    }, t).tooltip("Copy the Mermaid source");
  }

  renderChart(t) {
    const size = this.chartSize();
    const { width, height } = size;
    const minZoom = this.diagramOnly ? VIEWER_MIN_ZOOM : INLINE_MIN_ZOOM;
    const currentView = () => panChart(this.chartView, this.chartView.x, this.chartView.y, size);
    const { scale, x, y } = currentView();
    const canPan = (size.chartWidth ?? width) * scale > width + 0.01 || (size.chartHeight ?? height) * scale > height + 0.01;
    const change = (next, cx) => {
      const current = this.chartView;
      if (next.scale === current.scale && next.x === current.x && next.y === current.y) return false;
      this.chartView = next;
      cx.notify();
      return true;
    };
    const localPoint = (event) => {
      const point = event.local_position;
      const zoom = settings().zoom || 1;
      return point ? { x: point.x / zoom, y: point.y / zoom } : null;
    };
    const stopDrag = (cx) => {
      if (!this.drag) return;
      this.drag = null;
      cx.notify();
    };
    const zoom = (factor, cx, anchor = null) => {
      stopDrag(cx);
      change(zoomChart(currentView(), factor, size, anchor, minZoom), cx);
    };
    const viewport = div().id("treemap-viewport").relative().w_full().overflow_hidden().rounded(RADIUS.md).bg(t.raised)
      .when(!this.diagramOnly, (el) => el.h(height).flex_shrink_0())
      .when(this.diagramOnly, (el) => el.flex_1().min_h(0).on_size_change((size, cx) => this.measureViewport(size, cx)))
      .when(canPan && !this.drag, (el) => el.cursor_grab())
      .when(canPan && Boolean(this.drag), (el) => el.cursor_grabbing())
      .on_pinch((event, cx) => {
        if (event.delta && event.touch_phase !== "cancelled") zoom(Math.max(0.1, 1 + event.delta), cx, localPoint(event));
        cx.stop_propagation();
      })
      .on_scroll_wheel((event, cx) => {
        if (event.modifiers.control || event.modifiers.platform) {
          const steps = event.delta_lines?.y;
          const speed = steps == null ? event.delta.y / 180 : steps * Math.log(ZOOM_STEP);
          zoom(Math.exp(Math.min(0.5, Math.max(-0.5, speed))), cx, localPoint(event));
          cx.stop_propagation();
          return;
        }
        const current = currentView();
        if (current.scale <= 1) return;
        const delta = event.delta;
        const shifted = event.modifiers.shift && !delta.x;
        const appZoom = settings().zoom || 1;
        const dx = (shifted ? delta.y : delta.x ?? 0) / appZoom;
        const dy = (shifted ? 0 : delta.y ?? 0) / appZoom;
        if (change(panChart(current, current.x - dx, current.y - dy, size), cx)) cx.stop_propagation();
      })
      .on_mouse_down("left", (event, cx) => {
        if (!canPan) return;
        this.drag = { point: event.position, origin: currentView() };
        cx.stop_propagation();
        cx.notify();
      })
      .on_window_mouse_move((event, cx) => {
        if (!this.drag) return;
        if (event.pressed_button !== "left") { stopDrag(cx); return; }
        const { point, origin } = this.drag;
        const zoom = settings().zoom || 1;
        change(panChart(this.chartView, origin.x - (event.position.x - point.x) / zoom,
          origin.y - (event.position.y - point.y) / zoom, size), cx);
      })
      .on_window_mouse_up("left", (_e, cx) => stopDrag(cx));
    // Mermaid determines the layout. Draw directly at this zoom, even at 100%,
    // so there's no image to stretch or to flash during a zoom/reload.
    for (const tile of visibleTiles(this.chart.regions ?? [], { scale, x, y }, size)) {
      const node = div().id(`treemap-tile-${tile.id}`).absolute().left(tile.x).top(tile.y).w(tile.w).h(tile.h)
        .bg(tile.fill).border(1).border_color(tile.stroke).overflow_hidden(); // design-ok: treemap tile outlines are chart artwork
      if (tile.label) {
        node.tooltip(tile.label);
        // Keep the label visible even if part of its tile has been panned offscreen.
        const insetX = Math.max(0, -tile.x);
        const insetY = Math.max(0, -tile.y);
        const labelWidth = Math.min(tile.w - insetX, width - Math.max(tile.x, 0));
        let labelHeight = Math.min(tile.h - insetY, height - Math.max(tile.y, 0));
        if (!tile.file) {
          // Section rectangles include their children. Only use the header band
          // above the first child, not the whole section, for a folder path.
          const region = this.chart.regions[tile.id];
          for (const child of this.chart.regions) {
            if (child.y > region.y && child.x >= region.x - 0.00001
              && child.x + child.w <= region.x + region.w + 0.00001 && child.y < region.y + region.h) {
              labelHeight = Math.min(labelHeight, (child.y - region.y) / region.h * tile.h - insetY);
            }
          }
        }
        const idealFont = Math.min(20, Math.round((tile.file ? 12 : 11) * Math.pow(scale, 0.25)));
        if (labelWidth >= 16 && labelHeight >= 15) {
          const { text, font } = tileLabel(tile.label, labelWidth - 8, labelHeight - 2, idealFont);
          node.child(div().absolute().left(insetX).top(insetY).w(labelWidth).h(labelHeight).px(4).overflow_hidden()
            .text_size(font).line_height(`${Math.ceil(font * 1.35)}px`).font_semibold().text_color(tile.color)
            .whitespace_normal().child(text));
        }
      }
      viewport.child(node);
    }
    const controls = h_flex().gap(4).items_center().flex_wrap().flex_shrink_0()
      .child(button("zoom-out", "−", (_e, cx) => zoom(1 / ZOOM_STEP, cx), t)
        .tooltip("Zoom out").when(scale === minZoom, (el) => el.opacity(0.55)))
      .child(button("zoom-in", "+", (_e, cx) => zoom(ZOOM_STEP, cx), t)
        .tooltip("Zoom in").when(scale === MAX_ZOOM, (el) => el.opacity(0.55)))
      .child(button("zoom-reset", `Reset · ${Math.round(scale * 100)}%`, (_e, cx) => {
        stopDrag(cx);
        change(DEFAULT_VIEW, cx);
      }, t).tooltip("Reset chart zoom and pan"));
    if (!this.diagramOnly && this.source && this.chartSource === this.source) {
      controls.child(button("diagram-open", "Open", () => this.openDiagram(), t).tooltip("Open only the treemap in a dialog"));
    }
    const chartSource = this.diagramOnly ? this.source : this.chartSource;
    if (chartSource) controls.child(this.copyButton(t, "diagram-source", chartSource));
    return v_flex().gap(5).when(this.diagramOnly, (el) => el.flex_1().min_h(0))
      .child(controls).child(div().flex_shrink_0().text_size(11).text_color(t.muted).child(ZOOM_TIP))
      .child(viewport);
  }

  renderDiagram(t) {
    return v_flex().id("activity-diagram").size_full().min_w(0).bg(t.surface).text_color(t.foreground).text_size(12)
      .child(h_flex().p(10).gap(4).border_b(1).border_color(strokeColor(t)).items_center().flex_shrink_0()
        .child(div().min_w(0).flex_1().truncate().font_semibold().child("File Activity Treemap"))
        .child(button("close", "Close", () => closeOverlay(this.overlay), t)))
      .child(v_flex().p(10).flex_1().min_h(0).child(this.chart ? this.renderChart(t)
        : div().text_color(t.muted).child("Treemap unavailable. Reopen it from File Activity.")));
  }

  render(cx) {
    const t = theme();
    if (this.diagramOnly) return this.renderDiagram(t);
    if (!checking() && this.shown()) {
      this.update(cx);
      if (window()?.visible) this.draw(cx);
    }
    const base = v_flex().id("file-activity").size_full().min_w(0).bg(t.background).text_color(t.foreground).text_size(12);
    const root = this.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    const actions = h_flex().gap(4).flex_shrink_0();
    if (this.source) actions.child(this.copyButton(t));
    actions.child(button("refresh", "Refresh", (_e, cx) => {
      if (this.chartError) this.chartKey = null;
      this.update(cx, true);
      cx.notify();
    }, t));
    if (this.overlay) {
      actions.child(button("close", "Close", () => closeOverlay(this.overlay), t));
    } else if (this.shown()) {
      actions.child(button("open-full-size", svg(`mods/${MOD}/external-link.svg`).size(14), (_e, cx) => {
        cx.stop_propagation();
        this.openFullSize();
      }, t).tooltip("Open full size"));
    }
    root.child(h_flex().p(10).gap(4).border_b(1).border_color(strokeColor(t)).justify_between().items_center()
      .child(div().min_w(0).truncate().font_semibold().child("File Activity")).child(actions));

    const body = v_flex().id("activity-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(9);
    const message = (text) => div().text_color(t.muted).child(text);
    const session = this.result?.session;
    if (session) body.child(div().font_semibold().truncate().child(session.title));
    const space = focused()?.space;
    const grouped = grouping(space);
    if (space) {
      const choose = (groupBy) => (_e, cx) => {
        if (groupBy === grouped) return;
        setGrouping(space, groupBy);
        cx.notify();
      };
      body.child(h_flex().gap(5).items_center().child(message("Group by"))
        .child(button("group-folders", "Folders", choose("folders"), t, grouped === "folders"))
        .child(button("group-projects", "Projects", choose("projects"), t, grouped === "projects")));
    }
    if (this.error) body.child(message(`Could not load activity: ${this.error}`));
    if (!this.files.length) {
      if (!this.error) body.child(message(this.loading ? "Loading session activity…" : !this.hasCandidates
        ? "Focus a tab with OpenCode, Copilot CLI, or Claude Code."
        : !session ? "No matching session transcript yet." : "No file reads or changes recorded yet."));
      return root.child(body);
    }

    const canvas = v_flex().id("activity-treemap").w_full().min_w(0).gap(8)
      .on_size_change(({ width }, cx) => {
        const measured = Math.round(width / settings().zoom);
        if (measured > 0 && measured !== this.innerWidth) { this.resizeChart(measured); cx.notify(); }
      });
    canvas.child(v_flex().gap(3).children(GROUPS.map(({ id, label, fill }) => h_flex().gap(6).items_center()
      .child(div().size(8).rounded(RADIUS.sm).bg(fill)).child(`${label} · ${this.counts[id]}`))));
    if (grouped === "projects" && !this.projectChart) canvas.child(message("No project metadata matches these tiles. Showing folders."));
    canvas.child(message(`Tile size = recorded reads + edits${this.files.length > MAP_LIMIT ? ` · top ${MAP_LIMIT} files` : ""}`));
    if (this.chart) canvas.child(this.renderChart(t));
    else if (this.source) canvas.child(h_flex().child(this.copyButton(t, "diagram-source")));
    if (this.chartError) canvas.child(message(`Treemap unavailable: ${this.chartError}`));
    else if (!this.chart) canvas.child(message("Rendering treemap…"));

    const groups = Object.fromEntries(GROUPS.map((group) => [group.id, group]));
    body.child(canvas);
    body.child(div().font_semibold().child(`Files · ${this.files.length}`));
    for (const [i, file] of this.files.entries()) {
      const { category, label, reads, edits } = file;
      const { fill, label: status } = groups[category];
      body.child(h_flex().id(`activity-file-${i}`).gap(6).items_center().min_w(0).tooltip(file.path)
        .cursor_pointer().rounded(RADIUS.sm).hover((el) => el.bg(t.hover))
        .on_click(() => this.openFile(file))
        .child(div().size(7).rounded(RADIUS.sm).bg(fill).flex_shrink_0())
        .child(div().min_w(0).flex_1().truncate().child(label))
        .child(div().flex_shrink_0().text_color(t.muted).child(`${category === "deleted" ? `${status} · ` : ""}${reads}R · ${edits}E`)));
    }
    body.child(message("Recorded file tools only. Shell commands and filesystem watchers are not used to infer reads or edits."));
    return root.child(body);
  }
}
