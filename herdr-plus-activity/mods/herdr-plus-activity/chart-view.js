export const MAX_ZOOM = 8;
export const INLINE_MIN_ZOOM = 0.5;
export const VIEWER_MIN_ZOOM = 0.25;
export const DEFAULT_VIEW = Object.freeze({ scale: 1, x: 0, y: 0 });
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function fitChart({ width, height }, ratio) {
  const chartWidth = Math.min(width, height / ratio);
  return { width, height, chartWidth, chartHeight: chartWidth * ratio };
}

const inset = (frame, content) => Math.max(0, (frame - content) / 2);

export function panChart(view, x, y, { width, height, chartWidth = width, chartHeight = height }) {
  return {
    scale: view.scale,
    x: clamp(x, 0, Math.max(0, chartWidth * view.scale - width)),
    y: clamp(y, 0, Math.max(0, chartHeight * view.scale - height)),
  };
}

export function zoomChart(view, factor, size, anchor = null, minZoom = 1) {
  const scale = clamp(view.scale * factor, minZoom, MAX_ZOOM);
  if (scale === view.scale) return view;
  if (scale === 1) return DEFAULT_VIEW;
  const { width, height, chartWidth = width, chartHeight = height } = size;
  const x = clamp(anchor?.x ?? width / 2, 0, width);
  const y = clamp(anchor?.y ?? height / 2, 0, height);
  const ratio = scale / view.scale;
  return panChart({ scale },
    (view.x + x - inset(width, chartWidth * view.scale)) * ratio - x + inset(width, chartWidth * scale),
    (view.y + y - inset(height, chartHeight * view.scale)) * ratio - y + inset(height, chartHeight * scale), size);
}

export function resizeChartView(view, from, to) {
  const { scale, x, y } = panChart(view, view.x, view.y, from);
  const oldWidth = (from.chartWidth ?? from.width) * scale;
  const oldHeight = (from.chartHeight ?? from.height) * scale;
  const centerX = (x + from.width / 2 - inset(from.width, oldWidth)) / oldWidth;
  const centerY = (y + from.height / 2 - inset(from.height, oldHeight)) / oldHeight;
  return panChart({ scale }, centerX * (to.chartWidth ?? to.width) * scale - to.width / 2,
    centerY * (to.chartHeight ?? to.height) * scale - to.height / 2, to);
}

// Use explicit line breaks: paths and filenames often have no spaces for native
// word wrapping. Keep every character, and never bake ellipses into the label.
export function tileLabel(label, width, height, idealFont) {
  const chars = Array.from(label);
  const wrap = (font) => {
    const lines = [];
    let line = "", used = 0;
    for (const char of chars) {
      const advance = font * (/[^\x00-\x7f]/.test(char) ? 1 : 0.7);
      if (line && used + advance > width) { lines.push(line); line = ""; used = 0; }
      line += char;
      used += advance;
    }
    if (line) lines.push(line);
    return lines;
  };
  for (let font = idealFont; font >= 11; font--) {
    const lines = wrap(font);
    if (lines.length * Math.ceil(font * 1.35) <= height) return { text: lines.join("\n"), font };
  }
  return { text: wrap(11).join("\n"), font: 11 };
}

export function visibleTiles(regions, view, size) {
  const width = (size.chartWidth ?? size.width) * view.scale;
  const height = (size.chartHeight ?? size.height) * view.scale;
  const left = inset(size.width, width) - view.x;
  const top = inset(size.height, height) - view.y;
  return regions.flatMap((tile, id) => {
    const w = tile.w * width;
    const h = tile.h * height;
    const x = tile.x * width + left;
    const y = tile.y * height + top;
    return x >= size.width || y >= size.height || x + w <= 0 || y + h <= 0
      ? [] : [{ ...tile, id, x, y, w, h }];
  });
}
