// A pending guide update belongs on the existing status icon and Eye tooltips.
// It must cost no title width, add no control and leave an ordinary draw unchanged.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

setTimeout(() => {
  console.error("guide-state.test.mjs took over 30 s");
  process.exit(1);
}, 30000).unref();
const stubs = new URL("./perf/mod-stubs.mjs", import.meta.url).href;
registerHooks({ resolve: (s, c, next) => (["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: stubs, shortCircuit: true } : next(s, c)) });
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const clock = Date.UTC(2026, 10, 15, 12);
Date.now = () => clock;
const model = await import("./mods/agent-tower/model.js");
const { default: List } = await import("./mods/agent-tower/main.js");
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

const A = "0123456789ab", B = "ba9876543210";
const claude = { key: "claude", name: "Claude Code", agent: true };
const term = (address, id, role, status, extra = {}, labels = {}) => ({ address, state: "live", program: claude, status, status_ms: clock - 60e3, ...extra,
  labels: { "task.id": id, "task.role": role, ...(role === "lead" ? { "task.title": `${id} title`, "task.area": "personal" } : {}), ...labels } });

// ── The rule (model.guidesPending). ──
const lead = (labels, extra) => term("L", "kiln", "lead", "working", extra, labels);
assert.equal(model.guidesPending(lead({ "tower.guides": `pending:${A}` })), A);
assert.equal(model.guidesPending({ address: "E", state: "live", labels: { "tower.eye": "1", "tower.area": "personal", "tower.guides": `pending:${A}` } }), A, "the Eye too");
for (const v of [undefined, "", "pending", "pending:", `pending:${A.slice(1)}`, `pending:${A}0`, `pending:${A.toUpperCase()}`, "pending:0123456789xy",
  `pending:${A}\n`, ` pending:${A}`, `Pending:${A}`, `current:${A}`, `served:${A}`, A, "1"]) {
  assert.equal(model.guidesPending(lead(v === undefined ? {} : { "tower.guides": v })), null, `ignored: ${JSON.stringify(v)}`);
}
assert.equal(model.guidesPending(lead({ "tower.guides": `pending:${A}`, "task.was": "lead" })), null, "a replaced lead");
assert.equal(model.guidesPending(term("L", "kiln", "worker", "idle", {}, { "tower.guides": `pending:${A}`, "task.was": "lead" })), null, "a former lead, now a worker");
assert.equal(model.guidesPending(term("w", "kiln", "worker", "idle", {}, { "tower.guides": `pending:${A}` })), null, "a worker");
assert.equal(model.guidesPending(lead({ "tower.guides": `pending:${A}` }, { state: "ended" })), null, "an ended lead");
assert.equal(model.guidesPending(null), null);

// ── The model's memo: the label is part of its key, and changes nothing but the lead's own labels. ──
const world = (guides) => [
  term("t1", "seed", "lead", "idle"), term("t2", "seed", "worker", "idle", { parent: "t1" }),
  term("t4", "kiln", "lead", "working", {}, guides == null ? {} : { "tower.guides": guides }),
  term("t6", "harbor", "lead", "working"),
  term("t7", "ferry", "lead", "blocked"),
];
const listed = new Map(world().filter((t) => t.status).map((t) => [t.address, t.status]));
const ctx = (guides) => ({ terms: world(guides), listed, spaces: [], config: model.DEFAULTS, changes: new Map(), changesVersion: 0, seen: {}, now: clock, titles: {}, reach: [], eye: null });
const memo = {};
const plain = model.taskModelOnce(ctx(null), memo);
assert.equal(model.taskModelOnce(ctx(null), memo), plain, "nothing new: the same model, no pass");
const kiln = (m) => m.all.find((i) => i.key === "task:kiln");
const first = model.taskModelOnce(ctx(`pending:${A}`), memo);
assert.notEqual(first, plain, "a label set on the same lead is a new pass");
assert.equal(memo.why, "terminals");
assert.equal(model.guidesPending(kiln(first).lead), A);
assert.equal(model.guidesPending(kiln(model.taskModelOnce(ctx(`pending:${B}`), memo)).lead), B, "the label changed on the same lead");
assert.equal(model.guidesPending(kiln(model.taskModelOnce(ctx(`served:${B}`), memo)).lead), null, "served: nothing left");
assert.equal(model.guidesPending(kiln(model.taskModelOnce(ctx(null), memo)).lead), null, "label gone: nothing left");
const facts = (m) => m.all.map((i) => [i.key, i.title, i.area, i.group, i.state, i.word, i.status, i.top, i.changed, i.stale, JSON.stringify(i.need), i.tree.length]);
assert.deepEqual(facts(first), facts(plain), "no state, word, group or order moves with the label");

// ── The list. ──
const terms = world(null);
const eye = { address: "E", state: "live", program: claude, status: "idle", status_ms: clock - 60e3, labels: { "tower.eye": "1", "tower.area": "personal" } };
const fx = (globalThis.__fx = {
  fixture: { terms: [...terms, eye], agents: [...terms, eye].filter((t) => t.status).map((t) => ({ address: t.address, status: t.status })), spaces: [], machines: [] },
  files: {}, shared: {}, props: {}, log: [], hcCalls: [], elements: 0, calls: 0, rights: {}, clicks: {}, tips: {}, overlays: [], texts: [],
  layout: { id: "root", children: [{ id: "sidebar", size: { px: 300 }, children: [{ id: "tower-list", content: { mod: "agent-tower" } }] }] },
});
const cx = { notify() {}, focus_handle: () => ({ focus() {} }), stop_propagation() {}, spawn: (f) => void Promise.resolve().then(() => f(cx)).catch(() => null),
  timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) } };
const list = new List();
list.init({}, cx);
for (let i = 0; i < 3; i++) {
  await settle();
  list.render(cx);
}
const set = (address, labels) => {
  const t = fx.fixture.terms.find((x) => x.address === address);
  const next = { ...t.labels, ...labels };
  for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
  t.labels = next;
};
const draw = () => {
  Object.assign(fx, { elements: 0, calls: 0, texts: [], tips: {}, rights: {}, clicks: {} });
  list.render(cx);
  return { elements: fx.elements, calls: fx.calls, texts: fx.texts, tips: fx.tips, menus: Object.keys(fx.rights).sort(), clicks: Object.keys(fx.clicks).sort() };
};
const TIP = "at-guides-task:kiln";
const HINT = "The lead has new instructions to load.";
const EYE_HINT = "The Eye has new instructions to load.";
const base = draw();
assert.ok(base.texts.includes("kiln title") && base.texts.includes("Eye"), base.texts.join(" | "));
assert.ok(!base.texts.includes("Guides"));
assert.deepEqual(draw(), base, "two ordinary draws are the same");
// What this made-up list (an Eye and four tasks) took before the mark was built: 526 builder calls, 70 elements.
assert.deepEqual([base.calls, base.elements], [526, 70], "a list without the label draws as it did before the mark");

// A pending update reuses the existing 18 px target. No new elements or text.
set("t4", { "tower.guides": `pending:${A}` });
const marked = draw();
assert.equal(marked.tips[TIP], HINT);
assert.deepEqual(marked.texts, base.texts);
assert.deepEqual([marked.menus, marked.clicks], [base.menus, base.clicks]);
assert.equal(marked.elements, base.elements);
assert.equal(marked.calls, base.calls + 2, "one id and one tooltip");
set("t4", { "tower.guides": `pending:${B}` });
assert.deepEqual(draw(), marked, "a different version keeps the same plain language");
list.menuFor = "task:kiln";
list.menuAt = clock;
assert.equal(draw().tips[TIP], undefined, "stay clear of a row menu");
list.menuFor = null;
list.tipsQuiet = true;
assert.equal(draw().tips[TIP], undefined, "stay quiet during scrolling");
list.tipsQuiet = false;
assert.deepEqual(draw(), marked);

// Anything else, and the label gone: an ordinary draw again, call for call.
for (const v of [`served:${B}`, `current:${B}`, `pending:${B}0`, `pending:${B.toUpperCase()}`, "", null]) {
  set("t4", { "tower.guides": v });
  assert.deepEqual(draw(), base, `back to the ordinary draw: ${JSON.stringify(v)}`);
}

// A replaced lead keeps its label and shows nothing; the new lead shows only its own.
set("t4", { "tower.guides": `pending:${A}`, "task.role": "worker", "task.was": "lead", "task.title": null, "task.area": null });
fx.fixture.terms.push(term("t5", "kiln", "lead", "working"));
fx.fixture.agents.push({ address: "t5", status: "working" });
assert.equal(draw().tips[TIP], undefined, "ignore a former lead");
set("t5", { "tower.guides": `pending:${B}` });
assert.equal(draw().tips[TIP], HINT);
set("t5", { "tower.guides": null });

// An Eye uses its existing icon, including when a task is also pending.
const plainEye = draw();
set("E", { "tower.guides": `pending:${A}` });
const eyed = draw();
assert.equal(eyed.tips["at-eye-guides"], EYE_HINT);
assert.deepEqual(eyed.texts, plainEye.texts);
assert.equal(eyed.elements, plainEye.elements);
assert.equal(eyed.calls, plainEye.calls + 2);
assert.deepEqual([eyed.menus, eyed.clicks], [plainEye.menus, plainEye.clicks]);
set("t5", { "tower.guides": `pending:${B}` });
const both = draw();
assert.equal(both.tips[TIP], HINT);
assert.equal(both.tips["at-eye-guides"], EYE_HINT);
assert.deepEqual(both.texts, plainEye.texts);
set("t5", { "tower.guides": null });
set("E", { "tower.guides": `served:${A}` });
assert.deepEqual(draw(), plainEye);
console.log("guide-state ok");
