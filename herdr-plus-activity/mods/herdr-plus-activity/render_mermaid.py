#!/usr/bin/env python3
"""Render a Mermaid treemap offline in headless Chromium and return a Herdr image path."""

import base64
import gzip
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree

MOD = Path(__file__).resolve().parent
APP = MOD.parent.parent
# Headless browser startup plus the Mermaid render is slow on cold CI runners.
# main.js allows 16s for this script end to end, so keep the default below that
# and let tests raise it through this module attribute.
BROWSER_TIMEOUT = 12
CHROME_CANDIDATES = (
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome", "chromium", "chromium-browser", "microsoft-edge",
)
PAGE = """<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline' file:; style-src 'unsafe-inline'; img-src data:">
<script src="mermaid.js"></script>
<pre id="result"></pre><script>
(async () => {
  const result = document.getElementById('result');
  try {
    const {source, width, height} = PAYLOAD;
    let chart;
    // Mermaid reserves fixed padding for every section title. When nested
    // project/folder headers squeeze small tiles, try a larger logical canvas.
    for (const [i, scale] of [1, 1.5, 2.25, 3.5].entries()) {
      mermaid.initialize({startOnLoad: false, securityLevel: 'strict', theme: 'dark',
        fontFamily: 'Arial, sans-serif', treemap: {nodeWidth: width * scale / 10, nodeHeight: height * scale / 10,
          useMaxWidth: false, padding: 3, diagramPadding: 1, showValues: false}});
      const {svg} = await mermaid.render('activity-' + i, source);
      chart = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
      const tiles = Array.from(chart.querySelectorAll('.treemapLeaf'));
      if (chart.localName !== 'svg' || !tiles.length) throw new Error('Empty treemap');
      if (tiles.every(tile => Number(tile.getAttribute('width')) >= 6 && Number(tile.getAttribute('height')) >= 6)) break;
      if (i === 2 && tiles.every(tile => Number(tile.getAttribute('width')) > 0 && Number(tile.getAttribute('height')) > 0)) break;
    }
    chart.querySelectorAll('.treemapLeaf').forEach(rect => {
      rect.setAttribute('fill-opacity', '1');
      rect.setAttribute('stroke-width', '1');
    });
    const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(chart));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192));
    result.textContent = btoa(binary);
  } catch (error) {
    result.textContent = 'ERROR: ' + error.message;
  }
})();
</script>"""


def render(source: str, width: int, height: int) -> bytes:
    browser = next((path for candidate in CHROME_CANDIDATES if (path := shutil.which(candidate))), None)
    if not browser:
        raise RuntimeError("Install Chrome, Chromium, or Edge to render the chart.")
    payload = json.dumps({"source": source, "width": width, "height": height}).replace("<", "\\u003c")
    with tempfile.TemporaryDirectory(prefix="herdr-file-activity-") as temporary:
        tmp = Path(temporary)
        with gzip.open(MOD / "mermaid-11.17.2.js.gz", "rb") as incoming, (tmp / "mermaid.js").open("wb") as script:
            shutil.copyfileobj(incoming, script)
        page = tmp / "render.html"
        page.write_text(PAGE.replace("PAYLOAD", payload, 1), encoding="utf-8")
        command = [
            browser, "--headless", "--dump-dom", "--disable-gpu",
            "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
            "--disable-component-update", "--disable-sync", "--disable-crash-reporter", "--no-proxy-server",
            "--disable-dev-shm-usage",
            "--timeout=6000",
            "--host-resolver-rules=MAP * ~NOTFOUND", f"--user-data-dir={tmp / 'profile'}", page.as_uri(),
        ]
        # A browser helper can inherit a pipe and hold it open after the browser exits.
        # Write to a regular temporary file instead of waiting for that pipe to close.
        dom = tmp / "dom.html"
        timed_out = False
        with dom.open("wb") as out:
            try:
                subprocess.run(command, stdout=out, stderr=subprocess.DEVNULL, timeout=BROWSER_TIMEOUT, check=True)
            except subprocess.TimeoutExpired:
                # Chromium sometimes has already written the chart but hangs during shutdown.
                timed_out = True
        encoded = dom.read_text(encoding="utf-8").partition('<pre id="result">')[2].partition("</pre>")[0]
        if not encoded:
            raise RuntimeError("The local browser timed out rendering the treemap." if timed_out
                               else "The local browser did not return a Mermaid chart.")
        if encoded.startswith("ERROR:"):
            raise RuntimeError("Mermaid could not render the generated treemap.")
        return base64.b64decode(encoded, validate=True)


def native_regions(svg, viewbox, source) -> list[dict]:
    """Export Mermaid geometry with complete labels, including section names."""
    left, top, width, height = viewbox
    regions = []
    # model.js emits a restricted grammar: quoted section labels and two-space
    # nesting, with quote/control characters already sanitized. Mermaid's pinned
    # D3 renderer sorts siblings by total weight, then numbers sections in
    # breadth-first order (including hidden root). Mirror that exact ordering.
    # Its SVG text is NOT authoritative: section text is destructively ellipsized.
    root = {"label": "", "weight": 0, "children": []}
    stack = [(-1, root)]
    sections = [root]
    for line in source.splitlines():
        match = re.fullmatch(r'( *)"([^"]*)"(?::::(?:project|folder)|: (\d+):::\w+)', line)
        if not match:
            continue
        indent, name, weight = match.groups()
        depth = len(indent)
        while stack[-1][0] >= depth:
            stack.pop()
        parent = stack[-1][1]
        if weight is not None:
            parent["weight"] += int(weight)
        else:
            node = {"label": name, "weight": 0, "children": []}
            parent["children"].append(node)
            sections.append(node)
            stack.append((depth, node))
    for node in reversed(sections):
        node["weight"] += sum(child["weight"] for child in node["children"])
    queue = [root]
    section_labels = []
    for node in queue:
        section_labels.append(node["label"])
        queue.extend(sorted(node["children"], key=lambda child: -child["weight"]))

    def color(element, name, fallback):
        style = {key.strip(): value for rule in element.get("style", "").split(";") if ":" in rule
                 for key, value in [rule.split(":", 1)]}
        value = style.get(name, element.get(name, "")).replace("!important", "").strip()
        return value if re.fullmatch(r"#[0-9a-fA-F]{6}", value) else fallback

    for group in svg.iter():
        classes = group.get("class", "").split()
        file = "treemapLeafGroup" in classes
        if not file and "treemapSection" not in classes:
            continue
        # Ignore the hidden root and the extra header rect; each group has one actual tile.
        rect_class = "treemapLeaf" if file else "treemapSection"
        rect = next((el for el in group if rect_class in el.get("class", "").split()), None)
        if rect is None or "display: none" in rect.get("style", ""):
            continue
        match = re.fullmatch(r"translate\(([-.\d]+)[, ]+([-.\d]+)\)", group.get("transform", ""))
        if not match:
            continue
        x, y = map(float, match.groups())
        w, h = float(rect.get("width", 0)), float(rect.get("height", 0))
        if w <= 0 or h <= 0:
            continue
        label_class = "treemapLabel" if file else "treemapSectionLabel"
        label = next((el for el in group if el.get("class") == label_class), None)
        full_label = (label.text or "") if label is not None else ""
        if not file:
            section = next((int(match[1]) for name in rect.get("class", "").split()
                            if (match := re.fullmatch(r"section(\d+)", name))), None)
            if section is None or section >= len(section_labels):
                raise RuntimeError("Mermaid section order does not match the generated source.")
            full_label = section_labels[section]
        regions.append({"x": (x - left) / width, "y": (y - top) / height, "w": w / width, "h": h / height,
                        "file": file, "label": full_label,
                        "fill": color(rect, "fill", "#253343"), "stroke": color(rect, "stroke", "#64748b"),
                        "color": color(label, "fill", "#f8fafc") if label is not None else "#f8fafc"})
    return regions


def output(source: str, width: int, height: int) -> dict:
    key = hashlib.sha256(f"mermaid-11.17.2:{width}:{height}:{PAGE}:{source}".encode()).hexdigest()[:32]
    directory = APP / "data" / "herdr-plus-activity"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / f"{key}.svg"
    if not path.is_file():
        svg = render(source, width, height)
        with tempfile.NamedTemporaryFile(dir=directory, suffix=".tmp", delete=False) as temp:
            temp.write(svg)
            temp_path = Path(temp.name)
        temp_path.replace(path)
    svg = ElementTree.fromstring(path.read_bytes())
    path.touch(exist_ok=True)
    viewbox = tuple(map(float, svg.attrib["viewBox"].split()))
    _, _, w, h = viewbox
    # Keep only a small private render cache. The transcript remains the source of truth.
    cached = []
    for entry in directory.glob("*.svg"):
        if entry.name.endswith(".detail.svg"):
            continue
        try:
            cached.append((entry.stat().st_mtime, entry))
        except FileNotFoundError:
            pass
    for _, old in sorted(cached, reverse=True)[32:]:
        old.unlink(missing_ok=True)
        old.with_suffix(".detail.svg").unlink(missing_ok=True)
    return {"path": path.relative_to(APP).as_posix(), "ratio": h / w, "regions": native_regions(svg, viewbox, source)}


if __name__ == "__main__":
    try:
        spec = json.loads(sys.argv[1])
        print(json.dumps(output(spec["source"], int(spec["width"]), int(spec["height"]))))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(json.dumps({"error": str(error)}))
