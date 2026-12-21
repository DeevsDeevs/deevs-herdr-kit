// node workerend.test.mjs: only fixture hc, Herdr and clock. No terminal commands run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";

const stubs = new URL("./perf/mod-stubs.mjs", import.meta.url).href;
registerHooks({ resolve: (s, c, next) => ["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: stubs, shortCircuit: true } : next(s, c) });
Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null, setItem: () => {} }, configurable: true });
const { default: List } = await import("./mods/agent-tower/main.js");
const { guardedWorkerScript, workerScript } = await import("./mods/agent-tower/model.js");
const label = "End finished workers…";
const digest = (s) => createHash("sha256").update(s).digest("hex");
const start = Date.now();
let now = start;
Date.now = () => now;
const local = { name: null, layout: "ready" };
const lead = { address: "t1", state: "live", labels: { "task.id": "seed", "task.role": "lead", "task.title": "Orchard" },
  pid: 501, turn: 3, created_ms: start - 300000, status_ms: start - 30000, status: "done", report: { state: "done", app: "codex" },
  program: { agent: true, shell: false, key: "codex", name: "Codex" }, keep: true, rm: false, parent: null };
const script = "/fixture/agent-tower/bin/worker-codex";
const worker = (n, more = {}) => ({ ...lead, address: "t" + n, name: "seed-review" + n, parent: "t1", pid: 500 + n, keep: false,
  created_ms: start - 100000 + n, status: "done", report: { app: "codex", state: "done" }, reported: true,
  argv: ["env", "TOWER_WORKER=" + script, script, "Check the change"], ...more,
  labels: { "task.id": "seed", "task.role": "worker", ...more.labels } });
const fresh = (t) => {
  const { report, program, status, ...rest } = t;
  return { ...rest, status: report };
};
const short = (t) => ({ address: t.address, state: t.state, turn: t.turn, agent: t.report?.app, status: t.status,
  ...(t.parent ? { parent: t.parent } : {}), ...(t.name ? { name: t.name } : {}) });
const json = (v) => ({ code: 0, stdout: JSON.stringify(v), stderr: "" });

function scene(workers = [worker(2)]) {
  const terms = [structuredClone(lead), ...workers];
  const fx = globalThis.__fx = {
    fixture: { terms, machines: [local], spaces: [], agents: [], panes: [] },
    props: { menu: true, keys: ["task:seed"], from: "list", overlay: "popup" },
    files: {}, shared: {}, log: [], notes: [], elements: 0, calls: 0, texts: [], rights: {}, keys: {}, clicks: {}, overlays: [],
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 320 } }] },
  };
  fx.files["/home/me/.config/herdr-app/mods/agent-tower/worker-owner.py"] = "# fixture";
  fx.workerId = (s) => Promise.resolve({ code: 0, stdout: digest(s) + "  -\n" });
  const ops = [], requests = [], timers = [], killed = [];
  let active = 0, peak = 0;
  const cx = { notify() {}, focus_handle: () => ({ focus() {} }), stop_propagation() {},
    spawn: (f) => void requests.push(Promise.resolve().then(() => f(cx))),
    timer: { every() {}, after: (ms, f) => void timers.push({ ms, f }) } };
  const menu = new List();
  menu.init(fx.props, cx);
  const api = { menu, fx, terms, cx, ops, timers, killed, peak: () => peak,
    async drain() { while (requests.length) await Promise.all(requests.splice(0)); },
    draw() { fx.texts = []; fx.keys = {}; fx.clicks = {}; menu.render(cx); return fx.texts; },
    key(key) { const fn = Object.values(fx.keys)[0]; assert.ok(fn, "keyboard handler"); fn({ key }, cx); },
    click(i) { fx.clicks["at-confirm-" + i](null, cx); },
    async review() { menu.menuActions().find((a) => a.label === label).act(cx); await api.drain(); return api.draw(); },
    async confirm() { api.draw(); api.key("left"); api.draw(); api.key("enter"); await api.drain(); },
    async tick() { const { ms, f } = timers.shift(); assert.ok(ms >= 5000); now += ms; f(cx); await api.drain(); },
  };
  fx.hcExec = async (args, opts) => {
    const [cmd] = args;
    assert.ok(opts.timeout > 0 && args.includes("--json"));
    const address = args.at(-1);
    ops.push([cmd, address]);
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    const rows = api.rows ?? terms;
    const value = api.intercept?.(cmd, address);
    if (value) return value;
    if (cmd === "machine") return json({ machines: api.machines.map(m => ({ id: "c".repeat(32), ...m })) });
    if (cmd === "ls") {
      const filtered = args.includes("--label");
      assert.deepEqual(args, filtered ? ["ls", "--json", "--label", "task.id=seed", "--label", "task.role=lead"] : ["ls", "--json"]);
      const live = rows.filter((t) => t.state === "live");
      const listed = filtered ? live.filter((t) => t.labels?.["task.id"] === "seed" && t.labels["task.role"] === "lead") : live;
      return json({ terminals: listed.map(short), machines: api.machines ?? [] });
    }
    assert.deepEqual(args, [cmd, "--json", "--", address]);
    const term = rows.find((t) => t.address === address);
    if (cmd === "get") return term ? json(fresh(term)) : { code: 1 };
    assert.fail("no address-only kill");
  };
  fx.workerOwner = async (args, opts) => {
    assert.deepEqual(args.slice(0, 3), ["-IB", "-c", "# fixture"]);
    const req = JSON.parse(args[3]);
    const id = "c".repeat(32);
    if (req.action === "review") {
      assert.equal(req.owner, opts.on ? id : null);
      api.ownerCalls = (api.ownerCalls || 0) + 1;
      if (api.onReview) return api.onReview(req, opts);
      return json({ owner: id, proofs: Object.fromEntries(req.workers.map(w => [w.id, digest(w.id)])) });
    }
    assert.equal(req.action, "end");
    assert.equal(req.owner, id);
    assert.equal(req.workers.length, 1);
    const [w] = req.workers;
    assert.equal(req.proof, digest(w.id));
    const address = opts.on ? opts.on + "/" + w.id : w.id;
    ops.push(["kill", address]);
    const value = api.intercept?.("kill", address);
    if (value) return value;
    killed.push(address);
    return json({ id: w.id, state: "finished", created: w.created });
  };
  return api;
}

// The unchanged list does no worker checks or commands. Only its single task popup offers the action.
{
  const s = scene(Array.from({ length: 300 }, (_, i) => worker(i + 2)));
  s.fx.props = {};
  const view = new List();
  view.init({}, s.cx);
  view.render(s.cx);
  const before = s.fx.calls;
  s.fx.log = [];
  view.render(s.cx);
  assert.ok(s.fx.calls - before < 350, "folded task draws one item, regardless of worker count");
  assert.deepEqual(s.ops, []);
  assert.ok(!s.fx.log.some((x) => /^(exec|hc) /.test(x.what)));
  s.fx.rights["at-item-task:seed"](null, s.cx);
  s.fx.props = { ...s.fx.overlays.at(-1).props, overlay: "menu" };
  const offered = () => s.menu.menuActions().some((a) => a.label === label);
  assert.ok(offered(), "one labelled task has a worker review");
  s.fx.props.group = true;
  assert.ok(!offered());
  s.fx.props.group = false;
  s.fx.props.keys.push("task:gone");
  assert.ok(!offered(), "a merged row stays ineligible even if one task disappears");
}

// A cross-machine worker needs different owners to verify its status and that of the lead.
{
  const s = scene([worker(2), worker(3, { address: "box/t3" })]);
  s.fx.fixture.machines.push({ name: "box", layout: "ready" });
  s.machines = [{ name: "box", state: "connected" }];
  const words = await s.review();
  assert.ok(!words.includes("box/t3"));
  for (const word of ["Orchard", "Keep running", "End 1", "t2", "seed-review2"]) assert.ok(words.includes(word), word);
  assert.deepEqual(s.killed, []);
  s.key("enter");
  assert.deepEqual(s.timers, []);
  assert.equal(s.fx.shared["agent-tower.request"], undefined);
  assert.deepEqual(s.killed, []);
}

// Protect a whole mixed roster. A parent's child can be unlabeled, from a different task or still starting.
{
  const unsafe = [
    { labels: { "task.role": "shell" } }, { labels: { "task.was": "lead" } }, { labels: { "task.role": "" } },
    { labels: { "task.id": "other" } }, { labels: { "task.ask": "Continue?" } }, { labels: { "tower.eye": "1" } },
    ...["working", "idle", "blocked", "error", null, "unknown"].map((status) => ({ status })),
    { report: null }, { report: { state: "blocked", app: "codex" } }, { report: { state: "done", app: "sh" } }, { report: { state: "done" } },
    { state: "finished" }, { turn: undefined }, { turn: 0 }, { created_ms: null }, { pid: null },
    { keep: true }, { rm: true }, { keep: undefined }, { program: { shell: true, agent: false } },
    { records: { sub: { state: "working" } } }, { draft: true }, { selection: {} }, { reported: false }, { reported: null },
    { argv: ["zsh", "-i"] }, { argv: ["env", "MODE=work", "sh"] }, { argv: ["sh", "-c", "exec bash"] },
    { foreground: { argv: ["/bin/zsh"] } }, { foreground: { name: "bash" } },
    ...["herdr.tab", "herdr.space", "herdr.seen", "herdr.pinned", "tower.tab-name"].map((k) => ({ labels: { [k]: "1" } })),
  ];
  const s = scene([worker(2), ...unsafe.map((t, i) => worker(10 + i, t)), worker(3), worker(4, { parent: "t3" }),
    worker(5), { address: "t90", state: "live", labels: {}, parent: "t5" }, worker(6), worker(7), worker(8), worker(9),
    worker(91), worker(92)]);
  s.fx.fixture.panes = [{ terminal: "t6" }];
  s.fx.fixture.agents = [{ address: "t7", status: "idle", pane: "p1" }];
  s.fx.shared["agent-tower.peeked"] = "t8";
  s.fx.shared["agent-tower.kept"] = [{ address: "t9", at: now }];
  s.fx.focused = { terminal: "t91", shown: "t92" };
  assert.ok((await s.review()).includes("End 1"));
  await s.confirm();
  assert.deepEqual(s.killed, []);
  await s.tick();
  assert.deepEqual(s.killed, ["t2"]);
  assert.equal(s.ops.filter(([c, a]) => c === "get" && a === "t2").length, 3);
  assert.equal(s.ops.filter(([c]) => c === "ls").length, 6);
  assert.equal(s.ops.at(-2)[0], "get");
  assert.ok(!s.ops.some(([c]) => c === "rm"));
}

// Never trust a stale mirror. Changed facts at request, confirmation or final check veto the action.
for (const stage of ["request", "confirm", "last"]) {
  for (const change of [
    (s) => { s.rows[1].turn++; },
    (s) => { s.rows[1].pid++; },
    (s) => { s.rows[0].created_ms++; },
    (s) => { s.rows[0].labels["task.was"] = "lead"; },
    (s) => { s.rows[1].name = "replacement"; },
    (s) => { s.rows[1].labels["tower.eye"] = "1"; },
    (s) => { s.rows[1].parent = "t8"; },
    (s) => { s.rows[1].foreground = { name: "fish" }; },
    (s) => { s.rows[1].argv = ["/bin/bash"]; },
    (s) => { delete s.rows[1].reported; },
    (s) => { s.rows[1].draft = true; },
    (s) => { s.rows[1].created_ms++; },
    (s) => { s.rows[1].status_ms = stage === "request" ? null : s.rows[1].status_ms + 1; },
    (s) => { s.rows[1].labels["task.role"] = "lead"; },
    (s) => { s.rows[1].labels["task.id"] = "another"; },
    (s) => { s.rows[1].labels["task.was"] = "lead"; },
    (s) => { s.rows[1].labels["herdr.tab"] = "tab"; },
    (s) => { s.rows[1].labels["task.ask"] = "Need help?"; },
    (s) => { s.rows[1].status = "working"; },
    (s) => { s.rows[1].report.state = "blocked"; },
    (s) => { s.rows[1].keep = true; },
    (s) => { s.rows[1].rm = true; },
    (s) => { s.rows.push({ address: "t3", parent: "t2", state: "live" }); },
    (s) => { s.rows.push({ address: "t5", state: "live", parent: "unmapped/t2" }); },
    (s) => { s.rows.push(s.rows[1]); },
    (s) => { s.rows.push({ address: "nickname", state: "live" }); },
    (s) => { s.rows[1].state = "finished"; },
    (s) => { s.fx.shared["agent-tower.kept"] = [{ address: "t2", at: now }]; },
    (s) => { s.rows.pop(); },
    (s) => { s.fx.fixture.panes = [{ terminal: "t2" }]; },
    (s) => { s.intercept = (cmd) => cmd === "get" ? { code: 0, stdout: "partial" } : null; },
    (s) => { s.intercept = (cmd) => cmd === "ls" ? { code: 1 } : null; },
  ]) {
    const s = scene();
    s.rows = structuredClone(s.terms);
    if (stage === "request") change(s);
    const words = await s.review();
    if (stage === "confirm") change(s);
    if (words.includes("End 1")) await s.confirm();
    if (stage === "last") change(s);
    if (s.timers.length) await s.tick();
    assert.ok(!s.ops.some(([cmd]) => cmd === "kill"), stage + " " + change);
  }
}

// An app status event changes the report and turn but can leave status_ms at its launch value.
// The worker and lead run on the same remote core, so the sender knows its lead as just t1.
for (const script of [workerScript, guardedWorkerScript]) {
  const argv = ["sh", "-c", script(["codex", "--no-daemon"]), "sh", "Check the change"];
  const s = scene([worker(2, { address: "box/t2", parent: "box/t1", status_ms: null, argv })]);
  s.terms[0].address = "box/t1";
  s.fx.fixture.machines.push({ name: "box", layout: "ready" });
  s.machines = [{ name: "box", state: "connected" }];
  s.rows = structuredClone(s.terms);
  s.rows[1].status_ms = now - 10000;
  assert.ok((await s.review()).includes("End 1"));
  await s.confirm();
  await s.tick();
  assert.deepEqual(s.killed, ["box/t2"]);
}

// A new assignment can reach the lead while the roster or even the last worker read is in flight.
for (const stage of ["roster", "worker", "lead"]) {
  for (const visible of ["app", "core", "both"]) {
    if (stage === "lead" && visible === "core") continue; // after the final live snapshot is outside the guard
    const s = scene();
    s.rows = structuredClone(s.terms);
    await s.review();
    await s.confirm();
    let injected = false;
    s.intercept = (cmd, address) => {
      if (injected || !(stage === "roster" ? cmd === "ls" : cmd === "get" && address === (stage === "worker" ? "t2" : "t1"))) return;
      injected = true;
      const snapshot = stage === "lead" ? json(fresh(s.rows[0])) : null;
      const message = JSON.stringify({ at: now, task: "seed", kind: "message", turn: 2, saved: false, state: visible === "app" ? "submitted" : "unknown",
        to: digest("t2:" + s.rows[1].created_ms).slice(0, 20) });
      const key = "tower.tx." + "a".repeat(20);
      if (visible !== "app") s.rows[0].labels[key] = message;
      if (visible !== "core") s.terms[0].labels[key] = message;
      return snapshot;
    };
    await s.tick();
    assert.ok(injected);
    assert.deepEqual(s.killed, [], stage + " " + visible);
  }
}

// Require one quiet, unchanged lead through the last app snapshot and fresh reads.
for (const source of ["core", "app"]) {
  for (const change of ["working", "blocked", "error", "unknown", "idle", "ask", "turn", "timestamp", "duplicate", "record", "receipt"]) {
    const s = scene();
    s.rows = structuredClone(s.terms);
    await s.review();
    await s.confirm();
    const rows = source === "app" ? s.terms : s.rows;
    const t = rows[0];
    if (change === "duplicate") rows.push({ ...t, address: "t9" });
    else if (change === "turn") t.turn++;
    else if (change === "timestamp") t.status_ms++;
    else if (change === "ask") t.labels["task.ask"] = "Continue?";
    else if (change === "record") t.records = { sub: { state: "working" } };
    else if (change === "receipt") t.labels["tower.rx." + "b".repeat(20)] = String(now);
    else t.status = t.report.state = change;
    await s.tick();
    assert.deepEqual(s.killed, [], source + " " + change);
  }
}
for (const state of ["working", "blocked", "error", "idle"]) {
  const s = scene();
  s.terms[0].status = s.terms[0].report.state = state;
  if ((await s.review()).includes("End 1")) {
    await s.confirm();
    if (s.timers.length) await s.tick();
  }
  assert.deepEqual(s.killed, state === "idle" ? ["t2"] : [], state);
}

// Only known direct launches or Tower's generated commands survive the launch check.
{
  const unsafe = [
    ...["nu", "tcsh", "editor", "runner"].map((file) => ({ argv: [file, "-c", "codex && editor"] })),
    { argv: ["claude"] }, { argv: ["env", "TOWER_WORKER=" + script, "editor"] },
    { argv: ["env", "TOWER_WORKER=/fixture/worker", "/fixture/worker", "Check"] },
    { argv: ["env", "TOWER_WORKER=/other", "CHROME_BIN=/fixture/chrome", script, "Check"] },
    { argv: ["env", "TOWER_WORKER=" + script, "OTHER=/fixture/chrome", script, "Check"] },
    { argv: ["sh", "-c", workerScript(["editor"]), "sh", "Check"] },
    { argv: ["sh", "-c", guardedWorkerScript(["codex", "--no-daemon"]).replace(" worker ", " fake "), "sh", "Check"] },
    { argv: ["sh", "-c", "#!/bin/sh\necho hello\nexec codex \"$@\"\n", "sh", "Check"] },
    { foreground: { pid: 519, name: "editor", argv: ["editor"] } },
    { foreground: { pid: 520, name: "editor", argv: ["codex"] } },
    { foreground: { pid: 521, name: "codex", argv: ["editor"] } },
    { foreground: { pid: 901, name: "codex", argv: ["codex"] } },
  ];
  const s = scene([worker(2, { argv: ["codex"], foreground: { pid: 502, name: "codex", argv: ["codex"] } }),
    worker(3, { argv: ["env", "TOWER_AGENT=claude", "/bin/claude"], report: { app: "claude-code", state: "done" } }),
    worker(4, { argv: ["env", "TOWER_WORKER=" + script, "CHROME_BIN=/fixture/chrome", script, "Check"] }),
    ...unsafe.map((t, i) => worker(10 + i, t))]);
  assert.ok((await s.review()).includes("End 3"));
  await s.confirm();
  await s.tick();
  assert.deepEqual(s.killed, ["t2", "t3", "t4"]);
}

// Reports are private. Only the matching live recipient's receipt clears a report.
// A worker of an older version with no transaction labels remains eligible.
{
  const id = "0123456789abcdef1234";
  const tx = "tower.tx." + id, rx = "tower.rx." + id;
  const report = { at: start - 30000, task: "seed", to: digest("t1:" + lead.created_ms).slice(0, 20), kind: "report", turn: 2, saved: true, state: "submitted" };
  const yes = String(start - 20000);
  for (const [value, receipt] of [
    [report, null], [report, "bad"], [report, String(start - 80000)], ["broken", yes],
    [{ ...report, task: "wrong" }, yes], [{ ...report, to: "t8" }, yes],
    [{ ...report, state: "unsent" }, yes], [{ ...report, state: "unknown" }, null],
    [{ ...report, at: start - 3600000 }, yes], [{ ...report, turn: 1 }, yes],
    [{ ...report, turn: undefined }, yes], [{ ...report, turn: 3 }, yes], [{ ...report, turn: "2" }, yes],
  ]) {
    const s = scene([worker(2), worker(3, { labels: { [tx]: JSON.stringify(value) } })]);
    if (receipt) s.terms[0].labels[rx] = receipt;
    const words = await s.review();
    assert.ok(words.includes("End 1") && words.includes("t2") && !words.includes("t3"));
  }
  for (const change of ["acknowledged", "withdrawn", "new report", "bad id"]) {
    const s = scene([worker(2, { labels: { [tx]: JSON.stringify(report) } })]);
    s.terms[0].labels[rx] = yes;
    s.rows = structuredClone(s.terms);
    assert.ok((await s.review()).includes("End 1"));
    await s.confirm();
    if (change === "withdrawn") delete s.rows[0].labels[rx];
    if (change === "new report") s.rows[1].labels["tower.tx." + "a".repeat(20)] = JSON.stringify(report);
    if (change === "bad id") s.rows[1].labels["tower.tx.bad"] = "{}";
    await s.tick();
    assert.deepEqual(s.killed, change === "acknowledged" ? ["t2"] : []);
  }
}

// The skill's brief and full report. Never infer receipt from a different agent's label,
// or end a retained worker during a fresh assignment before it reports working.
{
  const brief = "c".repeat(20), id = "d".repeat(20), sent = "e".repeat(20);
  const target = (t) => digest(t.address.split("/").at(-1) + ":" + t.created_ms).slice(0, 20);
  const tx = { at: start - 50000, to: target(lead), task: "seed", kind: "report", turn: 2, saved: false, state: "submitted" };
  const labels = { "tower.brief": brief, ["tower.rx." + brief]: String(start - 90000), ["tower.tx." + id]: JSON.stringify(tx) };
  for (const change of ["acknowledged", "pending", "wrong recipient", "no brief read", "no report", "no checksum"]) {
    const s = scene([worker(2, { labels })]);
    const [recipient, w] = s.terms;
    recipient.labels["tower.rx." + id] = String(start - 45000);
    if (change === "wrong recipient") w.labels["tower.tx." + id] = JSON.stringify({ ...tx, to: target(w) });
    if (change === "no brief read") delete w.labels["tower.rx." + brief];
    if (change === "no report") delete w.labels["tower.tx." + id];
    if (change === "no checksum") s.fx.workerId = () => ({ code: 1 });
    if ((await s.review()).includes("End 1")) {
      await s.confirm();
      if (change === "pending") {
        s.rows = structuredClone(s.terms);
        s.rows[0].labels["tower.tx." + sent] = JSON.stringify({ ...tx, state: "unknown", kind: "message", at: now - 1, to: target(w) });
      }
      if (s.timers.length) await s.tick();
    }
    assert.deepEqual(s.killed, change === "acknowledged" ? ["t2"] : [], change);
  }
}

// A retained worker can have older receipts too. The current report must cover its
// last finished turn, and the original message and receipt tables must stay intact.
for (const change of ["stable", "stale turn", "late read", "removed", "state", "report", "between ends"]) {
  const s = scene([worker(2), worker(3)]);
  const [sender, w] = s.terms;
  const to = (t) => digest(t.address + ":" + t.created_ms).slice(0, 20);
  const msg = "a".repeat(20);
  const tx = { at: start - 65000, to: to(w), task: "seed", kind: "message", saved: false, state: "submitted", turn: 1 };
  sender.labels["tower.tx." + msg] = JSON.stringify(tx);
  w.labels["tower.rx." + msg] = String(start - 60000);
  for (const turn of [1, 2]) {
    const id = String(turn).repeat(20);
    const at = start - (turn === 1 ? 80000 : 40000);
    w.labels["tower.tx." + id] = JSON.stringify({ ...tx, turn, at, to: to(sender), kind: "report" });
    sender.labels["tower.rx." + id] = String(at + 100);
  }
  if (change === "stale turn") w.turn++;
  if (change === "late read") w.labels["tower.rx." + "f".repeat(20)] = String(start - 35000);
  s.rows = structuredClone(s.terms);
  const words = await s.review();
  if (change === "stale turn" || change === "late read") {
    assert.ok(words.includes("End 1") && !words.includes("t2"), change);
    continue;
  }
  assert.ok(words.includes("End 2"));
  await s.confirm();
  if (change === "removed") delete s.rows[0].labels["tower.tx." + msg];
  if (change === "state") sender.labels["tower.tx." + msg] = JSON.stringify({ ...tx, state: "unknown" });
  if (change === "report") {
    const k = "tower.tx." + "2".repeat(20);
    s.rows[1].labels[k] = JSON.stringify({ ...JSON.parse(w.labels[k]), state: "unknown" });
  }
  if (change === "between ends") s.intercept = (cmd) => {
    if (cmd === "kill") sender.labels["tower.tx." + "b".repeat(20)] = JSON.stringify({ ...tx, at: now, to: to(s.terms[2]) });
  };
  await s.tick();
  assert.deepEqual(s.killed, change === "stable" ? ["t2", "t3"] : change === "between ends" ? ["t2"] : [], change);
}

// Review all twelve at once, browse to the end of a large task, end only that page, no duplicate clicks.
{
  const s = scene(Array.from({ length: 300 }, (_, i) => worker(i + 2)));
  const to = digest("t1:" + lead.created_ms).slice(0, 20);
  for (const [i, t] of s.terms.slice(1).entries()) {
    const brief = (2000 + i).toString(16).padStart(20, "0"), report = (3000 + i).toString(16).padStart(20, "0");
    t.labels["tower.brief"] = brief;
    t.labels["tower.rx." + brief] = String(start - 90000);
    t.labels["tower.tx." + report] = JSON.stringify({ at: start - 50000, task: "seed", kind: "report", turn: 2, saved: true, state: "submitted", to });
    s.terms[0].labels["tower.rx." + report] = String(start - 40000);
  }
  let words = await s.review();
  const shown = new Set();
  for (let page = 0; page < 25; page++) {
    assert.ok(words.includes("End 12"));
    const ids = words.filter((w) => /^t\d+$/.test(w));
    assert.equal(ids.length, 12);
    ids.forEach((id) => shown.add(id));
    if (page < 24) {
      s.click(words.includes("Previous") ? 2 : 1);
      await s.drain();
      words = s.draw();
    }
  }
  assert.equal(shown.size, 300);
  const last = words.filter((w) => /^t\d+$/.test(w));
  s.click(2);
  s.click(2);
  await s.drain();
  assert.equal(s.timers.length, 1);
  await s.tick();
  assert.deepEqual(s.killed, last);
  assert.equal(s.peak(), 1);
  assert.equal(s.ops.length, 450, "25 page checks, one confirmation and 12 individual checks and ends");
  assert.equal(s.fx.shared["agent-tower.request"], undefined);
  console.log("300 workers", s.ops.length, "hc calls for all pages and one confirmed page,", s.peak(), "peak in flight");
}

// Never widen a confirmed page. The next call must still belong to this live popup.
{
  const s = scene([worker(2), worker(3, { status: "idle" })]);
  await s.review();
  await s.confirm();
  s.terms[2].status = "done";
  s.terms.push(worker(4));
  await s.tick();
  assert.deepEqual(s.killed, ["t2"]);
}
{
  const s = scene([worker(2), worker(3)]);
  await s.review();
  await s.confirm();
  s.intercept = (cmd) => {
    if (cmd === "kill") {
      const shown = s.draw();
      assert.ok(shown.includes("Stop"));
      s.click(0);
    }
  };
  await s.tick();
  assert.equal(s.ops.filter(([c]) => c === "kill").length, 1);
  assert.match(JSON.stringify(s.fx.notes), /t2.*unconfirmed/i);
  assert.ok(!s.fx.shared["agent-tower.request"]);
}

// Outside dismissal must invalidate each pending read, including the final one.
for (const stage of ["open", "confirm", "roster", "filtered", "worker", "lead", "kill"]) {
  const s = scene([worker(2), worker(3)]);
  let closed = false;
  const dismiss = (cmd, address) => {
    const read = cmd === "ls" ? (address === "--json" ? "roster" : "filtered") : cmd === "kill" ? "kill" : address === "t1" ? "lead" : "worker";
    if (!closed && (stage === "open" || stage === "confirm" || stage === read)) {
      closed = true;
      void s.menu.close();
    }
  };
  if (stage === "open") s.intercept = dismiss;
  await s.review();
  if (stage === "confirm") s.intercept = dismiss;
  if (!closed) await s.confirm();
  s.intercept = dismiss;
  if (s.timers.length) await s.tick();
  assert.ok(closed, stage);
  assert.deepEqual(s.killed, stage === "kill" ? ["t2"] : [], stage);
  if (stage === "kill") assert.match(JSON.stringify(s.fx.notes), /unconfirmed/i);
}

// A page that lost its lead, a repeated address or an incomplete connected core cannot approve an end.
for (const missing of ["duplicate", "absent", "silent", "down"]) {
  const s = scene();
  if (missing === "duplicate") s.terms.push(worker(2));
  else if (missing === "absent") s.terms[0].state = "finished";
  else {
    s.fx.fixture.machines.push({ name: "box", layout: "ready" });
    s.machines = [{ name: "box", state: missing === "down" ? "unreachable" : "connected" }];
  }
  if (missing === "absent") assert.ok(!s.menu.menuActions().some((a) => a.label === label));
  else assert.ok(!(await s.review()).includes("End 1"));
  assert.deepEqual(s.killed, []);
}

// A cached remote row is never evidence, even when its link still says connected.
for (const state of ["unreachable", "missing", "no layout", "no reply"]) {
  const s = scene([worker(2, { address: "box/t2" })]);
  s.fx.fixture.machines.push({ name: "box", layout: state === "no layout" ? "unavailable" : "ready" });
  s.machines = state === "missing" ? [] : [{ name: "box", state: state === "unreachable" ? state : "connected" }];
  if (state === "no reply") s.rows = [lead];
  assert.ok(!(await s.review()).includes("End 1"), state);
}
for (const change of ["expired", "closed", "changed view", "ambiguous reply", "new child"]) {
  const s = scene([worker(2), worker(3)]);
  await s.review();
  if (change === "expired") now += 10 * 60000;
  await s.confirm();
  if (change === "closed") await s.menu.close();
  if (change === "changed view") s.terms[1].turn++;
  if (change === "ambiguous reply") s.intercept = (cmd) => cmd === "kill" ? { code: 0, stdout: "" } : null;
  if (change === "new child") s.intercept = (cmd) => {
    if (cmd === "kill") s.terms.push({ address: "t5", state: "live", parent: "t3" });
  };
  if (s.timers.length) await s.tick();
  const calls = s.ops.filter(([c]) => c === "kill");
  assert.equal(calls.length, ["ambiguous reply", "new child"].includes(change) ? 1 : 0, change);
  if (change === "ambiguous reply") assert.match(JSON.stringify(s.fx.notes), /unconfirmed/i);
  assert.ok(!s.ops.some(([c]) => c === "rm"));
}
// No readable proof, no confirmation. An ID mismatch vetoes even a connected machine.
for (const why of ["script", "worker", "owner", "bad proof", "stale alias"]) {
  const s = scene([worker(2, { address: "box/t2", parent: "box/t1" })]);
  s.terms[0].address = "box/t1";
  s.fx.fixture.machines.push({ name: "box", layout: "ready" });
  s.machines = [{ name: "box", state: "connected" }];
  if (why === "script") s.fx.files = {};
  if (why === "stale alias") s.machines.push({ name: "other", state: "connected" });
  s.onReview = () => json({ owner: (why === "owner" ? "b" : "c").repeat(32),
    proofs: why === "worker" ? {} : { t2: why === "bad proof" ? "x" : digest("t2") } });
  assert.ok(!(await s.review()).includes("End 1"), why);
  assert.deepEqual(s.killed, []);
}
console.log("workerend ok");
