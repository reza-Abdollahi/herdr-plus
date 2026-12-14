// File Diagrams (`herdr-plus-file-diagrams`): generates a Mermaid diagram and plain-text explanation
// for a single local UTF-8 file using OpenCode with tools disabled.
// - Tab mode (default): started from command palette (unselected) or Better Files (preselected).

import { View, div, image, svg } from "gpui-kit";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, checking, closeOverlay, exec, focused, openOverlay, panes, pickFiles, props,
  setShared, settings, shared, spaces, theme,
} from "herdr";
import {
  ago, baseName, canGenerate, disclosureText, initialFilePath, validateLocalPath, validateModelId,
} from "./model.js";

const MOD = "herdr-plus-file-diagrams";
export const GENERATE_TIMEOUT = 360000;
const MODEL_TIMEOUT = 15000;
const ZOOM_STEP = 1.25;
const ZOOM_TIP = "Pinch or Ctrl/⌘ + scroll to zoom. Drag or scroll to pan.";

function isDark(hex) {
  const n = parseInt(String(hex).slice(1, 7), 16);
  if (Number.isNaN(n)) return true;
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128;
}

function parseJsonLine(res, fallbackError) {
  const out = (res?.stdout || "").trim().split("\n").pop();
  if (!out) throw new Error((res?.stderr || `${fallbackError} (exit ${res?.code ?? "?"})`).trim());
  try {
    return JSON.parse(out);
  } catch {
    throw new Error((res?.stderr || fallbackError).trim());
  }
}

function button(t, id, label, onPress, { tip = null, accent = false, primary = false, disabled = false, icon = null } = {}) {
  return div()
    .id(id).flex_none().px(8).py(3).rounded(RADIUS.sm).text_size(11.5)
    .when(!disabled, (e) => e.cursor_pointer())
    .when(accent && !disabled, (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!accent || disabled, (e) => stroke(e, t).text_color(disabled ? t.dim : t.foreground))
    .when(!disabled, (e) => e
      .hover((s) => primary && accent ? s.bg(t.accent).text_color(t.accent_foreground) : s.bg(t.raised).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onPress(cx); }))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .child(icon ? svg(`mods/${MOD}/${icon}.svg`).size(13) : label);
}

function costLabel(cost) {
  if (!Number.isFinite(cost) || cost < 0) return "Not recorded";
  if (cost === 0) return "$0.00 USD";
  if (cost < 0.00001) return "Less than $0.00001 USD";
  return `$${cost.toFixed(5).replace(/(\.\d{2,}?)0+$/, "$1")} USD`;
}

function costNote(t, d) {
  const repaired = (d.attempts ?? []).some((attempt) => attempt.stage === "repair");
  const text = d.cached
    ? `Generation cost: ${costLabel(d.cost)} when first generated. Cached, so nothing was charged now.`
    : `Generation cost: ${costLabel(d.cost)}${repaired ? " (includes repair)" : ""}`;
  return note(t, text).id("fd-generation-cost")
    .tooltip("Combined USD estimate reported by OpenCode; provider billing may differ.");
}

const note = (t, text, color) => div().text_size(12).text_color(color ?? t.muted).child(text);
const loadingNote = (t, text) => h_flex().id("fd-loading-status").gap(7).items_center()
  .child(svg(`mods/${MOD}/spinner.svg`).id("fd-loading-spinner").w(14).h(14).text_color(t.accent).spin(850))
  .child(note(t, text));

export function resolveFocusedFileTarget({ focus, livePanes, registry, spacesList }) {
  if (!focus?.space || !focus?.tab || !focus?.pane) {
    return { key: "none:no-pane", filePath: null, error: null };
  }
  const spaceObj = Array.isArray(spacesList) ? spacesList.find((s) => s.id === focus.space) : null;
  if (spaceObj?.machine) {
    return { key: "none:remote-space", filePath: null, error: null };
  }
  const list = Array.isArray(livePanes) ? livePanes : [];
  const focusedPane = list.find((p) => p.pane === focus.pane);
  if (!focusedPane || focusedPane.tab !== focus.tab || focusedPane.mod !== "herdr-plus-files") {
    return { key: "none:not-better-files", filePath: null, error: null };
  }
  const tabBetterFilesPanes = list.filter((p) => p.tab === focus.tab && p.mod === "herdr-plus-files");
  if (tabBetterFilesPanes.length !== 1) {
    return { key: "none:ambiguous-panes", filePath: null, error: null };
  }
  const entries = registry && typeof registry === "object"
    ? Object.values(registry).filter((e) => e && e.tab && e.tab === focus.tab && e.space === focus.space)
    : [];
  if (entries.length !== 1) {
    return { key: entries.length > 1 ? "none:ambiguous-entries" : "none:no-entry", filePath: null, error: null };
  }
  const file = entries[0].file;
  if (!file || file.on) {
    return { key: "none:remote", filePath: null, error: null };
  }
  const check = validateLocalPath(file.path);
  if (!check.ok) {
    return { key: `invalid:${focus.space}|${focus.tab}|${focus.pane}|${file.path ?? ""}`, filePath: null, error: check.error };
  }
  return {
    key: `${focus.space}|${focus.tab}|${focus.pane}|${file.path}`,
    filePath: file.path,
    error: null,
  };
}

export default class FileDiagrams extends View {
  init(given, cx) {
    this.p = given?.overlay ? given : props() ?? given ?? {};
    this.handle = cx.focus_handle();
    if (this.p.overlay) this.handle.focus();
    this.zoom = 1;
    this.width = 0;
    this.height = 0;
    this.pan = null;
    this.drag = null;
    this.canvas = null;
    if (this.p.mode === "diagram-viewer") return;
    this.focusedTargetKey = null;

    const filePath = initialFilePath(this.p);
    const pathCheck = filePath ? validateLocalPath(filePath) : null;
    this.state = {
      filePath,
      pathError: pathCheck && !pathCheck.ok ? pathCheck.error : null,
      pickerNotice: null,
      busy: false,
      picking: false,
      loadingModel: false,
      step: null,
      result: null,
      error: null,
      failedMermaid: null,
      failedGeneration: null,
      copiedMermaid: null,
      modelState: { status: "loading", model: null, error: null },
    };

    if (checking()) return;
    const icons = shared("mod-icons") ?? {};
    if (icons[MOD] !== `mods/${MOD}/diagram.svg`) {
      setShared("mod-icons", { ...icons, [MOD]: `mods/${MOD}/diagram.svg` });
    }
    this.loadModel(cx);
  }

  loadModel(cx) {
    if (this.state.loadingModel) return;
    this.state.loadingModel = true;
    this.state.modelState = { status: "loading", model: null, error: null };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec("node", [`${appHome()}/mods/${MOD}/helper.mjs`, "model"], { timeout: MODEL_TIMEOUT });
        const data = parseJsonLine(res, "Could not resolve OpenCode model.");
        if (res.code !== 0 || !data.ok) {
          throw new Error(data.error || res.stderr || `Helper exited with code ${res.code}.`);
        }
        const check = validateModelId(data.model);
        if (!check.ok) throw new Error(check.error);
        this.state.modelState = { status: "ready", model: check.model, error: null };
      } catch (e) {
        this.state.modelState = { status: "error", model: null, error: String(e?.message ?? e) };
      } finally {
        this.state.loadingModel = false;
        cx.notify();
      }
    });
  }

  chooseFile(cx) {
    if (this.state.busy || this.state.picking) return;
    this.state.picking = true;
    this.state.pickerNotice = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: "Choose file", multiple: false });
        if (!Array.isArray(picked) || picked.length === 0) {
          this.state.pickerNotice = "File selection cancelled.";
          return;
        }
        this.selectFile(picked[0], cx);
      } catch (e) {
        this.state.pickerNotice = null;
        this.state.result = null;
        this.state.failedMermaid = null;
    this.state.failedGeneration = null;
        this.state.error = `Could not open file picker: ${String(e?.message ?? e)}`;
      } finally {
        this.state.picking = false;
        cx.notify();
      }
    });
  }

  selectFile(filePath, cx) {
    const check = validateLocalPath(filePath);
    this.state.filePath = filePath;
    this.state.pathError = check.ok ? null : check.error;
    this.state.pickerNotice = null;
    this.state.result = null;
    this.state.error = null;
    this.state.failedMermaid = null;
    this.state.failedGeneration = null;
    this.state.copiedMermaid = null;
    this.zoom = 1;
    this.pan = null;
    this.drag = null;
    cx?.notify();
  }

  clearSelection(cx) {
    if (this.state.busy || this.state.picking) return;
    this.state.filePath = null;
    this.state.pathError = null;
    this.state.pickerNotice = null;
    this.state.result = null;
    this.state.error = null;
    this.state.failedMermaid = null;
    this.state.failedGeneration = null;
    this.state.copiedMermaid = null;
    this.zoom = 1;
    this.pan = null;
    this.drag = null;
    cx.notify();
  }

  overlayRoot(root) {
    if (!this.p.overlay) return root;
    return root.track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      closeOverlay(this.p.overlay);
      cx.stop_propagation();
    });
  }

  isFocusedFileMode() {
    return this.p?.mode === "focused-file";
  }

  syncFocusedFileTarget() {
    if (!this.isFocusedFileMode()) return;
    const resolved = resolveFocusedFileTarget({
      focus: focused(),
      livePanes: panes(),
      registry: shared("herdr-plus.files.viewers"),
      spacesList: spaces(),
    });
    if (resolved.key === this.focusedTargetKey) return;
    this.focusedTargetKey = resolved.key;
    this.state.filePath = resolved.filePath;
    this.state.pathError = resolved.error ?? null;
    this.state.pickerNotice = null;
    this.state.result = null;
    this.state.error = null;
    this.state.failedMermaid = null;
    this.state.failedGeneration = null;
    this.state.copiedMermaid = null;
    this.zoom = 1;
    this.pan = null;
    this.drag = null;
  }

  generate(cx) {
    const focusedMode = this.isFocusedFileMode();
    if (focusedMode) this.syncFocusedFileTarget();
    if (!canGenerate(this.state)) return;
    const filePath = this.state.filePath;
    const requestKey = focusedMode ? this.focusedTargetKey : null;
    const model = this.state.modelState.model;
    const themeMode = isDark(theme().background) ? "dark" : "light";

    this.state.busy = true;
    this.state.step = `Reading ${baseName(filePath)} and generating diagram…`;
    this.state.pickerNotice = null;
    this.state.result = null;
    this.state.error = null;
    this.state.failedMermaid = null;
    this.state.failedGeneration = null;
    this.state.copiedMermaid = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const res = await exec(
          "node",
          [`${appHome()}/mods/${MOD}/helper.mjs`, "generate", "--file", filePath, "--theme", themeMode, "--model", model],
          { timeout: GENERATE_TIMEOUT },
        );
        if (focusedMode) this.syncFocusedFileTarget();
        const isCurrent = focusedMode
          ? this.focusedTargetKey === requestKey && this.state.filePath === filePath
          : this.state.filePath === filePath;
        if (!isCurrent) return;
        const data = parseJsonLine(res, "Diagram generation failed.");
        if (data.model && data.model !== model) {
          throw new Error(`Model mismatch: expected ${model}, got ${data.model}.`);
        }
        if (res.code !== 0 || !data.ok) {
          this.state.error = data.error || res.stderr || `Diagram generation failed (exit ${res.code}).`;
          this.state.failedMermaid = data.mermaid ?? null;
          this.state.failedGeneration = data.attempts?.length ? data : null;
          return;
        }
        if (data.model !== model) {
          throw new Error(`Model mismatch: expected ${model}, got ${data.model ?? "unknown"}.`);
        }
        this.state.result = data;
        this.zoom = 1;
        this.pan = null;
        this.drag = null;
      } catch (e) {
        if (focusedMode) this.syncFocusedFileTarget();
        const isCurrent = focusedMode
          ? this.focusedTargetKey === requestKey && this.state.filePath === filePath
          : this.state.filePath === filePath;
        if (isCurrent) {
          this.state.error = String(e?.message ?? e);
        }
      } finally {
        this.state.busy = false;
        this.state.step = null;
        cx.notify();
      }
    });
  }

  // ---------------------------------------------------------------------- UI

  render() {
    const t = theme();
    if (this.p.mode === "diagram-viewer") return this.renderDiagramViewer(t);
    this.syncFocusedFileTarget();
    const base = v_flex()
      .id("fd-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => {
        const zoom = settings().zoom || 1;
        const width = Math.round(size.width / zoom);
        const height = Math.round(size.height / zoom);
        if (width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;
        cx.notify();
      });

    const root = this.p.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    return root
      .child(this.header(t))
      .child(v_flex().id("fd-body").flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(10)
        .child(this.disclosurePanel(t))
        .child(this.fileBar(t))
        .child(this.body(t)));
  }

  header(t) {
    const { filePath, busy, picking } = this.state;
    const focusedMode = this.isFocusedFileMode();
    const title = filePath ? baseName(filePath) : "File Diagrams";
    const sub = filePath
      ? filePath
      : focusedMode
        ? "Focused file"
        : "Select a local UTF-8 file to explain with a Mermaid diagram";
    const ready = canGenerate(this.state);
    return h_flex()
      .flex_none().px(12).py(8).gap(8).items_center().border_b_1().border_color(strokeColor(t))
      .child(v_flex().flex_1().min_w(0)
        .child(div().id("fd-header-title").text_size(13).font_semibold().truncate().child(title))
        .child(div().id("fd-header-path").text_size(11).text_color(t.muted).truncate().child(sub)))
      .when(!focusedMode, (e) => e.child(button(t, "fd-choose", picking ? "Choosing…" : "Choose file…", (cx) => this.chooseFile(cx), {
        disabled: busy || picking,
        tip: "Choose a local UTF-8 file",
      })))
      .when(!focusedMode && Boolean(filePath), (e) => e.child(button(t, "fd-clear", "Clear", (cx) => this.clearSelection(cx), {
        disabled: busy || picking,
        tip: "Clear the selected file",
      })))
      .child(button(t, "fd-generate", busy ? "Working…" : "Generate", (cx) => this.generate(cx), {
        disabled: !ready,
        accent: ready,
        primary: true,
        tip: ready
          ? "Re-reads the file; reuses the saved diagram while file, model and theme are unchanged"
          : "Select a valid local file and wait for model lookup",
      }));
  }

  disclosurePanel(t) {
    const { modelState } = this.state;
    const box = stroke(v_flex().id("fd-disclosure").gap(5).p(9).rounded(RADIUS.md), t).bg(t.surface);
    if (modelState.status === "loading") {
      return box.child(note(t, "Checking configured OpenCode model…"));
    }
    if (modelState.status === "error") {
      return box
        .child(note(t, `Could not resolve OpenCode model: ${modelState.error}`, t.blocked))
        .child(h_flex().gap(6).child(button(t, "fd-model-retry", "Retry model check", (cx) => this.loadModel(cx))));
    }
    return box
      .child(div().id("fd-model-id").text_size(12).font_semibold().text_color(t.foreground).child(`Model: ${modelState.model}`))
      .child(div().id("fd-disclosure-text").text_size(11.5).text_color(t.muted).child(disclosureText(modelState.model)));
  }

  fileBar(t) {
    const { filePath, pathError, pickerNotice } = this.state;
    const box = v_flex().gap(4);
    if (filePath) {
      box.child(div().id("fd-selected-path").text_size(11.5).text_color(pathError ? t.blocked : t.muted).child(`Selected file: ${filePath}`));
    }
    if (pathError) {
      box.child(note(t, pathError, t.blocked));
    }
    if (pickerNotice) {
      box.child(div().id("fd-picker-notice").text_size(11.5).text_color(t.muted).child(pickerNotice));
    }
    return box;
  }

  body(t) {
    const { filePath, pathError, busy, step, error, failedMermaid, failedGeneration, result, modelState } = this.state;
    const out = v_flex().gap(8);

    if (busy) {
      out.child(loadingNote(t, step ?? "Working…"));
    }
    if (error) {
      out.child(div().id("fd-error").text_size(12).text_color(t.blocked).child(error));
      if (failedGeneration) out.child(costNote(t, failedGeneration));
      if (failedMermaid) {
        out.child(this.copyMermaid(t, failedMermaid, "fd-copy-failed"));
      }
    }
    if (result) {
      out.child(this.diagram(t, result));
    } else if (!busy && !error) {
      if (!filePath) {
        out.child(note(
          t,
          this.isFocusedFileMode()
            ? "Focus a Better Files pane with a local UTF-8 file (up to 100,000 bytes), then click Generate."
            : "No file selected. Click Choose file… to pick a local UTF-8 file (up to 100,000 bytes).",
        ));
      } else if (!pathError && modelState.status === "ready") {
        out.child(note(t, "Click Generate to explain this file with a Mermaid diagram."));
      }
    }
    return out;
  }

  setZoom(value, cx) {
    const [min, max] = [0.5, 4];
    const zoom = Math.max(min, Math.min(max, value));
    if (!Number.isFinite(zoom) || zoom === this.zoom) return;
    this.drag = null;
    this.zoom = zoom;
    cx.notify();
  }

  zoomControls(t) {
    return h_flex().gap(6).flex_none()
      .child(button(t, "fd-zoom-out", "−", (cx) => this.setZoom(this.zoom / ZOOM_STEP, cx), { tip: "Zoom out" }))
      .child(button(t, "fd-zoom-in", "+", (cx) => this.setZoom(this.zoom * ZOOM_STEP, cx), { tip: "Zoom in" }))
      .child(button(t, "fd-zoom-reset", `Reset · ${Math.round(this.zoom * 100)}%`, (cx) => {
        this.pan = null;
        this.drag = null;
        if (this.zoom === 1) cx.notify();
        else this.setZoom(1, cx);
      }, { tip: "Reset diagram zoom and position" }));
  }

  zoomSurface(id, diagram, frame, padding) {
    const aspect = diagram.height / diagram.width;
    const fit = Math.max(1, Math.min(diagram.width / 2, frame.width - padding * 2, (frame.height - padding * 2) / aspect));
    const current = (position = this.pan?.image === diagram.image ? this.pan : { x: 0, y: 0 }) => {
      const width = fit * this.zoom, height = width * aspect;
      const maxX = Math.max(0, width + padding * 2 - frame.width);
      const maxY = Math.max(0, height + padding * 2 - frame.height);
      const x = Math.max(0, Math.min(maxX, position.x));
      const y = Math.max(0, Math.min(maxY, position.y));
      return { x, y, width, height, maxX, maxY };
    };
    const panTo = (x, y, cx) => {
      const next = current({ x, y });
      const prev = current();
      if (next.x === prev.x && next.y === prev.y) return false;
      this.pan = { image: diagram.image, x: next.x, y: next.y };
      cx.notify();
      return true;
    };
    const view = current();
    const canPan = view.maxX > 0.01 || view.maxY > 0.01;
    return div().id(id).relative().w_full().overflow_hidden()
      .when(canPan && !this.drag, (e) => e.cursor_grab())
      .when(canPan && Boolean(this.drag), (e) => e.cursor_grabbing())
      .on_pinch((event, cx) => {
        if (event.delta && event.touch_phase !== "cancelled") this.setZoom(this.zoom * (1 + event.delta), cx);
        cx.stop_propagation();
      })
      .on_scroll_wheel((event, cx) => {
        if (event.modifiers.control || event.modifiers.platform) {
          const lines = event.delta_lines?.y;
          const speed = lines == null ? event.delta.y / 180 : lines * Math.log(ZOOM_STEP);
          this.setZoom(this.zoom * Math.exp(Math.min(0.5, Math.max(-0.5, speed))), cx);
          cx.stop_propagation();
          return;
        }
        const position = current();
        const zoom = settings().zoom || 1;
        const shifted = event.modifiers.shift && !event.delta.x;
        const dx = (shifted ? event.delta.y : event.delta.x ?? 0) / zoom;
        const dy = (shifted ? 0 : event.delta.y ?? 0) / zoom;
        if (panTo(position.x - dx, position.y - dy, cx)) cx.stop_propagation();
      })
      .on_mouse_down("left", (event, cx) => {
        if (canPan) cx.stop_propagation();
        if (!canPan) return;
        this.drag = { image: diagram.image, point: event.position, origin: current() };
        cx.notify();
      })
      .on_window_mouse_move((event, cx) => {
        if (!this.drag) return;
        const { image: path, point, origin } = this.drag;
        if (path !== diagram.image || event.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
        const zoom = settings().zoom || 1;
        panTo(origin.x - (event.position.x - point.x) / zoom, origin.y - (event.position.y - point.y) / zoom, cx);
      })
      .on_window_mouse_up("left", (_event, cx) => {
        if (!this.drag) return;
        this.drag = null;
        cx.notify();
      })
      .child(image(diagram.image).absolute()
        .left(Math.max(padding, (frame.width - view.width) / 2) - view.x)
        .top(Math.max(padding, (frame.height - view.height) / 2) - view.y)
        .w(view.width).h(view.height));
  }

  measureCanvas(size, cx) {
    const zoom = settings().zoom || 1;
    const width = Math.round(size.width / zoom), height = Math.round(size.height / zoom);
    if (width <= 0 || height <= 0 || (this.canvas?.width === width && this.canvas?.height === height)) return;
    this.canvas = { width, height };
    cx.notify();
  }

  diagram(t, d) {
    const out = v_flex().gap(8);
    if (!d.diagram) {
      return out
        .child(div().id("fd-no-diagram").text_size(12.5).text_color(t.muted).child(`No diagram: ${d.reason ?? "the file has no structure worth diagramming."}`))
        .child(costNote(t, d));
    }
    out.child(div().id("fd-diagram-title").text_size(14).font_semibold().child(d.title ?? "Diagram"));
    out.child(note(t, [d.type, d.repaired ? "repaired" : null, d.cached ? "cached" : null, d.at ? ago(d.at) : null, d.model].filter(Boolean).join(" · ")));
    out.child(costNote(t, d));
    if (d.explanation) out.child(div().id("fd-explanation").text_size(12.5).child(d.explanation));
    const width = this.canvas?.width ?? Math.max(240, (this.width || 720) - 24);
    const height = Math.min(d.height * Math.min(0.6, (width - 8) / d.width) + 8, Math.max(220, (this.height || 780) * 0.65));
    out.child(this.zoomControls(t)).child(note(t, ZOOM_TIP));
    out.child(div().id("fd-image").w_full().flex_none()
      .child(this.zoomSurface("fd-zoom-surface", d, { width, height }, 4).h(height).rounded(RADIUS.md).bg(t.raised)
        .on_size_change((size, cx) => this.measureCanvas(size, cx))));
    out.child(h_flex().gap(6).flex_wrap()
      .when(this.isFocusedFileMode() && Boolean(d.image), (el) => el.child(
        button(t, "fd-open", "Open", () => this.openDiagram(d), { tip: "Show the diagram in a larger dialog" }),
      ))
      .when(Boolean(d.mermaid), (el) => el.child(this.copyMermaid(t, d.mermaid, "fd-copy-mermaid"))));
    return out;
  }

  openDiagram(diagram) {
    this.syncFocusedFileTarget();
    if (this.state.result !== diagram) return;
    const { image, width, height, title } = diagram;
    openOverlay({
      mod: MOD, kind: "dialog", width: 0.8, height: 0.8,
      props: { mode: "diagram-viewer", image, width, height, title },
    });
  }

  renderDiagramViewer(t) {
    const frame = this.canvas ?? { width: 720, height: 480 };
    return this.overlayRoot(v_flex().id("fd-viewer").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().flex_none().px(10).py(6).gap(6).items_center().border_b_1().border_color(strokeColor(t))
        .child(div().flex_1().min_w(0).truncate().text_size(13).child(this.p.title ?? "Diagram"))
        .child(this.zoomControls(t))
        .child(button(t, "fd-viewer-close", "Close", () => closeOverlay(this.p.overlay))))
      .child(div().px(10).py(4).child(note(t, ZOOM_TIP)))
      .child(this.zoomSurface("fd-viewer-surface", this.p, frame, 10).flex_1().min_h(0)
        .on_size_change((size, cx) => this.measureCanvas(size, cx))));
  }

  copyMermaid(t, text, id) {
    return button(t, id, this.state.copiedMermaid === text ? "Copied" : "Copy Mermaid", (cx) => {
      cx.write_to_clipboard(text);
      this.state.copiedMermaid = text;
      cx.notify();
    }, { tip: "Copy the Mermaid source" });
  }

}
