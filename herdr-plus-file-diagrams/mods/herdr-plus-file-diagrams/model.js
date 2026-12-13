// Pure logic for file-diagrams. No "herdr" or Node imports, so both GPUI views and node --test can load it.

export function validateLocalPath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    return { ok: false, error: "Choose a local file path first." };
  }
  if (/[\x00\r\n]/.test(filePath)) {
    return { ok: false, error: "File path contains invalid control characters." };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(filePath)) {
    return { ok: false, error: "Remote paths and URIs are not supported. Choose a local file." };
  }
  if (filePath.includes("\\")) {
    return { ok: false, error: "Malformed file path. Choose an absolute local path." };
  }
  if (!filePath.startsWith("/") || filePath.startsWith("//")) {
    return { ok: false, error: "Only absolute local file paths starting with '/' are supported." };
  }
  return { ok: true, path: filePath };
}

export function validateModelId(model) {
  if (typeof model !== "string" || !model.length) {
    return { ok: false, error: "OpenCode model ID is missing." };
  }
  if (model !== model.trim() || /[\x00-\x1f\x7f\s]/.test(model)) {
    return { ok: false, error: "OpenCode model ID contains invalid whitespace or control characters." };
  }
  if (model.startsWith("-")) {
    return { ok: false, error: "OpenCode model ID cannot start with '-'." };
  }
  return { ok: true, model };
}

export function baseName(filePath) {
  if (typeof filePath !== "string" || !filePath) return "";
  return filePath.split("/").pop() || filePath;
}

export function initialFilePath(props) {
  const raw = props?.file ?? props?.path ?? null;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export function disclosureText(modelId) {
  return `OpenCode sends the selected file's contents to ${modelId} and retains the prompt in an archive listed and deletable under Agent Diagrams.`;
}

export function canGenerate(state) {
  if (!state || state.busy || state.picking) return false;
  if (!state.filePath || !validateLocalPath(state.filePath).ok) return false;
  if (state.modelState?.status !== "ready") return false;
  return validateModelId(state.modelState.model).ok;
}

export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
