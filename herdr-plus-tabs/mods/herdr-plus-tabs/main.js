// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, terminals, focused, run, openOverlay, closeOverlay, theme, window, shared, setShared, layout, layoutOptions, settings, nextCommand, checking, keys, props, appHome, readTextFile } from "herdr";
import { TabReopener } from "./reopen.js";
import { createNavigationHistory } from "./navigation.js";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { SIDEBAR, findNode as find, rememberWidth, toggleSidebar, syncSidebar } from "./sidebar.js";
import {
  BUILTIN_BUTTONS,
  buildRegistry,
  collectBlocks,
  enabledPanelIds,
  groupItems,
  manifestPaths,
  parseManifest,
  registrySignature,
} from "./registry.js";
import {
  KEY_BUTTONS,
  KEY_DENSITY,
  bindingFor,
  densityLabel,
  isCompactDensity,
  nextDensity,
  normalizeDensity,
  parseBarButtons,
  shortcutFor,
  toggleBarButton,
} from "./button-settings.js";

const MENU_PAD = 6;
const MENU_HEAD = 26;
const MENU_ROW = 32;
const SETTINGS_W = 240;
const settingsHeight = (registry) => MENU_PAD * 2 + MENU_HEAD + registry.buttons.length * MENU_ROW + 41;
const KEY_REGISTRY = "herdr-plus.toolbar.registry";
const KEY_REGISTRY_SIG = "herdr-plus.toolbar.signature";
const BAR_PADDING = 10;
const BAR_GAP = 3;
const TAB_GAP = 3;
// Room kept at both ends of an overflowing strip for the "more tabs" pills and
// their fade. The pills float over the strip so showing one never resizes it.
const EDGE_PAD = 48;
const MOD = "herdr-plus-tabs";
const openGroupOverlays = new Set();

export function isJoinedAppearance(options = layoutOptions()) {
  return options?.joined_panes === true;
}

function luminance(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function inkOn(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const light = luminance(hex);
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

export function mix(background, foreground, weight) {
  if (typeof background !== "string" || typeof foreground !== "string"
    || !/^#[0-9a-f]{6}$/i.test(background) || !/^#[0-9a-f]{6}$/i.test(foreground)) return null;
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function contrastColor(bg, candidate, fallback) {
  if (typeof candidate !== "string" || !/^#[0-9a-f]{6}$/i.test(candidate)) return fallback;
  const l1 = luminance(bg), l2 = luminance(candidate);
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  return ratio >= 3 ? candidate : fallback;
}

export function sheetColorFor(allPanes, tabId, joined) {
  if (!joined || !tabId) return null;
  const onSheet = (allPanes ?? []).filter(p => p.tab === tabId);
  const bg = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
  return typeof bg === "string" && /^#[0-9a-f]{6}$/i.test(bg) ? bg : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

const EMPTY_REGISTRY = buildRegistry([], {});

function currentRegistry() {
  const saved = shared(KEY_REGISTRY);
  return saved && Array.isArray(saved.buttons) ? saved : EMPTY_REGISTRY;
}

function enabledPanels() {
  return enabledPanelIds(currentRegistry(), shared("workspace.panels"));
}

function toolbarInputs(root) {
  const tabsBlock = findByMod(root, MOD);
  const plus = tabsBlock?.content?.props?.plus ?? {};
  const blocks = collectBlocks(find(root, "panel-body"));
  return { blocks, include: Array.isArray(plus.include) ? plus.include : [], groups: plus.groups ?? {} };
}

function findByMod(node, mod) {
  if (!node || typeof node !== "object") return null;
  if (node.content?.mod === mod) return node;
  for (const child of node.children ?? []) {
    const hit = findByMod(child, mod);
    if (hit) return hit;
  }
  return null;
}

async function readManifest(modId) {
  const home = appHome();
  const fromModJson = parseManifest((await readTextFile(`${home}/mods/${modId}/mod.json`)) ?? "{}", "mod.json");
  if (fromModJson.toolbar || Object.keys(fromModJson.groups).length) return fromModJson;
  const plusText = await readTextFile(`${home}/mods/${modId}/plus.json`);
  return plusText ? parseManifest(plusText, "plus.json") : fromModJson;
}

let registryLoading = false;
let registryLoadedAt = Date.now();
const REGISTRY_TTL = 60_000;

/** Rebuilds the toolbar registry when the layout's panel blocks or the tab block's plus props change, and re-reads the manifests once a minute so an updated mod shows its new button. */
async function refreshRegistry(force = false) {
  if (registryLoading || checking()) return;
  const inputs = toolbarInputs(layout());
  const signature = registrySignature(inputs.blocks, inputs.include, inputs.groups);
  if (!force && shared(KEY_REGISTRY_SIG) === signature) return;
  registryLoading = true;
  try {
    const manifests = {};
    await Promise.all(manifestPaths(inputs.blocks, inputs.include).map(async (id) => {
      try { manifests[id] = await readManifest(id); } catch { manifests[id] = { toolbar: null, groups: {}, problems: [`${id}: manifest unreadable`] }; }
    }));
    const next = buildRegistry(inputs.blocks, manifests, { include: inputs.include, groups: inputs.groups });
    registryLoadedAt = Date.now();
    if (JSON.stringify(next) !== JSON.stringify(shared(KEY_REGISTRY))) setShared(KEY_REGISTRY, next);
    if (shared(KEY_REGISTRY_SIG) !== signature) setShared(KEY_REGISTRY_SIG, signature);
  } finally {
    registryLoading = false;
  }
}

function runButtonCommand(command) {
  if (command.startsWith("mod.open:")) run("mod.open", { name: command.slice("mod.open:".length) });
  else run(command);
}

function isPanelOpen(panel, body, id) {
  return panel && !panel.hidden && body?.active === id;
}

function togglePanel(id) {
  const root = layout();
  if (isPanelOpen(find(root, "panel"), find(root, "panel-body"), id)) {
    run("layout.hide", { id: "panel" });
  } else {
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.show", { id: "panel" });
  }
}

const stop = (_e, cx) => cx.stop_propagation();

function shortcutLabel(text, keyChar) {
  const idx = keyChar ? text.toLowerCase().indexOf(keyChar.toLowerCase()) : -1;
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const ch = text.slice(idx, idx + 1);
  const after = text.slice(idx + 1);
  return h_flex().items_baseline().gap(0)
    .when(Boolean(before), el => el.child(before))
    .child(div().underline().text_decoration_1().child(ch))
    .when(Boolean(after), el => el.child(after));
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(given, cx) {
    // Read props once: props() in a later callback can answer for another copy.
    const p = (given && Object.keys(given).length ? given : props()) || {};
    this.part = p.part ?? "bar";
    if (this.part === "hidden-menu") {
      this.hiddenIds = Array.isArray(p.hidden) ? p.hidden : [];
      this.menuIndex = 0;
      this.menuFocus = cx.focus_handle();
      this.menuFocus.focus();
      this.menuOverlay = p.overlay ?? props()?.overlay;
      this.menuScroll = ScrollHandle.new();
      return;
    }
    if (this.part === "settings-menu" || this.part === "group-menu") {
      this.groupId = p.groupId;
      this.overlay = p.overlay ?? props()?.overlay;
      if (this.part === "group-menu") {
        this.groupIndex = 0;
        this.groupFocus = cx.focus_handle();
        this.groupFocus.focus();
      }
      return;
    }
    this.barW = undefined;
    this.pressed = null;
    this.hoveredTab = null;
    this.nameWidths = {};
    this.scroll = ScrollHandle.new();
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.padded = false;
    this.reopener = new TabReopener();
    this.navigation = createNavigationHistory();
    this.panels = savedPanels();
    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "reopen") {
            await this.reopener.reopen(cx);
          } else if (cmd === "new-menu") {
            this.openNewMenu();
          } else if (cmd === "toggle-sidebar") {
            toggleSidebar();
            cx.notify();
          } else if (cmd === "back" || cmd === "forward") {
            this.navigateHistory(cmd);
            cx.notify();
          } else if (cmd.startsWith("group:")) {
            const group = currentRegistry().buttons.find(btn => btn.items && btn.command === `${MOD}.${cmd}`);
            if (group) this.toggleGroup(group, groupItems(group, enabledPanels()));
          } else if (cmd.startsWith("panel:")) {
            togglePanel(cmd.slice("panel:".length));
          }
        }
      });
    }
  }

  // Scroll positions settle after layout; measure once the active tab has moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    const update = cx => {
      this.measuring = null;
      const padded = this.overflowing();
      const next = this.hiddenEdges(padded);
      const key = edge => `${edge.left.join("|")}|${edge.right.join("|")}`;
      const changed = key(next) !== key(this.edges) || padded !== this.padded;
      this.padded = padded;
      if (changed) { this.edges = next; cx?.notify?.(); }
    };
    // Fall back to current measurements when the host has no timer available.
    if (typeof cx?.timer?.after !== "function") { update(cx); return; }
    this.measuring = cx.timer.after(30, update);
  }

  // Whether the tabs are wider than the strip. The strip only ever grows to its
  // content, so this holds the same with or without the end padding.
  overflowing() {
    const view = this.scroll.viewport_size().width;
    if (view <= 0) return this.padded;
    let total = 0;
    for (let i = 0; i < this.shown.length; i++) {
      const width = this.widths.get(this.shown[i].id);
      if (width === undefined) return this.padded;
      total += width + (i > 0 ? TAB_GAP : 0);
    }
    return total > view + 1;
  }

  // Tabs partly scrolled out of the clear part of the strip on either side, nearest first.
  hiddenEdges(padded = this.padded) {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    const pad = padded ? EDGE_PAD : 0;
    let x = pad;
    for (let i = 0; i < this.shown.length; i++) {
      const { id } = this.shown[i];
      if (i > 0) x += TAB_GAP;
      const width = this.widths.get(id);
      if (width === undefined) return this.edges;
      if (x < off + pad - 1) left.unshift(id);
      else if (x + width > off + view - pad + 1) right.push(id);
      x += width;
    }
    return { left, right };
  }

  hiddenMenu(t) {
    const close = () => closeOverlay(this.menuOverlay);
    const space = spaces().find(item => item.active);
    const tabs = (space?.tabs ?? []).filter(tab => this.hiddenIds.includes(tab.id));
    const allPanes = panes();
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menuFocus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menuScroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menuIndex = (this.menuIndex + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menuScroll.scroll_to_item(this.menuIndex);
        }
        else if (e.key === "enter") { if (tabs[this.menuIndex]) pick(tabs[this.menuIndex]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(RADIUS.sm).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menuIndex, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working", el => el.child(svg("mods/herdr-plus-tabs/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(RADIUS.xs).flex_none().bg(t[tab.status])));
      }));
  }

  close() {
    // Herdr also closes popups on outside clicks. Clear the toolbar's toggle state then, too.
    if (this.part === "group-menu") openGroupOverlays.delete(this.overlay);
  }

  locationAvailable(location) {
    const space = spaces().find(item => item.id === location.space);
    if (!space?.tabs.some(tab => tab.id === location.tab)) return false;
    if (location.pane && !panes().some(item => item.pane === location.pane && item.tab === location.tab)) return false;
    const addresses = new Set(terminals().map(item => item.address));
    if (!location.pane && location.terminal && !addresses.has(location.terminal)) return false;
    if (location.shown && !addresses.has(location.shown)) return false;
    return true;
  }

  navigateHistory(direction) {
    const target = this.navigation.move(direction, focused(), location => this.locationAvailable(location));
    if (!target) return;

    run("space.select", { id: target.space });
    run("tab.select", { id: target.tab });
    if (target.pane && target.shown) {
      run("terminal.show", { terminal: target.shown, pane: target.pane });
    } else if (target.pane) {
      run("pane.focus", { pane: target.pane });
    } else if (target.terminal) {
      run("pane.focus", { terminal: target.terminal });
    }
  }

  savePanel(spaceId, value) {
    if (checking() || this.panels[spaceId] === value) return;
    this.panels[spaceId] = value;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    const stored = this.panels[space.id];
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const want = enabled.includes(stored ?? null) ? (stored ?? null) : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  openNewMenu() {
    const zoom = settings().zoom;
    const right = globalThis.window.viewport_size().width;
    const width = 250;
    openOverlay({
      mod: "new-menu",
      kind: "popup",
      at: {
        x: Math.max(0, right - (this.barTailW ?? 0) - (BAR_PADDING + BAR_GAP + width) * zoom),
        y: this.barH ?? (find(layout(), "tabs")?.size?.px ?? 42) * zoom,
      },
      width,
      height: 512,
    });
  }

  openSettings() {
    openOverlay({
      mod: MOD,
      kind: "popup",
      width: SETTINGS_W,
      height: settingsHeight(currentRegistry()),
      props: { part: "settings-menu" },
    });
  }

  toggleGroup(group, items) {
    if (openGroupOverlays.has(this.groupOverlay)) {
      closeOverlay(this.groupOverlay);
      return;
    }
    if (!items.length) return;
    // The toolbar is top-right in Herdr Plus. Measure the live controls after
    // the group so density, visibility and window buttons don't shift the anchor.
    const zoom = settings().zoom;
    const right = globalThis.window.viewport_size().width;
    const at = {
      x: Math.max(0, right - (this.barTailW ?? 0) - (BAR_PADDING + BAR_GAP + SETTINGS_W) * zoom),
      y: this.barH ?? (find(layout(), "tabs")?.size?.px ?? 42) * zoom,
    };
    this.groupOverlay = openOverlay({
      mod: MOD,
      kind: "popup",
      at,
      width: SETTINGS_W,
      height: MENU_PAD * 2 + MENU_HEAD + items.length * MENU_ROW,
      props: { part: "group-menu", groupId: group.id },
    });
    if (this.groupOverlay) openGroupOverlays.add(this.groupOverlay);
  }

  chooseGroupItem(btn) {
    if (this.overlay) closeOverlay(this.overlay);
    togglePanel(btn.panelId);
  }

  groupMenu(t) {
    const group = currentRegistry().buttons.find(btn => btn.id === this.groupId && btn.items);
    const menu = v_flex().id("group-menu").w_full().p(MENU_PAD);
    if (!group) return menu;
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = enabledPanels(), bindings = keys() ?? [], activeLayout = shared("layout");
    const items = groupItems(group, enabled);
    const selected = Math.min(this.groupIndex, items.length - 1);
    const toggleKey = bindingFor(group, bindings, activeLayout)?.keys;
    return menu
      .track_focus(this.groupFocus)
      .on_key_down((e, cx) => {
        const key = e.keystroke;
        if (key === "escape" || key === toggleKey) {
          cx.stop_propagation();
          if (this.overlay) closeOverlay(this.overlay);
        } else if (items.length && (key === "up" || key === "down")) {
          cx.stop_propagation();
          this.groupIndex = (selected + (key === "up" ? -1 : 1) + items.length) % items.length;
          cx.notify();
        } else {
          const item = key === "enter" ? items[selected] : items.find(btn => btn.menuShortcut === key);
          if (!item) return;
          cx.stop_propagation();
          this.chooseGroupItem(item);
        }
      })
      .child(h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center().text_size(11).font_semibold().text_color(t.dim).child(group.label))
      .children(items.map((btn, i) => {
        const on = isPanelOpen(panel, body, btn.panelId);
        return stroke(h_flex().id(`group-item-${btn.id}`).w_full().h(MENU_ROW).px(10).gap(8).flex_none().items_center().rounded(RADIUS.sm), t, i === selected)
          .cursor_pointer().text_size(13).text_color(t.foreground)
          .when(on, el => el.bg(t.selected))
          .hover(s => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.chooseGroupItem(btn);
          })
          .child(svg(btn.icon).size(15).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(shortcutLabel(btn.label, btn.menuShortcut)));
      }));
  }

  settingsMenu(t) {
    const prefs = parseBarButtons(shared(KEY_BUTTONS));
    const hidden = new Set(prefs.hidden);
    const density = normalizeDensity(shared(KEY_DENSITY));
    const nextMode = nextDensity(density);
    const activeLayout = shared("layout"), bindings = keys() ?? [];
    const row = (btn) => {
      const visible = !hidden.has(btn.id);
      return h_flex().id(`st-btn-${btn.id}`).w_full().h(MENU_ROW).px(10).gap(8).flex_none().items_center().rounded(RADIUS.sm)
        .cursor_pointer().text_size(13).text_color(visible ? t.foreground : t.dim)
        .hover(s => s.bg(t.hover))
        .tooltip(visible ? `Hide ${btn.label} in bar` : `Show ${btn.label} in bar`)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          setShared(KEY_BUTTONS, toggleBarButton(shared(KEY_BUTTONS), btn.id));
        })
        .child(svg(btn.icon).size(15).flex_none().text_color(visible ? t.muted : t.dim))
        .child(div().flex_1().min_w(0).truncate().child(shortcutLabel(btn.label, shortcutFor(btn, bindings, activeLayout))))
        .child(svg(`mods/herdr-plus-tabs/${visible ? "eye" : "eye-off"}.svg`).size(14).flex_none().text_color(visible ? t.muted : t.dim));
    };
    return v_flex().id("st-root").w_full().p(MENU_PAD)
      .child(h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center().text_size(11).font_semibold().text_color(t.dim).child("Action buttons"))
      .children(currentRegistry().buttons.map(row))
      .child(
        div().w_full().pt(4).mt(4).border_t(1).border_color(strokeColor(t)).child(
          h_flex().id("st-density").w_full().h(MENU_ROW).px(10).gap(8).flex_none().items_center().rounded(RADIUS.sm)
            .cursor_pointer().text_size(13).text_color(t.foreground)
            .hover(s => s.bg(t.hover))
            .tooltip(`Density: ${densityLabel(density)}. Click to switch to ${densityLabel(nextMode)}.`)
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              setShared(KEY_DENSITY, nextMode);
            })
            .child(svg("mods/herdr-plus-tabs/density.svg").size(15).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child("Density"))
            .child(div().text_size(12).text_color(t.muted).child(densityLabel(density))),
        ),
      );
  }

  render(cx) {
    const t = theme();
    if (!checking() && !registryLoading) {
      const inputs = toolbarInputs(layout());
      const stale = Date.now() - registryLoadedAt > REGISTRY_TTL;
      if (stale || shared(KEY_REGISTRY_SIG) !== registrySignature(inputs.blocks, inputs.include, inputs.groups)) {
        if (stale) registryLoadedAt = Date.now();
        cx.spawn(async () => { await refreshRegistry(stale); });
      }
    }
    if (this.part === "settings-menu") return this.settingsMenu(t);
    if (this.part === "group-menu") return this.groupMenu(t);
    if (this.part === "hidden-menu") return this.hiddenMenu(t);
    this.reopener.sync(cx);
    const allSpaces = spaces();
    const space = allSpaces.find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const root = layout(), sidebar = find(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    syncSidebar(this, sidebar);
    const allPanes = panes();
    const currentFocus = focused();
    this.navigation.observe(currentFocus);
    const allTerminals = terminals();
    const locationAvailable = location => {
      const owner = allSpaces.find(item => item.id === location.space);
      if (!owner?.tabs.some(tab => tab.id === location.tab)) return false;
      if (location.pane && !allPanes.some(item => item.pane === location.pane && item.tab === location.tab)) return false;
      const addresses = new Set(allTerminals.map(item => item.address));
      if (!location.pane && location.terminal && !addresses.has(location.terminal)) return false;
      if (location.shown && !addresses.has(location.shown)) return false;
      return true;
    };
    const canGoBack = this.navigation.canMove("back", locationAvailable);
    const canGoForward = this.navigation.canMove("forward", locationAvailable);
    const joined = isJoinedAppearance();
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.barW}|${joined}|${this.padded}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id));
    const hiddenRight = this.edges.right.filter(id => ids.has(id));
    const sheetColor = sheetColorFor(allPanes, selected, joined);
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.sm).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    // Floats over the strip's padded end, so showing or hiding it never moves the tabs.
    const more = (side, hidden) => {
      const countLabel = hidden.length === 1 ? "1 more tab" : `${hidden.length} more tabs`;
      return h_flex().id(`more-${side}-slot`).absolute().items_center()
        .when(joined, el => el.bottom(0).h(35))
        .when(!joined, el => el.top(0).h_full())
        .when(side === "left", el => el.left(4))
        .when(side === "right", el => el.right(4))
        .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium() // design-ok: preserves the fully rounded 22 px pill
          .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .accessibility_label(countLabel).tooltip(`${hidden.length} more`)
          .on_mouse_down("left", stop)
          .on_click(() => openOverlay({ mod: MOD, kind: "popup", width: 220,
            height: Math.min(310, hidden.length * 31 + 10), props: { part: "hidden-menu", hidden } }))
          .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    };
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().id(`tab-fade-${side}`).absolute().top(0).h_full().w(EDGE_PAD)
      .when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome))
        .absolute().top(0).left(0).size_full());
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const text = c.zoomed && !joined ? `${name} Z` : name;
      const distance = Math.max(0, (this.nameWidths[c.id] ?? 0) - 170);
      const marquee = this.hoveredTab === c.id && distance > 0.5;
      const programSheet = joined && c.active && Boolean(sheetColor);
      const activeBg = joined ? (sheetColor ?? t.background) : t.raised;
      const ink = c.active ? (programSheet ? sheetInk : t.foreground) : t.muted;
      const iconTint = programSheet ? sheetInk : t.muted;
      const closeColor = programSheet ? closeInk : t.dim;
      const statusColor = status => (programSheet ? contrastColor(sheetColor, t[status], sheetInk) : t[status]);
      const tab = h_flex().id(`tab-${c.id}`).relative().h(joined ? 35 : 29).px(joined ? 13 : 10).gap(7)
        .when(joined, el => el.rounded_t(RADIUS.md).when(c.active, node => node.font_medium()))
        .when(!joined, el => el.rounded(RADIUS.sm))
        .items_center().flex_none().text_size(12.8)
        .on_hover((on, cx) => {
          if (on) this.hoveredTab = c.id;
          else if (this.hoveredTab === c.id) this.hoveredTab = null;
          cx.notify();
        })
        .when(!joined, el => stroke(el, t))
        .bg(c.active ? activeBg : t.chrome).text_color(ink)
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(iconTint) : image(program.icon).size(14)))
        // Measure the full label without affecting layout, as the T3 tab bar does.
        .child(div().id(`tab-name-measure-${c.id}`).absolute().top(0).left(0).h(0).overflow_hidden().whitespace_nowrap().child(text)
          .on_size_change(({ width }, cx) => {
            const measured = width / (settings().zoom || 1);
            if (this.nameWidths[c.id] !== measured) { this.nameWidths[c.id] = measured; cx.notify(); }
          }))
        .child(div().relative().max_w(170).overflow_hidden()
          .child(div().truncate().when(marquee, el => el.opacity(0)).child(text))
          .when(marquee, el => el.child(div().id(`tab-marquee-${c.id}`).absolute().top(0).left(0).whitespace_nowrap().child(text)
            .loop("left", { from: 0, to: -distance, period: Math.max(3000, distance * 80), easing: "ease-in-out" }))))
        .when(joined && c.zoomed, el => el.child(svg("mods/herdr-plus-tabs/icons/unzoom.svg").size(12).flex_none().text_color(programSheet ? sheetInk : t.accent)))
        .when(c.status === "working", el => el.child(svg("mods/herdr-plus-tabs/icons/spinner.svg").size(12).flex_none().text_color(statusColor("working")).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(RADIUS.xs).bg(statusColor(c.status))))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(closeColor).when(programSheet, el => el.hover(s => s.text_color(ink))).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/herdr-plus-tabs/icons/close.svg").size(12))));
      const observeSize = el => el.on_size_change((size, cx) => {
        this.widths.set(c.id, size.width / (settings().zoom || 1));
        if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
        this.measure(cx);
      });
      if (!joined || !c.active) return observeSize(tab);
      const foot = side => svg(`mods/sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(activeBg);
      return observeSize(h_flex().id(`tab-slot-${c.id}`).relative().h(35).px(9).flex_none().child(tab)
        .child(foot("left").left(0)).child(foot("right").right(0)));
    };
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(BAR_PADDING, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : BAR_PADDING;
    const restoreSidebar = Boolean(sidebar?.hidden)
      ? button("restore-sidebar", svg("mods/herdr-plus-tabs/icons/sidebar.svg").size(15), () => toggleSidebar())
        .accessibility_label("Show sidebar").tooltip("Show sidebar")
      : null;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const registry = currentRegistry();
    const enabled = enabledPanels();
    this.syncPanel(space, panel, body, enabled);
    const activeLayout = shared("layout");
    const bindings = keys() ?? [];
    const density = normalizeDensity(shared(KEY_DENSITY));
    const iconOnly = isCompactDensity(density, this.barW);
    const nextMode = nextDensity(density);
    const barPrefs = parseBarButtons(shared(KEY_BUTTONS));
    const hiddenButtons = new Set(barPrefs.hidden);
    const actionButton = (btn) => {
      if (hiddenButtons.has(btn.id)) return null;
      const items = btn.items && groupItems(btn, enabled);
      if (items && !items.length || btn.panelId && !enabled.includes(btn.panelId)) return null;
      const canNavigate = btn.history === "back" ? canGoBack : btn.history === "forward" ? canGoForward : true;
      const on = btn.history ? false : items ? items.some(item => isPanelOpen(panel, body, item.panelId))
        : btn.panelId ? isPanelOpen(panel, body, btn.panelId) : Boolean(btn.activeKey && shared(btn.activeKey));
      const id = btn.history || items ? `bar-${btn.id}` : btn.panelId ? `panel-${btn.panelId}` : `action-${btn.id}`;
      const binding = btn.history ? bindingFor(btn, bindings, activeLayout)?.keys : null;
      return h_flex().id(id).h(26).px(iconOnly ? 6 : 8).gap(iconOnly ? 0 : 5).flex_none().items_center().rounded(RADIUS.sm)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(btn.history && !canNavigate ? t.dim : on ? t.foreground : t.muted)
        .when(!btn.history || canNavigate, el => el.hover(s => s.bg(t.hover)))
        .on_mouse_down("left", stop)
        .when(Boolean(items) || (btn.history && canNavigate), el => el.cursor_pointer())
        .when(iconOnly || btn.history, el => el.tooltip(binding ? `${btn.label} (${binding})` : btn.label))
        .on_click((_e, cx) => {
          if (items) { cx.stop_propagation(); this.toggleGroup(btn, items); }
          else if (btn.history) { cx.stop_propagation(); if (canNavigate) run(btn.command); }
          else if (btn.panelId) togglePanel(btn.panelId);
          else runButtonCommand(btn.command);
        }).child(svg(btn.icon).size(14))
        .when(!iconOnly, el => el.child(shortcutLabel(btn.label, shortcutFor(btn, bindings, activeLayout))))
        .when(!iconOnly && Boolean(items), el => el.child(svg("mods/herdr-plus-tabs/icons/chevron-down.svg").size(10)));
    };
    const densityModeText = density === "auto"
      ? `Auto (${iconOnly ? "compact" : "normal"} now)`
      : densityLabel(density);
    const densityButton = div().id("density-btn").size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.sm)
      .cursor_pointer()
      .tooltip(`Density: ${densityModeText}. Click to switch to ${densityLabel(nextMode)}.`)
      .bg(iconOnly ? t.selected : t.chrome).text_color(iconOnly ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); setShared(KEY_DENSITY, nextMode); })
      .child(svg("mods/herdr-plus-tabs/density.svg").size(14));
    const settingsButton = div().id("bar-settings-btn").size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.sm)
      .cursor_pointer()
      .tooltip("Bar settings")
      .bg(t.chrome).text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); this.openSettings(); })
      .child(svg("mods/herdr-plus-tabs/settings.svg").size(14));
    const startActions = registry.buttons.filter(btn => btn.align !== "end").map(actionButton);
    const endActions = registry.buttons.filter(btn => btn.align === "end").map(actionButton);
    const tail = h_flex().id("bar-tail").flex_none().items_center().gap(BAR_GAP)
      .on_size_change(({ width }) => { this.barTailW = width; })
      .children(endActions.filter(Boolean))
      .child(densityButton)
      .child(settingsButton)
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/herdr-plus-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/herdr-plus-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/herdr-plus-tabs/win-close.svg").size(16) : svg("mods/herdr-plus-tabs/icons/close.svg").size(13), () => run("window.close"))));
    return h_flex().id("herdr-tabs-root").size_full().min_w(0).px(BAR_PADDING).pl(lightsPadding).gap(BAR_GAP).items_center().bg(t.chrome)
      .when(!joined, el => el.border_b(1).border_color(strokeColor(t)))
      .on_size_change((size, cx) => {
        this.barH = size.height;
        const width = Math.round(size.width);
        if (width !== this.barW) { this.barW = width; cx.notify(); }
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((_e, cx) => this.measure(cx))
      .when(Boolean(restoreSidebar), el => el.child(restoreSidebar))
      .child(div().id("tab-scroll-viewport").relative().min_w(0).h_full()
        .when(joined, el => el.flex_initial())
        .when(!joined, el => el.flex_1())
        .child(h_flex().id("tab-scroll").size_full().min_w(0).h_full()
          .when(joined, el => el.items_end().overflow_x_scroll())
          .when(!joined, el => el.items_center().overflow_x_scroll())
          .gap(TAB_GAP).track_scroll(this.scroll)
          .when(this.padded, el => el.px(EDGE_PAD))
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")).child(more("left", hiddenLeft)))
        .when(hiddenRight.length > 0, el => el.child(fade("right")).child(more("right", hiddenRight))))
      .child(button("tab-new", joined ? svg("mods/herdr-plus-tabs/icons/plus.svg").size(15) : "+", () => this.openNewMenu())
        .when(joined, el => el.self_end().h(35)))
      .when(joined, el => el.child(div().flex_1().min_w(0)))
      .children(startActions.filter(Boolean))
      .child(tail);
  }
}
