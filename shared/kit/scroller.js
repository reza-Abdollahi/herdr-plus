// Virtualized scroller: renders only visible rows while keeping real elements
// (hover, click, drag, buttons) and supporting vertical and horizontal scrolling.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

const BAR = 6;

export class Scroller {
  constructor(id) {
    this.id = id;
    this.top = 0;
    this.height = 0;
    this.width = 0;
    this.left = 0;
    this.contentWidth = 0;
    this.sizes = null;
    this.offsets = [0];
    this.dragging = null;
    this.pending = null;
  }

  measure(list) {
    const offsets = new Array(list.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < list.length; i++) offsets[i + 1] = offsets[i] + list[i];
    this.sizes = list;
    this.offsets = offsets;
    this.clamp();
  }

  total() {
    return this.offsets[this.offsets.length - 1];
  }

  clamp() {
    this.left = Math.max(0, Math.min(this.left, Math.max(0, this.contentWidth - this.width)));
    this.top = Math.max(0, Math.min(this.top, Math.max(0, this.total() - this.height)));
  }

  indexAt(y) {
    const at = this.top + y;
    let lo = 0;
    let hi = (this.sizes?.length ?? 0) - 1;
    if (hi < 0 || at < 0 || at >= this.total()) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  reveal(i, { center = false, margin = 0 } = {}) {
    this.pending = { i, center, margin };
  }

  apply({ i, center, margin }) {
    if (!this.sizes || i < 0 || i >= this.sizes.length) return;
    const a = this.offsets[i];
    const b = this.offsets[i + 1];
    if (center) this.top = a - (this.height - (b - a)) / 2;
    else if (a - margin < this.top) this.top = a - margin;
    else if (b + margin > this.top + this.height) this.top = b + margin - this.height;
    this.clamp();
  }

  view(t, render) {
    if (this.pending && this.height) {
      const p = this.pending;
      this.pending = null;
      this.apply(p);
    }
    const n = this.sizes?.length ?? 0;
    let start = Math.max(0, this.indexAt(0));
    let end = start;
    while (end < n && this.offsets[end] < this.top + this.height + 1) end++;
    if (!this.height) end = Math.min(n, 60);
    const items = [];
    for (let i = start; i < end; i++) items.push(render(i));
    const total = this.total();
    const over = total > this.height + 1 && this.height > 0;
    const thumb = over ? Math.max(24, (this.height * this.height) / total) : 0;
    const thumbTop = over ? ((this.height - thumb) * this.top) / Math.max(1, total - this.height) : 0;
    const hScroll = this.contentWidth > this.width && this.width > 0;
    return div()
      .id(this.id)
      .relative()
      .flex_1()
      .min_h(0)
      .w_full()
      .overflow_hidden()
      .on_size_change((size, cx) => {
        if (size.height === this.height && size.width === this.width) return;
        this.height = size.height;
        this.width = size.width;
        this.clamp();
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        const before = [this.top, this.left];
        let { x, y } = e.delta;
        if (e.modifiers?.shift && !x) { x = y; y = 0; }
        if (Math.abs(x) > Math.abs(y)) y = 0;
        else x = 0;
        this.top -= y;
        this.left -= x;
        this.clamp();
        if (this.top !== before[0] || this.left !== before[1]) cx.notify();
      })
      .on_mouse_move((e, cx) => {
        if (!this.dragging) return;
        const d = this.dragging;
        this.top = d.top + ((e.position.y - d.y) * Math.max(0, total - this.height)) / Math.max(1, this.height - thumb);
        this.clamp();
        cx.notify();
      })
      .on_mouse_up("left", () => { this.dragging = null; })
      .child(
        (hScroll
          ? v_flex().absolute().left(-this.left).w(this.contentWidth)
          : v_flex().absolute().left(0).right(0)
        ).top(this.offsets[start] - this.top).children(items),
      )
      .when(over, (e) =>
        e.child(
          div()
            .id(`${this.id}-thumb`)
            .absolute()
            .right(1)
            .w(BAR)
            .top(thumbTop)
            .h(thumb)
            .rounded(3)
            .bg(t.border)
            .hover((s) => s.bg(t.input ?? t.muted))
            .on_mouse_down("left", (ev, cx) => {
              this.dragging = { y: ev.position.y, top: this.top };
              cx.stop_propagation();
            }),
        ),
      );
  }
}
