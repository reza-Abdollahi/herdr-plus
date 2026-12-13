import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

async function setup(enabled) {
  const state = new Map([["herdr-plus-usage.enabled", enabled]]);
  const calls = { exec: 0, timers: [], spawn: 0 };
  const cx = {
    notify() {},
    spawn(fn) { calls.spawn++; return fn(cx); },
    timer: {
      every(ms, fn) { const task = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; calls.timers.push(task); return task; },
      after(ms, fn) { const task = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; calls.timers.push(task); return task; },
    },
  };
  const element = () => new Proxy({}, { get: (_target, key) => key === "on_click" ? (fn) => { calls.click = fn; return element(); } : () => element() });
  const host = Object.fromEntries("spaces agents theme run window keys exec appHome settings shared setShared".split(" ").map((key) => [key, () => undefined]));
  Object.assign(host, { shared: (key) => state.get(key), setShared: (key, value) => state.set(key, value), exec: async () => { calls.exec++; return { code: 1, stderr: "offline" }; }, appHome: () => "/scratch", theme: () => ({}) });
  const modules = {
    herdr: host,
    "gpui-kit": { View: class {}, div: element, svg: element, image: element },
    "gpui-base": { h_flex: element, v_flex: element, Popover: {} },
    "fs/promises": { exists: async () => false },
  };
  const source = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-usage/main.js", import.meta.url), "utf8"));
  await source.link((id) => {
    if (id === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-usage/_kit/ui-tokens.js", import.meta.url), "utf8"));
    return new SyntheticModule(Object.keys(modules[id]), function () { for (const [k, v] of Object.entries(modules[id])) this.setExport(k, v); });
  });
  await source.evaluate();
  const view = new source.namespace.default();
  return { view, cx, calls, state };
}

test("usage is inert until enabled and stops polling after disabling", async () => {
  const { view, cx, calls, state } = await setup(false);
  view.init({}, cx);
  assert.equal(calls.exec, 0);
  assert.equal(calls.timers.length, 0);
  assert.equal(calls.spawn, 0);
  view.render(cx);
  calls.click(null, cx);
  assert.equal(state.get("herdr-plus-usage.enabled"), true);
  assert.equal(calls.exec, 6);
  const recurring = calls.timers.filter((t) => t.ms !== 60_000);
  assert.equal(recurring.length, 8);
  view.setEnabled(false, cx);
  assert.equal(state.get("herdr-plus-usage.enabled"), false);
  assert.ok(calls.timers.every((task) => task.cancelled));
  for (const task of recurring) task.fn(cx);
  assert.equal(calls.exec, 6);
});

test("an already enabled status starts all providers", async () => {
  const { view, cx, calls } = await setup(true);
  view.init({}, cx);
  assert.equal(calls.exec, 6);
  assert.equal(calls.timers.filter((task) => task.ms !== 60_000).length, 8);
});

test("an absent opt-in key is off", async () => {
  const { view, cx, calls, state } = await setup(false);
  state.delete("herdr-plus-usage.enabled");
  view.init({}, cx);
  view.render(cx);
  assert.equal(calls.exec, 0);
  assert.equal(calls.timers.length, 0);
  assert.equal(calls.spawn, 0);
});
