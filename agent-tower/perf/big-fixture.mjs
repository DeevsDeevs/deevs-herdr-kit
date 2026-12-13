// The perf fixture for the whole mod (BUILD2-PERF step 1): one big made-up Tower record, and one the
// size of a real busy one. Plain JavaScript with no node APIs, so QuickJS runs it too. Every name,
// path and text is invented.
//
// buildFixture(preset = "big") → { now, terms, agents, spaces, machines, config, files, towerDir, counts, readOut }
//   big: 150 terminals on three machines, 60 tasks in three areas, a month of history.
//   mac: about 100 terminals on two machines, 15 tasks over two weeks.

const MIN = 60e3;
const H = 60 * MIN;
const DAY = 24 * H;
export const HOME = "/home/me";
export const TOWER = `${HOME}/.config/agent-tower`;

export const PRESETS = {
  big: { tasks: 60, terminals: 150, machines: [null, "work-vps", "lab-box"], historyDays: 30,
    agentsPerTask: [40, 22, 15, 12, 10, 8, 6, 6, 5, 5, 4, 4, 4, 3, 3, 3, 3, 2, 2, 2] },
  mac: { tasks: 15, terminals: 100, machines: [null, "work-vps"], historyDays: 14,
    allTerminals: true, agentsPerTask: [30, 14, 10, 8, 6, 5, 4, 4, 3, 3, 2, 2, 2, 1, 1] },
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOPICS = ["ledger export", "rate limiter", "billing sync", "search index", "bird feeder", "tax forms", "garden plan", "invoice parser",
  "release notes", "backup check", "recipe box", "budget sheet", "docs site", "sensor logger", "router setup", "fund review", "bond ladder",
  "dividend log", "watchlist memo", "sector notes"];
const ROLES = ["build", "review", "tests", "docs", "probe", "fix", "check", "merge", "bench", "walk", "notes", "cold"];
const ASKS = ["Keep the old CSV columns?", "Merge into main now?", "Which branch should I use?", "Run the slow suite too?",
  "Delete the stale fixtures?", "Ship on Friday?", "Use the v2 endpoint?"];
const DONES = ["Export rewritten; notes in the folder.", "Tests pass; result written.", "Reviewed: two small fixes.", "Bench done, numbers in the file."];
const PROGRAMS = {
  claude: { key: "claude", name: "Claude Code", agent: true },
  codex: { key: "codex", name: "Codex", agent: true },
  pi: { key: "pi", name: "pi", agent: true },
  zsh: { key: "shell", name: "zsh", shell: true, agent: false },
};

export function buildFixture(preset = "big", { now = Date.UTC(2026, 10, 15, 12), seed = 7 } = {}) {
  const P = typeof preset === "string" ? PRESETS[preset] : preset;
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const areaIds = ["work", "personal", "investing"].slice(0, P.machines.length);
  const config = {
    areas: [
      { id: "work", label: "Work", machines: ["work-vps"] },
      { id: "personal", label: "Personal", default: true },
      { id: "investing", label: "Investing", machines: ["lab-box"] },
    ].slice(0, areaIds.length),
    recipes: areaIds.map((area) => ({ id: `${area}-task`, label: `${area} task`, area, agent: "claude", folder: `~/work/${area}` })),
  };
  const sizes = Array.from({ length: P.tasks }, (_, i) => P.agentsPerTask[i] ?? 1 + (i % 3));

  // Every agent over the history, leads first per task.
  const agents = [];
  const counter = {};
  sizes.forEach((size, ti) => {
    const id = `k${ti + 1}-${TOPICS[ti % TOPICS.length].replace(/ /g, "-")}${ti >= TOPICS.length ? `-${ti}` : ""}`;
    const machine = P.machines[ti % P.machines.length];
    const area = areaIds[ti % areaIds.length];
    const taskStart = now - (1 + r() * (P.historyDays - 1)) * DAY;
    for (let k = 0; k < size; k++) {
      const lead = k === 0;
      const m = machine ?? "";
      counter[m] = (counter[m] ?? 0) + 1;
      const created = lead ? taskStart : taskStart + r() * (now - taskStart - H);
      const life = lead ? now - created : Math.min(now - created, (1 + r() * 29) * H);
      agents.push({
        address: `${machine ? `${machine}/` : ""}t${counter[m]}`, task: id, title: TOPICS[ti % TOPICS.length], ti, lead, machine, area,
        created: Math.round(created), finished: !lead && created + life < now - 10 * MIN ? Math.round(created + life) : null,
        name: lead ? `${id}-lead` : `${id}-${pick(ROLES)}${k}`, program: pick(["claude", "claude", "claude", "codex", "pi"]),
      });
    }
  });

  // hc's terminals: the newest agents (hc forgets an ended one after a day), every lead, then shells.
  const newest = [...agents].sort((x, y) => (y.finished ?? Infinity) - (x.finished ?? Infinity));
  const shown = newest.filter((a) => P.allTerminals || a.lead || !a.finished || a.finished > now - DAY).slice(0, P.terminals);
  const terms = [];
  for (const a of shown) {
    const status = a.finished ? "done" : pick(["working", "working", "idle", "idle", "blocked", "done"]);
    terms.push({
      address: a.address, state: a.finished ? "ended" : "live", program: PROGRAMS[a.program], status, status_ms: now - Math.round(r() * 3 * H),
      turn: 1 + Math.floor(r() * 60), name: a.name, created_ms: a.created, finished_ms: a.finished ?? undefined,
      cwd: `${HOME}/work/${a.task}`, pid: a.finished ? undefined : 40000 + terms.length, argv: [a.program, `You are a worker on task ${a.task}.`],
      parent: a.lead ? undefined : agents.find((x) => x.task === a.task && x.lead).address,
      report: status === "blocked" ? { kind: "question", msg: pick(ASKS) } : status === "done" ? { msg: pick(DONES) } : undefined,
      labels: { ...(a.lead ? { "herdr.space": `${a.machine ? `${a.machine}/` : ""}s${a.ti + 1}`, "task.title": a.title } : {}), "task.id": a.task, "task.role": a.lead ? "lead" : "worker" },
    });
  }
  for (let i = 0; terms.length < P.terminals; i++) terms.push({ address: `t${900 + i}`, state: "live", program: PROGRAMS.zsh, labels: { "herdr.space": `s${(i % P.tasks) + 1}` } });
  const spaces = sizes.map((_, ti) => {
    const m = P.machines[ti % P.machines.length];
    return { id: `${m ? `${m}/` : ""}s${ti + 1}`, name: `space-${ti + 1}`, machine: m, active: ti === 0 };
  });
  const liveAgents = terms.filter((t) => t.program?.agent && t.state === "live").map((t) => ({ address: t.address, status: t.status, pane: null }));
  const machines = P.machines.filter(Boolean).map((name) => ({ name, layout: "connected" }));

  const termAgents = terms.filter((t) => t.program?.agent);
  const files = {};
  files[`${TOWER}/config.json`] = JSON.stringify(config);

  // What read.py would answer for a task's machine: the panel's Details card draws from it.
  const readOut = (task) => JSON.stringify({
    lead: { found: true, written_s: 120, open_tool: false, last: { text: `Planned the ${task} work.\n\nShip on Friday?`, cut: false, ago_s: 300 },
      turn_ago_s: 400, prompt: { text: "go on", ago_s: 400 }, compact_ago_s: null, reports: [{ from: "t2 build", text: "Built it. Result in the folder.", ago_s: 900 }] },
    workers: {}, repos: [{ root: `${HOME}/work/${task}`, name: task, branch: "feature/x", upstream: null, remote: false, changed: 3, ahead: 0, default: false, files: ["a.txt"], pr: null }],
    chain: null,
  });

  const out = { now, terms, agents: liveAgents, spaces, machines, config, files, towerDir: TOWER, readOut };
  out.counts = { terminals: terms.length, agentTerminals: termAgents.length, tasks: sizes.length };
  return out;
}
