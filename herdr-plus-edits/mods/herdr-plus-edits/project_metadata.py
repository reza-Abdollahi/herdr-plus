"""Resolve recorded file paths against project metadata without running build tools."""

import base64
import importlib
import json
import os
import sys
import tempfile
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
from stat import S_ISREG

MAX_CONFIG_BYTES = 1024 * 1024
JSON5_WHEEL = "json5-0.13.0-py3-none-any.whl"
SUFFIXES = (".json", ".jsonc", ".json5")
DOTNET_SUFFIXES = (".csproj", ".fsproj", ".vbproj")
CONFIG_NAMES = {stem + suffix for stem in ("angular", "workspace", "nx", "project", "package") for suffix in SUFFIXES}


@lru_cache(maxsize=1)
def json5_parser():
    # Keep the optional parser self-contained, including on remote machines.
    encoded = Path(__file__).with_name(f"{JSON5_WHEEL}.b64").read_bytes()
    with tempfile.TemporaryDirectory(prefix="herdr-project-metadata-") as temporary:
        wheel = Path(temporary) / JSON5_WHEEL
        wheel.write_bytes(base64.b64decode(encoded))
        sys.path.insert(0, str(wheel))
        try:
            return importlib.import_module("json5").loads
        finally:
            sys.path.remove(str(wheel))


def read_config(directory, stem):
    for suffix in SUFFIXES:
        try:
            path = os.path.join(directory, stem + suffix)
            if not S_ISREG(os.stat(path, follow_symlinks=False).st_mode):
                continue
            with open(path, "rb") as config:
                raw = config.read(MAX_CONFIG_BYTES + 1)
            if len(raw) > MAX_CONFIG_BYTES:
                continue
            text = raw.decode("utf-8-sig")
            try:
                data = json.loads(text)
            except json.JSONDecodeError:
                data = json5_parser()(text)
            if isinstance(data, dict):
                return data
        except (OSError, ValueError, RecursionError, ImportError):
            continue
    return {}


def within(path, root):
    try:
        return os.path.commonpath((root, path)) == root
    except ValueError:  # Paths on different drives.
        return False


def parents(directory, root):
    while within(directory, root):
        yield directory
        if directory == root:
            break
        directory = os.path.dirname(directory)


def relpath(path, root):
    return os.path.relpath(path, root).replace(os.sep, "/")


def workspace_root(cwd):
    # A session may have started in a source subfolder of a Git worktree.
    for directory in parents(cwd, Path(cwd).anchor):
        if os.path.lexists(os.path.join(directory, ".git")):
            return directory
    return cwd


def project_label(name, project_type):
    kind = {"application": "app", "library": "library"}.get(project_type) if isinstance(project_type, str) else None
    return f"{name} · {kind}" if kind else name


def find_projects(paths: list[str], cwd: str) -> dict[str, dict[str, str]]:
    if not os.path.isabs(cwd):
        return {}
    root = workspace_root(os.path.normpath(cwd))
    real_root = os.path.realpath(root)
    ancestry = {}
    eligible = {}
    for file in paths:
        if not os.path.isabs(file) or not within(file, root):
            continue
        if {"node_modules", ".git"}.intersection(relpath(file, root).split("/")):
            continue
        folder = os.path.dirname(file)
        if folder not in ancestry:
            ancestry[folder] = tuple(parents(folder, root)) if within(os.path.realpath(folder), real_root) else ()
        eligible[file] = folder

    directories = {directory for chain in ancestry.values() for directory in chain}
    markers = {}
    for directory in directories:
        try:
            with os.scandir(directory) as entries:
                markers[directory] = {
                    entry.name for entry in entries
                    if (entry.name in CONFIG_NAMES or entry.name.lower().endswith(DOTNET_SUFFIXES))
                    and entry.is_file(follow_symlinks=False)
                }
        except OSError:
            markers[directory] = set()

    def has(directory, stem):
        return any(stem + suffix in markers.get(directory, ()) for suffix in SUFFIXES)

    boundaries = defaultdict(set)

    def metadata_path(workspace, value):
        if not isinstance(value, str) or os.path.isabs(value) or "\0" in value:
            return None
        path = os.path.normpath(os.path.join(workspace, value))
        return path if within(path, workspace) else None

    def register(base, name, rank, kind=None, source=None, key=None):
        if not base or not isinstance(name, str) or not name.strip():
            return
        project = (rank, key or relpath(base, root), project_label(name.strip(), kind), base)
        boundaries[base].add(project)
        if source:
            boundaries[source].add(project)

    for directory, names in markers.items():
        package = read_config(directory, "package") if has(directory, "package") else {}
        for stem in ("angular", "workspace"):
            projects = read_config(directory, stem).get("projects") if has(directory, stem) else None
            if not isinstance(projects, dict):
                continue
            for name, config in projects.items():
                if isinstance(config, str):  # Nx's workspace.json can point to a project directory.
                    config = {"root": config}
                if not isinstance(config, dict):
                    continue
                base = metadata_path(directory, config.get("root"))
                source = metadata_path(directory, config.get("sourceRoot"))
                if base or source:
                    key = f"{relpath(base or source, root)}:{name}"
                    register(base or source, name, 5 if stem == "angular" else 4, config.get("projectType"), source, key)

        if has(directory, "project"):
            config = read_config(directory, "project")
            workspace = next((p for p in parents(directory, root) if has(p, "nx") or has(p, "workspace") or has(p, "angular")), root)
            if any(field in config for field in ("targets", "projectType", "sourceRoot")) or (has(workspace, "nx") and config.get("name")):
                base = metadata_path(workspace, config.get("root")) or directory
                source = metadata_path(workspace, config.get("sourceRoot"))
                register(base, config.get("name") or package.get("name") or os.path.basename(directory), 3,
                         config.get("projectType"), source)

        dotnet = sorted(name for name in names if name.lower().endswith(DOTNET_SUFFIXES))
        if dotnet:
            key = relpath(directory, root)
            name = dotnet[0] if len(dotnet) == 1 else f"Shared project folder: {key if key != '.' else 'workspace root'}"
            register(directory, name, 2)

        if package:
            nx = package.get("nx")
            register(directory, package.get("name"), 1, nx.get("projectType") if isinstance(nx, dict) else None)

    matches = {}
    for file, folder in eligible.items():
        for directory in ancestry[folder]:
            choices = boundaries.get(directory)
            if not choices:
                continue
            best_rank = max(choice[0] for choice in choices)
            best = [choice for choice in choices if choice[0] == best_rank]
            if len(best) == 1:
                _, key, label, base = best[0]
                matches[file] = {"key": key, "label": label, "folder": relpath(folder, base)}
            break  # Multiple definitions at the same boundary are ambiguous; don't guess.
    return matches
