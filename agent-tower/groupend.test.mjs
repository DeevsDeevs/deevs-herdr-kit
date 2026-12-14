// node groupend.test.mjs: a right-click on the Idle, Earlier and Done headers opens a menu that ends
// the whole group after one question, which names plain shells; Working and Needs you have none.
// A task that starts working while the question is open is left out, and the question asked again.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

setTimeout(() => {
  console.error("groupend.test.mjs took over 30 s");
  process.exit(1);
}, 30000).unref();
const stubs = new URL("./perf/mod-stubs.mjs", import.meta.url).href;
registerHooks({ resolve: (s, c, next) => (["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: stubs, shortCircuit: true } : next(s, c)) });
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { default: List } = await import("./mods/agent-tower/main.js");
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

// Made-up tasks on this computer: two idle (one with a worker, a plain shell and an ended worker), one
// idle whose lead ended while its worker waits on a prompt, one quiet for days, one working, one
// waiting on the person, one just finished.
const claude = { key: "claude", name: "Claude Code", agent: true }, zsh = { key: "shell", name: "zsh", shell: true, agent: false };
const hour = 3600e3;
const term = (address, id, role, status, ago, extra = {}) => ({ address, state: "live", program: role === "shell" ? zsh : claude,
  status: role === "shell" ? undefined : status, status_ms: Date.now() - ago, ...extra,
  labels: { "task.id": id, "task.role": role, ...(role === "lead" ? { "task.title": `${id} title`, "task.area": "personal" } : {}) } });
const terms = [
  term("t1", "seed", "lead", "idle", hour), term("t2", "seed", "worker", "idle", hour, { parent: "t1" }), term("t3", "seed", "shell", null, hour, { parent: "t1" }),
  term("t8", "seed", "worker", "idle", hour, { parent: "t1", state: "ended" }),
  term("t4", "kiln", "lead", "idle", 2 * hour),
  term("g1", "gate", "lead", "idle", 3 * hour, { state: "ended" }), term("g2", "gate", "worker", "blocked", 3 * hour, { parent: "g1" }),
  term("t9", "dune", "lead", "done", 2 * 60e3),
  term("t5", "loom", "lead", "idle", 3 * 24 * hour),
  term("t6", "harbor", "lead", "working", 60e3),
  term("t7", "ferry", "lead", "blocked", 60e3),
];
const fx = (globalThis.__fx = {
  fixture: { terms, agents: terms.filter((t) => t.status).map((t) => ({ address: t.address, status: t.status })), spaces: [], machines: [] },
  files: {}, shared: {}, props: {}, log: [], hcCalls: [], elements: 0, calls: 0, rights: {}, overlays: [], texts: [],
  layout: { id: "root", children: [{ id: "sidebar", size: { px: 300 }, children: [{ id: "tower-list", content: { mod: "agent-tower" } }] }] },
});
const cx = { notify() {}, focus_handle: () => ({ focus() {} }), stop_propagation() {}, spawn: (f) => void Promise.resolve().then(() => f(cx)).catch(() => null),
  timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) } };
const list = new List();
list.init({}, cx);
await settle();
list.render(cx);
await settle();
list.render(cx);

assert.ok(fx.rights["at-g-idle"] && fx.rights["at-g-earlier"] && fx.rights["at-g-done"], "Idle, Earlier and Done headers have a menu");
assert.ok(!fx.rights["at-g-working"] && !fx.rights["at-g-needs"], "Working and Needs you have none");
fx.rights["at-g-done"](null, cx);
assert.deepEqual(fx.overlays.at(-1).props.keys, ["task:dune"]);
// Idle: the task whose worker is blocked on a prompt is never in it, though it sits in Idle.
fx.rights["at-g-idle"](null, cx);
const opened = fx.overlays.at(-1).props;
assert.equal(opened.group, true);
assert.equal(opened.space, null, "no space menu for a group");
assert.deepEqual([...opened.keys].sort(), ["task:kiln", "task:seed"]);

// The group's menu: only End, then one question counting tasks, agents and shells.
fx.props = { ...opened, overlay: "o1" };
const menu = new List();
menu.init(fx.props, cx);
menu.render(cx); // the menu itself draws before any question
assert.deepEqual(menu.menuActions().map((a) => a.label), ["End all 2…"]);
menu.menuActions()[0].act(cx);
await settle();
fx.texts.length = 0;
menu.render(cx);
assert.ok(fx.texts.includes("End these 2 tasks (3 agents, 1 shell)?"), fx.texts.join(" | "));
assert.ok(fx.texts.includes("End all 2"));

// Meanwhile one turns blocked on a prompt: the question is asked again without it, nothing ends yet.
const turn = (address, status) => {
  terms.find((t) => t.address === address).status = status;
  fx.fixture.agents.find((a) => a.address === address).status = status;
};
turn("t4", "blocked");
menu.confirmClose(cx);
await settle();
assert.equal(fx.shared["agent-tower.request"] ?? null, null, "nothing ends on a changed group");
assert.deepEqual(menu.closeKeys, ["task:seed"]);
// Back to idle and asked again from the start; then it starts working instead.
turn("t4", "idle");
menu.init(fx.props, cx);
menu.menuActions()[0].act(cx);
await settle();
turn("t4", "working");
menu.confirmClose(cx);
await settle();
assert.equal(fx.shared["agent-tower.request"] ?? null, null, "nothing ends on a changed group");
assert.deepEqual(menu.closeKeys, ["task:seed"]);
fx.texts.length = 0;
menu.render(cx);
assert.ok(fx.texts.some((x) => x.startsWith("End seed title")), fx.texts.join(" | "));
menu.confirmClose(cx);
await settle();
const req = fx.shared["agent-tower.request"];
assert.equal(req.action, "close");
assert.deepEqual(req.keys, ["task:seed"]);
assert.deepEqual(req.addresses, ["t1", "t2", "t3", "t8"]);
assert.equal(req.group, true);

// The list, ending a group request: a task that turned working, blocked or needing you after the
// question is kept (here kiln, working since), the rest ended.
fx.hcCalls = [];
fx.props = {};
fx.shared["agent-tower.request"] = null;
list.render(cx);
await settle();
list.closeItem({ keys: ["task:seed", "task:kiln"], addresses: ["t1", "t2", "t3", "t4", "t8"], group: true }, cx);
for (let i = 0; i < 4; i++) await settle();
assert.deepEqual(fx.hcCalls.filter((a) => a[0] === "kill").map((a) => a[1]).sort(), ["t1", "t2", "t3", "t8"]);
console.log("groupend ok");
