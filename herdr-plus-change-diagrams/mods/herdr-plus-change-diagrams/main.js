import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, openOverlay, panes, props,
  readTextFile, settings, spaces, terminals, theme, writeTextFile } from "herdr";
import { gitEvidence, sessionEvidence, tabSession } from "./source.js";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";

const MOD = "herdr-plus-change-diagrams";
const SOURCES = { session: "Session edits", working: "Git working tree", commit: "Git history" };
const host = { appHome, exec, readTextFile };

function button(t, id, label, action, active = false) {
  return stroke(div().id(id).flex_none().px(8).py(5).rounded(RADIUS.sm), t, active)
    .bg(active ? t.selected : t.surface)
    .text_color(action ? t.foreground : t.dim)
    .when(Boolean(action), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => action(cx))).child(label);
}

function costLabel(cost) {
  if (!Number.isFinite(cost) || cost < 0) return "Not recorded";
  if (cost === 0) return "$0.00 USD";
  if (cost < 0.00001) return "Less than $0.00001 USD";
  return `$${cost.toFixed(5).replace(/(\.\d{2,}?)0+$/, "$1")} USD`;
}

function costNote(t, data) {
  const repaired = (data.attempts ?? []).some((attempt) => attempt.stage === "repair");
  const text = data.cached
    ? `Generation cost: ${costLabel(data.cost)} when first generated. Cached, so nothing was charged now.`
    : `Generation cost: ${costLabel(data.cost)}${repaired ? " (includes repair)" : ""}`;
  return note(t, text).id("cd-generation-cost")
    .tooltip("Combined USD estimate reported by OpenCode; provider billing may differ.");
}

function note(t, text) {
  return div().text_size(12).text_color(t.muted).child(text);
}

async function helper(args, timeout) {
  const result = await exec("node", [`${appHome()}/mods/${MOD}/helper.mjs`, ...args], { timeout });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "The diagram helper could not start.");
  const data = JSON.parse(result.stdout.trim().split("\n").pop());
  if (!data.ok) throw Object.assign(new Error(data.error || "The diagram helper failed."), { generation: data });
  return data;
}

async function generate(request) {
  const dir = `${appHome()}/data/${MOD}-requests`;
  const file = `${dir}/.request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.json`;
  const mkdir = await exec("mkdir", ["-p", "-m", "700", dir]);
  if (mkdir.code !== 0) throw new Error(mkdir.stderr || "Could not create the diagram request directory.");
  await writeTextFile(file, JSON.stringify(request), null);
  try { return await helper(["generate", file], 360000); }
  finally { await exec("rm", ["-f", file]).catch(() => {}); }
}

export default class ChangeDiagrams extends View {
  init() {
    this.launch = props() ?? {};
    this.target = this.launch.overlay ? this.context() : null;
    this.source = Object.hasOwn(SOURCES, this.launch.source) ? this.launch.source : "session";
    this.ref = InputState.new({ value: this.launch.ref || "HEAD", placeholder: "Commit, branch, or tag" });
    this.filter = InputState.new({ placeholder: "File or folder path (optional)" });
    for (const input of [this.ref, this.filter]) {
      input.on("change", (_e, cx) => { this.job = null; cx.notify(); });
    }
  }

  close() {
    this.ref.release();
    this.filter.release();
  }

  context() {
    const focus = focused();
    const space = spaces().find((s) => s.id === focus?.space);
    const tabPanes = panes().filter((p) => p.tab === focus?.tab && p.terminal);
    const activePane = tabPanes.find((p) => p.terminal === focus?.terminal);
    if (activePane) this.gitPane = activePane.pane;
    const previousPane = tabPanes.find((p) => this.gitPane && p.pane === this.gitPane);
    const cwd = this.launch.cwd ?? previousPane?.cwd ?? tabPanes[0]?.cwd ?? space?.folder ?? null;
    const machine = this.launch.cwd ? this.launch.machine ?? null : space?.machine ?? null;
    return { tab: focus?.tab, cwd, machine, tabPanes };
  }

  contextKey(context) {
    return JSON.stringify([context.tab, context.machine, this.source === "session" ? null : context.cwd]);
  }

  review(cx) {
    if (checking()) return;
    const context = this.target ?? this.context();
    const source = this.source;
    const pathFilter = this.filter.value().trim();
    const job = this.job = { key: this.contextKey(context), step: "Reading changes…", pathFilter };
    const config = { ...context, source, ref: this.ref.value().trim(), base: this.launch.base, pathFilter };
    if (source === "session") config.session = this.launch.session ?? tabSession(context.tabPanes, terminals(), context.cwd);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        job.comparison = await (source === "session" ? sessionEvidence(host, config) : gitEvidence(host, config));
        if (job.comparison.evidence.length) job.model = (await helper(["model"], 10000)).model;
      } catch (error) {
        job.error = String(error?.message ?? error);
      } finally {
        job.step = null;
        cx.notify();
      }
    });
  }

  draw(job, cx) {
    if (checking() || this.job !== job || job.step || job.key !== this.contextKey(this.target ?? this.context())) return;
    const { scope, ...comparison } = job.comparison;
    job.result = null;
    job.error = null;
    job.errorGeneration = null;
    job.step = "Generating the before-and-after diagram…";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        job.result = await generate({ ...comparison, model: job.model, theme: settings().dark ? "dark" : "light" });
      } catch (error) {
        job.error = String(error?.message ?? error);
        job.errorGeneration = error?.generation ?? null;
      } finally {
        job.step = null;
        cx.notify();
      }
    });
  }

  result(t, job) {
    const out = v_flex().gap(7).min_w(0);
    const data = job.result;
    if (!data.diagram) return out.child(note(t, `No diagram: ${data.reason}`)).child(costNote(t, data));
    const width = Math.min(data.width / 2, Math.max(160, (this.width ?? 320) - 28));
    return out.child(div().font_semibold().child(data.title))
      .child(note(t, [data.type, data.cached ? "cached" : null].filter(Boolean).join(" · ")))
      .child(costNote(t, data))
      .when(Boolean(data.explanation), (el) => el.child(div().child(data.explanation)))
      .child(image(data.image).w(width).h(width * data.height / data.width).flex_none())
      .child(h_flex().gap(6).flex_wrap()
        .child(button(t, "cd-open", "Enlarge", () => openOverlay({
          mod: "herdr-plus-file-diagrams", kind: "dialog", width: 0.8, height: 0.8,
          props: { mode: "diagram-viewer", image: data.image, width: data.width, height: data.height, title: data.title },
        })))
        .child(button(t, "cd-copy", job.copied ? "Copied" : "Copy Mermaid", (cx) => {
          cx.write_to_clipboard(data.mermaid);
          job.copied = true;
          cx.notify();
        })));
  }

  comparison(t, job) {
    const data = job.comparison;
    const out = stroke(v_flex().min_w(0).gap(6).p(9).rounded(RADIUS.md), t).bg(t.surface)
      .child(div().font_semibold().child(data.source))
      .child(note(t, data.scope))
      .child(div().child(`Before: ${data.before}`))
      .child(div().child(`After: ${data.after}`));
    if (job.pathFilter) out.child(note(t, `Path: ${job.pathFilter}`));
    if (data.omitted) out.child(note(t, `${data.omitted} file(s) omitted because their diffs exceed the input limit. Narrow the file path and review again.`));
    if (data.partial) out.child(note(t, "Some session edits only have partial original context."));
    if (!data.evidence.length) return out.child(note(t, "No usable changes for this comparison."));
    return out.child(h_flex().gap(6).flex_wrap()
      .child(button(t, "cd-evidence", job.showEvidence ? "Hide diff excerpts" : `Review ${data.evidence.length} diff excerpt(s)`, (cx) => {
        job.showEvidence = !job.showEvidence;
        cx.notify();
      }))
      .child(button(t, "cd-generate", "Generate diagram", job.model && !job.step ? (cx) => this.draw(job, cx) : null, true)))
      .when(Boolean(job.model), (el) => el.child(note(t, `Generate sends these excerpts to ${job.model} through OpenCode.`)))
      .when(Boolean(job.showEvidence), (el) => el.child(v_flex().id("cd-patches").max_h(250).overflow_y_scrollbar().gap(10)
        .children(data.evidence.map((entry) => div().text_size(11).font_family("JetBrains Mono")
          .child(typeof entry === "string" ? entry : `${entry.path} (${entry.status}${entry.partial ? ", partial" : ""})\n${entry.patch}`)))));
  }

  render() {
    const t = theme();
    const context = this.target ?? this.context();
    const job = this.job?.key === this.contextKey(context) ? this.job : null;
    const base = v_flex().id("cd-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13);
    const root = this.launch.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    return root
      .on_size_change((size, cx) => {
        const width = Math.round(size.width / (settings().zoom || 1));
        if (this.width === width) return;
        this.width = width;
        cx.notify();
      })
      .child(h_flex().flex_none().px(12).py(8).gap(6).items_center().border_b_1().border_color(strokeColor(t))
        .child(div().flex_1().font_semibold().child("Change Diagrams"))
        .when(Boolean(this.launch.overlay), (el) => el.child(button(t, "cd-close", "Close", () => closeOverlay(this.launch.overlay)))))
      .child(v_flex().id("cd-body").min_w(0).min_h(0).flex_1().overflow_y_scrollbar().p(12).gap(9)
        .child(note(t, "Compare how the code behaved before and after in one diagram."))
        .child(h_flex().gap(5).flex_wrap().children(Object.entries(SOURCES).map(([id, label]) =>
          button(t, `cd-source-${id}`, label, (cx) => {
            if (id === this.source) return;
            this.source = id;
            this.job = null;
            cx.notify();
          }, id === this.source))))
        .child(note(t, this.source === "session" ? "Recorded Edits can include files outside Git."
          : this.source === "commit" ? "Compare a commit to its first parent. Enter a SHA, tag, or branch."
            : "Compare the tracked working tree, including staged and unstaged changes."))
        .when(this.source === "commit", (el) => el.child(stroke(Input.new(this.ref).h(30).w_full(), t).rounded(RADIUS.sm)))
        .child(stroke(Input.new(this.filter).h(30).w_full(), t).rounded(RADIUS.sm))
        .child(h_flex().child(button(t, "cd-review", "Load changes", job?.step ? null : (cx) => this.review(cx))))
        .when(Boolean(job?.step), (el) => el.child(note(t, job.step)))
        .when(Boolean(job?.error), (el) => el.child(div().text_color(t.ansi1).child(job.error)))
        .when(Boolean(job?.error && job.errorGeneration?.attempts?.length), (el) => el.child(costNote(t, job.errorGeneration)))
        .when(Boolean(job?.comparison), (el) => el.child(this.comparison(t, job)))
        .when(Boolean(job?.result), (el) => el.child(this.result(t, job))));
  }
}
