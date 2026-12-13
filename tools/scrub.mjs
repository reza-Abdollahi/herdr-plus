import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { files } from './lib/fsx.mjs';

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const safeUsers = new Set(['test', 'tester', 'you', 'dev', 'user', 'ubuntu', 'herdr', '<test-user>', 'runner']);
function rules(terms) {
  return [
    ...terms.map(term => ({ re: new RegExp(/^[A-Za-z0-9_-]+$/.test(term) ? `(?<![A-Za-z0-9_])${escape(term)}(?![A-Za-z0-9_])` : escape(term), 'gi') })),
    { re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, skip: s => /@(?:users\.noreply\.github\.com|example\.(?:com|test))$/i.test(s) },
    { re: /\/(?:Users|home)\/([^/\s"'`]+|<test-user>)/g, skip: s => safeUsers.has(s.split('/')[2].toLowerCase()) },
    { re: /dev\.azure\.com/gi },
    { re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g },
    { re: /\b(?:ghp_|gho_|github_pat_)[A-Za-z0-9_]+/g },
    { re: /\bBearer\s+[A-Za-z0-9._~+\/-]{40,}={0,2}/gi },
    { re: /\bpassword\s*[:=]\s*["'][^"'\r\n]{6,}/gi },
  ];
}
function scan(text, label, patterns) {
  const hits = [];
  for (const { re, skip } of patterns) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (skip?.(m[0])) continue;
      const line = text.slice(0, m.index).split('\n').length;
      hits.push({ label, line, index: m.index, masked: `${m[0].slice(0, 3)}***` });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}
const isPng = (data) => data.length > 8 && data.readUInt32BE(0) === 0x89504e47;
// Compressed pixel data (IDAT) is random bytes: scan only the other chunks (text chunks, profiles). Pixels need a human look (docs/previews.md).
function pngMetadata(data) {
  const parts = [];
  for (let i = 8; i + 8 <= data.length;) {
    const len = data.readUInt32BE(i), type = data.toString('latin1', i + 4, i + 8);
    if (type !== 'IDAT') parts.push(data.subarray(i + 8, Math.min(i + 8 + len, data.length)));
    i += 12 + len;
  }
  return Buffer.concat(parts);
}
export function scrub(root, { termsFile, history = false } = {}) {
  const terms = termsFile ? fs.readFileSync(termsFile, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#')) : [];
  const patterns = rules(terms), hits = [], allowFile = path.join(root, 'scrub-allow.json');
  const allow = fs.existsSync(allowFile) ? JSON.parse(fs.readFileSync(allowFile, 'utf8')) : {};
  for (const rel of files(root, { skipDirs: ['.git'] })) {
    if (rel === '.git' || rel.startsWith(`.git${path.sep}`) || (termsFile && path.resolve(root, rel) === path.resolve(termsFile))) continue;
    const file = path.join(root, rel);
    if (!fs.lstatSync(file).isFile()) continue;
    const data = fs.readFileSync(file);
    if (Object.hasOwn(allow, crypto.createHash('sha256').update(data).digest('hex'))) continue;
    let text;
    try {
      if (isPng(data)) { text = (pngMetadata(data).toString('latin1').match(/[\x20-\x7e]{6,}/g) || []).join('\n'); hits.push(...scan(text, rel, patterns)); continue; }
      if (data.includes(0)) throw new Error('binary');
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      text = (data.toString('latin1').match(/[\x20-\x7e]{6,}/g) || []).join('\n');
    }
    hits.push(...scan(text, rel, patterns));
  }
  if (history) {
    const git = spawnSync('git', ['log', '-p', '--all', '--format=fuller'], { cwd: root, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    if (git.error) throw git.error;
    if (git.status !== 0 && !/does not have any commits yet/i.test(git.stderr)) throw new Error(`git log failed: ${git.stderr.trim()}`);
    hits.push(...scan(git.stdout, 'git-history', patterns));
  }
  return hits;
}
function main(args) {
  let root = process.cwd(), termsFile = process.env.HERDR_PLUS_SCRUB_TERMS, history = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) root = path.resolve(args[++i]);
    else if (args[i] === '--terms' && args[i + 1]) termsFile = path.resolve(args[++i]);
    else if (args[i] === '--history') history = true;
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  const hits = scrub(root, { termsFile, history });
  for (const hit of hits) console.log(`${hit.label}:${hit.line}: ${hit.masked}`);
  if (hits.length) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
