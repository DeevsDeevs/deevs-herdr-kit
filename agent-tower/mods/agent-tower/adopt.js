// A space as a task, by labels only (adopt.md): the row menu's "Make a task" on a space made
// outside Tower. One space is one task, named after the space, in the area its machine gives. Its
// lead is its first agent in Herdr's order (first tab, first pane): the one the space opened on, so
// a click on the task lands there. Its other agents are workers; what they started follows their
// task.id with no label of its own; a plain shell is in the task as task.role=shell; a space with
// only a shell is a task led by it. Finished terminals are left as they are. A space that already
// hosts a task is left alone, and an older agent beside that task becomes a task of its own (Close
// on one never ends the other). Nothing is started, stopped or messaged. Pure: the docked list
// calls makeTask with terminals(), spaces(), agents(), the settings and an hc label function.

import { spaceOf, areaOf, ownTitle, isEye, newId, capTitle } from "./model.js";

const live = (t) => t.state === "live";
const isAgent = (t) => live(t) && (t.status != null || Boolean(t.program?.agent));
const taskIdOf = (t) => t.labels?.["task.id"] || null;

// The space a terminal lives in: its own herdr.space, else its starter's (hc run has none).
function homeOf(t, byAddress, spaces) {
  const seen = new Set();
  for (let at = t; at && !seen.has(at.address); at = byAddress.get(at.parent)) {
    seen.add(at.address);
    const s = spaceOf(at, spaces);
    if (s) return s;
  }
  return null;
}

// What a space becomes: {space, spaceId, machine, area} and either {id, title, lead, workers,
// shells} or {skip, apart: [{lead, title, id, area}]}.
// Names Herdr gives a space after the home folder or its user, and folders anyone has: they say
// nothing about the work, so the lead's own title is used instead. home: this computer's home folder.
const GENERIC = new Set(["~", "", "home", "downloads", "desktop", "documents", "tmp", "root"]);
export const genericName = (name, home = null) => GENERIC.has((name ?? "").trim().toLowerCase())
  || (home != null && (name ?? "").trim() === home.split("/").filter(Boolean).pop());

// No two tasks share a title: a taken one gets its machine (another machine's), else a number.
function uniqueTitle(x, machine, taken) {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  let title = x.title;
  if (used.has(title.toLowerCase()) && machine) title = capTitle(`${x.title} · ${machine}`);
  for (let n = 2; used.has(title.toLowerCase()); n++) title = capTitle(`${x.title} ${n}`);
  return title;
}

export function spacePlan({ terms, spaces, agents = [], config, home = null, space }, makeId = newId) {
  const byAddress = new Map(terms.map((t) => [t.address, t]));
  const order = new Map(agents.map((a, i) => [a.address, i]));
  // The titles tasks already have, live ones: a new task never takes one.
  const taken = terms.filter((t) => live(t) && taskIdOf(t) && t.labels["task.role"] === "lead" && t.labels["task.title"]).map((t) => t.labels["task.title"]);
  const s = space;
  const all = terms.filter((t) => homeOf(t, byAddress, spaces)?.id === s.id);
  const mine = all.filter((t) => !isEye(t));
  // Opened in the space itself (a tab or a pane), not started by another terminal.
  const top = mine.filter((t) => spaceOf(t, spaces)?.id === s.id);
  const base = { space: s.name, spaceId: s.id, machine: s.machine ?? null, area: areaOf(config, s.machine ?? null, null) };
  if (!mine.some(live) && all.some((t) => live(t) && isEye(t))) return { ...base, skip: "is the Eye's", apart: [] };
  const hosted = [...new Set(mine.filter(live).map(taskIdOf).filter(Boolean))];
  if (hosted.length) {
    // Beside a task, an older agent takes that task's area (its lead's task.area).
    const hostArea = mine.find((t) => taskIdOf(t) === hosted[0] && t.labels["task.role"] === "lead")?.labels["task.area"];
    const area = areaOf(config, s.machine ?? null, hostArea ?? null);
    const used = [...taken];
    const apart = top.filter((t) => isAgent(t) && !taskIdOf(t)).map((t) => {
      const x = { lead: t.address, title: capTitle(genericName(s.name, home) ? ownTitle(t) ?? s.name : s.name), id: makeId(), area };
      x.title = uniqueTitle(x, base.machine, used);
      used.push(x.title);
      return x;
    });
    return { ...base, skip: `hosts task ${hosted.join(", ")}`, apart };
  }
  const agentsTop = top.filter(isAgent).sort((a, b) => (order.get(a.address) ?? Infinity) - (order.get(b.address) ?? Infinity));
  const shells = top.filter((t) => live(t) && !isAgent(t));
  const lead = agentsTop[0] ?? shells[0] ?? null;
  if (!lead) return { ...base, skip: "has nothing live", apart: [] };
  // The space's name, named or not (Herdr names it after its folder): the lead's own title is often
  // an old conversation's. Only a home-folder name gives way to the lead's own title.
  const title = capTitle(!genericName(s.name, home) ? s.name : ownTitle(lead) ?? s.name);
  return {
    ...base, id: makeId(), title: uniqueTitle({ title }, base.machine, taken), lead: lead.address,
    workers: agentsTop.filter((t) => t !== lead).map((t) => t.address),
    shells: shells.filter((t) => t !== lead).map((t) => t.address),
  };
}

// The hc label calls a plan makes: [address, ...pairs].
export const labelsOf = (e) => [
  ...(e.lead ? [
    [e.lead, `task.id=${e.id}`, "task.role=lead", `task.title=${e.title}`, `task.area=${e.area}`, "task.by=adopt"],
    ...e.workers.map((a) => [a, `task.id=${e.id}`, "task.role=worker"]),
    ...e.shells.map((a) => [a, `task.id=${e.id}`, "task.role=shell"]),
  ] : []),
  ...(e.apart ?? []).map((x) => [x.lead, `task.id=${x.id}`, "task.role=lead", `task.title=${x.title}`, `task.area=${x.area}`, "task.by=adopt"]),
];

// "Make a task" on one space (its id). env: {terms, spaces, agents, config, label(address, pairs) →
// Promise<{code, stderr}>, home?}. Answers {ok, why?}.
export async function makeTask(spaceId, env) {
  const space = env.spaces.find((s) => s.id === spaceId);
  if (!space) return { ok: false, why: "the space is gone" };
  const plan = spacePlan({ ...env, space });
  const calls = labelsOf(plan);
  if (!calls.length) return { ok: false, why: `${space.name} ${plan.skip}` };
  const failed = (await Promise.all(calls.map(([address, ...pairs]) => Promise.resolve(env.label(address, pairs)).catch((err) => ({ code: 1, stderr: String(err) }))
    .then((r) => (r?.code === 0 ? null : `${address}: ${(r?.stderr ?? "").trim().split("\n").pop() || "label failed"}`))))).filter(Boolean);
  return failed.length ? { ok: false, why: `not labelled (try again): ${failed.join("; ")}` } : { ok: true };
}

// ── From now on (adopt.md, c): a space made with the list's "New space" is a task from birth, and an
// agent opened later in one of its tabs joins it. The list calls these; each returns label calls. ──

// Before space.new: what to compare the spaces with afterwards.
export const beforeNew = (spaces, machine = null) => ({ machine, known: spaces.map((s) => s.id), at: Date.now() });

// After it: the new space on that machine and its first live terminal, once there is one; else null.
export function bornSpace(before, spaces, terms) {
  const known = new Set(before.known);
  const s = spaces.find((x) => !known.has(x.id) && (x.machine ?? null) === before.machine);
  const first = s && terms.find((t) => live(t) && spaceOf(t, spaces)?.id === s.id);
  return first ? { space: s, address: first.address } : null;
}

// The labels that make a new space's first terminal lead its task, in the area shown.
export const birthLabels = (space, area, id = newId()) => [`task.id=${id}`, "task.role=lead", `task.title=${capTitle(space.name)}`, `task.area=${area}`, "task.by=space"];

// Agents opened in a space whose one task came from "New space" or adopt, not yet in a task: each
// joins it as a worker. [[address, ...pairs]]. A space with two tasks, or a task started by
// tower-new, is never joined: Close on that task would end what it never started.
export function joinLabels({ terms, spaces }) {
  const byAddress = new Map(terms.map((t) => [t.address, t]));
  // space id -> {task id -> its lead's task.by}
  const tasks = new Map();
  for (const t of terms) {
    const id = taskIdOf(t);
    const s = id && live(t) && homeOf(t, byAddress, spaces);
    if (!s) continue;
    if (!tasks.has(s.id)) tasks.set(s.id, new Map());
    const held = tasks.get(s.id);
    if (t.labels["task.role"] === "lead") held.set(id, t.labels["task.by"] ?? null);
    else if (!held.has(id)) held.set(id, null);
  }
  const out = [];
  for (const t of terms) {
    const s = spaceOf(t, spaces);
    const held = s && tasks.get(s.id);
    if (!held || held.size !== 1 || !isAgent(t) || taskIdOf(t) || isEye(t)) continue;
    const [[id, by]] = held;
    if (by === "space" || by === "adopt") out.push([t.address, `task.id=${id}`, "task.role=worker"]);
  }
  return out;
}

// The space a row that is not a task yet stands for (the row menu's "Make a task"): a shell space
// row is one; an agent or left-over row is its lead's space.
export const rowSpace = (row, spaces) => (row?.key ? row.space ?? spaceOf(row.lead, spaces) ?? null : row ?? null);
