function isAbsolutePath(value) {
  return value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(value);
}

function normalizePath(value) {
  const drive = /^([A-Za-z]:)[\\/]/.exec(value);
  const unc = value.startsWith("\\\\");
  const rooted = value.startsWith("/");
  const separator = drive || unc || (!rooted && value.includes("\\") && !value.includes("/")) ? "\\" : "/";
  const prefix = drive ? `${drive[1]}${separator}` : unc ? "\\\\" : rooted ? "/" : "";
  let body = value;

  if (drive) body = body.slice(3);
  else if (unc) body = body.slice(2);
  else if (rooted) body = body.replace(/^\/+/, "");

  const parts = [];
  for (const part of body.split(/[\\/]+/)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!prefix) parts.push(part);
    } else {
      parts.push(part);
    }
  }

  return `${prefix}${parts.join(separator)}` || prefix || ".";
}

function rawFilePath(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;

  if (/^file:\/\//i.test(value)) {
    const rest = value.slice(7);
    const slash = rest.indexOf("/");
    if (slash < 0) return null;
    const host = rest.slice(0, slash);
    if (host && host.toLowerCase() !== "localhost") return null;
    value = rest.slice(slash);
  } else if (/^file:/i.test(value)) {
    value = value.slice(5);
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return null;
  }

  const suffix = value.search(/[?#]/);
  if (suffix >= 0) value = value.slice(0, suffix);
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolveFilePath(link, source) {
  const rawPath = typeof link.path === "string" && link.path.length > 0
    ? link.path
    : rawFilePath(link.raw);
  if (!rawPath) return null;

  if (isAbsolutePath(rawPath)) return normalizePath(rawPath);
  if (typeof source.cwd !== "string" || !source.cwd) return null;

  const separator = source.cwd.includes("\\") && !source.cwd.includes("/") ? "\\" : "/";
  return normalizePath(`${source.cwd}${separator}${rawPath}`);
}

function dirname(path) {
  const lastSeparator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (lastSeparator === 0) return path.slice(0, 1);
  if (lastSeparator === 2 && /^[A-Za-z]:/.test(path)) return path.slice(0, 3);
  return lastSeparator < 0 ? "." : path.slice(0, lastSeparator);
}

function basename(path) {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

function makeViewerId() {
  return `md-link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createMarkdownHandler(run, viewerId = makeViewerId) {
  return (click) => {
    const { link, source } = click ?? {};
    if (link?.kind !== "file" || !source?.space) return "pass";

    const path = resolveFilePath(link, source);
    if (!path || !/\.(?:md|markdown)$/i.test(path)) return "pass";

    const space = source.space;
    run("tab.new", {
      name: basename(path),
      space,
      mod: "herdr-plus-files",
      focus: true,
      props: {
        mode: "viewer",
        viewer: viewerId(),
        space,
        file: {
          path,
          root: dirname(path),
          on: source.machine ?? null,
        },
      },
    });
    return "handled";
  };
}
