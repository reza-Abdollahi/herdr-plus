"""Run: python3 -m unittest -v test_render_mermaid.py"""
import unittest
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "mods" / "herdr-plus-activity"))
import render_mermaid
from render_mermaid import output


class FullLabelsTest(unittest.TestCase):
    def test_real_mermaid_keeps_full_section_names_even_when_svg_shortens_them(self):
        project = "a-very-long-project-name-with-a-shared-prefix-one"
        other = "a-very-long-project-name-with-a-shared-prefix-two"
        folder = "a/very/long/nested/folder/path/that/must/survive/zoom/" * 6
        source = (f'treemap-beta\n"{project}":::project\n'
                  f'  "{folder}":::folder\n    "one.ts": 1:::readOnly\n'
                  f'"{other}":::project\n  "{folder}":::folder\n    "two.ts": 10:::readOnly\n')
        with tempfile.TemporaryDirectory() as temporary, patch("render_mermaid.APP", Path(temporary)), \
                patch.object(render_mermaid, "BROWSER_TIMEOUT", 60):
            result = output(source, 480, 600)
            svg = ElementTree.fromstring((Path(temporary) / result["path"]).read_bytes())
        # Prove this fixture exercises Mermaid's actual destructive truncation.
        self.assertTrue(any("..." in (e.text or "") for e in svg.iter()))
        regions = result["regions"]
        self.assertCountEqual([r["label"] for r in regions if not r["file"]],
                              [project, other, folder, folder])
        self.assertCountEqual([r["label"] for r in regions if r["file"]], ["one.ts", "two.ts"])
        for name, leaf_name in [(project, "one.ts"), (other, "two.ts")]:
            section = next(r for r in regions if r["label"] == name)
            leaf = next(r for r in regions if r["label"] == leaf_name)
            self.assertLessEqual(section["x"], leaf["x"])
            self.assertLessEqual(section["y"], leaf["y"])
            self.assertLessEqual(leaf["x"] + leaf["w"], section["x"] + section["w"] + 1e-8)
            self.assertLessEqual(leaf["y"] + leaf["h"], section["y"] + section["h"] + 1e-8)


if __name__ == "__main__":
    unittest.main()
