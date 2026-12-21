// One explicit review, owned by its popup. Nothing is posted to the shared request slot.
// Only a page of identities fits the question. No command acts on a later page.
import { DEFAULTS, guardedWorkerScript, localId, machineOf, workerFile, workerScript } from "./model.js";

export const PAGE = 12;
const ADDRESS = /^(?:[a-z0-9][a-z0-9_.-]{0,31}\/)?t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/;
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const changed = () => { throw new Error("Workers changed. Review them again."); };
const unavailable = () => { throw new Error("Couldn’t verify the live terminals."); };

// A name or an address by itself can be reused. created_ms identifies the terminal, pid its
// live program. hc's identity is just TERM_PROGRAM. Never retain argv or transcript text.
function identity(t) {
  // Pin even the empty table. An assignment can arrive between any two observations.
  const receipts = Object.keys(t.labels).filter((k) => /^tower\.(?:tx|rx)\./.test(k)).sort().map((k) => [k, t.labels[k]]);
  return JSON.stringify([t.address, t.created_ms, t.pid, t.parent, t.name, t.turn, t.labels["tower.brief"], receipts]);
}

// A receipt must belong to this launch and postdate the report. Older workers have neither
// a brief id nor report labels. A modern worker with an unanswered brief or no report stays.
const ID = /^[a-f0-9]{20}$/;
function acknowledged(labels, id, since) {
  const at = labels?.["tower.rx." + id];
  return typeof id === "string" && ID.test(id) && typeof at === "string" && /^[1-9]\d*$/.test(at) && positive(Number(at)) && Number(at) >= since;
}
function reports(t, lead, task) {
  const brief = t.labels["tower.brief"];
  if (brief != null && !acknowledged(t.labels, brief, t.created_ms)) return null;
  let to = null, latest = 0, currentReportAt = 0;
  for (const [key, value] of Object.entries(t.labels)) {
    if (!key.startsWith("tower.tx.")) continue;
    const id = key.slice(9);
    let tx;
    try { tx = JSON.parse(value); } catch { return null; }
    if (!ID.test(id) || !positive(tx?.at) || tx.at < t.created_ms || tx.task !== task || tx.kind !== "report" ||
        !Number.isSafeInteger(tx.turn) || tx.turn < 0 || tx.turn >= t.turn ||
        typeof tx.saved !== "boolean" || !["submitted", "unknown"].includes(tx.state) || typeof tx.to !== "string" || !ID.test(tx.to) ||
        (to && to !== tx.to) || !acknowledged(lead.labels, id, Math.max(lead.created_ms, tx.at))) return null;
    latest = Math.max(latest, tx.at);
    // A report is sent while working. hc increments turn when the worker leaves working.
    if (tx.turn + 1 === t.turn) currentReportAt = Math.max(currentReportAt, tx.at);
    to = tx.to;
  }
  if ((brief || to) && (!currentReportAt || currentReportAt !== latest)) return null;
  // A new assignment may have outlived its sender's bounded history.
  for (const [k, value] of Object.entries(t.labels)) {
    if (k.startsWith("tower.rx.") && (!acknowledged(t.labels, k.slice(9), t.created_ms) || Number(value) > latest)) return null;
  }
  return { to, latest };
}

// A retained worker can still say done just after its next assignment was sent.
// A read followed by a newer report completes that exchange.
function messages(lead, task) {
  const result = [];
  for (const [key, value] of Object.entries(lead.labels)) {
    if (!key.startsWith("tower.tx.")) continue;
    const id = key.slice(9);
    let tx;
    try { tx = JSON.parse(value); } catch { unavailable(); }
    if (!ID.test(id) || !positive(tx?.at) || tx.task !== task || tx.kind !== "message") unavailable();
    if (tx.state === "unsent") continue;
    if (typeof tx.to !== "string" || !ID.test(tx.to) || !["submitted", "unknown"].includes(tx.state)) unavailable();
    result.push({ id, to: tx.to, at: tx.at });
  }
  return result;
}

// The skill hashes the recipient’s machine-local terminal id and creation time. No messages,
// paths or machine names go to the local checksum tool. A missing tool leaves the workers alone.
async function recipientId(exec, address, created) {
  const script = 'if command -v sha256sum >/dev/null; then printf %s "$1" | sha256sum; else printf %s "$1" | shasum -a 256; fi';
  const r = await exec("sh", ["-c", script, "worker-id", localId(address) + ":" + created], { timeout: 3000 });
  if (r.code !== 0 || !/^[a-f0-9]{64}\s/.test(r.stdout)) unavailable();
  return r.stdout.slice(0, 20);
}

const base = (path) => typeof path === "string" ? path.split("/").pop() : "";
const program = (app) => app === "claude-code" ? "claude" : app === "antigravity" ? "agy" : app;

// A stale report alone can make Herdr show a shell as an agent. If hc has a foreground
// observation, it must agree. A kept lead can have a separate agent process.
function agent(t, report, root) {
  const app = program(report?.app);
  if (!["codex", "claude", "pi", "agy"].includes(app)) return false;
  if (!("foreground" in t)) return true;
  const f = t.foreground;
  if (!positive(f?.pid) || (root && f.pid !== t.pid) || !Array.isArray(f.argv)) return false;
  const exe = base(f.argv[0]);
  if (exe === "node") return f.name === "node" && base(f.argv[1]).replace(/\.js$/, "") === app;
  return exe === app && (f.name === app || (app === "claude" && f.name === ".claude-unwrapp"));
}

// Match direct agents and Tower's actual local script or remote exec wrapper, never
// an arbitrary command containing an agent's name.
function launched(argv, app) {
  if (!Array.isArray(argv)) return false;
  let i = 0;
  if (base(argv[0]) === "env") {
    i++;
    while (/^[A-Za-z_]\w*=/.test(argv[i])) i++;
  }
  if (base(argv[i]) === app) return true;
  return DEFAULTS.agents.some((a) => a.argv[0] === app && (
    ((i === 2 || (i === 3 && argv[2].startsWith("CHROME_BIN=/"))) && argv.length === i + 2 &&
      argv[1] === "TOWER_WORKER=" + argv[i] && argv[i]?.startsWith("/") &&
      argv[i].endsWith("/agent-tower/bin/" + workerFile(a.id))) ||
    (i === 0 && argv.length === 5 && argv[0] === "sh" && argv[1] === "-c" && argv[3] === "sh" &&
      (argv[2] === workerScript(a.argv) || argv[2] === guardedWorkerScript(a.argv)))
  ));
}

function quietLead(t, report, task) {
  const l = t.labels;
  if (t.state !== "live" || !ADDRESS.test(t.address) || !positive(t.pid) || !positive(t.created_ms) ||
      !Number.isSafeInteger(t.turn) || t.turn < 0 || l?.["task.id"] !== task || l["task.role"] !== "lead" ||
      l["task.was"] || l["tower.eye"] || l["task.ask"] || t.reason || t.draft || t.reported === false || report?.kind ||
      !["idle", "done"].includes(report?.state) || !agent(t, report, false) ||
      Object.values(t.records ?? {}).some((r) => !["idle", "done"].includes(r.state))) {
    throw new Error("Wait for a quiet lead with no open question.");
  }
  return JSON.stringify([identity(t), report.state, report.app]);
}

function worker(t, report, task, lead) {
  const l = t.labels;
  if (t.state !== "live" || !ADDRESS.test(t.address) || !positive(t.created_ms) || !positive(t.pid) ||
      !positive(t.turn) || t.keep !== false || t.rm !== false || t.reason ||
      (t.parent && t.parent !== lead.address) || l?.["task.id"] !== task || l["task.role"] !== "worker" ||
      l["task.was"] || l["task.lead"] || l["task.ask"] || l["tower.eye"] || t.draft || t.selection ||
      l["herdr.pinned"] || l["herdr.tab"] || l["herdr.space"] || l["herdr.seen"] || l["tower.tab-name"] ||
      report?.state !== "done" || report.kind ||
      t.reported !== true || t.first_message?.sent === false || Object.values(t.records ?? {}).some((r) => r.state !== "done") ||
      !agent(t, report, true) || !launched(t.argv, program(report.app))) return null;
  const proof = reports(t, lead, task);
  if (!proof) return null;
  return { address: t.address, created: t.created_ms, name: t.name || report.app, app: report.app, parent: t.parent, turn: t.turn,
    to: proof.to, latest: proof.latest, stamp: JSON.stringify([identity(t), report.app]) };
}

function roster(rows) {
  if (!Array.isArray(rows)) unavailable();
  const by = new Map(), parents = new Set();
  for (const t of rows) {
    if (!t.address || by.has(t.address)) unavailable();
    by.set(t.address, t);
    if (t.parent) parents.add(t.parent);
  }
  // A core can leave an unmapped hostname on a cross-machine parent. Never treat that
  // as proof that a worker with that local id has no children.
  const unknown = new Set([...parents].filter((a) => !by.has(a) && machineOf(a)).map(localId));
  return { by, hasChild: (address) => parents.has(address) || unknown.has(localId(address)) };
}

// The UI can rule a worker out but can never approve it on its own. In particular hc does not
// expose its input draft. Leave tabs, peeks, pending tabs and any sign of interaction alone.
export function candidates(task, view, wanted) {
  const { terms, protectedAddresses } = view;
  const { hasChild } = roster(terms);
  const leads = terms.filter((t) => t.state === "live" && t.labels?.["task.id"] === task && t.labels["task.role"] === "lead");
  const lead = leads[0];
  if (!task || leads.length !== 1 || lead.status !== lead.report?.state ||
      lead.program?.agent !== true || lead.program.shell !== false) changed();
  const leadStamp = quietLead(lead, lead.report, task);
  const workers = [];
  for (const t of terms) {
    // Only a single owner can recheck both roles and their receipt tables together.
    if (machineOf(t.address) !== machineOf(lead.address) || (wanted && !wanted.has(t.address))) continue;
    if (t.status !== "done" || t.program?.agent !== true || t.program.shell !== false || protectedAddresses.has(t.address) || hasChild(t.address)) continue;
    const w = worker(t, t.report, task, lead);
    if (w) workers.push(w);
  }
  return { task, lead: lead.address, leadStamp, viewLeadAt: lead.status_ms, workers };
}

async function read(exec, args) {
  try {
    const r = await exec("hc", args, { timeout: 5000 });
    if (r.code === 0) return JSON.parse(r.stdout);
  } catch {}
  unavailable();
}

const MAX_AGE = 90000;
function current(review, io) {
  const age = Date.now() - review.at;
  if (!io.current() || age < 0 || age > MAX_AGE) throw new Error("Review expired. Open it again.");
}

// Run the same installed source, with data as a separate argument, on the owning machine.
// A changed alias cannot redirect an end: the helper checks the pinned core over the very
// socket it would use to end the terminal. It never starts hc or sends back terminal text.
async function ownerCall(review, targets, io, action) {
  const request = { action, task: review.task, lead: localId(review.lead), owner: review.owner,
    workers: targets.map(w => ({ id: localId(w.address), created: w.created, turn: w.turn })) };
  if (action === "end") request.proof = targets[0].proof;
  const r = await io.exec("python3", ["-IB", "-c", review.script, JSON.stringify(request)],
    { on: machineOf(review.lead), timeout: 9000 });
  if (r.code !== 0) unavailable();
  return JSON.parse(r.stdout);
}

async function prepare(review, targets, io) {
  const machine = machineOf(review.lead);
  review.owner = null;
  if (machine) {
    const { machines } = await read(io.exec, ["machine", "ls", "--json"]);
    const matches = machines?.filter(m => m.name === machine || m.id === machine);
    const m = matches?.[0];
    if (matches?.length !== 1 || m.name !== machine || m.state !== "connected" ||
        !/^[a-f0-9]{32}$/.test(m.id) || machines.some(x => x !== m && x.id === m.id)) unavailable();
    review.owner = m.id;
  }
  review.script = await io.script();
  if (!review.script) unavailable();
  current(review, io);
  const r = await ownerCall(review, targets, io, "review");
  if (!/^[a-f0-9]{32}$/.test(r?.owner) || (review.owner && r.owner !== review.owner) ||
      !r.proofs || typeof r.proofs !== "object" || Array.isArray(r.proofs)) unavailable();
  review.owner = r.owner;
  return targets.filter(w => {
    w.proof = r.proofs[localId(w.address)];
    return typeof w.proof === "string" && /^[a-f0-9]{64}$/.test(w.proof);
  });
}

export async function verify(review, targets, io, opening = false) {
  current(review, io);
  if (opening) {
    targets = await prepare(review, targets, io);
    current(review, io);
    if (!targets.length) return [];
  }
  const get = (address) => read(io.exec, ["get", "--json", "--", address]);
  // ls asks for all live parent links, even unlabelled children. It can omit a whole
  // slow machine while still calling it connected. Require a positive row from each.
  const list = await read(io.exec, ["ls", "--json"]);
  const { by, hasChild } = roster(list.terminals);
  const hosts = new Set();
  for (const t of list.terminals) {
    if (t.state !== "live" || !ADDRESS.test(t.address)) unavailable();
    hosts.add(machineOf(t.address));
  }
  const connected = new Set([null]);
  for (const m of list.machines ?? []) {
    if (m.state !== "connected" || !hosts.has(m.name) || connected.has(m.name)) unavailable();
    connected.add(m.name);
  }
  // The unfiltered listing omits labels. A handover can leave two leads in the
  // live roster even when only one is visible to the app.
  current(review, io);
  const leads = await read(io.exec, ["ls", "--json", "--label", "task.id=" + review.task, "--label", "task.role=lead"]);
  if (leads.terminals?.length !== 1 || leads.terminals[0].address !== review.lead) changed();
  const records = [];
  for (const w of targets) {
    current(review, io);
    const t = by.get(w.address);
    if (!t || t.status !== "done" || t.agent !== w.app || t.turn !== w.turn ||
        (t.parent ?? null) !== (w.parent ?? null) || hasChild(w.address)) changed();
    records.push(await get(w.address));
  }
  // Read the sender after the workers. A late assignment can already be visible here
  // even when the app has not yet caught up, or vice versa in the final view below.
  current(review, io);
  const lead = await get(review.lead);
  if (quietLead(lead, lead.status, review.task) !== review.leadStamp || !positive(lead.status_ms)) changed();
  review.leadAt ??= lead.status_ms;
  if (review.leadAt !== lead.status_ms) changed();
  for (const row of [by.get(review.lead), leads.terminals[0]]) {
    if (row?.state !== "live" || row.turn !== lead.turn || row.status !== lead.status.state || row.agent !== lead.status.app) changed();
  }
  if (targets.some((w) => w.to)) {
    review.recipient ??= await recipientId(io.exec, lead.address, lead.created_ms);
    if (targets.some((w) => w.to && w.to !== review.recipient)) changed();
  }
  const sent = messages(lead, review.task);
  if (sent.length) {
    for (const w of targets) {
      current(review, io);
      w.recipient ??= await recipientId(io.exec, w.address, w.created);
    }
  }
  current(review, io);
  const checked = [];
  for (const [i, w] of targets.entries()) {
    const exact = records[i];
    // Herdr's status event updates the word without refreshing status_ms. Pin that value
    // only from the first hc get, and require it unchanged on every later get.
    if (!positive(exact.status_ms) || exact.status_ms < w.latest || worker(exact, exact.status, review.task, lead)?.stamp !== w.stamp) changed();
    w.statusAt ??= exact.status_ms;
    if (w.statusAt !== exact.status_ms) changed();
    if (sent.some((m) => m.to === w.recipient && (m.at >= w.latest ||
        !acknowledged(exact.labels, m.id, m.at) || Number(exact.labels["tower.rx." + m.id]) > w.latest))) {
      if (!opening) changed();
      continue;
    }
    checked.push(w);
  }
  const view = io.view();
  const ready = new Set(view.machines.filter((m) => m.layout === "ready").map((m) => m.name));
  if ([...hosts].some((m) => !connected.has(m) || !ready.has(m)) || view.machines.some((m) => !connected.has(m.name))) unavailable();
  const shown = candidates(review.task, view, new Set(targets.map((w) => w.address)));
  const stamps = new Set(shown.workers.map((w) => w.stamp));
  if (shown.leadStamp !== review.leadStamp || shown.viewLeadAt !== review.viewLeadAt ||
      targets.some((w) => !stamps.has(w.stamp))) changed();
  current(review, io);
  return checked;
}

// Across popup copies, one set of ends at a time. An interrupted QuickJS job cannot hold it forever.
let ending = null;
export async function endWorkers(review, targets, io) {
  if (ending && Date.now() >= ending.at && Date.now() - ending.at < MAX_AGE) throw new Error("Already ending workers.");
  const token = ending = { at: Date.now() };
  try {
    for (const w of targets) {
      await verify(review, [w], io);
      current(review, io);
      // Owner rechecks the reviewed identities, children and both turns before each end.
      let result;
      review.inFlight = w.address;
      try {
        result = await ownerCall(review, [w], io, "end");
      } catch {}
      review.inFlight = null;
      if (result?.id !== localId(w.address) || result.state !== "finished" || result.created !== w.created)
        throw new Error(`End unconfirmed for ${w.address}.`);
      review.ended++;
    }
  } finally {
    if (ending === token) ending = null;
  }
}
