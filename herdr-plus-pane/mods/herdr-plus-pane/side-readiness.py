# Derived from herdrdev/herdr-app (defaults/mods/pane), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
"""Recognize empty side-chat composers and insert an OpenCode draft."""

import json
import queue
import re
import struct
import subprocess
import sys
import threading
import time
from contextlib import ExitStack


APPROVAL = re.compile(
    r"Confirm folder trust|Do you trust the files in this folder\?|"
    r"Quick safety check:|Yes, I trust this folder|wants elevated permissions|"
    r"This extension will run arbitrary code|↑/↓ to navigate · enter to select",
    re.IGNORECASE,
)
COPILOT_COMPOSER = re.compile(r"^╻▄[^\n]*\n((?:┃[^\n]*\n)+)╹▀", re.MULTILINE)
CLAUDE_COMPOSER = re.compile(r"^─{4,}[^\S\n]*\n(❯[^\n]*(?:\n(?!─{4,})[^\n]*)*)\n─{4,}", re.MULTILINE)
CLAUDE_HINT = re.compile(r'Try "[^"\n]+"')
OPENCODE_HINT = re.compile(r'^[ \t]*┃[ \t]+Ask anything…(?:[ \t]+"[^\n]*"?)?[ \t]*$', re.MULTILINE)
OPENCODE_BOTTOM = re.compile(r"^[ \t]*╹▀", re.MULTILINE)
OPENCODE_ROW = re.compile(r"^[ \t]*┃")
OPENCODE_MODEL = re.compile(r"(?:·[ \t]*(?:high|medium|low|max)\b)|^\s*(?:Build|Plan|Agent)\b")


def claude_hint_is_faint(terminal, hint):
    # `hc read` strips styling. Check a fresh read-only paint for Claude's faint
    # placeholder so identical text entered as a real draft is left intact.
    sgr = rb"\x1b\[[0-9;:]*m"
    prompt = re.compile(
        "❯".encode() + rb"(?:" + sgr + rb")*(?:[ \t]|\xc2\xa0)+"
        + rb"((?:" + sgr + rb")*)" + re.escape(hint.encode()) + rb"(?=\x1b|\r|\n)"
    )
    faint = False
    with subprocess.Popen(
        ["hc", "attach", "--observe", terminal],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as observer:
        def find_hint():
            nonlocal faint
            paint = bytearray()
            while len(paint) < 1024 * 1024 and (chunk := observer.stdout.read1(65536)):
                paint.extend(chunk)
                if match := prompt.search(paint):
                    faint = match[1].endswith(b"\x1b[2m")
                    return

        reader = threading.Thread(target=find_hint, daemon=True)
        reader.start()
        try:
            reader.join(timeout=2)
        finally:
            if observer.poll() is None:
                observer.terminate()
            reader.join(timeout=2)
    return faint


def opencode_composer_lines(screen):
    """The composer box's ┃ rows, top to bottom, above its ╹▀ bottom border."""
    bottom = None
    for bottom in OPENCODE_BOTTOM.finditer(screen):
        pass
    if bottom is None:
        return None
    rows = []
    for line in reversed(screen[: bottom.start()].splitlines()):
        if not OPENCODE_ROW.match(line):
            break
        rows.append(line)
    rows.reverse()
    return rows


def opencode_composer_state(screen):
    # The hint is hidden while OpenCode is unfocused, so an empty composer can
    # show blank ┃ rows and only the model footer. Read the box itself: the
    # last row is the model/agent footer, the rest is the draft.
    rows = opencode_composer_lines(screen)
    if not rows:
        return None
    body = rows[:-1] if len(rows) > 1 else rows
    for line in body:
        text = line.split("┃", 1)[1].strip()
        if text and not OPENCODE_HINT.fullmatch(line):
            return "draft"
    return "ready"


def composer_state(terminal, agent, screen):
    if APPROVAL.search(screen):
        return "approval"
    if agent == "copilot":
        matches = list(COPILOT_COMPOSER.finditer(screen))
        if matches:
            rows = matches[-1][1].splitlines()
            return "ready" if all(not row[1:].strip() for row in rows) else "draft"
    elif agent == "claude":
        matches = list(CLAUDE_COMPOSER.finditer(screen))
        if matches:
            text = matches[-1][1][1:].strip()
            if not text or (CLAUDE_HINT.fullmatch(text) and claude_hint_is_faint(terminal, text)):
                return "ready"
            return "draft"
    elif agent == "opencode":
        state = opencode_composer_state(screen)
        if state:
            return state
        if "ctrl+p commands" in screen and "┃" in screen:
            return "draft"
    return "starting"


def hc(*args):
    return subprocess.run(["hc", *args], capture_output=True, text=True, timeout=5)


def snapshot(terminal, agent):
    info = hc("get", terminal, "--json")
    if info.returncode:
        return "closed" if info.returncode == 3 else "error"
    term = json.loads(info.stdout)
    if term["state"] != "live" or (term.get("foreground") or {}).get("argv", [])[1:] == ["-li"]:
        return "closed"
    status = (term.get("status") or {}).get("state")
    if status == "blocked":
        return "approval"
    result = hc("read", terminal, "--lines", "0")
    if result.returncode:
        return "closed" if result.returncode == 3 else "error"
    state = composer_state(terminal, agent, result.stdout)
    # A ready composer stays usable during a turn (OpenCode accepts a queued
    # draft), so deliver there; a draft means the user is typing and should
    # not be mistaken for a startup screen.
    return "starting" if status == "working" and state == "draft" else state


def wait_for_composer(terminal, agent, phase, seconds):
    events = queue.Queue(maxsize=1)
    deadline = time.monotonic() + seconds
    with ExitStack() as stack:
        observers = [stack.enter_context(subprocess.Popen(
            ["hc", *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )) for args in (("attach", "--observe", terminal), ("events", "--terminal", terminal, "--json"))]

        def watch_output(observer):
            while True:
                chunk = observer.stdout.read1(65536)
                try:
                    events.put_nowait(None)
                except queue.Full:
                    pass
                if not chunk:
                    break

        watchers = [threading.Thread(target=watch_output, args=(observer,), daemon=True) for observer in observers]
        for watcher in watchers:
            watcher.start()
        try:
            while (remaining := deadline - time.monotonic()) > 0:
                state = snapshot(terminal, agent)
                if state in {"closed", "error"} or (state == "approval" and phase == "startup"):
                    return state
                if state in {"ready", "draft"}:
                    # The composer can paint briefly before a startup dialog opens.
                    # Check again after the first frame settles; type only into an empty composer.
                    time.sleep(0.35)
                    settled = snapshot(terminal, agent)
                    if settled in {"ready", "draft", "error", "closed"}:
                        return settled
                    if settled == "approval" and phase == "startup":
                        return settled
                if all(observer.poll() is not None for observer in observers):
                    return "error"
                try:
                    events.get(timeout=remaining)
                except queue.Empty:
                    return "timeout"
            return "timeout"
        finally:
            for observer in observers:
                if observer.poll() is None:
                    observer.terminate()
            for watcher in watchers:
                watcher.join(timeout=2)


def prefill_opencode(terminal, note):
    if not note.isprintable():
        return "error"
    info = hc("get", terminal, "--json")
    if info.returncode:
        return "error"
    term = json.loads(info.stdout)
    state = snapshot(terminal, "opencode")
    if state != "ready":
        return state

    # Core frames carry literal bytes. Named keys map shift+- to a hyphen, so
    # they cannot type the underscore in an OpenCode session ID reliably.
    header = struct.Struct("<IBI")  # channel, kind, payload size (core protocol 1)
    with subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as core:
        def write(data):
            core.stdin.write(data)
            core.stdin.flush()

        def send(channel, kind, data=b""):
            write(header.pack(channel, kind, len(data)) + data)

        def receive():
            channel, kind, size = header.unpack(core.stdout.read(header.size))
            return channel, kind, core.stdout.read(size)

        def request(id_, method, params):
            return json.dumps({"jsonrpc": "2.0", "id": id_, "method": method, "params": params}).encode()

        write(request(1, "hello", {"framed": True}) + b"\n")
        if not json.loads(core.stdout.readline()).get("result", {}).get("framed"):
            return "error"
        send(0, 0, request(2, "terminal.attach", {
            "terminal": terminal, "cols": term["cols"], "rows": term["rows"], "history": 0,
        }))
        channel, kind, data = receive()
        if (channel, kind) != (0, 0):
            return "error"
        reply = json.loads(data)
        if reply.get("id") != 2 or "result" not in reply:
            return "error"
        channel = reply["result"]["channel"]
        # Leave space above the reference without submitting the pasted text.
        send(channel, 0, b"\x1b[200~\n\n" + note.encode() + b"\x1b[201~")
        send(channel, 2)
        while True:
            stream, kind, data = receive()
            if (stream, kind) == (channel, 2):
                if data:
                    return "error"
                break

    # Select to the start of the buffer, then collapse the selection there.
    # Up can recall prompt history instead, even in a newly opened OpenCode.
    return "filled" if hc("keys", terminal, "--json", "shift+home", "left").returncode == 0 else "error"


if __name__ == "__main__":
    _, terminal, agent, phase, value = sys.argv
    if phase == "inspect":
        state = snapshot(terminal, agent)
    elif phase == "prefill" and agent == "opencode":
        state = prefill_opencode(terminal, value)
    else:
        state = wait_for_composer(terminal, agent, phase, float(value))
    print(state)
