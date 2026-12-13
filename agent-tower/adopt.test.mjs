// node adopt.test.mjs: a Herdr space becomes a task (adopt.js, the row menu's "Make a task"). A
// made-up machine set with every shape BUILD2-ADOPT lists; what each space becomes; the labels read
// back through model.js as one task per space; a second time that changes nothing, a failed label;
// and New space's task from birth and the agents that join it.
import assert from "node:assert/strict";
import * as model from "./mods/agent-tower/model.js";
import { spacePlan, labelsOf, makeTask, beforeNew, bornSpace, birthLabels, joinLabels, rowSpace } from "./mods/agent-tower/adopt.js";

setTimeout(() => {
  console.error("adopt.test.mjs took over 30 s");
  process.exit(1);
}, 30000).unref();

const H = 3600e3, D = 24 * H;
const NOW = Date.UTC(2026, 10, 15, 12);
const claude = { key: "claude", name: "Claude Code", agent: true, shell: false };
const pi = { key: "pi", name: "pi", agent: true, shell: false };
const zsh = { key: "shell", name: "zsh", agent: false, shell: true };

const config = {
  areas: [{ id: "work", label: "Work", machines: ["work-vps"] }, { id: "personal", label: "Personal", default: true }],
  recipes: [],
};

const spaceList = [];
const terms = [];
const agentRows = [];
let n = { "": 0, "work-vps": 0, "home-box": 0 };
const space = (name, machine = null, named = true) => {
  const local = `s${spaceList.filter((s) => s.machine === machine).length + 1}`;
  const s = { id: machine ? `${machine}/${local}` : local, local, index: spaceList.length, name, named, folder: `~/work/${name}`, machine, active: false, tabs: [] };
  spaceList.push(s);
  return s;
};
// One terminal; tab: its tab index in the space (null: no pane, started by another terminal).
const term = (s, { program = claude, status = "idle", tab = 0, parent = null, state = "live", title = "", labels = {}, quietDays = 9 } = {}) => {
  const m = s.machine ?? "";
  n[m] += 1;
  const address = `${s.machine ? `${s.machine}/` : ""}t${n[m]}`;
  const t = {
    address, state, program, status: program.agent ? (state === "live" ? status : "done") : undefined, title,
    parent: parent?.address, status_ms: NOW - quietDays * D, created_ms: NOW - (quietDays + 3) * D,
    labels: { ...(parent ? {} : { "herdr.space": s.local }), where: `${s.name} / ${program.name}`, ...labels },
  };
  terms.push(t);
  if (state === "live" && program.agent && tab != null) agentRows.push({ address, pane: `${address}-p`, space: s.id, tab_index: tab, status: t.status });
  return t;
};

// 1. One agent with a pane (most common): eight of them, three on the work server.
for (const [name, m, days] of [["invoice parser", null, 8], ["garden plan", null, 12], ["thesis notes", "home-box", 10], ["recipe box", null, 14],
  ["billing sync", "work-vps", 7], ["search index", "work-vps", 9], ["rate limiter", "work-vps", 11], ["router setup", "home-box", 13]]) {
  term(space(name, m), { title: `✳ ${name}`, quietDays: days });
}
// 2. Two to four agents in separate tabs, none started by another.
{
  const s = space("tax forms");
  term(s, { tab: 0, quietDays: 6 });
  term(s, { program: pi, tab: 1, quietDays: 6 });
  term(s, { tab: 2, quietDays: 8 });
}
// 3. One agent with a pane and 13 children without panes.
{
  const s = space("ledger export", "work-vps");
  const lead = term(s, { status: "working", quietDays: 0 });
  for (let i = 0; i < 13; i++) term(s, { parent: lead, tab: null, status: i < 2 ? "working" : "idle", quietDays: 0 });
}
// 4. Agents plus a plain shell tab.
{
  const s = space("docs site");
  term(s, { tab: 0, quietDays: 9 });
  term(s, { program: zsh, tab: 1 });
}
// 5. A space whose only terminal is a shell (the separate row at the bottom).
term(space("course notes"), { program: zsh });
// 6. Live and many finished terminals: 6 live, 10 finished.
{
  const s = space("bond ladder", "work-vps");
  const lead = term(s, { status: "working", quietDays: 0 });
  for (let i = 0; i < 5; i++) term(s, { parent: lead, tab: null, quietDays: 0 });
  for (let i = 0; i < 10; i++) term(s, { parent: lead, tab: null, state: "ended", quietDays: 1 });
}
// 7. A space that already hosts a Tower task, plus an unrelated older agent in another tab.
{
  const s = space("tower build");
  const lead = term(s, { tab: 0, status: "working", quietDays: 0, labels: { "task.id": "k7x2q", "task.role": "lead", "task.title": "Tower build", "task.area": "work", "task.by": "raw" } });
  term(s, { parent: lead, tab: null, labels: { "task.id": "k7x2q", "task.role": "worker" }, quietDays: 0 });
  term(s, { tab: 1, title: "✳ Old sidebar notes", quietDays: 20 });
}
// 8. An unnamed space (Herdr names it after its folder) and a finished-only space.
term(space("~", null, false), { title: "✳ Bird feeder", quietDays: 5 });
term(space("old probe", "home-box"), { state: "ended", quietDays: 16 });
// 9. The Personal area's Eye, in a space of its own: never touched.
term(space("eye"), { quietDays: 0, labels: { "tower.eye": "1", "tower.area": "personal" } });
// 10. Titles. An unnamed space Herdr named after its repo folder keeps that name, not the lead's
// stale conversation title. A home-folder name (Downloads, the user's name) gives way to the lead's
// own title. A title another task already has gets the machine, else a number.
term(space("billing-api", null, false), { title: "✳ Old chat about logging", quietDays: 4 });
term(space("Downloads", "home-box"), { title: "✳ garden plan", quietDays: 3 });
term(space("me"), { title: "✳ Bird feeder", quietDays: 2 });
// 11. One name, two spaces on different machines.
term(space("notes"), { quietDays: 1 });
term(space("notes", "home-box"), { quietDays: 1 });


const fixture = { terms, spaces: spaceList, agents: agentRows, config, now: NOW, home: "/home/me" };
let k = 0;
const ids = () => `id${++k}`;

// What each space becomes, alone (as "Make a task" sees it): its title clashes only with tasks that exist.
const planOf = (name, machine = null, f = fixture) => spacePlan({ ...f, space: spaceList.find((x) => x.name === name && x.machine === machine) }, ids);
const short = (e) => (e.skip ? [e.skip, ...e.apart.map((x) => `${x.lead} "${x.title}" in ${x.area}`)] : [`"${e.title}" in ${e.area}`, e.lead, e.workers.join(" "), e.shells.join(" ")]);
assert.deepEqual([
  planOf("invoice parser"), planOf("billing sync", "work-vps"), planOf("tax forms"), planOf("ledger export", "work-vps"), planOf("docs site"),
  planOf("course notes"), planOf("tower build"), planOf("~"), planOf("old probe", "home-box"), planOf("eye"), planOf("billing-api"), planOf("Downloads", "home-box"),
].map(short), [
  ['"invoice parser" in personal', "t1", "", ""],
  ['"billing sync" in work', "work-vps/t1", "", ""],
  ['"tax forms" in personal', "t4", "t5 t6", ""],
  ['"ledger export" in work', "work-vps/t4", "", ""],
  ['"docs site" in personal', "t7", "", "t8"],
  ['"course notes" in personal', "t9", "", ""],
  ["hosts task k7x2q", 't12 "tower build 2" in work'],
  ['"Bird feeder" in personal', "t13", "", ""],
  ["has nothing live"],
  ["is the Eye's"],
  ['"billing-api" in personal', "t15", "", ""],
  ['"garden plan" in personal', "home-box/t4", "", ""],
], "a real space keeps its name; a home-folder name takes the lead's own title; beside a Work task, an older agent goes to Work");
// The lead is the first agent in Herdr's order, whatever the terminal numbers say.
const swapped = { ...fixture, agents: [...agentRows].sort((a, b) => (a.address === "t6" ? -1 : b.address === "t6" ? 1 : 0)) };
assert.equal(planOf("tax forms", null, swapped).lead, "t6");
// Labels only, and only on live top-level terminals: no child, finished terminal or Eye.
const ledger = planOf("ledger export", "work-vps");
assert.deepEqual(labelsOf(ledger), [["work-vps/t4", `task.id=${ledger.id}`, "task.role=lead", "task.title=ledger export", "task.area=work", "task.by=adopt"]]);
assert.deepEqual(labelsOf(planOf("docs site"))[1].slice(1).filter((p) => !p.startsWith("task.id=")), ["task.role=shell"]);

// makeTask, space after space, as the menu would: each labels its space; read back through the model,
// one task per space, in the right area, nothing loose, unique titles (a later one sees the earlier
// ones as taken); children follow their lead.
const sent = [];
const env = (state, label = null) => ({ ...fixture, terms: state, label: label ?? (async (address, pairs) => {
  sent.push([address, ...pairs]);
  const t = state.find((x) => x.address === address);
  for (const p of pairs) t.labels[p.slice(0, p.indexOf("="))] = p.slice(p.indexOf("=") + 1);
  return { code: 0, stderr: "" };
}) });
const live = JSON.parse(JSON.stringify(terms));
const results = [];
for (const sp of spaceList) results.push([sp.name, await makeTask(sp.id, env(live))]);
assert.deepEqual(results.filter(([, r]) => !r.ok).map(([n, r]) => [n, r.why]), [["old probe", "old probe has nothing live"], ["eye", "eye is the Eye's"]]);
assert.equal(sent.length, 23);
const byAddress = new Map(terms.map((t) => [t.address, t]));
assert.ok(sent.every(([a]) => byAddress.get(a).state === "live" && !byAddress.get(a).parent), "only live terminals opened in the space itself");
const m = model.taskModel({ terms: live, listed: new Map(agentRows.map((a) => [a.address, a.status])), spaces: spaceList, config, changes: new Map(), now: NOW });
assert.equal(m.items.length, 21);
assert.equal(m.loose.length, 0);
assert.deepEqual(model.shellSpaces(spaceList, live).map((s) => s.name), ["old probe"]);
const titles = m.items.map((i) => model.titleOf(i).toLowerCase());
assert.equal(new Set(titles).size, titles.length, `unique titles: ${titles}`);
const item = (title) => m.items.find((i) => model.titleOf(i) === title);
assert.equal(item("ledger export").live.length, 14, "the lead and its 13 children");
assert.equal(item("course notes").lead.address, "t9", "a shell-only space: its shell leads");
assert.ok(item("docs site").live.some((t) => t.address === "t8"), "the plain shell belongs to its task");
assert.equal(item("Tower build").taskId, "k7x2q", "the task already there is untouched");
assert.equal(item("tower build 2").area, "work");
assert.ok(item("Bird feeder 2") && item("notes · home-box"), "a title an earlier one took gets a number, else its machine");
// Again: every space is a task now.
const n0 = sent.length;
assert.deepEqual(await makeTask(spaceList.find((x) => x.name === "tax forms").id, env(live)), { ok: false, why: `tax forms hosts task ${live.find((t) => t.address === "t4").labels["task.id"]}` });
assert.equal(sent.length, n0);
assert.deepEqual(await makeTask("s404", env(live)), { ok: false, why: "the space is gone" });
// A label that fails (a machine link down) is reported, and the rest still go.
const unlabelled = JSON.parse(JSON.stringify(terms));
const partial = await makeTask("work-vps/s4", env(unlabelled, async (a) => (a === "work-vps/t4" ? { code: 1, stderr: "machine work-vps: not connected" } : { code: 0 })));
assert.deepEqual(partial, { ok: false, why: "not labelled (try again): work-vps/t4: machine work-vps: not connected" });

// From now on. "New space": the space that was not there before, on that machine, once its first
// terminal is live; its labels make that terminal lead a task titled with the space's name.
const before = beforeNew(spaceList, null);
const fresh = { id: "s99", local: "s99", index: 99, name: "new notes", named: true, folder: "~", machine: null };
const otherMachine = { id: "home-box/s99", local: "s99", index: 100, name: "elsewhere", named: true, folder: "~", machine: "home-box" };
assert.equal(bornSpace(before, [...spaceList, fresh], terms), null, "no terminal in it yet");
const shellThere = { address: "t90", state: "live", program: zsh, labels: { "herdr.space": "s99" } };
assert.deepEqual(bornSpace(before, [...spaceList, otherMachine, fresh], [...terms, shellThere]), { space: fresh, address: "t90" });
assert.deepEqual(birthLabels(fresh, "personal", "nw1"), ["task.id=nw1", "task.role=lead", "task.title=new notes", "task.area=personal", "task.by=space"]);
// An agent opened later in a tab joins its space's task when that task came from New space or adopt,
// and only when the space holds that one task; never an Eye, and never a child (it follows its parent).
const later = (address, local, extra = {}) => ({ address, state: "live", program: claude, status: "idle", labels: { "herdr.space": local, ...extra } });
const taxId = live.find((t) => t.address === "t4").labels["task.id"];
const local = (name) => spaceList.find((x) => x.name === name).local;
const after = [...live, later("t91", local("tax forms")), later("t92", local("tower build")), later("t93", local("tax forms"), { "tower.eye": "1" }),
  { ...later("t94", local("tax forms")), labels: {}, parent: "t91" }];
assert.deepEqual(joinLabels({ terms: after, spaces: spaceList }), [["t91", `task.id=${taxId}`, "task.role=worker"]],
  "tax forms (adopted) takes t91; tower build (two tasks) never; the Eye and t94 (a child) are not asked");
const raw = [...terms, later("t95", local("tower build"))];
assert.deepEqual(joinLabels({ terms: raw, spaces: spaceList }), [], "a task tower-new started is never joined");
// The row menu's "Make a task": the space the row stands for.
const notes = spaceList.find((x) => x.name === "course notes");
assert.equal(rowSpace(notes, spaceList), notes, "a shell space row");
assert.equal(rowSpace({ key: "agent:t1", space: spaceList[0], lead: terms[0] }, spaceList), spaceList[0], "an agent row");

console.log("adopt ok");
