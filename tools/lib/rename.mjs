import fs from 'node:fs';
import path from 'node:path';

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const boundary = '[A-Za-z0-9_-]';

function glob(pattern, file) {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      if (pattern[i + 1] === '*') { i++; if (pattern[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*'; }
      else out += '[^/]*';
    } else if (pattern[i] === '?') out += '[^/]';
    else out += escape(pattern[i]);
  }
  return new RegExp(out + '$').test(file.replaceAll('\\', '/'));
}

function occurrences(text, map, options = {}) {
  const matches = [];
  let allowlist = options.allowlist;
  if (!allowlist && options.root && options.file) {
    const file = path.join(options.root, 'tools/rename-allow.json');
    if (fs.existsSync(file)) allowlist = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const file = options.root && options.file && path.isAbsolute(options.file) ? path.relative(options.root, options.file) : options.file;
  const ids = { ...map.mods, ...map.private };
  const all = Object.entries({ ...ids, ...map.sharedKeys }).sort((a, b) => b[0].length - a[0].length);
  let json = options.kind === 'json';
  if (!options.kind) { try { JSON.parse(text); json = true; } catch {} }
  const add = (re, token, replacement, group = 1) => {
    for (const match of text.matchAll(re)) {
      const pos = match.index + match[0].indexOf(match[group]);
      if (allowlist?.some(x => x.token === token && glob(x.file, file ?? ''))) continue;
      if (!matches.some(m => pos < m.end && pos + token.length > m.index)) matches.push({ token, replacement, index: pos, end: pos + token.length });
    }
  };
  for (const [old, replacement] of all) {
    if (old === replacement) continue;
    const e = escape(old);
    if (Object.hasOwn(map.sharedKeys ?? {}, old)) {
      add(new RegExp(`(?<![A-Za-z0-9_.-])(${e})(?![A-Za-z0-9_.-])`, 'g'), old, replacement);
      continue;
    }
    add(new RegExp('(?<=["\'`])(' + e + ')(?=\\.[A-Za-z][A-Za-z0-9_-]*[:"\'`])', 'g'), old, replacement);
    add(new RegExp(`(?<!${boundary})mods/(${e})(?=/)`, 'g'), old, replacement);
    add(new RegExp(`(?<!${boundary})(?:mods|data)/(${e})(?![A-Za-z0-9_.-])`, 'g'), old, replacement);
    add(new RegExp(`(?<!${boundary})mod\\.open:(${e})(?!${boundary})`, 'g'), old, replacement);
    add(new RegExp(`\\bfrom\\s*["']\\.\\./(${e})(?=/)`, 'g'), old, replacement);
    add(new RegExp(`["']mod["']\\s*:\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`\\b(?:mod|MOD|MOD_ID|modName|mod_id)\\s*[:=]\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`(?<=["'])mod:(${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`\\.mod\\s*[!=]==?\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`\\b(?:loadSettings|openOverlay|mod_open)\\(\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`/\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`["']data["']\\s*,\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`["'](${e})["']\\s*:\\s*["']mods/`, 'g'), old, replacement);
    add(new RegExp('"name"\\s*:\\s*"(' + e + ')(?=")', 'g'), old, replacement);
    add(new RegExp('`(' + e + ')(?=`)', 'g'), old, replacement);
    add(new RegExp(`\\.mod\\s*,\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`["']mod\\.open["']\\s*,\\s*\\{\\s*name\\s*:\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`\\bisModVisible\\([^)]*?["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`\\bmodId\\s*=\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
    add(new RegExp(`MODS_DIR,\\s*["'](${e})(?=["'])`, 'g'), old, replacement);
  }
  return matches.sort((a, b) => a.index - b.index);
}

/** Quoted bare occurrences of old ids that no rule rewrites; review by hand (they may be layout node ids or data words). */
export function findBareOldIds(text, map) {
  const ids = Object.keys({ ...map.mods, ...map.private });
  const found = [];
  for (const old of ids) {
    for (const m of text.matchAll(new RegExp('(?<=["\'`])(' + escape(old) + ')(?=["\'`])', 'g'))) found.push({ token: old, index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

export function findOldIds(text, map, options = {}) { return occurrences(text, map, options); }
export function rewrite(text, map, options = {}) {
  const found = occurrences(text, map, options);
  for (const m of found.reverse()) text = text.slice(0, m.index) + m.replacement + text.slice(m.end);
  return text;
}

