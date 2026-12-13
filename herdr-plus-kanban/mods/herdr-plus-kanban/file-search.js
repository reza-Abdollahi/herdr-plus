// Based on quick-open/search.js. Herdr loads each mod's modules from its own
// directory. Kanban keeps the same matching rules within the chosen task folder.
// It only reads the filesystem. Results and skipped paths are JSON encoded.
export const SEARCH = String.raw`
import json, os, sys, time

root, query = sys.argv[1:3]
root = os.path.abspath(os.path.expanduser(root or '~'))
query = query.strip()
result = {'root': root, 'files': [], 'folders': [], 'file_matches': {}, 'limited': False, 'unreadable': 0}
if not query:
    print(json.dumps(result))
    sys.exit(0)

expanded = os.path.expanduser(query)
absolute = os.path.isabs(expanded)
anchored = absolute or query.startswith('./') or query.startswith('../')
candidate = os.path.normpath(expanded if absolute else os.path.join(root, expanded))
folder_only = query.endswith('/')
try:
    within_root = os.path.commonpath((root, candidate)) == root
except ValueError:
    within_root = False
if not within_root or '.git' in os.path.relpath(candidate, root).casefold().split(os.sep):
    result['error'] = 'Choose a task folder that contains this path.'
    print(json.dumps(result))
    sys.exit(0)
if '/' in query and os.path.isdir(os.path.dirname(candidate)):
    anchored = True
seen = set()
file_ranks = {}
def add(path, folder=False, match=None):
    path = os.path.abspath(path)
    if path not in seen:
        seen.add(path)
        result['folders' if folder else 'files'].append(path)
    if not folder and match is not None:
        file_ranks[path], result['file_matches'][path] = match

deadline = time.monotonic() + 8
def full():
    if len(result['files']) + len(result['folders']) >= 200 or time.monotonic() >= deadline:
        result['limited'] = True
        return True
    return False
def failed(_):
    result['unreadable'] += 1
def matches(parts, needles):
    return len(parts) >= len(needles) and all(needle in part.casefold() for part, needle in zip(parts[-len(needles):], needles))

def filename_match(name, needle):
    # Match the extension as a unit where possible, so support.md highlights the
    # final .md of support.agent.md rather than the dot before agent.
    folded = name.casefold()
    start = folded.find(needle)
    if start >= 0:
        positions = list(range(start, start + len(needle)))
        quality = 0 if folded == needle else 1 if start == 0 else 2
    else:
        def subsequence(haystack, wanted):
            positions, at = [], 0
            for char in wanted:
                at = haystack.find(char, at)
                if at < 0: return None
                positions.append(at)
                at += 1
            return positions
        dot = needle.rfind('.')
        suffix_at = folded.rfind(needle[dot:]) if dot > 0 else -1
        prefix = subsequence(folded[:suffix_at], needle[:dot]) if suffix_at >= 0 else None
        positions = prefix + list(range(suffix_at, suffix_at + len(needle) - dot)) if prefix is not None else subsequence(folded, needle)
        if positions is None: return None
        quality = 3
    # Python casefold can expand a character; convert positions back to UTF-16
    # offsets for JavaScript, and coalesce touching/overlapping spans.
    offsets, offset = [], 0
    for char in name:
        end = offset + len(char.encode('utf-16-le', 'surrogatepass')) // 2
        offsets.extend([(offset, end)] * len(char.casefold()))
        offset = end
    spans = []
    for position in positions:
        begin, end = offsets[position]
        if spans and begin <= spans[-1][1]: spans[-1][1] = max(spans[-1][1], end)
        else: spans.append([begin, end])
    gaps = positions[-1] - positions[0] + 1 - len(positions) if positions else 0
    return (quality, positions[0] if positions else 0, gaps), spans

if query.startswith('~') and not absolute:
    result['error'] = 'Cannot resolve the home directory in this path.'
elif os.path.isfile(candidate) and not folder_only:
    add(candidate)
elif os.path.isdir(candidate):
    # A complete directory path lists immediate folders and files, not descendants.
    try:
        with os.scandir(candidate) as entries:
            items = sorted(entries, key=lambda e: (not e.is_dir(), e.name))
            for entry in items:
                if entry.name == '.git': continue
                if entry.is_dir(): add(entry.path, folder=True)
                elif entry.is_file(): add(entry.path)
                if full(): break
    except OSError as e:
        result['error'] = str(e)
else:
    if anchored:
        # Search from the deepest existing parent; do not walk the whole disk.
        base = os.path.dirname(candidate)
        while not os.path.isdir(base):
            next_base = os.path.dirname(base)
            if next_base == base: break
            base = next_base
        needles = os.path.relpath(candidate, base).replace('\\', '/').split('/')
    else:
        base = root
        needles = query.replace('\\', '/').strip('/').split('/')
    needles = [part.casefold() for part in needles if part and part != '.']
    if not os.path.isdir(base):
        result['error'] = 'The search folder does not exist or is not accessible.'
    elif needles:
        path_query = anchored or '/' in query
        for folder, dirs, names in os.walk(base, onerror=failed, followlinks=False):
            if full(): break
            relative = os.path.relpath(folder, base)
            parts = [] if relative == '.' else relative.replace('\\', '/').split('/')
            # Absolute/path-anchored input matches components from its existing parent.
            if anchored and (len(parts) > len(needles) or any(needle not in part.casefold() for part, needle in zip(parts, needles))):
                dirs[:] = []
                continue
            folder_match = path_query and matches(parts, needles) and (not anchored or len(parts) == len(needles))
            dirs[:] = sorted(d for d in dirs if d != '.git')
            for name in dirs:
                dir_match = matches(parts + [name], needles) and (not anchored or len(parts) + 1 == len(needles))
                if dir_match:
                    add(os.path.join(folder, name), folder=True)
                if full(): break
            if result['limited']: break
            for name in sorted(names):
                prefix = needles[:-1]
                parent_matches = (not prefix or matches(parts, prefix)) and (not anchored or len(parts) == len(prefix))
                match = filename_match(name, needles[-1]) if not folder_only and parent_matches else None
                if (folder_match or match is not None) and os.path.isfile(os.path.join(folder, name)):
                    add(os.path.join(folder, name), match=match)
                if full(): break
            if anchored:
                if len(parts) >= len(needles): dirs[:] = []
                else: dirs[:] = [d for d in dirs if needles[len(parts)] in d.casefold()]
            if result['limited']: break
result['files'].sort(key=lambda path: (file_ranks.get(path, (4, 0, 0)), os.path.basename(path).casefold(), path.casefold()))
print(json.dumps(result, ensure_ascii=True))
`;
