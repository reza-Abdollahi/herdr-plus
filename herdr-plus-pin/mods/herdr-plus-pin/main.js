import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, layout, nextCommand, notify, panes, props, run, setShared, shared, theme } from "herdr";
import { RADIUS } from "./_kit/ui-tokens.js";

const PINNED_KEY = "herdr.pinnedPane";
const PINNED_DOCK_ID = "pinned-dock";
const PIN_PLACEHOLDER_MOD = "herdr-plus-pin";
const STRIPES_TILE_SIZE = 224;
const STRIPES_ASSET = "mods/herdr-plus-pin/stripes.svg";

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  for (const child of node.floating ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function removePinnedDock() {
  const root = layout();
  if (!root || !findNode(root, PINNED_DOCK_ID)) return;
  const tree = JSON.parse(JSON.stringify(root));
  const workBody = findNode(tree, "work-body");
  if (!workBody || !Array.isArray(workBody.children)) return;
  workBody.children = workBody.children.filter((child) => child?.id !== PINNED_DOCK_ID);
  run("layout.set", { layout: tree });
}

export default class PinPanePlaceholder extends View {
  init(given, cx) {
    const p = (given && Object.keys(given).length ? given : props()) ?? {};
    this.terminal = p.terminal ?? null;
    this.pinId = p.pinId ?? null;
    this.pinStartedAt = Date.now();
    this.size = null;
    this.unpinStep = null;

    if (checking()) return;

    this.pinTimer = cx.timer.every(80, (cx) => this.pollPin(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "unpin") this.unpin(cx);
      }
    });
  }

  pinState() {
    const state = shared(PINNED_KEY);
    if (!state || (this.terminal && state.terminal !== this.terminal)) return null;
    if (state.pinId && state.pinId !== this.pinId) return null;
    return state;
  }

  placeholderFor(state, all = panes()) {
    return all.find((pane) => pane.pane === state.placeholderPane && pane.mod === PIN_PLACEHOLDER_MOD)
      ?? all.find((pane) => pane.tab === state.tab && pane.mod === PIN_PLACEHOLDER_MOD);
  }

  pollPin(cx) {
    const state = this.pinState();
    if (!state) {
      this.pinTimer?.cancel();
      return;
    }
    if (state.phase === "unpinning") {
      this.pinTimer?.cancel();
      return;
    }
    if (state.phase !== "pinning") {
      if (state.pendingUnpin) this.unpin(cx, state);
      else this.pinTimer?.cancel();
      return;
    }

    const all = panes();
    const placeholder = this.placeholderFor(state, all);
    if (!placeholder) return;
    let current = state;
    if (current.placeholderPane !== placeholder.pane) {
      current = { ...current, placeholderPane: placeholder.pane };
      setShared(PINNED_KEY, current);
    }
    const stillAttached = all.some((pane) => pane.terminal === state.terminal);
    if (!stillAttached) {
      current = { ...current, phase: "pinned", parkRequested: false };
      setShared(PINNED_KEY, current);
      this.pinTimer?.cancel();
      if (current.pendingUnpin) this.unpin(cx, current);
      return;
    }
    if (current.restorePane && !current.swapRequested) {
      const source = all.find((pane) => pane.pane === current.pane && pane.terminal === current.terminal);
      if (!source) return;
      current = { ...current, swapRequested: true };
      setShared(PINNED_KEY, current);
      run("pane.swap", { pane: current.pane, target: placeholder.pane });
      return;
    }
    if (!current.parkRequested) {
      current = { ...current, parkRequested: true };
      setShared(PINNED_KEY, current);
      run("terminal.park", { terminal: current.terminal });
      return;
    }
    if (Date.now() - this.pinStartedAt > 12000) {
      setShared(PINNED_KEY, null);
      removePinnedDock();
      for (const pane of all.filter((item) => item.mod === PIN_PLACEHOLDER_MOD && item.tab === state.tab)) {
        run("pane.close", { pane: pane.pane });
      }
      this.pinTimer?.cancel();
      notify({ title: "Pin pane", body: "Could not park the terminal; the original pane was kept.", level: "warning" });
      cx.notify();
    }
  }

  unpin(cx, suppliedState = null) {
    const state = suppliedState ?? this.pinState();
    if (!state || (this.terminal && state.terminal !== this.terminal)) return;
    if (state.pinId && state.pinId !== this.pinId) return;
    if (state.phase === "unpinning" || this.unpinStep) return;
    if (state.phase === "pinning") {
      setShared(PINNED_KEY, { ...state, pendingUnpin: true });
      return;
    }

    const all = panes();
    const restored = all.some((pane) => pane.terminal === state.terminal && pane.tab === state.tab && pane.mod !== PIN_PLACEHOLDER_MOD);
    const placeholder = this.placeholderFor(state, all);
    if (restored) {
      const restoredPane = all.find((pane) => pane.terminal === state.terminal && pane.tab === state.tab);
      if (placeholder && restoredPane) run("pane.swap", { pane: restoredPane.pane, target: placeholder.pane });
      this.finishUnpin(state, all, cx);
      return;
    }
    if (!placeholder) {
      notify({ title: "Unpin pane", body: "The pinned placeholder is missing; the terminal was left unchanged.", level: "warning" });
      return;
    }
    if (!cx?.timer?.every) return;

    const restoreTarget = all.find((pane) => pane.pane === state.restorePane && pane.tab === state.tab)?.pane
      ?? placeholder.pane;
    const unpinning = {
      ...state,
      phase: "unpinning",
      placeholderPane: placeholder.pane,
      restoreTarget,
      pendingUnpin: false,
    };
    setShared(PINNED_KEY, unpinning);
    if (unpinning.tab) run("tab.select", { id: unpinning.tab });
    this.unpinStep = "focus";
    this.unpinStarted = Date.now();
    this.unpinTimer = cx.timer.every(80, (cx) => this.pollUnpin(cx));
  }

  pollUnpin(cx) {
    const state = this.pinState();
    if (!state || state.phase !== "unpinning") {
      this.unpinTimer?.cancel();
      this.unpinStep = null;
      return;
    }
    if (Date.now() - this.unpinStarted > 12000) {
      this.unpinTimer?.cancel();
      this.unpinStep = null;
      setShared(PINNED_KEY, { ...state, phase: "pinned" });
      notify({ title: "Unpin pane", body: "Could not restore the pane in time. The pin is still active.", level: "warning" });
      cx.notify();
      return;
    }

    const all = panes();
    const placeholder = this.placeholderFor(state, all);
    const restored = all.some((pane) => pane.terminal === state.terminal && pane.tab === state.tab && pane.mod !== PIN_PLACEHOLDER_MOD);
    if (this.unpinStep === "focus") {
      const target = all.find((pane) => pane.pane === state.restoreTarget)
        ?? placeholder;
      if (!target || !placeholder) {
        this.unpinTimer?.cancel();
        this.unpinStep = null;
        setShared(PINNED_KEY, { ...state, phase: "pinned" });
        notify({ title: "Unpin pane", body: "The pinned placeholder disappeared; the pin is still active.", level: "warning" });
        cx.notify();
        return;
      }
      run("pane.focus", { pane: target.pane });
      this.unpinStep = "keep";
      return;
    }
    if (this.unpinStep === "keep") {
      if (restored) {
        this.swapRestoredIntoPlaceholder(state, all, cx);
        return;
      }
      run("terminal.keep", { terminal: state.terminal, place: "right" });
      this.unpinStep = "wait";
      return;
    }
    if (this.unpinStep === "wait" && restored) {
      this.swapRestoredIntoPlaceholder(state, all, cx);
      return;
    }
    if (this.unpinStep === "swap") this.finishUnpin(state, all, cx);
  }

  swapRestoredIntoPlaceholder(state, all, cx) {
    const placeholder = this.placeholderFor(state, all);
    const restored = all.find((pane) => pane.terminal === state.terminal && pane.tab === state.tab && pane.mod !== PIN_PLACEHOLDER_MOD);
    if (!placeholder || !restored) return;
    run("pane.swap", { pane: restored.pane, target: placeholder.pane });
    this.unpinStep = "swap";
    cx.notify();
  }

  finishUnpin(state, all, cx) {
    // Both operations are issued in this callback while this placeholder still
    // owns a live context. Never close the placeholder before keep is observed.
    removePinnedDock();
    setShared(PINNED_KEY, null);
    const targets = all.filter((pane) => pane.mod === PIN_PLACEHOLDER_MOD && pane.tab === state.tab);
    for (const pane of targets) run("pane.close", { pane: pane.pane });
    this.unpinTimer?.cancel();
    this.pinTimer?.cancel();
    this.unpinStep = null;
    cx?.notify?.();
  }

  render() {
    const t = theme();
    const tileSize = STRIPES_TILE_SIZE;
    const columns = Math.max(1, Math.ceil((this.size?.width ?? tileSize) / tileSize));
    const rows = Math.max(1, Math.ceil((this.size?.height ?? tileSize) / tileSize));
    const tiles = Array.from({ length: rows }, () =>
      h_flex().h(tileSize).flex_none().children(
        Array.from({ length: columns }, () => image(STRIPES_ASSET).size(tileSize).flex_none()),
      ),
    );
    const background = div().absolute().top(0).left(0).size_full().overflow_hidden().child(
      v_flex().w(columns * tileSize).h(rows * tileSize).flex_none().children(tiles),
    );

    return v_flex()
      .id("pin-placeholder-root")
      .relative()
      .size_full()
      .on_size_change((size, cx) => {
        if (this.size?.width === size.width && this.size?.height === size.height) return;
        this.size = size;
        cx.notify();
      })
      .items_center()
      .justify_center()
      .gap(14)
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .child(background)
      .child(div().relative().text_size(13).text_color(t.muted).child("This pane is pinned to the right dock"))
      .child(div()
        .id("pin-placeholder-unpin")
        .relative()
        .px(18).py(12).rounded(RADIUS.lg)
        .bg(t.solid)
        .text_color(t.solid_foreground)
        .font_medium()
        .text_size(14)
        .cursor_pointer()
        .hover((s) => s.bg(t.accent).text_color(t.accent_foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.unpin(cx); })
        .child("Unpin"));
  }
}
