import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { temp, run } from './fixtures/repo.mjs';
import { buildBannerHtml, buildGalleryPreviewHtml, pngSize, originLine } from '../make-banners.mjs';

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  return out;
}
function png(w, h, extra = []) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), ...extra, chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const spec = (over = {}) => ({
  title: 'Demo', kind: 'panel', promise: 'Does a thing.', icon: 'icon.svg',
  facts: [{ head: 'A', text: 'a' }, { head: 'B', text: 'b' }, { head: 'C', text: 'c' }],
  shot: { crop: { x: 0, y: 0, w: 800, h: 500 }, callouts: [{ n: 1, x: 0.5, y: 0.5, text: 'Here', side: 'below' }] },
  ...over,
});

test('banner html carries the title, callouts and escapes text', () => {
  const root = temp();
  fs.writeFileSync(`${root}/icon.svg`, '<svg viewBox="0 0 1 1"><path d="M0 0" stroke="red"/></svg>');
  const html = buildBannerHtml({ id: 'herdr-plus-demo', spec: spec({ title: 'A <b> & C' }), prov: {}, folderRoot: root, css: '', png: png(800, 500) });
  assert.match(html, /A &lt;b&gt; &amp; C/);
  assert.match(html, /class="dot"/);
  assert.match(html, /translateX\(-50%\)/);
  assert.match(html, /currentColor/);
  assert.equal(pngSize(png(800, 500)).w, 800);
});

test('gallery preview letterboxes the full banner into a 16:10 tile', () => {
  const html = buildGalleryPreviewHtml(png(1600, 640));
  assert.match(html, /html, body \{ width: 1600px; height: 1000px;/);
  assert.match(html, /left: 0px; top: 180px; width: 1600px; height: 640px/);
  assert.match(html, /data:image\/png;base64,/);
});

test('banner rejects a crop outside the screenshot and a wrong number of facts', () => {
  const root = temp();
  fs.writeFileSync(`${root}/icon.svg`, '<svg viewBox="0 0 1 1"/>');
  const base = { id: 'x', prov: {}, folderRoot: root, css: '', png: png(800, 500) };
  assert.throws(() => buildBannerHtml({ ...base, spec: spec({ shot: { crop: { x: 100, y: 0, w: 800, h: 500 } } }) }), /crop outside/);
  assert.throws(() => buildBannerHtml({ ...base, spec: spec({ facts: [{ head: 'A', text: 'a' }] }) }), /three facts/);
  assert.match(buildBannerHtml({ ...base, spec: spec({ shot: { art: 'icon' } }), png: null }), /shot art/);
});

test('origin line names the upstream for derived folders', () => {
  assert.match(originLine({ mods: { a: { upstream: { repo: 'o/r', license: 'MIT' } } } }, 'a'), /o\/r · MIT/);
  assert.match(originLine({ mods: {} }, 'b'), /Original work/);
});

test('scrub ignores compressed pixels but reads PNG text chunks', () => {
  const root = temp();
  fs.writeFileSync(`${root}/terms`, 'ACME-SECRET\n');
  fs.writeFileSync(`${root}/ok.png`, png(64, 64));
  assert.equal(run('scrub.mjs', '--root', root, '--terms', `${root}/terms`).status, 0);
  fs.writeFileSync(`${root}/bad.png`, png(64, 64, [chunk('tEXt', Buffer.from('Comment\0made for ACME-SECRET corp'))]));
  const result = run('scrub.mjs', '--root', root, '--terms', `${root}/terms`);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /bad\.png/);
});
