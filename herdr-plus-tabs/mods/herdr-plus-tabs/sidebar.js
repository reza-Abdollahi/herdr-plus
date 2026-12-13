// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
import { layout, layoutOptions, run, setShared, shared, window } from "herdr";

export const SIDEBAR = { id: "sidebar" };
export const DEFAULT_SIDEBAR_WIDTH = 268;
export const expanded = width => typeof width === "number" && width >= 160;
export const railWidth = (platform = window()?.platform) => platform === "macos" ? 76 : 44;
export const sidebarMode = (options = layoutOptions()) => options?.sidebar_button === "hide" ? "hide" : "rail";
export const sidebarWidthKey = (name = shared("layout")) => JSON.stringify(["sidebar.width", name]);
export const resizeSidebar = px => run("layout.resize", { ...SIDEBAR, px });
export const hideSidebar = () => run("layout.hide", SIDEBAR);
export const showSidebar = () => run("layout.show", SIDEBAR);

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function rememberWidth(root, sidebar) {
  if (!sidebar || (!sidebar.hidden && expanded(sidebar.size?.px))) return;
  const key = sidebarWidthKey();
  if (expanded(shared(key))) return;
  const source = root?.cloned_from?.name;
  const inherited = [
    sidebar.size?.px,
    source ? shared(sidebarWidthKey(source)) : null,
    shared("sidebar.width"),
  ].find(expanded);
  if (inherited !== undefined) setShared(key, inherited);
}

export function toggleSidebar() {
  const root = layout();
  const sidebar = findNode(root, SIDEBAR.id);
  if (!sidebar) return;
  const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  if (sidebar.hidden || !expanded(width)) {
    rememberWidth(root, sidebar);
    const remembered = shared(sidebarWidthKey());
    const target = expanded(width) ? width : expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH;
    setShared(sidebarWidthKey(), target);
    setShared("sidebar.collapsed", false);
    resizeSidebar(target);
    if (sidebar.hidden) showSidebar();
    return;
  }
  setShared(sidebarWidthKey(), width);
  if (sidebarMode() === "hide") {
    setShared("sidebar.collapsed", false);
    hideSidebar();
  } else {
    setShared("sidebar.collapsed", true);
    resizeSidebar(railWidth());
  }
}

export function syncSidebar(state, sidebar) {
  const previous = state.sidebarMode;
  const mode = state.sidebarMode = sidebarMode();
  if (!sidebar) return;

  const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
  if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
    if (previous === "rail" && !sidebar.hidden) hideSidebar();
    const remembered = shared(sidebarWidthKey());
    resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    setShared("sidebar.collapsed", false);
  } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
    if (expanded(width)) setShared(sidebarWidthKey(), width);
    setShared("sidebar.collapsed", true);
    resizeSidebar(railWidth());
    showSidebar();
  }
}
