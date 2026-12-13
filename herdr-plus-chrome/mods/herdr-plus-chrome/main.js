// Derived from herdrdev/herdr-app (defaults/mods/workspace-chrome), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates, layout, layoutOptions, keys } from "herdr";
import { RADIUS, strokeColor } from "./_kit/ui-tokens.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

function toggleLabel(collapsed) {
  if (collapsed) return "Expand sidebar";
  return layoutOptions()?.sidebar_button === "hide" ? "Hide sidebar" : "Fold sidebar";
}

function paletteHint(mac) {
  const shortcut = (keys() ?? []).find(key => key.section === "global" && key.action === "app.palette")?.keys;
  if (!mac || !shortcut) return shortcut;
  const labels = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", secondary: "⌘" };
  const parts = shortcut.split("-");
  const key = parts.pop();
  if (!key || parts.some(part => !labels[part])) return shortcut;
  const modifiers = Object.entries(labels).filter(([part]) => parts.includes(part)).map(([, symbol]) => symbol);
  return [...new Set(modifiers), key.toUpperCase()].join("");
}

export default class WorkspaceChrome extends View {
  init(given) {
    const p = (given && Object.keys(given).length ? given : props()) || {};
    this.isFooter = Boolean(p.footer);
  }

  button(id, label, action, tip) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.sm).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }

  joinedBrand(t, collapsed, width, toggleSidebar) {
    const w = window();
    const mac = w?.platform === "macos";
    const lights = mac && w.titlebar === "none" && !w.fullscreen;
    const toggle = this.button("sidebar-toggle", svg("mods/herdr-plus-chrome/sidebar.svg").size(15), toggleSidebar, toggleLabel(collapsed));
    const row = h_flex().size_full().pt(11).pl(10).pr(8).gap(3).items_center();
    if (collapsed) return lights ? row : row.justify_center().child(toggle);
    if (lights) return row.justify_end().child(toggle);
    const hint = paletteHint(mac);
    return row.child(h_flex().id("sheet-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(RADIUS.sm)
      .bg(t.hover).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .accessibility_label("Search or run")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(16).rounded(RADIUS.sm).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .when(Boolean(hint) && width >= 210, el => el.child(div().flex_none().text_size(11).child(hint))))
      .child(toggle);
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    if (this.isFooter) {
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(RADIUS.sm)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/herdr-plus-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const { app, mode } = updates();
      const dot = div().id("settings-update-dot").size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(strokeColor(t)).px(8).pt(4).pb(8).text_size(13)
        .when(collapsed, el => el.px(0).items_center())
        .child(row("settings", "settings", "Settings", false, () => run("app.settings"))
          .when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(collapsed ? dot.absolute().top(5).right(6) : dot)))
        .child(row("machine", "plus", "Add machine", true, () => run("mod.open", { name: "machine-add" })));
    }
    const toggleSidebar = () => run("herdr-plus-tabs.toggle-sidebar");
    if (layoutOptions()?.joined_panes) {
      return this.joinedBrand(t, collapsed, find(layout(), "sidebar")?.size?.px ?? 268, toggleSidebar);
    }
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(RADIUS.sm)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/herdr-plus-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" }), "Quick switch")))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), el => el.child(this.button("sidebar-toggle", svg("mods/herdr-plus-chrome/sidebar.svg").size(15), toggleSidebar, toggleLabel(collapsed))));
  }
}
