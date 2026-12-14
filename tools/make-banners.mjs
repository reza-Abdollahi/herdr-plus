#!/usr/bin/env node
// Builds assets/banner.html, banner.png, and the 16:10 gallery preview.png for every installable folder with a banner spec.
//   node tools/make-banners.mjs [--root <repo>] [--only <folder>] [--no-render] [--chrome <path>]
// banner.json: { title, kind, promise, icon, facts: [{icon?, head, text} x3], shot: { file, crop: {x,y,w,h}, callouts: [{n, x, y, text, side?}] } }
// shot: { art: "icon" } draws a large icon instead of a screenshot (for panels that have no honest screenshot yet).
// x and y of a callout are fractions (0..1) of the cropped screenshot. The design lives in shared/banner/banner.css.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { guardedPath } from "./lib/guard.mjs";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const FRAME = { w: 820, h: 520 };
const GALLERY = { w: 1600, h: 1000, bannerH: 640 };
const KINDS = { panel: "Panel", chrome: "Window chrome", overlay: "Dialog", handler: "Link handler", layout: "Layout", status: "Status bar" };

export function pngSize(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

export function originLine(prov, id) {
  const e = id === "herdr-plus" ? prov.layout : prov.mods?.[id];
  if (!e?.upstream) return "Original work · Apache-2.0";
  const u = e.upstream;
  return `Derived from ${u.repo} · ${u.license}`;
}

function inlineIcon(folderRoot, rel) {
  if (!rel) return "";
  const file = path.join(folderRoot, rel);
  if (!fs.existsSync(file)) throw new Error(`icon not found: ${rel}`);
  let svg = fs.readFileSync(file, "utf8").replace(/<\?xml[^>]*>/, "").trim();
  svg = svg.replace(/(fill|stroke)="(?!none|currentColor)[^"]*"/g, '$1="currentColor"');
  if (!/currentColor/.test(svg)) svg = svg.replace("<svg", '<svg fill="currentColor"');
  return svg;
}

export function buildBannerHtml({ id, spec, prov, folderRoot, css, png }) {
  for (const k of ["title", "kind", "promise", "icon", "facts", "shot"]) if (!spec[k]) throw new Error(`${id}: banner.json needs ${k}`);
  if (!KINDS[spec.kind]) throw new Error(`${id}: unknown kind ${spec.kind}`);
  if (spec.facts.length !== 3) throw new Error(`${id}: exactly three facts`);
  const facts = spec.facts.map((f) => `<div class="fact"><div class="tile">${inlineIcon(folderRoot, f.icon ?? spec.icon)}</div><div><b>${esc(f.head)}</b><span>${esc(f.text)}</span></div></div>`).join("");
  const head = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(spec.title)} — herdr++</title><style>${css}</style></head><body>
<div class="banner"><div class="left">
<div class="chips"><span class="chip kind">${esc(KINDS[spec.kind])}</span><span class="chip">herdr++</span></div>
<h1>${esc(spec.title)}</h1><p class="promise">${esc(spec.promise)}</p>
<div class="facts">${facts}</div>
<div class="foot"><code>${esc(id)}</code><span>${esc(originLine(prov, id))}</span></div>
</div>`;
  if (spec.shot.art === "icon") return `${head}<div class="right"><div class="shot art">${inlineIcon(folderRoot, spec.icon)}</div></div></div></body></html>\n`;
  const { w: sw, h: sh } = pngSize(png);
  const c = spec.shot.crop ?? { x: 0, y: 0, w: sw, h: sh };
  if (c.x < 0 || c.y < 0 || c.x + c.w > sw || c.y + c.h > sh) throw new Error(`${id}: crop outside the screenshot (${sw}x${sh})`);
  const scale = Math.max(FRAME.w / c.w, FRAME.h / c.h);
  const bgW = sw * scale, bgX = -c.x * scale - (c.w * scale - FRAME.w) / 2, bgY = -c.y * scale - (c.h * scale - FRAME.h) / 2;
  const callouts = (spec.shot.callouts ?? []).map((k) => {
    const px = ((k.x * c.w * scale) - (c.w * scale - FRAME.w) / 2), py = ((k.y * c.h * scale) - (c.h * scale - FRAME.h) / 2);
    const side = k.side ?? "right";
    const place = side === "below" ? `left:${px.toFixed(1)}px;top:${(py + 30).toFixed(1)}px;transform:translateX(-50%)`
      : `${side === "left" ? `right:${(FRAME.w - px + 30).toFixed(1)}px` : `left:${(px + 30).toFixed(1)}px`};top:${(py - 17).toFixed(1)}px`;
    return `<div class="dot" style="left:${px.toFixed(1)}px;top:${py.toFixed(1)}px">${esc(k.n)}</div><div class="label" style="${place}">${esc(k.text)}</div>`;
  }).join("");
  return `${head}<div class="right"><div class="shot" style="background-image:url(data:image/png;base64,${png.toString("base64")});background-size:${bgW.toFixed(1)}px auto;background-position:${bgX.toFixed(1)}px ${bgY.toFixed(1)}px">${callouts}</div></div></div></body></html>\n`;
}

export function buildGalleryPreviewHtml(png) {
  const { w, h } = pngSize(png);
  const scale = Math.min(GALLERY.w / w, GALLERY.bannerH / h);
  const width = w * scale, height = h * scale;
  const left = (GALLERY.w - width) / 2, top = (GALLERY.h - height) / 2;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${GALLERY.w}px; height: ${GALLERY.h}px; overflow: hidden; background: #0b0c0e; }
img { position: absolute; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px; display: block; }
</style></head><body><img alt="" src="data:image/png;base64,${png.toString("base64")}"></body></html>\n`;
}

export function findChrome(explicit) {
  const candidates = [explicit, process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

export function render(chrome, htmlFile, pngFile, size = { w: 1600, h: 640 }) {
  const r = spawnSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2", `--window-size=${size.w},${size.h}`, `--screenshot=${pngFile}`, `file://${htmlFile}`], { encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0 || !fs.existsSync(pngFile)) throw new Error(`render failed: ${r.stderr?.slice(0, 300)}`);
}

function renderGalleryPreview(chrome, root, id, bannerFile) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-plus-gallery-"));
  const htmlFile = path.join(temp, "gallery.html");
  try {
    fs.writeFileSync(htmlFile, buildGalleryPreviewHtml(fs.readFileSync(bannerFile)));
    render(chrome, htmlFile, guardedPath(root, `${id}/preview.png`), { w: GALLERY.w, h: GALLERY.h });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function main(args) {
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
  const root = path.resolve(opt("--root", path.join(path.dirname(new URL(import.meta.url).pathname), "..")));
  const only = opt("--only");
  const css = fs.readFileSync(path.join(root, "shared/banner/banner.css"), "utf8");
  const prov = JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8"));
  const chrome = args.includes("--no-render") ? null : findChrome(opt("--chrome"));
  if (!args.includes("--no-render") && !chrome) throw new Error("No Chrome/Chromium found; pass --chrome or --no-render");
  let n = 0;
  for (const id of fs.readdirSync(root).filter((d) => d === "herdr-plus" || d.startsWith("herdr-plus-")).sort()) {
    if (only && only !== id) continue;
    const folder = path.join(root, id);
    const specFile = path.join(folder, "assets/banner.json");
    if (!fs.existsSync(specFile)) continue;
    const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
    const shotFile = path.join(folder, spec.shot?.file ?? "preview.png");
    const art = spec.shot?.art === "icon";
    if (!art && !fs.existsSync(shotFile)) throw new Error(`${id}: ${spec.shot?.file ?? "preview.png"} missing`);
    const html = buildBannerHtml({ id, spec, prov, folderRoot: folder, css, png: art ? null : fs.readFileSync(shotFile) });
    const htmlFile = guardedPath(root, `${id}/assets/banner.html`);
    fs.mkdirSync(path.dirname(htmlFile), { recursive: true });
    fs.writeFileSync(htmlFile, html);
    if (chrome) {
      const bannerFile = guardedPath(root, `${id}/assets/banner.png`);
      render(chrome, htmlFile, bannerFile);
      renderGalleryPreview(chrome, root, id, bannerFile);
    }
    n++; console.log(`${id}: banner ${chrome ? "rendered" : "html only"}`);
  }
  if (!n) console.log("no banner.json found");
}
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
}
