// The perf log (perf.js): off by default; on, one line per render and per command, sent together,
// no terminal text, capped. The list's own speed guard is listperf.test.mjs.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const stubs = join(here, "perf/stubs.mjs");
registerHooks({ resolve: (s, c, next) => (["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: new URL(`file://${stubs}`).href, shortCircuit: true } : next(s, c)) });

// ── perf.js ──
const perf = await import("./mods/agent-tower/perf.js");

// Off by default: nothing kept, nothing run.
const calls = [];
const exec = (program, args) => (calls.push([program, args]), Promise.resolve({ code: 0 }));
const off = perf.perfLog({ dir: "/tower", exec });
off.render("list", 3, 10);
off.command("hc ls", 4);
assert.equal(off.waiting(), 0);
assert.equal(calls.length, 0);

// On: a line per render and per command, kept until flush() and sent together in one sh call.
let clock = 1_000_000;
const log = perf.perfLog({ on: true, dir: "/tower", exec, clock: () => clock });
assert.equal(log, off, "one log per file: the same one, switched on");
log.render("list", 12.3456, 900);
log.command("hc read work-vps/t9 --lines 18", 30);
assert.equal(log.waiting(), 2);
assert.equal(calls.length, 0);
for (let i = 0; i < 500; i++) log.render("list", 1, 1);
assert.equal(calls.length, 0, "a render never starts a send");
await log.flush();
assert.equal(calls.length, 1);
const [program, args] = calls[0];
assert.equal(program, "sh");
assert.equal(args[3], "/tower/perf.jsonl");
const sent = args[4].trim().split("\n").map((l) => JSON.parse(l));
assert.equal(sent.length, 502);
assert.deepEqual(sent.slice(0, 2).map(({ at, ...rest }) => rest), [{ view: "list", ms: 12.35, elements: 900 }, { what: "hc read", ms: 30 }]);
// No terminal text: only a known kind and one plain word survive.
assert.equal(perf.commandName("exec /home/me/secret.txt"), "exec");
assert.equal(perf.commandName("hc send -- t9 rm -rf"), "hc send");
assert.equal(perf.commandName("Ship it? yes"), "?");

// The settings read again (every 30 s), unchanged: the log made again is the same one, its waiting
// lines kept, and it goes on writing.
const sends = [];
const exec2 = (program, a) => (sends.push(a[4]), Promise.resolve({ code: 0 }));
let log2 = perf.perfLog({ on: true, dir: "/t2", exec: exec2 });
log2.render("list", 10, 51);
for (let k = 0; k < 3; k++) {
  log2 = perf.perfLog({ on: true, dir: "/t2", exec: exec2 });
  log2.render("list", 11 + k, 51);
}
await log2.flush();
assert.equal(sends.length, 1);
assert.equal(sends[0].trim().split("\n").length, 4, "nothing dropped across the re-reads");
log2.render("list", 3, 100);
await perf.perfLog({ on: true, dir: "/t2", exec: exec2 }).flush();
assert.equal(sends.length, 2, "still writing after them");

// Turned off and on again: off keeps nothing new; on writes again.
const offAgain = perf.perfLog({ on: false, dir: "/t2", exec: exec2 });
assert.equal(offAgain.on, false);
offAgain.render("list", 9, 51);
assert.equal(offAgain.waiting(), 0);
const onAgain = perf.perfLog({ on: true, dir: "/t2", exec: exec2 });
onAgain.render("list", 9, 51);
await onAgain.flush();
assert.equal(sends.length, 3);
assert.equal(JSON.parse(sends[2]).view, "list");

// A send that never settles (its copy went away) blocks the next one only for STUCK_MS; then the
// next send goes, and says how many lines the stuck one carried.
let t3 = 0;
const sends3 = [];
const stuck = perf.perfLog({ on: true, dir: "/t3", exec: (p, a) => (sends3.push(a[4]), new Promise(() => {})), clock: () => t3 });
stuck.render("list", 1, 1);
stuck.render("list", 1, 1);
stuck.flush();
stuck.render("details", 2, 2);
stuck.flush();
assert.equal(sends3.length, 1, "waits on the send in flight");
t3 += perf.STUCK_MS;
stuck.flush();
assert.equal(sends3.length, 2);
const after = sends3[1].trim().split("\n").map((l) => JSON.parse(l));
assert.deepEqual([after[0].unconfirmed, after[0].dropped, after[1].view], [2, 0, "details"]);
// An exec that throws at once doesn't stop the log either.
const thrower = perf.perfLog({ on: true, dir: "/t4", exec: () => { throw new Error("no"); } });
thrower.render("list", 1, 1);
assert.equal(thrower.flush(), null);
thrower.render("list", 1, 1);
assert.equal(thrower.flush(), null);
// Nothing flushed for long: the oldest lines go past KEEP_LINES, and the next send counts them.
const many = [];
const full = perf.perfLog({ on: true, dir: "/t5", exec: (p, a) => (many.push(a[4]), Promise.resolve()) });
for (let i = 0; i < perf.KEEP_LINES + 5; i++) full.render("list", 1, 1);
assert.equal(full.waiting(), perf.KEEP_LINES);
await full.flush();
assert.equal(JSON.parse(many[0].split("\n")[0]).dropped, 5);

// The append script: appends, and moves the file aside past the cap (run for real in sh).
const dir = mkdtempSync(join(tmpdir(), "tower-perf-log-"));
const real = (p, a) => Promise.resolve(execFileSync(p, a.map((x, i) => (i === 5 ? "100" : x))));
const capped = perf.perfLog({ on: true, dir, exec: real });
capped.render("list", 1, 1);
await capped.flush();
capped.render("list", 1, 1);
await capped.flush();
assert.equal(readFileSync(join(dir, "perf.jsonl"), "utf8").trim().split("\n").length, 2);
capped.render("list", 1, 1);
await capped.flush();
assert.ok(existsSync(join(dir, "perf.jsonl.1")), "rolled past the cap");
assert.ok(statSync(join(dir, "perf.jsonl")).size < 100);
rmSync(dir, { recursive: true, force: true });

// Elements: counted as the list builds them.
globalThis.__fx = { files: {}, shared: {}, elements: 0, calls: 0, log: [] };
perf.elements();
perf.div();
perf.h_flex();
perf.v_flex();
assert.equal(perf.elements(), 3);
assert.equal(perf.elements(), 0);

console.log("perf ok");
