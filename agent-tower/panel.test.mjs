// node agent-tower/panel.test.mjs: the panel's words for each situation, the masking, the segment
// budget, report matching, read timing, and read.py on a made-up transcript and a real git repo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as panel from "./mods/agent-tower-panel/panel.js";
// The read.py runs below leave no __pycache__ in the mod folder.
process.env.PYTHONDONTWRITEBYTECODE = "1";

// The whole test takes under a second; a hang (a call that waits on the machine) fails it fast.
setTimeout(() => {
  console.error("panel.test.mjs took over 30 s");
  process.exit(1);
}, 30000).unref();

const NOW = 10 * 86400000;
const M = 60000;
const claude = { key: "claude", name: "Claude Code", agent: true };
const term = (address, extra = {}) => ({ address, state: "live", program: claude, status: "idle", ...extra, labels: { ...extra.labels } });
const spaces = [{ id: "s1", name: "herdr", machine: null }, { id: "vps/s2", name: "remote", machine: "vps" }];
const terms = [
  term("t1", { labels: { "herdr.space": "s1", "task.id": "x1", "task.role": "lead", "task.title": "Ship it", "task.recipe": "work-lead", "task.ask": " Merge the PR now? " }, status: "done", cwd: "/start", foreground: { cwd: "/repo" } }),
  term("t2", { parent: "t1", name: "x1-build", labels: { "task.id": "x1" }, status: "working" }),
  term("vps/t3", { parent: "t1", name: "x1-ask", labels: { "task.id": "x1" }, status: "blocked", report: { kind: "auth", msg: "Sign in to GitHub again." } }),
  term("t4", { labels: { "task.id": "x1" }, state: "ended", finished_ms: NOW - 3600000 }),
  term("t5", { labels: { "task.id": "x1" }, state: "ended", finished_ms: NOW - 2 * 86400000 }),
  term("t6", { labels: { "herdr.space": "s1" }, title: "Fix the login form" }),
  term("t7", { labels: { "herdr.space": "s1" }, program: { key: "shell", agent: false }, status: undefined }),
  term("t8", { status: "blocked", report: {} }),
];
const selection = { key: "task:x1", lead: "t1", members: ["t1", "t2", "vps/t3"], title: "Ship it" };
const changes = { t1: { at: NOW - M }, t2: { at: NOW - 5 * M } };

assert.equal(panel.detailOf(null, terms, new Map(), spaces, {}), null);
assert.deepEqual(panel.detailOf({ key: "agent:t9", lead: "t9", members: ["t9"], title: "Old" }, terms, new Map(), spaces, {}), { gone: true, title: "Old" });

// A lead seen in its pane reads idle (agents() says so); a worker is never done; ages from the sidebar's clock only.
const d = panel.detailOf(selection, terms, new Map([["t1", "idle"]]), spaces, changes);
assert.equal(d.title, "Ship it");
assert.equal(d.leadRow.status, "idle");
assert.equal(d.leadRow.at, NOW - M);
assert.deepEqual(d.workers.map((w) => [w.t.address, w.status, w.at]), [["t2", "working", NOW - 5 * M], ["vps/t3", "blocked", null]]);
assert.deepEqual(d.needs.map((n) => [n.t.address, n.kind, n.sentence]), [["vps/t3", "Needs sign-in", "Sign in to GitHub again."]]);
assert.deepEqual([d.ask.t.address, d.ask.text], ["t1", "Merge the PR now?"], "no need published (an older list): the lead's own task.ask");
assert.equal(d.space.name, "herdr");
// The tooltip's folder: the lead's launch folder while it exists (a cd, in or out of the task, moves
// nothing); where it runs now once the lead's read found the launch folder gone (moved by hand).
assert.deepEqual([d.cwd, d.liveCwd], ["/start", "/repo"]);
assert.equal(panel.shownFolder(d, null), "/start", "not read yet: the launch folder");
assert.equal(panel.shownFolder(d, { launch_gone: false }), "/start", "a cd out of the task: still its folder");
assert.equal(panel.shownFolder(d, { launch_gone: true }), "/repo", "the launch folder gone: where it runs now");
// A blocked agent without a kind or a sentence: the list's "Waiting on you", no sentence.
const lone = panel.detailOf({ key: "agent:t8", lead: "t8", members: ["t8"] }, terms, new Map(), spaces, {});
assert.deepEqual(lone.needs.map((n) => [n.kind, n.sentence, n.isLead]), [["Waiting on you", null, true]]);

// What the list publishes wins: its task.ask (here a sub-lead's), its title, its seen rule.
const sub = panel.detailOf({ ...selection, need: { by: "t2", kind: "Asks you", text: " Which branch? " }, status: "idle", title: "Ship" }, terms, new Map(), spaces, changes);
assert.deepEqual([sub.ask.t.address, sub.ask.text], ["t2", "Which branch?"]);
assert.equal(panel.detailOf({ ...selection, need: { by: "vps/t3", kind: "Needs sign-in", text: "x" } }, terms, new Map(), spaces, changes).ask, null, "a blocked agent's need is its block, not an ask");
assert.equal(panel.detailOf({ ...selection, need: null }, terms, new Map(), spaces, changes).ask, null, "the list says nothing waits");
assert.equal(sub.leadRow.status, "idle", "done, but the row no longer shows it as Done");
assert.equal(panel.detailOf({ ...selection, status: "done" }, terms, new Map(), spaces, changes).leadRow.status, "done");
// working-wins: a task Working by its workers keeps its lead's unseen Done on the lead's line.
assert.equal(panel.detailOf({ ...selection, status: "working", leadWord: "done" }, terms, new Map(), spaces, changes).leadRow.status, "done", "the lead's unseen Done under a Working task");
assert.equal(panel.detailOf({ ...selection, status: "working", leadWord: "idle" }, terms, new Map(), spaces, changes).leadRow.status, "idle", "seen: idle");
assert.equal(panel.detailOf({ key: "agent:t6", lead: "t6", members: ["t6"], title: "shad" }, [term("t6", { title: "π - shad" })], new Map(), spaces, {}).title, "shad", "the list's title, not the terminal's");
// A done worker stays done (it finished and reported), as in the list.
assert.equal(panel.statusOf(term("w", { status: "done" }), new Map()), "done");

// Ended workers: what terminals() still holds from the last day and what hc ls --all lists; never the lead.
const fromHc = [{ address: "t1", state: "finished" }, { address: "vps/t9", name: "x1-lint", state: "finished", exit_code: 1 }, { address: "t4", state: "finished" }];
assert.deepEqual(panel.endedOf(["x1"], fromHc, terms, "t1", NOW).map((e) => e.t.address), ["t4", "vps/t9"]);
assert.deepEqual(panel.endedOf([], fromHc, terms, "t1", NOW), []);
// A task folds in an old sub-lead's own id; its ended top lead is not a worker.
const folded = [...fromHc, { address: "vps/t10", state: "finished", labels: { "task.id": "y2" } }, { address: "t0", state: "finished", labels: { "task.id": "x1", "task.role": "lead" } }];
assert.deepEqual(panel.endedOf(["x1", "y2"], folded, terms, undefined, NOW).map((e) => e.t.address), ["t4", "t1", "vps/t9", "vps/t10"]);
assert.deepEqual(panel.detailOf({ ...selection, ids: ["x1", "y2"] }, terms, new Map(), spaces, {}).ids, ["x1", "y2"]);
assert.deepEqual(d.ids, ["x1"], "no ids published: the task's own");

// The footer's check. A machine whose members ended or moved to another task drops out of the
// reads, so its old answer no longer holds the age (it said "checked 7h ago" in red for good).
const reads = { "": { at: NOW - M }, "home-server": { at: NOW - 7 * 60 * M } };
assert.deepEqual(panel.checkedOf(reads, new Set(), "", NOW), { text: "checked 7h ago", warn: true, reading: false }, "the old bug, kept by every machine ever read");
panel.dropGone(reads, new Set([""]));
assert.deepEqual(Object.keys(reads), [""]);
assert.deepEqual(panel.checkedOf(reads, new Set(), "", NOW), { text: "checked 1m ago", warn: false, reading: false });
// A machine with live members that doesn't answer keeps its last age, in red; the next good read clears it.
const away = { "": { at: NOW - M }, vps: { at: NOW - 6 * 60 * M } };
assert.deepEqual(panel.checkedOf(away, new Set(["vps"]), "", NOW), { text: "checked 6h ago", warn: true, reading: false });
away.vps = { at: NOW, fails: 0, failedAt: null };
assert.deepEqual(panel.checkedOf(away, new Set(), "", NOW), { text: "checked 1m ago", warn: false, reading: false });
// The lead's machine down: its state line says so in red, the footer doesn't repeat it.
assert.equal(panel.checkedOf({ vps: { at: NOW - 60 * M } }, new Set(["vps"]), "vps", NOW).warn, false);
// Reading, never read and failed since the last good read.
assert.equal(panel.checkedOf({ "": { at: NOW - M, reading: NOW - 1000 } }, new Set(), "", NOW).text, "checking…");
// A read mark a cut-off run left behind lapses: no "checking…" for good.
assert.equal(panel.checkedOf({ "": { at: NOW - M, reading: NOW - 3 * M } }, new Set(), "", NOW).text, "checked 1m ago");
assert.deepEqual(panel.checkedOf({ "": { fails: 1, failedAt: NOW } }, new Set(), "", NOW), { text: "couldn't check", warn: true, reading: false });
assert.equal(panel.checkedOf({ "": { at: NOW - M, failedAt: NOW } }, new Set(), "", NOW).warn, true);
// A machine that came back is read again at once: a changed signature makes the read due.
assert.ok(panel.readDue({ at: NOW - 6 * 60 * M, fails: 0, signature: "old" }, { anyWorking: false, signature: "new", now: NOW }) <= 0);
assert.ok(panel.readDue({ at: NOW - 6 * 60 * M, fails: 0, signature: "same" }, { anyWorking: false, signature: "same", now: NOW }) <= 0);

// Settings: defaults when missing or broken, old keys still load.
assert.equal(panel.settingsFrom(null), panel.DEFAULTS);
assert.equal(panel.settingsFrom("{nope"), panel.DEFAULTS);
assert.equal(panel.settingsFrom(JSON.stringify({ activities: [{ id: "w", label: "W" }], recipes: [{ id: "r", label: "R", activity: "w" }] })).recipes[0].area, "w");

// On screen only when nothing above it is hidden and it is its stack's active child.
const tower = (hidden) => ({ id: "work-body", type: "row", children: [
  { id: "main", type: "block", content: { tab: "active" } },
  { id: "tower-detail", type: "column", hidden, children: [{ id: "tower-panel", type: "block", content: { mod: "agent-tower-panel" } }] },
] });
assert.equal(panel.blockShown(tower(false), "agent-tower-panel"), true);
assert.equal(panel.blockShown(tower(true), "agent-tower-panel"), false);
assert.equal(panel.blockShown({ type: "stack", active: "files", children: [{ id: "files" }, { id: "p", content: { mod: "agent-tower-panel" } }] }, "agent-tower-panel"), false);


assert.equal(panel.duration(30000), "<1m");
assert.equal(panel.duration(3 * 86400000), "3d");

// Masking: keys go, query strings go, paths and plain words stay.
assert.equal(panel.mask("key sk-abc123def456 and ghp_AbCdEf123456 ok"), "key ••• and ••• ok");
assert.equal(panel.mask("Bearer abc.def-123"), "•••");
assert.equal(panel.mask("AKIAABCDEFGHIJKLMNOP"), "•••");
assert.equal(panel.mask("see https://github.com/o/r/pull/4?token=x#frag now"), "see https://github.com/o/r/pull/4 now");
assert.equal(panel.mask("commit 3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6d7e8f9a0"), "commit •••");
assert.equal(panel.mask("/home/me/code/kit/agent-tower"), "/home/me/code/kit/agent-tower");

// Reports: first sentence, paths as file names; a closing question; the ask not said twice.
assert.equal(panel.shortPaths(panel.firstSentence("Done: wrote /tmp/x/report.md. More here.")), "Done: wrote report.md.");
assert.equal(panel.endedWithQuestion("Built it.\n\nTests pass. Should I merge?"), "Should I merge?");
assert.equal(panel.endedWithQuestion("Should I merge?\n\nDone."), null);
// Under the Asks you card: a message ending with a question goes (the card says it); a report stays as context.
assert.equal(panel.underAsk({ text: "I checked the cause.\n\nFirst question: should the list stay?", color: "foreground" }), null);
assert.deepEqual(panel.underAsk({ text: "Built it.", color: "foreground" }), { text: "Built it.", color: "foreground" });
assert.equal(panel.underAsk(null), null);

// Cut: over 135 characters or more than two line breaks; the folded form ends with "…".
assert.equal(panel.clip("one two three", 9), "one two…");
assert.equal(panel.clip("short", 9), "short");
assert.equal(panel.widthScale(340, 49), 1);
assert.equal(panel.widthScale(420, 49), 1, "never above the 340px look");
assert.equal(panel.widthScale(undefined, 49), 1);
assert.ok(panel.widthScale(252, 49) < 0.75);
assert.equal(panel.isCut("x".repeat(100), 3, 0.7), true, "a narrow panel folds sooner");
assert.equal(panel.isCut("short"), false);
assert.equal(panel.isCut("a\nb\nc\nd"), true);
assert.equal(panel.isCut("x".repeat(136)), true);
assert.equal(panel.folded("a\nb\nc\nd"), "a b c d", "cut only for its breaks: as prose it all fits, no …");
assert.equal(panel.isCut("a\nb\nc", 2), true, "under the Asks you card: two lines");
assert.equal(panel.isCut("a\nb", 2), false);
assert.equal(panel.isCut("x".repeat(80), 2), false);
assert.equal(panel.folded("a\nb\nc", 2), "a b c");

// The real-agent test's message: the fold never ends on a list marker (E2E-FIX 5).
const listed = "All three files are written, and the water worker has now confirmed it wrote three short sentences. This was the last report.\n\n- /var/tmp/tower-e2e/work/tea.txt\n- /var/tmp/tower-e2e/work/coffee.txt\n- /var/tmp/tower-e2e/work/water.txt\n\nThe three workers are still running, and I left them for you to end.";
const fold = panel.folded(listed);
assert.ok(fold.startsWith("All three files are written") && fold.endsWith("…"), fold);
assert.ok(!/(^|\s)[-*+•]\s*…$/.test(fold) && !fold.includes(" - "), `no lone marker: ${fold}`);
for (const n of [120, 125, 126, 128, 130, 135, 140]) assert.ok(!/[-*+•]…$/.test(panel.clip(panel.prose(listed), n)), `clip at ${n}`);
assert.equal(panel.prose("## Done\n\n**Tests** pass in `src/a_b.rs`.\n\n```sh\nmake\n```\n1. First _one_\n> quoted"), "Done Tests pass in src/a_b.rs. First one quoted");
assert.equal(panel.clip("Ends on a list - item", 16), "Ends on a list…");
assert.ok(panel.folded("word ".repeat(60)).length <= panel.CUT_CHARS + 1);

// Segments: whole ones drop from the tail past 48 characters; the first always stays.
const words = (segs) => segs.map((s) => s.text).join(" · ");
assert.equal(words(panel.fit([{ text: "x".repeat(60) }, { text: "y" }])), "x".repeat(60));

const pr = (failing = 0, running = 0) => ({ number: 412, failing, running });
const repo = (r) => ({ name: "app", upstream: "origin/f", ahead: 0, changed: 0, pr: null, ...r });
assert.equal(words(panel.codeSummary([repo({ changed: 19, pr: pr(2) })])), "2 checks failing · PR #412 · 19 changed");
assert.equal(panel.codeSummary([repo({ changed: 19, pr: pr(2) })])[0].color, "ansi1");
assert.equal(words(panel.codeSummary([repo({ ahead: 3, changed: 19, pr: pr() })])), "3 commits unpushed · PR #412 · 19 changed");
assert.equal(panel.codeSummary([repo({ ahead: 3 })])[0].color, undefined, "unpushed is not a warning");
assert.equal(words(panel.codeSummary([repo({ ahead: 1 })])), "1 commit unpushed · all committed");
assert.equal(words(panel.codeSummary([repo({ upstream: null, changed: 19 })])), "19 changed · never pushed");
assert.equal(words(panel.codeSummary([repo({ upstream: null, remote: false, changed: 2 })])), "2 changed · no remote");
assert.equal(words(panel.codeSummary([repo({ pr: pr() })])), "PR #412 · all committed");
assert.equal(words(panel.codeSummary([repo({ pr: pr(0, 2), changed: 1 })])), "checks running · PR #412 · 1 changed");
assert.equal(words(panel.codeSummary([repo({ pr: pr(1) })])), "1 check failing · PR #412 · all committed");
assert.equal(words(panel.codeSummary([repo({ pr: pr(1), changed: 20, ahead: 1 }), repo({ pr: pr(1), changed: 21, ahead: 1 }), repo({ changed: 0 })])), "3 repos · 2 checks failing · 2 commits unpushed", "the changed count drops past 48");
assert.equal(words(panel.savedSummary({ ago_ms: 60 * M }, 5 * M)), "Saved progress 1h ago · newer work unsaved");
assert.equal(words(panel.savedSummary({ ago_ms: 60 * M }, 55 * M)), "Saved progress 1h ago");

// Report owners: own machine stripped, bare ids on the lead's machine, peers dropped, name breaks ties.
const ws = [{ t: { address: "t2", name: "x1-build" } }, { t: { address: "vps/t3", name: "x1-ask" } }];
assert.equal(panel.reportOwner("t2 x1-build", ws, null, ["vps"]).t.address, "t2");
assert.equal(panel.reportOwner("mac-air/t2", ws, null, ["vps"]).t.address, "t2", "this app's own machine name maps to a bare id");
assert.equal(panel.reportOwner("t3", ws, "vps", ["vps"]).t.address, "vps/t3", "a bare id from a lead on vps");
assert.equal(panel.reportOwner("vps/t3 x1-ask", ws, null, ["vps"]).t.address, "vps/t3");
assert.equal(panel.reportOwner("t9 x1-ask", ws, null, ["vps"]).t.address, "vps/t3", "the name when the id is not a member");
assert.equal(panel.reportOwner("t5q", ws, null, ["vps"]), null, "a peer");
const reports = panel.reportsFor([{ from: "t2", text: "old", ago_ms: 9 * M }, { from: "t2", text: "new", ago_ms: 3 * M }, { from: "vps/t3", text: "stale", ago_ms: 2 * 86400000 }], ws, null, ["vps"]);
assert.deepEqual([...reports].map(([a, r]) => [a, r.text]), [["t2", "new"]]);

// The state line.
const read = (r) => ({ found: true, written_ago_ms: 40000, open_tool: false, last: { text: "Hi.", ago_ms: 12 * M }, turn_ago_ms: 5 * M, compact_ago_ms: null, ...r });
const line = (s) => s && [s.word, ...s.meta.map((m) => m.text)].join(" · ");
assert.equal(line(panel.stateLine({ status: "done", at: NOW - 2 * M }, null, false, NOW)), "Done 2m ago");
assert.equal(line(panel.stateLine({ status: "idle", at: NOW - 3 * 3600000 }, null, false, NOW)), "Idle for 3h");
assert.equal(line(panel.stateLine({ status: "working", at: NOW - 12 * M }, read({ written_ago_ms: 9 * M }), false, NOW)), "Working for 12m", "quiet under 10 minutes says nothing");
const moving = panel.stateLine({ status: "working", at: NOW - 47 * M }, read({ written_ago_ms: 31 * M }), true, NOW);
assert.deepEqual([line(moving), moving.meta[0].color], ["Working for 47m · quiet 31m", "dim"]);
const quiet = panel.stateLine({ status: "working", at: NOW - 47 * M }, read({ written_ago_ms: 31 * M }), false, NOW);
assert.deepEqual([line(quiet), quiet.meta[0].color], ["Working for 47m · quiet 31m", "ansi1"]);
assert.equal(panel.stateLine({ status: "working", at: NOW - 47 * M }, read({ written_ago_ms: 31 * M, open_tool: true }), false, NOW).meta[0].color, "dim", "a tool call is still running");
assert.equal(line(panel.stateLine({ status: "working", at: NOW - 12 * M }, read({ written_ago_ms: 20 * M }), true, NOW)), "Working for 12m · quiet since it started");
assert.equal(line(panel.stateLine({ status: "working", at: NOW - 47 * M }, read({ compact_ago_ms: 20 * M, last: { text: "x", ago_ms: 30 * M } }), false, NOW)), "Working for 47m · compacted 20m ago");
assert.equal(panel.stateLine({ status: "blocked", at: NOW - 9 * M }, null, false, NOW), null, "the block says it");
assert.equal(line(panel.stateLine(null, null, false, NOW)), "Ended");
assert.equal(line(panel.stateLine({ status: "done", at: NOW - 20000 }, null, false, NOW)), "Done just now");
assert.equal(line(panel.stateLine({ status: "working", at: NOW - 20000 }, null, false, NOW)), "Working");
assert.deepEqual(["working", "idle", "blocked", "done"].map((s) => panel.sinceWords(s, 5 * M)), ["working for 5m", "idle for 5m", "waiting for 5m", "done 5m ago"]);
const frozen = panel.stateLine({ status: "working", at: NOW - M }, null, false, NOW, { name: "work-vps" });
assert.deepEqual([line(frozen), frozen.meta[0].color], ["Was working · work-vps doesn't answer", "ansi1"]);

// The message slot: the transcript's words, never hc's short status line.
assert.deepEqual(panel.messageOf("done", read(), true), { text: "Hi.", color: "foreground" });
assert.deepEqual(panel.messageOf("working", read(), true), { text: "Hi.", color: "dim", prefix: "Last said 12m ago: " });
assert.deepEqual(panel.messageOf("working", read({ turn_ago_ms: 20 * M }), true), { text: "Hi.", color: "muted", prefix: "Said 12m ago, still working: " }, "a note from the turn still running");
assert.equal(panel.activityWords("Running for a in $(hc ls --json --all | jq -r '.terminals[]')"), "Running a command");
assert.equal(panel.activityWords("Waiting for a worker report"), "Waiting for a worker report");
assert.ok(panel.activityWords("Reading ".repeat(20)).length <= 60);
assert.equal(panel.activityWords("  "), null);
assert.deepEqual(panel.messageOf("blocked", read({ turn_ago_ms: 20 * M }), true).prefix, "Last said 12m ago: ");
// Working on a new prompt it hasn't answered: what it was asked, an hc message as plain words.
assert.deepEqual(panel.messageOf("working", read({ prompt: { text: '<hc from="t4c tower-lab">Fix the footer.</hc>', ago_ms: 5 * M } }), true),
  { text: "From t4c tower-lab: Fix the footer.", color: "muted", prefix: "Asked 5m ago: " });
// A compaction never hides the last real message.
assert.equal(panel.messageOf("idle", read({ compact_ago_ms: 20 * M, last: { text: "x", ago_ms: 30 * M } }), true).text, "x");
assert.equal(panel.messageOf("idle", read({ last: { text: "the tower pan", cut: true, ago_ms: M } }), true).text, "the tower…cut, go to the agent for the rest");
// No conversation: why.
assert.equal(panel.messageOf("idle", { found: false }, true, { program: "Codex", where: "work-vps" }).text, "No Codex conversation found on work-vps");
assert.equal(panel.messageOf("idle", { found: false, ambiguous: true }, true, { program: "pi", where: "this computer" }).text,
  "Two pi agents share this folder on this computer");
assert.equal(panel.messageOf("idle", read({ last: null }), true).text, "No message yet");
assert.equal(panel.messageOf("ended", null, false).text, "Lead ended");
// A message that ends with a question folds to the question, so it stays in view.
const asking = `I checked the cause and had the lab's code read for what the board needs. ${"More detail here. ".repeat(12)}\n\nFirst question: should the list stay visible?`;
assert.equal(panel.folded(asking), "… First question: should the list stay visible?");
assert.ok(panel.folded(asking, 2, 0.4).startsWith("… First question:"), "narrow: still the question, cut at its end");
assert.equal(panel.prose("Short version:\n---\nPlan *A*"), "Short version: Plan A", "a rule is not text");

assert.equal(panel.folderOf("/home/me/work/tasks/rate-limiter"), "rate-limiter");
assert.equal(panel.folderOf("/Users/a/garden/"), "garden");

// Reads: at once the first time; on a status change once READ_FLOOR_MS has passed since the last
// read (a busy task changes every second); then every 60 s while working, 5 min otherwise; 5 min
// after three failures; 30 min when python3 is missing.
assert.equal(panel.readDue(undefined, { signature: "a", now: NOW }), 0);
const ok = { at: NOW - 30000, signature: "a", fails: 0 };
assert.ok(panel.readDue(ok, { anyWorking: true, signature: "a", now: NOW }) > 0);
assert.ok(panel.readDue(ok, { anyWorking: true, signature: "b", now: NOW }) <= 0, "a change after the floor reads now");
assert.equal(panel.readDue({ ...ok, at: NOW - 5000 }, { anyWorking: true, signature: "b", now: NOW }), panel.READ_FLOOR_MS - 5000, "a change inside the floor waits for it");
assert.equal(panel.readDue({ ...ok, at: NOW - 61000 }, { anyWorking: true, signature: "a", now: NOW }) <= 0, true);
assert.equal(panel.readDue({ ...ok, at: NOW - 61000 }, { anyWorking: false, signature: "a", now: NOW }) > 0, true);
assert.equal(panel.readDue({ fails: 3, failedAt: NOW - 2 * M, signature: "a" }, { anyWorking: true, signature: "b", now: NOW }), 3 * M);
assert.equal(panel.readDue({ missing: true, failedAt: NOW - 10 * M, signature: "a" }, { signature: "b", now: NOW }), 20 * M);

// read.py: a Claude transcript (by --session), a worker quiet for 20 minutes, a repo with changes and no upstream.
const dir = mkdtempSync(join(tmpdir(), "tower-read-"));
const at = (s) => new Date(Date.now() - s * 1000).toISOString();
// Seconds between a made-up time and read.py's now, to 10 s: the time passing between writing the
// file and reading it (Python starts slowly on a Mac) must not move an exact check.
const lines = [
  { type: "user", timestamp: at(900), message: { role: "user", content: '<hc from="t2 x1-build">Built it. Result in /tmp/r.md</hc>' } },
  { type: "assistant", timestamp: at(600), message: { id: "m1", role: "assistant", content: [{ type: "text", text: "First part." }] } },
  { type: "assistant", timestamp: at(600), message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Should I merge?" }] } },
  { type: "system", subtype: "compact_boundary", timestamp: at(1200) },
  { type: "user", timestamp: at(300), message: { role: "user", content: "go on" } },
  { type: "assistant", timestamp: at(200), message: { id: "m2", role: "assistant", content: [{ type: "tool_use", id: "u1" }] } },
];
writeFileSync(join(dir, "lead.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
// The worker last moved 20 minutes ago; Claude Code then appended an untimestamped record to the
// idle session, which moves the file's mtime but not the worker (review r1, 5).
writeFileSync(join(dir, "worker.jsonl"), `${JSON.stringify({ ...lines[1], timestamp: at(1200) })}\n${JSON.stringify({ type: "mode", mode: "default" })}\n`);
// A repo with one changed file and an untracked folder of two: three files, no remote.
execFileSync("git", ["init", "-q", "-b", "feature/x", join(dir, "repo")]);
writeFileSync(join(dir, "repo", "a.txt"), "a");
execFileSync("mkdir", ["-p", join(dir, "repo", "mod")]);
writeFileSync(join(dir, "repo", "mod", "b.js"), "b");
writeFileSync(join(dir, "repo", "mod", "c.js"), "c");
// A clean repo beside it, under the lead's folder: not the task's. One with changes under a member's
// folder that is not a repo is (a task in ~/code/tower works in ~/code/tower/kit).
execFileSync("git", ["init", "-q", join(dir, "other")]);
execFileSync("git", ["init", "-q", join(dir, "kit")]);
writeFileSync(join(dir, "kit", "new.js"), "n");
// The same repo through a symlink (macOS's temp folder is one): listed once.
symlinkSync(join(dir, "repo"), join(dir, "link"));
const script = readFileSync(new URL("./mods/agent-tower-panel/read.py", import.meta.url), "utf8");
const out = JSON.parse(execFileSync("python3", ["-c", script, JSON.stringify({
  lead: { pid: null, argv: ["claude", "--session", join(dir, "lead.jsonl")], cwd: dir },
  workers: [{ key: "t2", pid: null, argv: ["claude", "--session", join(dir, "worker.jsonl")] }],
  cwds: [dir, join(dir, "repo", "mod"), join(dir, "link", "mod")], lead_cwd: dir, chain: false, gh_skip: [],
})], { encoding: "utf8" }));
assert.equal(out.lead.found, true);
assert.equal(out.lead.last.text, "First part.\n\nShould I merge?");
assert.ok(Math.abs(out.lead.last.ago_s - 600) < 5 && Math.abs(out.lead.turn_ago_s - 300) < 5 && Math.abs(out.lead.compact_ago_s - 1200) < 5);
assert.equal(out.lead.open_tool, true);
assert.deepEqual(out.lead.reports.map((r) => [r.from, r.text]), [["t2 x1-build", "Built it. Result in /tmp/r.md"]]);
assert.ok(out.workers.t2.written_s > 1100, "last moved from the newest timestamped record, not the mtime");
assert.equal(out.lead.prompt.text, "go on");
assert.deepEqual(out.repos.map((r) => [r.name, r.branch, r.upstream, r.remote, r.changed, r.pr]), [["repo", "feature/x", null, false, 3, null], ["kit", out.repos[1]?.branch, null, false, 1, null]],
  "a member's own repo, and one under a member's folder with changes; untracked files counted one by one");

// Without /proc (macOS) and without a pid, read.py must not run lsof: "lsof -p ''" lists every
// open file on the machine (the Mac's test took minutes). Here lsof is made to fail loudly.
const noProc = execFileSync("python3", ["-c", `
import importlib.util, os, subprocess, sys
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.os.path.isdir = lambda p: False if p == "/proc" else os.path.isdir(p)
def boom(*a, **k): raise AssertionError("lsof ran with no pid")
r.subprocess.run = boom
print(list(r.open_jsonl([])))
`], { encoding: "utf8" }).trim();
assert.equal(noProc, "[]");

// One ps for every agent a run asks about, and on macOS one lsof for all their processes; each agent
// still gets its own transcript from it.
const batched = execFileSync("python3", ["-c", `
import importlib.util, json, os, sys
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.os.path.isdir = lambda p: False if p == "/proc" else os.path.isdir(p)
calls = []
class Out:
    def __init__(self, text): self.stdout = text
def fake(cmd, *a, **k):
    calls.append(cmd[0])
    if cmd[0] == "ps": return Out("100 1\\n101 100\\n200 1\\n201 200\\n")
    if cmd[0] == "lsof": return Out("p101\\nn/home/me/.codex/sessions/2026/11/15/a.jsonl\\np201\\nn/home/me/.pi/agent/sessions/--home-me--/b.jsonl\\n")
    raise AssertionError(cmd)
r.subprocess.run = fake
r.HOME = "/nowhere"
r.open_prefetch([p for root in (100, 200) for p in r.tree(root)])
print(json.dumps([r.find_transcript(100, ["codex"], None), r.find_transcript(200, ["pi"], None), calls]))
`], { encoding: "utf8" }).trim();
assert.deepEqual(JSON.parse(batched), ["/home/me/.codex/sessions/2026/11/15/a.jsonl", "/home/me/.pi/agent/sessions/--home-me--/b.jsonl", ["ps", "lsof"]]);

// Antigravity (agy): its transcript is brain/<conversation>/.system_generated/logs/transcript.jsonl.
// While it works, agy holds conversations/<conversation>.db open: that names it. Idle, it closes it:
// then the conversation whose whole first message is the run line's -i message and that began after
// this agy started, only in a process that is agy, only when exactly one fits, not in another folder,
// and not after /clear or another conversation in its folder.
{
  const me = mkdtempSync(join(tmpdir(), "tower-agy-"));
  const agyHome = join(me, ".gemini/antigravity-cli");
  const step = (i, type, s, more = {}) => ({ step_index: i, source: type === "USER_INPUT" ? "USER_EXPLICIT" : "MODEL", type, status: "DONE", created_at: at(s), ...more });
  const asked = (text) => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: made up.\n</ADDITIONAL_METADATA>`;
  const conversation = (id, steps) => {
    const logs = join(agyHome, "brain", id, ".system_generated/logs");
    execFileSync("mkdir", ["-p", logs]);
    writeFileSync(join(logs, "transcript.jsonl"), steps.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return join(logs, "transcript.jsonl");
  };
  const briefs = { a: "Count the herons by the pond. You are a worker on task k1.", b: "Map the reeds.", c: "List the moths.", d: "Sort the shells.", twin: "Same made-up brief." };
  conversation("aaaa-1", [
    step(0, "USER_INPUT", 900, { content: asked(briefs.a) }),
    step(1, "PLANNER_RESPONSE", 800, { content: "Starting.", tool_calls: [{ name: "run_command", args: {} }] }),
    step(2, "GENERIC", 790, { content: "Created At: made up" }),
    step(3, "PLANNER_RESPONSE", 600, { content: "Counted twelve herons.\n\nShall I go on?" }),
    step(4, "USER_INPUT", 300, { content: asked('<hc from="t2 k1-count">Wrote it. /made/up/r.md</hc>') }),
    step(5, "PLANNER_RESPONSE", 200, { content: "", tool_calls: [{ name: "run_command", args: {} }] }),
  ]);
  conversation("bbbb-2", [step(0, "USER_INPUT", 500, { content: asked(briefs.b) }), step(1, "PLANNER_RESPONSE", 400, { content: "Reeds mapped." })]);
  conversation("cccc-3", [step(0, "USER_INPUT", 500, { content: asked(briefs.c) }), step(1, "PLANNER_RESPONSE", 400, { content: "Moths listed." })]);
  const shells = conversation("dddd-4", [step(0, "USER_INPUT", 500, { content: asked(briefs.d) }), step(1, "PLANNER_RESPONSE", 400, { content: "Shells sorted." })]);
  for (const id of ["eeee-5", "ffff-6"]) conversation(id, [step(0, "USER_INPUT", 500, { content: asked(briefs.twin) }), step(1, "PLANNER_RESPONSE", 400, { content: "Twin." })]);
  const old = new Date(Date.now() - 400000);
  utimesSync(shells, old, old);
  // A short opener inside another run line; workers added from the list share a long header.
  conversation("iiii-9", [step(0, "USER_INPUT", 500, { content: asked("go") }), step(1, "PLANNER_RESPONSE", 400, { content: "Someone else's." })]);
  const header = 'You are a worker on task k1, "Pond survey"; use the tower skill if you have it. Do exactly the task below. Start no other agents.\nTask: ';
  conversation("jjjj-10", [step(0, "USER_INPUT", 300, { content: asked(header + "count the frogs") }), step(1, "PLANNER_RESPONSE", 200, { content: "Frogs counted." })]);
  conversation("kkkk-11", [step(0, "USER_INPUT", 300, { content: asked(header + "count the newts") }), step(1, "PLANNER_RESPONSE", 200, { content: "Newts counted." })]);
  conversation("llll-12", [step(0, "USER_INPUT", 300, { content: asked("Weigh the stones.") }), step(1, "PLANNER_RESPONSE", 200, { content: "Stones weighed." })]);
  conversation("mmmm-13", [step(0, "USER_INPUT", 300, { content: asked("Lead the made-up survey.") }), step(1, "PLANNER_RESPONSE", 200, { content: "Survey led." })]);
  // Last written before any of these agy processes started: never opened.
  const stale = conversation("nnnn-14", [step(0, "USER_INPUT", 5000, { content: asked("Old made-up words.") })]);
  conversation("oooo-15", [step(0, "USER_INPUT", 500, { content: asked("Rake the leaves.") }), step(1, "PLANNER_RESPONSE", 400, { content: "Leaves raked." })]);
  const older = new Date(Date.now() - 4000000);
  utimesSync(stale, older, older);
  writeFileSync(join(agyHome, "history.jsonl"), [
    { display: "made-up typed words", timestamp: Date.now() - 150000, workspace: "/made/up/elsewhere", conversationId: "llll-12" },
    { display: "/clear", timestamp: Date.now() - 100000, workspace: "/made/up/moths", conversationId: "cccc-3" },
    { display: "made-up typed words", timestamp: Date.now() - 100000, workspace: "/made/up/shells", conversationId: "gggg-7" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  const read = (cases) => JSON.parse(execFileSync("python3", ["-c", `
import importlib.util, json, os, sys
cases = json.loads(sys.argv[1])
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.os.path.isdir = lambda p: False if p == "/proc" else os.path.isdir(p)
class Out:
    def __init__(self, text): self.stdout = text
def fake(cmd, *a, **k):
    if cmd[0] == "ps": return Out("100 1 1-00:00:00 sh\\n101 100 16:40 agy\\n200 1 10:00 /made/up/bin/agy\\n300 1 10:00 codex\\n400 1 10:00 agy\\n500 1 00:30 .agy-wrapped\\n")
    if cmd[0] == "lsof": return Out("p101\\nn${agyHome}/conversations/aaaa-1.db\\nn${agyHome}/conversation_summaries.db\\np400\\nn${agyHome}/conversations/hhhh-8.db\\n")
    raise AssertionError(cmd)
r.subprocess.run = fake
r.open_prefetch([p for c in cases if c["pid"] for p in r.tree(c["pid"])])
print(json.dumps([[r.agent(c, True) for c in cases], sorted(p.split("/brain/")[1].split("/")[0] for p in r.AGY_FIRST)]))
`, JSON.stringify(cases)], { encoding: "utf8", env: { ...process.env, HOME: me } }));
  const run = (brief) => ["/made/up/bin/worker-agy", brief];
  const lead = (task) => ["zsh", "-lic", '"$@"; exec "$0" -li', "zsh", "env", "TOWER_TASK=k1", "TOWER_WORKER=/made/up/bin/worker-agy", "/made/up/bin/agy", "-i", task];
  const [[busy, idle, notAgy, cleared, switched, twins, unwritten, frogs, newts, toads, opener, earlier, elsewhere, led], opened] = read([
    { pid: 100, argv: ["agy", "-i", "words typed later"], cwd: "/made/up/pond" },
    { pid: 200, argv: run(briefs.b), cwd: "/made/up/reeds" },
    { pid: 300, argv: ["codex", briefs.b], cwd: "/made/up/reeds" },
    { pid: 200, argv: run(briefs.c), cwd: "/made/up/moths" },
    { pid: 200, argv: run(briefs.d), cwd: "/made/up/shells" },
    { pid: 200, argv: run(briefs.twin), cwd: "/made/up/twins" },
    { pid: 400, argv: run(briefs.b), cwd: "/made/up/reeds" },
    { pid: 200, argv: run(header + "count the frogs"), cwd: "/made/up/pond/frogs" },
    { pid: 200, argv: run(header + "count the newts"), cwd: "/made/up/pond/newts" },
    { pid: 200, argv: run(header + "count the toads"), cwd: "/made/up/pond/toads" },
    { pid: 500, argv: run("Count the reeds and go home."), cwd: "/made/up/reeds" },
    { pid: 500, argv: run("Rake the leaves."), cwd: "/made/up/leaves" },
    { pid: 200, argv: run("Weigh the stones."), cwd: "/made/up/stones" },
    { pid: 200, argv: lead("Lead the made-up survey."), cwd: "/made/up/pond" },
  ]);
  assert.equal(busy.last.text, "Counted twelve herons.\n\nShall I go on?", "busy: the conversation it holds open");
  assert.ok(Math.abs(busy.last.ago_s - 600) < 5 && Math.abs(busy.turn_ago_s - 300) < 5, JSON.stringify(busy));
  assert.equal(busy.open_tool, true);
  assert.equal(busy.prompt.text, '<hc from="t2 k1-count">Wrote it. /made/up/r.md</hc>', "the request without agy's wrapping");
  assert.deepEqual(busy.reports.map((x) => [x.from, x.text]), [["t2 k1-count", "Wrote it. /made/up/r.md"]]);
  assert.equal(idle.last.text, "Reeds mapped.", "idle: the conversation started with its run line's brief");
  assert.deepEqual([notAgy.found, cleared.found, switched.found, twins.found, unwritten.found], [false, false, false, false, false],
    "never: a process that is not agy, a conversation left by /clear or for another in its folder, two that fit, one not written yet");
  assert.deepEqual([frogs.last?.text, newts.last?.text], ["Frogs counted.", "Newts counted."], "workers sharing a long header: each its own");
  assert.equal(led.last?.text, "Survey led.", "a lead's run line as Herdr wraps it: the word after -i");
  assert.deepEqual([toads.found, opener.found, earlier.found, elsewhere.found], [false, false, false, false],
    "never: only a shared header, a short opener inside the brief, a conversation begun before this agy, one typed into in another folder");
  assert.ok(!opened.includes("nnnn-14"), `a transcript last written before every agy here started is not opened: ${opened}`);
  rmSync(me, { recursive: true, force: true });
}

// read.py: launch_gone says whether the lead's launch folder is there on that machine.
{
  const me = join(dir, "me");
  execFileSync("mkdir", ["-p", me]);
  const readAs = (req) => JSON.parse(execFileSync("python3", ["-c", script, JSON.stringify(req)], { encoding: "utf8", env: { ...process.env, HOME: me } }));
  assert.equal(readAs({ launch: me }).launch_gone, false);
  assert.equal(readAs({ launch: join(me, "moved-away") }).launch_gone, true);
  assert.equal("launch_gone" in readAs({}), false, "not asked: not said");
}

// An ended Antigravity (agy) agent's conversation (read.py agy_ended, for Restart lead): only a run
// line that runs agy; the one conversation whose whole first message is the run line's, begun while
// the terminal ran and within 120 s of its creation, last written by its end, put in no other folder
// by history.jsonl, with no twin anywhere since the creation. Only conversations whose folder was
// made in that start window are opened; with that time unknown, many candidates give nothing. An odd
// agy record never breaks the reply.
{
  const home = mkdtempSync(join(tmpdir(), "tower-agy-past-"));
  const agyHome = join(home, ".gemini/antigravity-cli");
  const step = (i, type, s, more = {}) => ({ step_index: i, source: type === "USER_INPUT" ? "USER_EXPLICIT" : "MODEL", type, status: "DONE", created_at: at(s), ...more });
  const asked = (text) => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nmade up\n</ADDITIONAL_METADATA>`;
  // A conversation that began `start` s ago with `brief` and was last written `end` s ago.
  const born = {};
  const talk = (id, start, end, brief, first = null) => {
    born[id] = start + 1;
    const logs = join(agyHome, "brain", id, ".system_generated/logs");
    execFileSync("mkdir", ["-p", logs]);
    const path = join(logs, "transcript.jsonl");
    writeFileSync(path, [first ?? step(0, "USER_INPUT", start, { content: asked(brief) }), step(1, "PLANNER_RESPONSE", start - 10, { content: "On it.", tool_calls: [{ name: "run_command", args: {} }] }),
      step(2, "GENERIC", start - 20, { content: "made up" }), step(3, "PLANNER_RESPONSE", end, { content: "Done." })].map((l) => JSON.stringify(l)).join("\n") + "\n");
    const t = new Date(Date.now() - end * 1000);
    utimesSync(path, t, t);
  };
  // Tower's worker scripts (model.workerScript): the name holds the agent's id, the exec line its program.
  const bin = join(home, "bin");
  execFileSync("mkdir", ["-p", bin]);
  writeFileSync(join(bin, "worker-agy"), '#!/bin/sh\nd=$(pwd -P | sed \'s/[\\\\"]/\\\\&/g\')\nexec agy --settings "{\\"trustedWorkspaces\\":[\\"$d\\"]}" -i "$@"\n');
  writeFileSync(join(bin, "worker-claude"), "#!/bin/sh\nexec claude --model opus --permission-mode auto \"$@\"\n");
  writeFileSync(join(bin, "worker-gem"), "#!/bin/sh\nexec /opt/made/up/agy -i \"$@\"\n");
  const owls = "Count the owls in the barn. You are a worker on task k9-barn; use the tower skill if you have it.";
  talk("owls-1", 5000, 4000, owls);
  talk("lead-2", 3000, 2000, "Lead the made-up barn survey.");
  talk("twin-3", 1500, 1200, "Same made-up words.");
  talk("twin-4", 1490, 1210, "Same made-up words.");
  talk("away-5", 900, 800, "Sweep the made-up loft.");
  talk("bats-6", 700, 600, "Count the bats. You are a worker on task k9-barn.");
  talk("mice-7", 700, 600, "Count the mice. You are a worker on task k9-barn.");
  talk("rats-8", 700, 600, "Count the rats. You are a worker on task k9-barn.");
  // A twin resumed later (its last write long after its terminal ended); the other run of that message.
  talk("hens-9", 6000, 10, "Feed the made-up hens.");
  talk("hens-10", 5995, 5900, "Feed the made-up hens.");
  // A retry of a short-lived terminal; one with nothing left after loose(); odd records.
  talk("shelf-11", 6950, 6900, "Sort the made-up shelf.");
  talk("blank-12", 6500, 6400, "''");
  talk("odd-13", 6300, 6200, "", step(0, "USER_INPUT", 6300, { content: ["made up"] }));
  talk("hay-14", 6100, 6000, "Stack the made-up hay.");
  writeFileSync(join(agyHome, "history.jsonl"), [
    { display: "made-up typed words", timestamp: Date.now() - 850000, workspace: "/made/up/elsewhere", conversationId: "away-5" },
    { display: "made-up typed words", timestamp: Date.now() - 650000, workspace: "/made/up/barn", conversationId: "bats-6" },
    { display: "made-up typed words", timestamp: Date.now() - 650000, workspace: "/made/up/barn", conversationId: "mice-7" },
    { display: "more made-up words", timestamp: Date.now() - 640000, workspace: "/made/up/shed", conversationId: "mice-7" },
    { display: "made-up typed words", timestamp: Date.now() - 6050000, workspace: "/made/up/loft", conversationId: "hay-14" },
    { display: "made-up typed words", timestamp: Date.now() - 6040000, workspace: "/made/up/shed", conversationId: "hay-14" },
    { display: "odd", timestamp: Date.now(), workspace: "/made/up/barn", conversationId: ["odd-13"] },
    { display: "odd", timestamp: Date.now(), workspace: ["/made/up/barn"], conversationId: "odd-13" },
    { display: "odd", timestamp: "soon", workspace: "/made/up/barn\u0000", conversationId: "odd-13" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  // A Claude worker of the same task, beside them: an odd agy record must not hide it.
  const claudeBarn = join(home, ".claude/projects/-made-up-barn");
  execFileSync("mkdir", ["-p", claudeBarn]);
  writeFileSync(join(claudeBarn, "c1.jsonl"), [
    { type: "user", timestamp: at(500), cwd: "/made/up/barn", sessionId: "c1", message: { role: "user", content: "Count the cows. You are a worker on task k9-barn." } },
    [1, "odd"],
    { type: "assistant", timestamp: at(450), cwd: "/made/up/barn", message: { id: "b", role: "assistant", content: [{ type: "tool_use", id: "o1", name: { odd: 1 } }] } },
    { type: "assistant", timestamp: at(400), cwd: "/made/up/barn", message: { id: "c", role: "assistant", content: [{ type: "text", text: "Cows counted." }] } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  // born: when each conversation's folder was made, {id: seconds ago}; left out, the file system can't say.
  // endedAgy: [the conversation agy_ended matched, or null; the conversations it opened].
  const endedAgy = (argv, created_s, finished_s, cwd = "/made/up/barn", born = {}) => JSON.parse(execFileSync("python3", ["-c", `
import importlib.util, json, sys
req, born = json.loads(sys.argv[1]), json.loads(sys.argv[2])
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.agy_born = lambda dirs: {d: r.NOW - born[d.split("/brain/")[1]] for d in dirs if d.split("/brain/")[1] in born}
opened, opening = [], r.opening
r.opening = lambda path, size: (opened.append(r.agy_cid(path)) if "/brain/" in path else None, opening(path, size))[1]
out = r.quiet(r.agy_ended, req["argv"], req["cwd"], r.NOW - req["created_s"], r.NOW - req["finished_s"])
print(json.dumps([out, sorted(set(opened) | {r.agy_cid(p) for p in r.AGY_FIRST})]))
`, JSON.stringify({ argv, cwd, created_s, finished_s }), JSON.stringify(born)], { encoding: "utf8", env: { ...process.env, HOME: home } }));
  const worker = (brief, agent = "agy") => [join(bin, `worker-${agent}`), brief];
  const lead = (task) => ["zsh", "-lic", '"$@"; exec "$0" -li', "zsh", "env", "TOWER_TASK=k9", `TOWER_WORKER=${join(bin, "worker-agy")}`, "/made/up/bin/agy", "--settings", '{"trustedWorkspaces":["/made/up/barn"]}', "-i", task];
  const cid = (path) => path?.split("/brain/")[1].split("/")[0] ?? null;
  const [owl, owlOpened] = endedAgy(worker(owls), 5005, 3990, undefined, born);
  assert.equal(cid(owl), "owls-1", "an ended agy worker: its conversation");
  assert.deepEqual(owlOpened, ["owls-1"], "only conversations made in its start window are opened");
  assert.equal(cid(endedAgy(worker(owls, "gem"), 5005, 3990)[0]), "owls-1", "a worker script under another id whose exec line runs agy");
  assert.equal(cid(endedAgy(lead("Lead the made-up barn survey."), 3002, 1995)[0]), "lead-2",
    "an ended lead: the word after -i in Herdr's wrapper, --settings before it");
  assert.deepEqual([
    endedAgy(worker(owls), 4990, 3990)[0],
    endedAgy(worker(owls), 5300, 3990)[0],
    endedAgy(worker("Count the owls"), 5005, 3990)[0],
    endedAgy(worker("Same made-up words."), 1505, 1190)[0],
    endedAgy(worker("Sweep the made-up loft."), 905, 790)[0],
    endedAgy(["codex", owls], 5005, 3990)[0],
  ], [null, null, null, null, null, null],
  "never: begun before the terminal, begun long after it, part of the message, two that fit, history puts it in another folder, another program");
  assert.equal(endedAgy(worker("Sweep the made-up loft."), 905, 790, "/made/up/elsewhere")[0] !== null, true, "its own folder: found");
  // Round 1: each of these showed another terminal's conversation, or broke the reply.
  assert.deepEqual([
    endedAgy(worker(owls, "claude"), 5005, 3990)[0],
    endedAgy(["/made/up/bin/worker-agy", owls], 5005, 3990)[0],
    endedAgy(worker("Feed the made-up hens."), 6002, 5890)[0],
    endedAgy(worker("Sort the made-up shelf."), 7000, 6990)[0],
    endedAgy(worker("Stack the made-up hay."), 6105, 5990, "/made/up/barn")[0],
    endedAgy(["/made/up/bin/agy", "-i", " ' "], 6505, 6390)[0],
  ], [null, null, null, null, null, null],
  "never: a Claude worker's script, a script not on this machine, a twin last written after the terminal ended, a conversation begun after it ended, history in two other folders, a message empty after spacing and quotes");
  // An odd line and a tool name that is not a string inside a matched transcript: still found.
  const geese = join(agyHome, "brain", "geese-16", ".system_generated/logs");
  execFileSync("mkdir", ["-p", geese]);
  writeFileSync(join(geese, "transcript.jsonl"), [step(0, "USER_INPUT", 4800, { content: asked("Count the made-up geese.") }), [1, "odd"], "odd",
    step(1, "PLANNER_RESPONSE", 4790, { content: "", tool_calls: [{ name: { odd: 1 }, args: {} }, "odd"] }), step(2, "PLANNER_RESPONSE", 4700, { content: "Geese counted." })].map((l) => JSON.stringify(l)).join("\n") + "\n");
  utimesSync(join(geese, "transcript.jsonl"), new Date(Date.now() - 4700000), new Date(Date.now() - 4700000));
  assert.equal(cid(endedAgy(worker("Count the made-up geese."), 4805, 4690)[0]), "geese-16", "odd records inside: still found");
  // A lead that lived 30 days: only conversations made in its start window are opened.
  const [lived, livedOpened] = endedAgy(lead("Lead the made-up barn survey."), 3002, 0, undefined, born);
  assert.deepEqual([cid(lived), livedOpened], ["lead-2", ["lead-2"]], "a long-lived lead: one opened");
  // Without that time: an ordinary short worker among the conversations written since it ended is found.
  for (let i = 0; i < 40; i++) talk(`more-${i}`, 2900 - i, 100, `Made-up job ${i}.`);
  assert.equal(cid(endedAgy(worker(owls), 5005, 3990)[0]), "owls-1", "birth times unknown, 40 written since it ended: found");
  // Past AGY_OPEN_MAX (256) such candidates nothing is opened and nothing shown.
  for (let i = 40; i < 260; i++) talk(`more-${i}`, 2900 - i, 100, `Made-up job ${i}.`);
  const [many, manyOpened] = endedAgy(lead("Lead the made-up barn survey."), 3002, 0);
  assert.deepEqual([many, manyOpened], [null, []], "too many candidates of unknown age: none");
  // The real birth time of a conversation's folder (made just now), through the file system.
  talk("fresh-15", 1, 0, "Made-up fresh words.");
  const real = JSON.parse(execFileSync("python3", ["-c", `
import importlib.util, json, sys
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
d = r.agy_dir(r.agy_transcript("fresh-15"))
print(json.dumps(r.NOW - (r.agy_born([d]).get(d) or 0)))
`], { encoding: "utf8", env: { ...process.env, HOME: home } }));
  assert.ok(real < 60, `a folder made just now is born just now (the file system says when): ${real}`);
  rmSync(home, { recursive: true, force: true });
}

// The chain link's title when chain.mjs falls back to the file name: saved with --title from text
// that starts with "##", or carrying a frontmatter title.
const chainCli = join(process.env.HOME, ".agents/skills/chains/chain.mjs");
if (existsSync(chainCli)) {
  const repoDir = join(dir, "chained");
  execFileSync("git", ["init", "-q", repoDir]);
  execFileSync("node", [chainCli, "save", "night", "--title", "Overnight progress on the tower", "--next", "Look at it."], { cwd: repoDir, input: "## Status\n\nDone.\n" });
  const linked = () => JSON.parse(execFileSync("python3", ["-c", script, JSON.stringify({ workers: [], cwds: [], lead_cwd: repoDir, chain: true, chains: ["night"], gh_skip: [] })], { encoding: "utf8" })).chain;
  assert.equal(linked().title, "Overnight progress on the tower", "not the file name");
  const file = readdirSync(join(repoDir, ".chains", "night"))[0];
  const path = join(repoDir, ".chains", "night", file);
  writeFileSync(path, readFileSync(path, "utf8").replace("---\n", '---\ntitle: "Overnight progress, PR #12"\n'));
  assert.equal(linked().title, "Overnight progress, PR #12", "a frontmatter title wins");
  // Only the task's own chain, on its main branch: a worker's branch or another chain is not this task's.
  execFileSync("node", [chainCli, "fork", "night", "worker"], { cwd: repoDir });
  execFileSync("node", [chainCli, "save", "night", "--branch", "worker", "--parent", file, "--title", "A worker's note", "--next", "x"], { cwd: repoDir, input: "w\n" });
  execFileSync("node", [chainCli, "save", "other", "--title", "Another task", "--next", "x"], { cwd: repoDir, input: "o\n" });
  assert.equal(linked().title, "Overnight progress, PR #12");
}

console.log("panel ok");
