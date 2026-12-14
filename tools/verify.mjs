import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { files, modFolders } from './lib/fsx.mjs';
import { MOD_ID, loadRepoMods } from './lib/manifest.mjs';
import { findOldIds } from './lib/rename.mjs';
import { checkKit } from './sync-kit.mjs';

const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const exists = file => fs.existsSync(file);
const content = file => exists(file) && fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8').trim();
const required = (root, list, errors) => { for (const rel of list) if (!exists(path.join(root, rel))) errors.push(`Missing ${rel}`); };
function provenanceEntries(data) {
  const entries = data.mods ?? data;
  return Array.isArray(entries) ? entries.map(x => [x.id ?? x.folder, x]) : Object.entries(entries).filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value));
}
function upstreamValue(entry, key) {
  const u = entry.upstream ?? {};
  const variants = key === 'licence' ? ['licence', 'license', 'upstreamLicence', 'upstreamLicense', 'upstream_licence', 'upstream_license'] : ['copyright', 'upstreamCopyright', 'upstream_copyright'];
  return variants.some(k => typeof (u[k] ?? entry[k]) === 'string' && (u[k] ?? entry[k]).trim());
}
export function verify(root) {
  root = path.resolve(root);
  const checks = [], folders = modFolders(root), layout = 'herdr-plus';
  const check = (name, fn) => {
    let errors = [], notes = [];
    try { fn(errors, notes); } catch (e) { errors.push(e.message); }
    checks.push({ name, ok: errors.length === 0, message: [errors.length ? errors.join('; ') : 'OK', ...notes].join('; ') });
  };
  const provFile = path.join(root, 'provenance.json');
  let prov;
  try { prov = new Map(provenanceEntries(readJSON(provFile))); } catch { prov = new Map(); }
  check('structure', errors => {
    for (const id of folders) {
      const base = `${id}/mods/${id}`;
      required(root, [`${base}/mod.json`, `${id}/tests`, `${id}/README.md`, `${id}/RECIPE.md`, `${id}/LICENSE`, `${id}/NOTICE`], errors);
      if (exists(path.join(root, id, 'tests')) && !fs.statSync(path.join(root, id, 'tests')).isDirectory()) errors.push(`${id}: tests must be a directory`);
      if (!exists(path.join(root, base, 'main.js')) && !exists(path.join(root, base, 'link.js'))) errors.push(`${id}: missing main.js or link.js`);
      if (!exists(path.join(root, id, 'preview.png')) && !exists(path.join(root, id, 'preview.todo'))) errors.push(`${id}: missing preview`);
    }
    required(root, [`${layout}/layouts/herdr-plus.json`, ...['overlay.json', 'keys.json', 'settings.json', 'README.md', 'RECIPE.md', 'LICENSE', 'NOTICE'].map(x => `${layout}/${x}`)], errors);
    for (const [dir, regex] of [['baseline', /^main-.+\.json$/], ['fixtures', /^layout-.+\.golden\.json$/]]) {
      const p = path.join(root, layout, dir);
      if (!exists(p) || !fs.readdirSync(p).some(x => regex.test(x))) errors.push(`${layout}: missing ${dir} snapshot`);
    }
  });
  check('design', errors => {
    // One look: radii and borders come from shared/kit/ui-tokens.js. A line may opt out with a `design-ok: <reason>` comment.
    const rules = [
      [/\.rounded\(\s*-?[0-9.]+\s*\)/, 'use RADIUS.xs|sm|md|lg from _kit/ui-tokens.js, not a number'],
      [/\.border\(\s*(?!BORDER_WIDTH\b|1\s*\))[^)]*\)/, 'borders are 1 px: use stroke() from _kit/ui-tokens.js'],
      [/border_color\(\s*["'`]/, 'use a theme colour through stroke(), not a literal colour'],
    ];
    for (const id of folders) {
      const base = path.join(root, id, 'mods', id);
      for (const rel of files(base)) {
        if (!rel.endsWith('.js') || /(^|\/)(_kit|helper|node_modules)\//.test(rel.split(path.sep).join('/'))) continue;
        fs.readFileSync(path.join(base, rel), 'utf8').split('\n').forEach((line, i) => {
          if (/design-ok:/.test(line) || /^\s*\/\//.test(line)) return;
          for (const [re, why] of rules) if (re.test(line)) errors.push(`${id}/${rel}:${i + 1}: ${why}`);
        });
      }
    }
  });
  check('images', errors => {
    for (const id of [...folders, layout]) {
      const dir = path.join(root, id);
      const spec = path.join(dir, 'assets/banner.json');
      if (!exists(spec)) { errors.push(`${id}: missing assets/banner.json`); continue; }
      if (!exists(path.join(dir, 'assets/banner.png'))) errors.push(`${id}: missing assets/banner.png (run node tools/make-banners.mjs)`);
      for (const f of ['assets/banner.png', 'preview.png', 'screenshots/in-app.png']) {
        const file = path.join(dir, f);
        if (!exists(file)) continue;
        const buf = fs.readFileSync(file);
        if (buf.readUInt32BE(0) !== 0x89504e47) errors.push(`${id}/${f}: not a PNG`);
        else if (buf.length > 1_500_000) errors.push(`${id}/${f}: larger than 1.5 MB`);
      }
    }
  });
  check('naming', errors => {
    for (const id of folders) {
      if (!MOD_ID.test(id)) errors.push(`Invalid folder id: ${id}`);
      const dir = path.join(root, id, 'mods');
      if (exists(dir)) for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && e.name !== id) errors.push(`${id}: unexpected mod folder ${e.name}`);
      const file = path.join(dir, id, 'mod.json');
      if (exists(file)) { const data = readJSON(file); if (data.id !== undefined && data.id !== id) errors.push(`${id}: manifest id mismatch`); }
    }
  });
  check('provenance', errors => {
    if (!exists(provFile)) errors.push('Missing provenance.json');
    else { try { provenanceEntries(readJSON(provFile)); } catch (e) { errors.push(`Invalid provenance: ${e.message}`); } }
    const mapFile = path.join(root, 'tools/rename-map.json');
    const excluded = exists(mapFile) ? readJSON(mapFile).excluded ?? [] : [];
    for (const id of folders) {
      const entry = prov.get(id);
      if (!entry) { errors.push(`${id}: provenance missing`); continue; }
      if (['B', 'C'].includes(entry.class)) {
        if (!content(path.join(root, id, 'UPSTREAM.md'))) errors.push(`${id}: UPSTREAM.md missing or empty`);
        if (!upstreamValue(entry, 'licence') || !upstreamValue(entry, 'copyright')) errors.push(`${id}: upstream licence and copyright required`);
      }
    }
    const layoutEntry = exists(provFile) ? readJSON(provFile).layout : undefined;
    if (layoutEntry && ['B', 'C'].includes(layoutEntry.class)) {
      if (!content(path.join(root, layout, 'UPSTREAM.md'))) errors.push(`${layout}: UPSTREAM.md missing or empty`);
      if (!upstreamValue(layoutEntry, 'licence') || !upstreamValue(layoutEntry, 'copyright')) errors.push(`${layout}: upstream licence and copyright required`);
    }
    for (const [id, entry] of prov) if (excluded.includes(id) || excluded.includes(entry.id) || excluded.includes(entry.oldId) || entry.class === 'excluded') errors.push(`Excluded provenance entry: ${id}`);
    for (const id of excluded) if (exists(path.join(root, id))) errors.push(`Excluded folder: ${id}`);
  });
  check('manifests', () => { loadRepoMods(root); });
  check('entry points', errors => {
    for (const id of folders) {
      const file = path.join(root, id, 'mods', id, 'mod.json');
      if (!exists(file)) continue;
      const m = readJSON(file), role = m.plus?.role;
      if (!['panel', 'chrome', 'handler'].includes(role)) errors.push(`${id}: invalid or missing plus.role`);
      else if (role === 'panel' && !(m.palette && (Array.isArray(m.palette) ? m.palette.length : Object.keys(m.palette).length)) && !Object.keys(m.plus?.keys ?? {}).length && !m.overlay) errors.push(`${id}: panel has no palette, plus.keys or overlay entry point`);
    }
  });
  check('old ids', errors => {
    const mapFile = path.join(root, 'tools/rename-map.json');
    const map = readJSON(exists(mapFile) ? mapFile : new URL('./rename-map.json', import.meta.url));
    const allowFile = path.join(root, 'tools/rename-allow.json');
    const allowlist = exists(allowFile) ? readJSON(allowFile) : [];
    if (!Array.isArray(allowlist)) throw new Error('rename-allow.json must be an array');
    const layoutFile = path.join(root, layout, 'layouts', `${layout}.json`);
    const nodeIds = new Set();
    try { if (exists(layoutFile)) JSON.stringify(readJSON(layoutFile), (k, v) => { if (k === 'id' && typeof v === 'string') nodeIds.add(v); return v; }); } catch {}
    for (const id of folders) for (const rel of files(path.join(root, id))) {
      const file = path.join(root, id, rel);
      if (!fs.lstatSync(file).isFile()) continue;
      const data = fs.readFileSync(file);
      if (data.includes(0)) continue;
      let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { continue; }
      const full = `${id}/${rel.split(path.sep).join('/')}`;
      for (const hit of findOldIds(text, map, { kind: rel.endsWith('.json') ? 'json' : 'text', file: full, allowlist })) if (!(rel.endsWith('.md') && nodeIds.has(hit.token))) errors.push(`${full}:${text.slice(0, hit.index).split('\n').length}: ${hit.token}`);
    }
  });
  check('change notices', errors => {
    for (const id of folders) {
      if (!['B', 'C'].includes(prov.get(id)?.class)) continue;
      const walk = dir => exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (['_kit', 'node_modules'].includes(e.name) ? [] : walk(path.join(dir, e.name))) : /\.(?:js|mjs|py)$/.test(e.name) ? [path.join(dir, e.name)] : []) : [];
      for (const file of walk(path.join(root, id, 'mods', id))) if (!fs.readFileSync(file, 'utf8').slice(0, 400).includes('Modified by')) errors.push(`${path.relative(root, file)}: missing change notice`);
    }
  });
  check('asset paths', (errors, notes) => {
    const shipped = new Set(readJSON(new URL('./shipped-mods.json', import.meta.url))), seen = new Set(), optionalSeen = new Set();
    const optionalFile = new URL('./optional-mods.json', import.meta.url), allowFile = new URL('./verify-allow.json', import.meta.url);
    const optional = new Set(exists(optionalFile) ? readJSON(optionalFile) : []), allowed = exists(allowFile) ? readJSON(allowFile) : [];
    const walk = dir => exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (['_kit', 'node_modules'].includes(e.name) ? [] : walk(path.join(dir, e.name))) : /\.(?:js|mjs|py|json)$/.test(e.name) ? [path.join(dir, e.name)] : []) : [];
    for (const id of folders) for (const file of walk(path.join(root, id, 'mods', id))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\bmods\/([a-z0-9-]+)(?=\/|["'`\s?#),;}]|$)/g)) {
        const dep = m[1];
        const rel = path.relative(root, file).split(path.sep).join('/');
        if (shipped.has(dep)) seen.add(dep);
        else if (optional.has(dep)) optionalSeen.add(dep);
        else if (allowed.some(x => x.file === rel && x.dep === dep)) continue;
        else if (!folders.includes(dep)) errors.push(`${path.relative(root, file)}: depends on mods/${dep} which is not part of this repo`);
      }
      for (const m of text.matchAll(/mods\/(herdr-plus-[a-z0-9-]+)\/([A-Za-z0-9_.\/-]+\.(?:svg|png|js|mjs|py|json|mp3|gz))/g)) {
        if (!exists(path.join(root, m[1], 'mods', m[1], m[2]))) errors.push(`${path.relative(root, file)}: ${m[0]} does not exist`);
      }
    }
    for (const id of [...seen].sort()) notes.push(`shipped mods/${id}`);
    for (const id of [...optionalSeen].sort()) notes.push(`optional integration mods/${id} (used only when installed)`);
  });
  check('documentation', errors => {
    for (const id of [...folders, layout]) {
      if (!content(path.join(root, id, 'README.md'))) errors.push(`${id}: README.md is empty or missing`);
      const f = path.join(root, id, 'RECIPE.md');
      if (!content(f)) { errors.push(`${id}: RECIPE.md is empty or missing`); continue; }
      const text = fs.readFileSync(f, 'utf8');
      for (const heading of ['What you see', 'How it behaves', 'Built from', 'Watch out', 'Done when']) if (!new RegExp(`^#{1,6}\\s+${heading}\\s*#*\\s*$`, 'im').test(text)) errors.push(`${id}: missing heading ${heading}`);
    }
  });
  check('kit drift', errors => { errors.push(...checkKit(root)); });
  check('forbidden artifacts', errors => {
    function walk(dir, rel = '') {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = path.join(rel, e.name), full = path.join(dir, e.name);
        if (!rel && e.name === '.git') continue;
        if ((e.isDirectory() && ['node_modules', '__pycache__'].includes(e.name)) || /(?:\.orig|\.bak)$/.test(e.name) || /^\.cache-.*\.json$/.test(e.name) || ['gpui-kit.d.ts', 'jsconfig.json'].includes(e.name)) errors.push(`Forbidden: ${r}`);
        if (e.isDirectory()) walk(full, r);
        else if (e.isFile() && fs.statSync(full).size > 5 * 1024 * 1024) errors.push(`File exceeds 5 MiB: ${r}`);
      }
    }
    walk(root);
  });
  check('git metadata', errors => {
    const gitRoot = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
    if (gitRoot.status !== 0 || fs.realpathSync(gitRoot.stdout.trim()) !== fs.realpathSync(root)) return;
    const log = spawnSync('git', ['log', '--all', '--format=%an %ae %cn %ce'], { cwd: root, encoding: 'utf8' });
    if (log.error || log.status !== 0) { errors.push(`git log failed: ${log.error?.message ?? log.stderr}`); return; }
    const termsFile = process.env.HERDR_PLUS_SCRUB_TERMS;
    const terms = termsFile ? fs.readFileSync(termsFile, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#')) : [];
    const allowedEmail = /^(?:[0-9]+\+)?[A-Za-z0-9-]+@users\.noreply\.github\.com$|^[^@\s]+@example\.(?:com|test)$/;
    const emails = [...new Set(log.stdout.split('\n').flatMap(line => line.trim().split(/\s+/).filter(token => token.includes('@'))))];
    for (const email of emails) if (!allowedEmail.test(email)) errors.push('Commit identity is not a GitHub noreply address');
    if (terms.some(x => log.stdout.toLowerCase().includes(x.toLowerCase()))) errors.push('Forbidden term found in commit identities');
  });
  check('licensing', errors => {
    const baselines = path.join(root, 'baselines');
    const dirs = [...folders, layout, ...(exists(baselines) ? fs.readdirSync(baselines, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => `baselines/${x.name}`) : [])];
    for (const id of dirs) for (const f of ['LICENSE', 'NOTICE']) if (!content(path.join(root, id, f))) errors.push(`${id}: missing or empty ${f}`);
    for (const id of dirs.filter(x => x.startsWith('baselines/'))) if (!content(path.join(root, id, 'UPSTREAM.md'))) errors.push(`${id}: missing or empty UPSTREAM.md`);
  });
  return { ok: checks.every(x => x.ok), checks };
}
function main(args) {
  let root = process.cwd(), json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) root = args[++i];
    else if (args[i] === '--json') json = true;
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  const result = verify(root);
  if (json) console.log(JSON.stringify(result, null, 2));
  else for (const c of result.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.message}`);
  if (!result.ok) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
