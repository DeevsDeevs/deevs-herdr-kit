// node workerowner.test.mjs — only a private fake core. Never inherit a session or socket.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, guardedWorkerScript, workerFile, workerScript } from "./mods/agent-tower/model.js";

const script = readFileSync(new URL("./mods/agent-tower/worker-owner.py", import.meta.url), "utf8");
const root = mkdtempSync(join(tmpdir(), "tw-"));
const socket = join(root, "s");
const owner = "a".repeat(32);
const peer = { name: "box", id: "b".repeat(32), state: "connected" };
const lead = { address: "t1", parent: null, pid: 40, state: "live", name: "orchard", argv: ["codex"],
  labels: { "task.id": "seed", "task.role": "lead" }, keep: true, rm: false, reported: true,
  created_ms: 10, turn: 1, status_ms: 90, status: { state: "idle", app: "codex" } };
const worker = { ...lead, address: "t2", parent: "t1", pid: 42, name: "check", keep: false,
  labels: { "task.id": "seed", "task.role": "worker" }, foreground: { pid: 42, name: "codex", argv: ["codex"] },
  created_ms: 20, turn: 2, status_ms: 80, status: { state: "done", app: "codex" } };
const wanted = ({ address: id, created_ms: created, turn }) => ({ id, created, turn });
const review = { action: "review", task: "seed", owner: null, lead: "t1", workers: [wanted(worker)] };
const finished = { address: "t2", state: "finished", created_ms: 20 };
let fixture, invocations = 0, kills = 0;
const server = createServer((client) => {
  const f = fixture;
  f.connections++;
  client.on("error", () => {});
  let text = "";
  client.setEncoding("utf8").on("data", (chunk) => {
    text += chunk;
    if (!text.endsWith("\n")) return;
    const { jsonrpc, id, method, params } = JSON.parse(text);
    text = "";
    assert.equal(jsonrpc, "2.0");
    assert.equal(method, ["hello", "terminal.list", "terminal.get", "terminal.get", "terminal.kill"][f.calls++]);
    assert.deepEqual(params, id < 3 ? {} : { terminal: id === 3 ? "t1" : "t2" });
    if (method === "terminal.kill") kills++;
    const result = method === "hello" ? { core: { id: f.owner ?? owner } }
      : method === "terminal.list" ? { terminals: f.rows ?? [lead, worker], machines: f.machines ?? [] }
      : method === "terminal.get" ? (f.fresh ?? f.rows ?? [lead, worker]).find(t => t.address === params.terminal)
      : f.finished ?? finished;
    if (f.drop === method) return client.end();
    if (f.stall === method) return;
    if (f.broken === method) return client.end('{"truncated":');
    const reply = () => client.write(JSON.stringify({ jsonrpc, id: f.wrong === method ? id + 1 : id, result }) + "\n");
    if (f.delay === id) setTimeout(reply, 1100);
    else reply();
  });
});

async function run(request, options = {}, expected = 2, ok = false) {
  fixture = { ...options, calls: 0, connections: 0 };
  const env = { PATH: process.env.PATH, HOME: root, HC_SOCKET: socket, ...options.env };
  const { error, stdout, stderr } = await new Promise(resolve =>
    execFile("python3", ["-IB", "-c", script, JSON.stringify(request)], { cwd: root, env, timeout: 9500 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })));
  invocations++;
  assert.equal(stderr, "");
  assert.equal(fixture.connections, expected ? 1 : 0);
  assert.equal(fixture.calls, expected);
  if (!ok) {
    assert.equal(error?.code, 1);
    assert.equal(stdout, "");
    return;
  }
  assert.ifError(error);
  assert.doesNotMatch(stdout, /orchard|codex|secret|tower\.|argv/);
  return JSON.parse(stdout);
}

try {
  server.listen(socket);
  await once(server, "listening");
  chmodSync(socket, 0o700);
  const approved = await run(review, {}, 2, true);
  const proof = approved.proofs.t2;
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.deepEqual(approved, { owner, proofs: { t2: proof } });
  const end = { ...review, action: "end", owner, proof };
  assert.deepEqual(await run(end, {}, 5, true), { id: "t2", state: "finished", created: 20 });
  const wrapped = { ...lead, argv: ["sh", "-c", '"$@"', "sh", "env", "TOWER_TASK=seed", "codex", "secret"] };
  assert.match((await run(review, { rows: [wrapped, worker] }, 2, true)).proofs.t2, /^[a-f0-9]{64}$/);
  wrapped.argv[5] = "TOWER_TASK=other";
  await run(review, { rows: [wrapped, worker] });
  const foreground = { pid: 41, name: "node", argv: ["node", "/fixture/codex.js"] };
  assert.match((await run(review, { rows: [{ ...lead, argv: ["sh"], foreground }, worker] }, 2, true)).proofs.t2,
    /^[a-f0-9]{64}$/);

  // One review may include several workers, but one end cannot.
  const eligible = [worker];
  for (const { id, argv } of DEFAULTS.agents) {
    const path = "/fixture/agent-tower/bin/" + workerFile(id);
    for (const launch of [["env", "TOWER_WORKER=" + path, path],
      ["env", "TOWER_WORKER=" + path, "CHROME_BIN=/fixture/chrome", path],
      ["sh", "-c", workerScript(argv), "sh"], ["sh", "-c", guardedWorkerScript(argv), "sh"]]) {
      const { foreground, ...rest } = worker;
      eligible.push({ ...rest, address: "t" + (50 + eligible.length), parent: null,
        status: { state: "done", app: argv[0] }, argv: [...launch, "secret"] });
    }
  }
  const unsafe = [
    { argv: ["sh", "-c", guardedWorkerScript(["codex", "--no-daemon"]).replace(" worker ", " fake "), "sh", "secret"] },
    { keep: true }, { rm: true }, { pid: null }, { parent: "t8" }, { turn: 0 }, { created_ms: false },
    { status_ms: null }, { status_ms: 19 }, { draft: true }, { selection: {} }, { reason: "spawn_pending" },
    { first_message: { sent: false } }, { first_message: { sent: true, started: false } },
    { records: { other: { state: "working" } } }, { reported: false },
    { argv: ["nu", "-c", "codex"] }, { argv: ["env", "KEY=secret", "sh"] },
    { argv: ["env", "TOWER_WORKER=/other", "CHROME_BIN=/fixture/chrome", "/fixture/agent-tower/bin/worker-codex", "Check"] },
    { argv: ["env", "TOWER_WORKER=/fixture/agent-tower/bin/worker-codex", "OTHER=/fixture/chrome", "/fixture/agent-tower/bin/worker-codex", "Check"] }, { attention: true },
    { argv: ["sh", "-c", "exec codex", "sh", "secret"] }, { foreground: { ...worker.foreground, pid: 41 } },
    { foreground: { ...worker.foreground, name: "sh" } }, { status: { ...worker.status, kind: "permission" } },
    ...["working", "idle", "blocked", "error"].map(state => ({ status: { ...worker.status, state } })),
    ...["herdr.tab", "herdr.seen", "herdr.pinned", "herdr.space", "tower.tab-name", "tower.eye", "task.was",
      "task.ask", "task.lead", "task.id", "task.role"].map(k => ({ labels: { ...worker.labels, [k]: "other" } })),
  ].map((extra, i) => ({ ...worker, address: "t" + (10 + i), ...extra }));
  const batch = { ...review, owner, workers: [...eligible, ...unsafe].map(t => wanted({ ...worker, address: t.address })) };
  const approvedBatch = await run(batch, { rows: [lead, ...eligible, ...unsafe] }, 2, true);
  assert.deepEqual(Object.keys(approvedBatch.proofs), eligible.map(t => t.address));
  assert.equal(approvedBatch.proofs.t2, proof);

  for (const bad of [{ owner: null }, { proof: "" }, { workers: batch.workers }, { lead: "box/t1" },
    { action: "kill" }, ...["box/t2", "check", "t0", "t2a", "t2\n", "t1"].map(id => ({ workers: [{ ...wanted(worker), id }] }))])
    await run({ ...end, ...bad }, {}, 0);
  await run(end, { owner: peer.id }, 1);
  await run({ ...end, proof: "0".repeat(64) });
  await run({ ...end, workers: [{ ...wanted(worker), turn: 3 }] });
  await run({ ...end, workers: [{ ...wanted(worker), created: 21 }] });
  for (const change of [{ pid: 48 }, { name: "changed" }, { status_ms: 91 }, { turn: 3 }, { created_ms: 11 },
    { argv: ["codex", "secret"] }, { labels: { "tower.tx.new": "secret" } }, { labels: { "tower.rx.new": "99" } }]) {
    for (const i of [0, 1]) {
      const rows = [lead, worker];
      rows[i] = { ...rows[i], ...change, labels: { ...rows[i].labels, ...change.labels } };
      await run(end, { rows });
    }
  }
  for (const change of [{ labels: { ...lead.labels, "task.ask": "secret" } }, { status: { ...lead.status, state: "working" } },
    { status_ms: null }, { argv: ["sh"] }, { labels: { ...lead.labels, "task.role": "worker" } }])
    await run(review, { rows: [{ ...lead, ...change }, worker] });
  for (const extra of [worker, { ...lead, address: "t5" }, { ...lead, address: "box/t1" }])
    await run(review, { rows: [lead, worker, extra], machines: extra.address.includes("/") ? [peer] : [] });

  const other = { address: "box/t9", parent: null, state: "live", labels: {} };
  const adjacent = { rows: [lead, worker, other], machines: [peer] };
  const remote = await run(review, adjacent, 2, true);
  assert.match(remote.proofs.t2, /^[a-f0-9]{64}$/);
  const pinned = { ...end, proof: remote.proofs.t2 };
  await run(pinned); // Losing a peer changes the proof.
  await run(pinned, { machines: [peer] });
  await run(pinned, { ...adjacent, machines: [{ ...peer, state: "unreachable" }] });
  await run(pinned, { ...adjacent, machines: [{ ...peer, id: "c".repeat(32) }] });
  for (const parent of ["t2", "unmapped/t2", "box/t2"]) {
    const child = { ...adjacent, rows: [lead, worker, { ...other, parent }] };
    assert.deepEqual((await run(review, child, 2, true)).proofs, {});
    await run(pinned, child);
  }
  await run(end, { rows: [lead, worker, { ...other, address: "t3", parent: "t2" }] });
  await run(end, { rows: [lead, worker, { ...other, address: "/t3" }] });
  await run(end, { rows: [lead, { ...worker, foreground: { ...worker.foreground, cwd: "/changed" } }] });
  await run(end, { broken: "terminal.list" });
  await run(end, { wrong: "terminal.list" });
  await run(end, { stall: "terminal.list" });
  await run(end, { fresh: [{ ...lead, labels: { ...lead.labels, "tower.tx.late": "new" } }, worker] }, 4);
  await run(end, { fresh: [lead, { ...worker, status: { state: "working", app: "codex" } }] }, 4);
  await run(end, { drop: "terminal.get" }, 3);
  await run(pinned, { ...adjacent, delay: 2 });
  await run(end, { delay: 4 }, 4);
  assert.equal(kills, 1);
  for (const response of [{ address: "t3" }, { state: "live" }, { created_ms: 21 }])
    await run(end, { finished: { ...finished, ...response } }, 5);
  await run(end, { drop: "terminal.kill" }, 5);
  assert.equal(kills, 5); // No retries after uncertain replies.

  const state = join(root, ".local/state/herdr-core/default");
  const lock = join(state, "core.lock");
  const env = { HC_SOCKET: "" };
  mkdirSync(state, { recursive: true, mode: 0o700 });
  writeFileSync(lock, socket);
  chmodSync(lock, 0o664);
  assert.deepEqual(await run(review, { env }, 2, true), approved);
  const named = join(root, "herdr-core/named");
  mkdirSync(named, { recursive: true, mode: 0o700 });
  writeFileSync(join(named, "core.lock"), socket);
  assert.deepEqual(await run(review, { env: { ...env, XDG_STATE_HOME: root, HC_SESSION: "named" } }, 2, true), approved);
  await run(end, { env: { ...env, XDG_STATE_HOME: root, HC_SESSION: "../named" } }, 0);
  await run(end, { env: { HC_SOCKET: join(root, "missing") } }, 0);
  chmodSync(state, 0o755);
  await run(end, { env }, 0);
  chmodSync(state, 0o700);
  rmSync(lock);
  symlinkSync(socket, lock);
  await run(end, { env }, 0);
  const link = join(root, "link");
  symlinkSync(socket, link);
  for (const path of [link, join(root, "missing"), "s"]) await run(end, { env: { HC_SOCKET: path } }, 0);
  chmodSync(root, 0o755);
  await run(end, {}, 0);
  assert.equal(kills, 5);
  console.log(`workerowner ok · ${invocations} isolated helper calls`);
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true });
}
