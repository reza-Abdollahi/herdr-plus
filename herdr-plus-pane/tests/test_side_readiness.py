import io
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


mod = runpy.run_path(Path(__file__).parent.parent / "mods" / "herdr-plus-pane" / "side-readiness.py")
composer_state = mod["composer_state"]
HINT = 'Try "fix typecheck errors"'
SCREEN = f"──────────\n❯\u00a0{HINT}\n──────────\n"


class ClaudeReadinessTests(unittest.TestCase):
    def test_only_the_faint_hint_counts_as_empty(self):
        for style, expected in (("\x1b[2m", "ready"), ("", "draft")):
            with self.subTest(expected=expected), patch("subprocess.Popen") as launch:
                observer = launch.return_value.__enter__.return_value
                observer.stdout = io.BytesIO(f"❯\u00a0\x1b[0m{style}{HINT}\x1b[0m".encode())
                self.assertEqual(composer_state("sandboxvm/tFixture", "claude", SCREEN), expected)
                self.assertEqual(launch.call_args.args[0], ["hc", "attach", "--observe", "sandboxvm/tFixture"])

    def test_trust_dialog_still_takes_precedence(self):
        with patch("subprocess.Popen") as launch:
            self.assertEqual(composer_state("sandboxvm/tFixture", "claude", SCREEN + "Quick safety check:"), "approval")
            launch.assert_not_called()


class OpenCodeReadinessTests(unittest.TestCase):
    def test_unfocused_empty_composer_is_ready(self):
        screen = (
            "\n\n ┃\n"
            " ┃  Ask anything… \"Fix broken tests\"\n"
            " ┃\n"
            " ┃  Build · DeepSeek V4.1 Flash Free · high\n"
            " ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n"
            " ~               ctrl+p commands\n"
        )
        self.assertEqual(composer_state("t1", "opencode", screen), "ready")

    def test_empty_composer_without_hint_is_ready(self):
        screen = (
            "\n ┃\n ┃\n ┃\n"
            " ┃  Iceman Free\n"
            " ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n"
            " ~               ctrl+p commands\n"
        )
        self.assertEqual(composer_state("t1", "opencode", screen), "ready")

    def test_typed_opencode_text_is_draft(self):
        screen = (
            "\n ┃\n ┃  hello\n ┃\n"
            " ┃  Build · DeepSeek V4.1 Flash Free · high\n"
            " ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n"
            " ~               ctrl+p commands\n"
        )
        self.assertEqual(composer_state("t1", "opencode", screen), "draft")


if __name__ == "__main__":
    unittest.main()
