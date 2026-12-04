// Projects (PROJECTS.md): tower-project new, ls and move through the inbox; tower-new --project; the
// list grouped under project rows (and an area without projects as before); the project row's menu
// and the task menu's Move to project. Every name is made up.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import * as model from "./mods/agent-tower/model.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const stubs = join(here, "io-stubs.mjs");
registerHooks({ resolve: (s, c, next) => (["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: new URL(`file://${stubs}`).href, shortCircuit: true } : next(s, c)) });

let clock = Date.UTC(2026, 10, 15, 12);
Date.now = () => clock;
const TOWER = "/made/up/app/agent-tower";
const CONFIG = `${TOWER}/config.json`;
const INBOX = `${TOWER}/inbox`;
const OUTBOX = `${TOWER}/outbox`;
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
const SETTINGS = {
  perf: false,
  areas: [{ id: "work", label: "Work", machines: ["vps"] }, { id: "personal", label: "Personal", default: true }],
  recipes: [{ id: "personal-lead", label: "A lead here", area: "personal" }, { id: "work-lead", label: "On vps", area: "work", machine: "vps" }],
};
function world(settings = SETTINGS) {
  globalThis.__fx = { files: { [CONFIG]: JSON.stringify(settings, null, 2) }, shared: {}, elements: 0, calls: 0, props: {}, execs: [], watchers: [], failFind: 0,
    active: true, runs: [], made: [], hcCalls: [],
    fixture: { terms: [], agents: [], spaces: [], machines: [{ name: "vps", state: "connected" }] },
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 320 } }, { id: "work-view", active: "main", children: [{ id: "main" }, { id: "tower-stage" }] }] } };
  return globalThis.__fx;
}
async function copy() {
  const { default: AgentTasks } = await import("./mods/agent-tower/main.js");
  const timers = [];
  const cx = { focus_handle: () => ({ focus() {} }), notify() {}, stop_propagation() {}, spawn(f) { Promise.resolve().then(() => f(cx)).catch((e) => console.error(e)); },
    timer: { every: (ms, f) => (timers.push({ ms, f, next: clock + ms }), { cancel() {} }), after: () => ({ cancel() {} }) } };
  const v = new AgentTasks();
  v.init({}, cx);
  await settle();
  v.render(cx);
  await settle();
  const tick = async (ms) => {
    const to = clock + ms;
    for (;;) {
      const due = timers.filter((x) => x.ms <= 30000 && x.next <= to).sort((x, y) => x.next - y.next)[0];
      if (!due) break;
      clock = Math.max(clock, due.next);
      due.next += due.ms;
      due.f(cx);
      await settle();
    }
    clock = to;
    await settle();
  };
  let n = 0;
  // One request through the inbox, as the scripts write it; its answer, parsed.
  const ask = async (req) => {
    const id = `req-p${++n}`;
    globalThis.__fx.files[`${INBOX}/${id}.json`] = JSON.stringify({ ...req, at: clock });
    const w = globalThis.__fx.watchers.splice(0).filter((x) => x.dir === INBOX);
    for (const x of w) x.ok([`${INBOX}/${id}.json`]);
    await settle();
    await settle();
    const a = globalThis.__fx.files[`${OUTBOX}/${id}.json`];
    return a ? JSON.parse(a) : null;
  };
  return { v, cx, tick, ask };
}
const lead = (address, id, labels = {}) => ({ address, state: "live", status: "idle", turn: 1, cwd: `/home/me/tasks/${id}`, program: { agent: true, name: "Claude Code" },
  labels: { "task.id": id, "task.role": "lead", "task.title": `Made-up ${id}`, "task.area": "personal", ...labels } });

// The model's parts.
{
  const config = model.parseConfig({ ...SETTINGS, projects: [{ id: "north-field", label: "North field", area: "personal", folder: "~/projects/north-field" }] }).config;
  assert.equal(config.projects.length, 1);
  // A project in the wrong shape (a bad id, two with one id) drops them all, named.
  for (const projects of [[{ id: "a b", label: "x", area: "personal", folder: "~/x" }], [{ id: "a", label: "x", area: "w", folder: "~/a" }, { id: "a", label: "y", area: "w", folder: "~/b" }]]) {
    const p = model.parseConfig({ projects });
    assert.deepEqual([p.config.projects, p.bad], [[], ["projects"]]);
  }
  // "none" is move's word for no project: never an id.
  assert.deepEqual(model.parseConfig({ projects: [{ id: "none", label: "x", area: "personal", folder: "~/x" }] }).bad, ["projects"]);
  // A list left in the wrong shape is refused, naming the entry, so a made project always shows.
  assert.match(model.addProjectText('{"projects":[{"id":"ok-one","label":"x","area":"w","folder":"~/a"},{"id":"half"}]}', { id: "z", label: "z", area: "w", folder: "~/z" }).why,
    /projects entry 2 \("half"\).*nothing was written/);
  assert.equal(model.projectTaskFolder({ folder: "~/projects/north-field/" }, "Fence repair plan", "ab1"), "~/projects/north-field/tasks/fence-repair-plan-ab1");
  assert.equal(model.projectTaskFolder({ folder: "/srv/x" }, null, "ab1"), "/srv/x/tasks/ab1");
  // The settings' text with one more project: every other key kept, in its place; a taken id refused.
  const text = '{"perf":false,"areas":[{"id":"personal","label":"Personal"}],"zzz":1}';
  const added = model.addProjectText(text, { id: "moth-log", label: "Moth log", area: "personal", folder: "~/projects/moth-log" });
  assert.ok(added.ok);
  assert.deepEqual(Object.keys(JSON.parse(added.text)), ["perf", "areas", "zzz", "projects"]);
  assert.match(model.addProjectText(added.text, { id: "moth-log" }).why, /taken/);
  assert.match(model.addProjectText("{ nope", { id: "x" }).why, /not valid JSON/);
  assert.match(model.addProjectText('{"projects": 3}', { id: "x" }).why, /not a list/);
  assert.ok(model.addProjectText(null, { id: "x", label: "X", area: "w", folder: "~/x" }).ok, "no settings file yet: one is made");
  // Counts in the list's words, Herdr's order.
  assert.deepEqual(model.projectCounts([{ state: "idle" }, { state: "needs" }, { state: "working" }, { state: "idle" }]).map((c) => c.text),
    ["1 needs you", "1 working", "2 idle"]);
  assert.deepEqual(model.projectCounts([{ state: "needs" }, { state: "needs" }]).map((c) => c.text), ["2 need you"]);
  // byProject: the settings' order, an empty project kept, an unknown or other area's project loose.
  const items = [{ key: "a", lead: { labels: { "task.project": "north-field" } } }, { key: "b", lead: { labels: { "task.project": "gone" } } }, { key: "c", lead: { labels: {} } }];
  const split = model.byProject(items, [{ id: "empty" }, { id: "north-field" }]);
  assert.deepEqual(split.projects.map((b) => [b.project.id, b.items.map((i) => i.key)]), [["empty", []], ["north-field", ["a"]]]);
  assert.deepEqual(split.loose.map((i) => i.key), ["b", "c"]);
  // A new lead keeps the task's project.
  const old = { taskId: "k1", lead: { labels: { "task.title": "Fence", "task.by": "you", "task.project": "north-field" } } };
  assert.ok(model.joinPairs(old, "lead", { id: "r" }, "x").includes("task.project=north-field"));
  assert.ok(!model.joinPairs({ taskId: "k1", lead: { labels: {} } }, "lead", { id: "r" }, "x").some((p) => p.startsWith("task.project")));
  // The lead's labels and first message.
  assert.ok(model.leadPairs({ id: "k1", words: "w", recipe: "r", area: "personal", lead: "x", project: "north-field" }).includes("task.project=north-field"));
  assert.ok(!model.leadPairs({ id: "k1", words: "w", recipe: "r", area: "personal", lead: "x" }).some((p) => p.startsWith("task.project")));
  const place = { project: config.projects[0], root: "/home/me/projects/north-field", folder: "/home/me/projects/north-field/tasks/fence-k1" };
  const msg = model.firstMessage({ id: "r", rules: ["Made-up rule."] }, config, "k1", "fix the fence", true, null, null, place);
  assert.equal(msg, 'Made-up rule.\nThis task is in the project "North field" (id north-field), at /home/me/projects/north-field; its chain is north-field there. Your task\'s folder, for your own papers: /home/me/projects/north-field/tasks/fence-k1.\nLead task k1 with the tower skill (questions to me go through task.ask): fix the fence');
  const full = model.firstMessage({ id: "r" }, { ...config, skill: null }, "k1", "w", false, null, null, place);
  assert.ok(full.startsWith("This task is in the project") && full.includes("load the project's chain") && full.includes("tell the person it should be a project"));
  // The rules say the same in the contract, the Eye's text and the skill (when it is here).
  const eyeText = model.eyeMessage({ ...config, skill: null }, "personal");
  for (const words of ["--project <project id>", "start it loose when none fits", "Make a project only when they ask", "Move a task only on their word"]) assert.ok(eyeText.includes(words), words);
}

// tower-project new: the folder made on its machine, then the settings written over what was read;
// an edit made meanwhile is kept; refusals write nothing.
{
  const fx = world();
  const { v, ask } = await copy();
  let edited = false;
  fx.beforeWrite = (p) => {
    // Someone saves the settings between the read and the write: the first write is refused.
    if (p === CONFIG && !edited) {
      edited = true;
      fx.files[CONFIG] = JSON.stringify({ ...JSON.parse(fx.files[CONFIG]), doneSignal: "line" });
    }
  };
  const a = await ask({ projects: { do: "new", id: "north-field", label: "North field" } });
  assert.ok(a.ok, JSON.stringify(a));
  assert.deepEqual(fx.made, [[null, "~/projects/north-field"]]);
  const written = JSON.parse(fx.files[CONFIG]);
  assert.equal(written.doneSignal, "line", "the edit made meanwhile is kept");
  assert.deepEqual(written.recipes, SETTINGS.recipes, "other keys kept");
  assert.deepEqual(written.projects, [{ id: "north-field", label: "North field", area: "personal", folder: "~/projects/north-field" }]);
  assert.ok(v.config.projects.some((p) => p.id === "north-field"), "read again at once");
  // An area with a machine: the project lives there, unless --machine says otherwise; --folder registers any folder.
  const w = await ask({ projects: { do: "new", id: "rate-study", label: "Rate study", area: "work" } });
  assert.ok(w.ok);
  assert.deepEqual(fx.made.at(-1), ["vps", "~/projects/rate-study"]);
  const r = await ask({ projects: { do: "new", id: "old-notes", label: "Old notes", machine: "", folder: "/srv/old-notes" } });
  assert.ok(r.ok);
  assert.deepEqual(JSON.parse(fx.files[CONFIG]).projects.at(-1), { id: "old-notes", label: "Old notes", area: "personal", folder: "/srv/old-notes" });
  // Refused: a taken id, a bad id, no label, another area from an Eye, a folder that can't be made.
  const before = fx.files[CONFIG];
  assert.match((await ask({ projects: { do: "new", id: "north-field", label: "x" } })).why, /taken/);
  assert.match((await ask({ projects: { do: "new", id: "../up", label: "x" } })).why, /not a project id/);
  assert.match((await ask({ projects: { do: "new", id: "nolabel" } })).why, /no label/);
  assert.match((await ask({ projects: { do: "new", id: "none", label: "x" } })).why, /not a project id/);
  // Folders: absolute, ~ or ~/… only; never a home folder or /, nor one that climbs.
  for (const folder of ["projects/kite", "../kite", "~other/kite", "~/a/../b"]) {
    assert.match((await ask({ projects: { do: "new", id: "kite", label: "Kite", folder } })).why, /not an absolute path/, folder);
  }
  for (const folder of ["~", "~/", "/", "/home/someone", "/Users/someone/", "/root"]) {
    assert.match((await ask({ projects: { do: "new", id: "kite", label: "Kite", folder } })).why, /home folder or \//, folder);
  }
  assert.match((await ask({ projects: { do: "new", id: "x1", label: "x", area: "work" }, by: "personal" })).why, /another area/);
  fx.noMkdir = true;
  const nomk = await ask({ projects: { do: "new", id: "x2", label: "x" } });
  assert.ok(!nomk.ok && /could not be made/.test(nomk.why) && /nothing was written/.test(nomk.why), nomk.why);
  fx.noMkdir = false;
  assert.equal(fx.files[CONFIG], before, "nothing written by a refusal");
  // A projects key already in the wrong shape: refused, the entry named, nothing written.
  const broken = JSON.stringify({ ...JSON.parse(before), projects: [...JSON.parse(before).projects, { id: "half-made" }] });
  fx.files[CONFIG] = broken;
  const b = await ask({ projects: { do: "new", id: "x3", label: "x" } });
  assert.ok(!b.ok && /entry 4 \("half-made"\)/.test(b.why), b.why);
  assert.equal(fx.files[CONFIG], broken);
  fx.files[CONFIG] = before;
  // ls: an Eye sees its own area's.
  const ls = await ask({ projects: { do: "ls" }, by: "personal" });
  assert.equal(ls.text, "north-field · North field · Personal · this Mac · ~/projects/north-field · 0 tasks\nold-notes · Old notes · Personal · this Mac · /srv/old-notes · 0 tasks");
}

// tower-new --project and move; the list grouped; the menus.
{
  const settings = { ...SETTINGS, projects: [
    { id: "north-field", label: "North field", area: "personal", folder: "~/projects/north-field" },
    { id: "empty-shed", label: "Empty shed", area: "personal", folder: "~/projects/empty-shed" },
    { id: "rate-study", label: "Rate study", area: "work", machine: "vps", folder: "~/projects/rate-study" },
    { id: "far-shed", label: "Far shed", area: "personal", machine: "vps", folder: "~/projects/far-shed" },
  ] };
  const fx = world(settings);
  fx.fixture.terms = [lead("t1", "k1", { "task.project": "north-field" }), lead("t2", "k2"), lead("vps/t3", "k3", { "task.area": "work" })];
  const { v, cx, tick, ask } = await copy();
  // A new task in a project: its lead starts in the project's root (its real path), its own folder
  // made under tasks/, and its first message names both; the lead is labelled task.project.
  const a = await ask({ recipe: "personal-lead", words: "made-up fence words", title: "Fence repair", project: "north-field" });
  assert.ok(a.ok && a.starting, JSON.stringify(a));
  const args = fx.runs.filter((r) => r[0] === "space.new").at(-1)[1];
  assert.equal(args.folder, "/real~/projects/north-field");
  assert.deepEqual(fx.made.at(-1), [null, `~/projects/north-field/tasks/fence-repair-${a.task}`]);
  assert.ok(args.task.includes(`at /real~/projects/north-field; its chain is north-field there. Your task's folder, for your own papers: /home/me/projects/north-field/tasks/fence-repair-${a.task}.`), args.task);
  fx.fixture.spaces = [{ id: "sp9", name: args.name, named: true, machine: null, active: true, tabs: [{ id: "tb9", name: "lead", named: true }] }];
  fx.fixture.terms.push({ address: "t9", state: "live", status: "working", turn: 1, cwd: args.folder, program: { agent: true, name: "Claude Code" }, labels: { "herdr.space": "sp9", "herdr.tab": "tb9" } });
  await tick(1600);
  assert.ok(fx.hcCalls.find((x) => x[0] === "label" && x[1] === "t9").includes("task.project=north-field"));
  // Refused like a recipe of another area: a project of another area than the recipe's, or than the Eye's; an unknown one.
  assert.match((await ask({ recipe: "personal-lead", words: "w1", project: "rate-study" })).why, /the project rate-study is in Work/);
  assert.match((await ask({ recipe: "work-lead", words: "w2", project: "rate-study", area: "personal" })).why, /this is Personal's Eye/);
  assert.match((await ask({ recipe: "personal-lead", words: "w3", project: "nope" })).why, /no project "nope"/);
  // move: the lead's label, no files; none clears it; a project of another area is refused.
  fx.hcCalls = [];
  assert.ok((await ask({ projects: { do: "move", task: "k2", to: "empty-shed" } })).ok);
  assert.deepEqual(fx.hcCalls.at(-1), ["label", "t2", "task.project=empty-shed"]);
  assert.ok((await ask({ projects: { do: "move", task: "k1", to: "none" } })).ok);
  assert.deepEqual(fx.hcCalls.at(-1), ["label", "t1", "task.project="]);
  assert.match((await ask({ projects: { do: "move", task: "k2", to: "rate-study" } })).why, /is in Work/);
  assert.match((await ask({ projects: { do: "move", task: "k3", to: "north-field" }, by: "personal" })).why, /this is Personal's Eye/);
  // A project on another machine than the task's lead: refused (its folder is not where a new lead starts).
  assert.match((await ask({ projects: { do: "move", task: "k2", to: "far-shed" } })).why, /far-shed is on vps; task k2's lead runs on this computer/);
  assert.equal(fx.made.length, 1, "move makes nothing");

  // The list: project rows first (an empty one too), each followed by its tasks, then the loose ones.
  fx.fixture.terms = [lead("t1", "k1", { "task.project": "north-field" }), lead("t2", "k2"), lead("t4", "k4", { "task.project": "north-field" })];
  fx.ids = new Set();
  fx.texts = [];
  v.render(cx);
  const ids = [...fx.ids];
  const at = (id) => ids.indexOf(id);
  assert.ok(at("at-p-north-field") >= 0 && at("at-p-empty-shed") > at("at-p-north-field"), ids.join(" "));
  assert.ok(at("at-item-task:k1") > at("at-p-north-field") && at("at-item-task:k4") > at("at-p-north-field") && at("at-item-task:k1") < at("at-p-empty-shed"), ids.join(" "));
  assert.ok(at("at-item-task:k2") > at("at-p-empty-shed"), "loose after the projects");
  assert.ok(fx.texts.includes("North field") && fx.texts.includes("2 idle") && fx.texts.includes("No tasks"), fx.texts.join("|"));
  // The task menu offers only the projects on the task's machine.
  fx.overlays = [];
  v.openItemMenu([v.items.find((i) => i.taskId === "k2")], "task:k2", null);
  assert.deepEqual(fx.overlays.at(-1).props.projects.map((x) => x.id), ["north-field", "empty-shed"]);
  // A project task that needs you goes up into Needs you, above the project rows, with its project's
  // label as its note; the project row still counts it. Once it no longer needs you it is back.
  fx.fixture.terms = [lead("t1", "k1", { "task.project": "north-field" }), lead("t2", "k2"),
    { ...lead("t4", "k4", { "task.project": "north-field" }), status: "blocked", report: { kind: "question", msg: "Made-up question?" } }];
  fx.ids = new Set();
  fx.texts = [];
  v.render(cx);
  const up = [...fx.ids];
  const upAt = (id) => up.indexOf(id);
  assert.ok(upAt("at-g-needs") >= 0 && upAt("at-item-task:k4") > upAt("at-g-needs") && upAt("at-item-task:k4") < upAt("at-p-north-field"), up.join(" "));
  assert.ok(upAt("at-item-task:k1") > upAt("at-p-north-field"), "the rest stays under its project");
  assert.ok(fx.texts.includes("· North field") && fx.texts.includes("1 needs you") && fx.texts.includes(" · 1 idle"), fx.texts.join("|"));
  fx.fixture.terms = [lead("t1", "k1", { "task.project": "north-field" }), lead("t2", "k2"), lead("t4", "k4", { "task.project": "north-field" })];
  fx.ids = new Set();
  v.render(cx);
  const back = [...fx.ids];
  assert.ok(!back.includes("at-g-needs") && back.indexOf("at-item-task:k4") > back.indexOf("at-p-north-field"), back.join(" "));
  // Folded: its tasks hide.
  v.folded.add("project:north-field");
  fx.ids = new Set();
  v.render(cx);
  assert.ok(!fx.ids.has("at-item-task:k1") && fx.ids.has("at-item-task:k2"));
  v.folded.delete("project:north-field");
  // Another area shows its own projects only (an area without any: listperf's builder calls).
  v.switchArea("work");
  fx.ids = new Set();
  v.render(cx);
  assert.deepEqual([...fx.ids].filter((id) => id.startsWith("at-p-")), ["at-p-rate-study"]);
  v.switchArea("personal");
  v.render(cx);

  // The project row's New task: the composer, "in North field" on; Enter starts the task in it.
  fx.shared["agent-tower.request"] = { from: v.id, action: "projectTask", project: "north-field" };
  v.render(cx);
  assert.ok(v.composing && v.inProject === "north-field");
  fx.ids = new Set();
  v.render(cx);
  assert.ok(fx.ids.has("at-in-project"));
  fx.runs = [];
  v.input.set_value("made-up gate words");
  v.start(cx);
  await settle();
  await settle();
  const started = fx.runs.filter((r) => r[0] === "space.new").at(-1)?.[1];
  assert.equal(started?.folder, "/real~/projects/north-field");
  // Move to project from the task menu: its area's projects and none; the pick labels the lead.
  fx.hcCalls = [];
  fx.shared["agent-tower.request"] = { from: v.id, keys: ["task:k2"], action: "move", project: "north-field" };
  v.render(cx);
  await settle();
  assert.deepEqual(fx.hcCalls.find((x) => x[0] === "label"), ["label", "t2", "task.project=north-field"]);
  // A pick of a project on another machine (an old menu) labels nothing.
  fx.hcCalls = [];
  fx.shared["agent-tower.request"] = { from: v.id, keys: ["task:k2"], action: "move", project: "far-shed" };
  v.render(cx);
  await settle();
  assert.equal(fx.hcCalls.find((x) => x[0] === "label"), undefined);
  // The menus, as the popup copy draws them.
  fx.props = { menu: true, from: v.id, keys: ["task:k2"], space: null, projects: [{ id: "north-field", label: "North field" }], project: null, areas: settings.areas, area: "personal" };
  const { default: AgentTasks } = await import("./mods/agent-tower/main.js");
  const menu = new AgentTasks();
  menu.init({}, cx);
  assert.ok(menu.menuActions().some((x) => x.label === "Move to project"));
  menu.menuActions().find((x) => x.label === "Move to project").act(cx);
  fx.texts = [];
  menu.render(cx);
  assert.ok(fx.texts.includes("North field") && fx.texts.includes("No project"), fx.texts.join("|"));
  fx.props = { ...fx.props, projects: [] };
  const plain = new AgentTasks();
  plain.init({}, cx);
  assert.ok(!plain.menuActions().some((x) => x.label === "Move to project"), "no projects in its area: no item");
  fx.props = { menu: true, projectActs: true, from: v.id, project: "north-field" };
  const pm = new AgentTasks();
  pm.init({}, cx);
  fx.texts = [];
  pm.render(cx);
  assert.deepEqual(fx.texts, ["New task"]);
}
// A new lead of a project task (tower-new --task, the menu's New lead): it starts where the earlier
// lead runs, the project's root, and its first message carries the project as a first lead's does:
// id, root and the task's folder under tasks/. A task moved into the project has none there: its
// papers stay in its own folder, which the line names instead.
{
  const fx = world({ ...SETTINGS, projects: [{ id: "north-field", label: "North field", area: "personal", folder: "~/projects/north-field" }] });
  fx.fixture.terms = [{ ...lead("t1", "k1", { "task.project": "north-field" }), cwd: "/home/me/projects/north-field" }, lead("t2", "k2", { "task.project": "north-field" })];
  const { ask } = await copy();
  const a = await ask({ task: "k1", recipe: "personal-lead", words: "made-up gate words" });
  assert.ok(a.ok && a.as === "lead", JSON.stringify(a));
  await settle();
  const args = fx.runs.filter((r) => r[0] === "space.new").at(-1)[1];
  assert.equal(args.folder, "/home/me/projects/north-field");
  assert.ok(args.task.includes("You are the new lead of task k1"), args.task);
  assert.ok(args.task.includes(`This task is in the project "North field" (id north-field), at /real~/projects/north-field; its chain is north-field there. Your task's folder, for your own papers: /home/me/projects/north-field/tasks/made-up-k1.`), args.task);
  fx.noTaskDir = true;
  const b = await ask({ task: "k2", recipe: "personal-lead", words: "made-up words" });
  assert.ok(b.ok, JSON.stringify(b));
  await settle();
  const moved = fx.runs.filter((r) => r[0] === "space.new").at(-1)[1];
  assert.ok(moved.task.includes("(id north-field), at /real~/projects/north-field; its chain is north-field there. Your task's folder, for your own papers: /home/me/tasks/k2."), moved.task);
}
console.log("projects ok");
