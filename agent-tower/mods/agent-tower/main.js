// Agent tower: one list of your work, on this computer or any hc machine. A work item is a
// top-level agent, or a labelled lead and its workers; a task is only labels on its terminals.
// Rows, groups, the tree, the status marks and the menu follow Herdr's own agents, spaces and
// menu mods (see NOTICE).

import { View } from "gpui-kit";
import { InputState, Input, ScrollHandle } from "gpui-base";
import { hc as hostHc, exec as hostExec, run as hostRun, notify, knownAgents, terminals as hostTerminals, agents as hostAgents, focused as hostFocused,
  spaces as hostSpaces, machines as hostMachines, panes as hostPanes, theme, props, openOverlay, closeOverlay, home, appHome, readTextFile as hostRead,
  writeTextFile as hostWrite, watchFolder, shared as hostShared, setShared as hostSetShared, window, layout as hostLayout, layouts, nextCommand } from "herdr";
import * as model from "./model.js";
import * as perf from "./perf.js";
import * as adopt from "./adopt.js";
import * as workers from "./end-workers.js";
// Built through perf.js, so a render's elements are counted for the perf log.
import { div, svg, image, v_flex, h_flex } from "./perf.js";

// Herdr's reads, once per render: each is a crossing that converts the whole value (the list read
// shared state 84 times and the layout 10 times a render). Outside a render (a click, a timer) they
// read straight through; a write in the render updates what it remembers, and a layout command
// forgets the layout.
// Herdr cuts a render off past 50 ms at any instruction and nothing after runs, not even finally
// (RECIPE.md). So each render starts its own frame, and a frame counts only while younger than any
// live render can be: one a cut-off render left behind is never read, and the tick clears it.
const FRAME_MS = 100;
let frame = null; // {at, reads: Map, depth, carried, view, step, modelMs, why, clock}; the last five for the perf log
const liveFrame = () => {
  const age = frame ? Date.now() - frame.at : -1;
  return age >= 0 && age <= FRAME_MS ? frame.reads : null;
};
const once = (key, read) => {
  const reads = liveFrame();
  if (!reads) return read();
  if (!reads.has(key)) reads.set(key, read());
  return reads.get(key);
};
const shared = (k) => once(`shared:${k}`, () => hostShared(k));
const setShared = (k, v) => {
  liveFrame()?.set(`shared:${k}`, v);
  return hostSetShared(k, v);
};
const terminals = () => once("terminals", hostTerminals);
const agents = () => once("agents", hostAgents);
const spaces = () => once("spaces", hostSpaces);
const panes = () => once("panes", hostPanes);
const machines = () => once("machines", hostMachines);
const focused = () => once("focused", hostFocused);
const layout = () => once("layout", hostLayout);
const run = (command, args) => {
  const reads = liveFrame();
  if (reads) {
    if (String(command).startsWith("layout.")) reads.delete("layout");
    if (String(command).startsWith("pane.") || String(command).startsWith("agent.")) reads.delete("focused");
  }
  return hostRun(command, args);
};
// Each render starts its own frame (were one ever nested, the outer would then read straight through).
// finally only covers an ordinary throw; a cut skips it, which the frame's age and the tick cover.
function inFrame(view, draw) {
  // A frame (or model pass) still here at a render's start is a cut-off render's: counted once.
  noteCutOff();
  const mine = { at: Date.now(), reads: new Map(), depth: 0, carried: 0, view, step: "reads", modelMs: 0, why: null, clock: null };
  if (perfLog.on && view === "list") {
    const t0 = perf.now();
    mine.clock = { t0, last: t0, parts: {}, largest: { ms: 0, part: null } };
  }
  frame = mine;
  try {
    return draw();
  } finally {
    if (frame === mine) frame = null;
  }
}
// Render state found outside a render or at a render's start was left by a cut-off one: dropped,
// and logged once.
let cutOffs = 0;
function noteCutOff() {
  const left = [frame && "frame", model.passLeft() && "model pass"].filter(Boolean);
  if (!left.length) return;
  const f = frame;
  frame = null;
  model.clearPass();
  // Which render and how far it got: kept in the frame itself, so the cut leaves them as they were.
  perfLog.cutOff(left, ++cutOffs, f && { view: f.view, step: f.step, ...(f.clock && { ...drawFacts(f.clock), lastCheck: round(f.clock.last - f.clock.t0) }) });
}
// The list's draw, with perf on: a checkpoint adds the time since the last one to the part the draw
// is in (frame.step), keeps the largest single step, and moves on to part when given. One step far
// over its part's usual time is a pause (garbage collection, a busy thread); time spread over every
// part is our code or a slow machine. All of it lives in the frame, so a cut leaves it as it was.
const SLOW_MS = 30;
function mark(part) {
  const c = frame?.clock;
  if (!c) return;
  const t = perf.now();
  const ms = t - c.last;
  c.parts[frame.step] = (c.parts[frame.step] ?? 0) + ms;
  if (ms > c.largest.ms) c.largest = { ms, part: frame.step };
  c.last = t;
  if (part) frame.step = part;
}
const round = (ms) => Math.round(ms * 100) / 100;
const drawFacts = (c) => ({ parts: Object.fromEntries(Object.entries(c.parts).map(([k, ms]) => [k, round(ms)])), largest: { ms: round(c.largest.ms), part: c.largest.part } });
// Herdr's banner stays in place of a cut-off view until it draws again, and the cut copy can't be
// told apart (one module, any copy's tick may notice): each copy with a clock redraws once per new
// cut, at most once a second, so a view whose every render is cut doesn't loop. Set only from ticks.
function redrawAfterCut(view, now = Date.now()) {
  if ((view.cutSeen ?? 0) === cutOffs || now - (view.cutRedrawAt ?? 0) < 1000) return false;
  view.cutSeen = cutOffs;
  view.cutRedrawAt = now;
  return true;
}

// The perf log (off unless the settings say "perf": true), made again whenever the settings are read.
let perfLog = perf.perfLog({ on: false, dir: "", exec: hostExec });
// Every command and file read or write goes through here, timed for the perf log (named by its
// kind and one plain word only: perf.commandName drops addresses, paths and text).
const baseName = (path) => String(path ?? "").split("/").pop();
const timed = (fn, name) => (...a) => {
  if (!perfLog.on) return fn(...a);
  const t0 = perf.now();
  return Promise.resolve(fn(...a)).finally(() => perfLog.command(name(a), perf.now() - t0));
};
const hc = timed(hostHc, (a) => `hc ${a[0]?.[0] ?? ""}`);
const exec = timed(hostExec, (a) => `exec ${a[0]}`);
const readTextFile = timed(hostRead, (a) => `read ${baseName(a[0])}`);
const writeTextFile = timed(hostWrite, (a) => `write ${baseName(a[0])}`);

// Restart lead (model.restartable), shared by every copy: what read.py found each ended lead left,
// per quit (model.restartKey → {session} or null; {asking: time} while it asks), and each task's
// restart under way (task id → when it was chosen), held until it is settled and at most
// RESTART_HOLD_MS: a task cut off never settles.
const restartFound = new Map();
const restarting = new Map();
const RESTART_WAIT_MS = 60000;
const RESTART_HOLD_MS = 180000;
// hc send waits 3 s after a person's last key and up to a minute on a line they are still writing. Past
// this, Herdr stops hc, and hc drops a send it has not typed: it can never arrive later.
const RESTART_SEND_MS = 6000;

// A restart of this task under way: marked, within the hold, and its lead has not changed state since
// (one that came back and quit again is a new quit).
const restartUnderWay = (item, now, changes) => {
  const busy = item?.taskId ? restarting.get(item.taskId) : undefined;
  return busy !== undefined && now - busy < RESTART_HOLD_MS && (changes.get(item.lead?.address)?.at ?? 0) <= busy;
};

// The conversation Restart lead would resume for this item, or null: then it is not offered.
function restartOf(item, now, changes, config) {
  const start = item?.taskId ? model.restartable(item, now, changes, config) : null;
  const found = start && !restartUnderWay(item, now, changes) ? restartFound.get(model.restartKey(item.lead, changes)) : null;
  return found?.session ? { start, session: found.session, words: model.resumeWords(config, item.lead, start.program) } : null;
}
// A render, timed with the elements it built (the list). A render inside another is counted in
// both: the outer one carries its count over.
// The depth and the carried count live in the render's frame, so a cut-off render's go with it.
function timedRender(view, draw) {
  if (!perfLog.on || !frame) return draw();
  const f = frame;
  const before = perf.elements();
  const outer = f.depth ? f.carried + before : 0;
  f.carried = 0;
  f.depth++;
  const t0 = perf.now();
  let out;
  try {
    out = draw();
  } finally {
    f.depth--;
  }
  const mine = f.carried + perf.elements();
  if (!f.depth) mark();
  const ms = perf.now() - t0;
  // The list's own line carries the model passes inside it (a nested render's doesn't), and a slow
  // list draw its parts.
  perfLog.render(view, ms, mine, f.depth ? undefined : { model: round(f.modelMs), why: f.why, ...(f.clock && ms > SLOW_MS && drawFacts(f.clock)) });
  f.carried = f.depth ? outer + mine : 0;
  return out;
}
// model.taskModelOnce, with its time and reason kept in the render's frame for the perf log; after:
// the part a draw that read until now goes on to.
function modelOnce(ctx, memo, after = "drawing") {
  const f = perfLog.on && liveFrame() ? frame : null;
  if (!f) return model.taskModelOnce(ctx, memo);
  const was = memo.m;
  const step = f.step;
  mark();
  f.step = "model pass";
  const t0 = perf.now();
  const m = model.taskModelOnce(ctx, memo);
  if (m !== was) {
    f.modelMs += perf.now() - t0;
    f.why ??= memo.why;
  }
  mark();
  f.step = step === "reads" ? after : step;
  return m;
}
// Runs f in a job of its own, for a loop that must outlive it: by then the loop waits at its next
// await, so a cut inside f (no catch or finally runs, its promise never settles) can't end the loop.
const apart = (f) => {
  Promise.resolve().then(f).catch(() => null);
};
import { chrome, statusMark, markSlot, rowMark, programIcon, machineChip, BADGE, RANK, WORD } from "./marks.js";

const START_GIVE_UP_MS = 60 * 1000;
const REQUEST = "agent-tower.request";
// When each terminal last changed, shared by the docked list and the window (each copy of a mod
// gets its own localStorage).
const CHANGES = "agent-tower.changes";
// Which writing of CHANGES is the latest ("<copy id>:<n>"): a reader converts the map only when it moves.
const CHANGES_V = "agent-tower.changesV";
// Done leads without a pane that were clicked here: address -> the change they were seen at.
const SEEN = "agent-tower.seen";
const DONE_SHOWN = 5;
// What the panel mod (agent-tower-panel) shows: the selected item, or null.
const SELECTED = "agent-tower.selected";
// The area the docked list shows, for the panel mod (it clears a selection from another area).
const AREA = "agent-tower.area";
// The item the person clicked, which focus changes do not move: {key, space} or null.
const PIN = "agent-tower.pin";
// When you last left each area ({area: ms}): news in an area is what finished after that.
const AREA_LEFT = "agent-tower.areaLeft";
// One "Hide text" for the whole Tower (the card's footer flips it): agents' own words go.
const HIDE_TEXT = "agent-tower.hideText";
const hidden = () => shared(HIDE_TEXT) === true;
// The lead agent last picked in the composer, per recipe: {recipeId: agentId}.
const LEAD_PICK = "agent-tower.leadPick";
// Where tower-new and the mod exchange requests: ~/.config/agent-tower for the Herdr app itself;
// a Herdr with its own app home (a sandbox) keeps its own, so two apps never take one request.
const towerDir = () => (appHome() === `${home()}/.config/herdr-app` ? `${home()}/.config/agent-tower` : `${appHome()}/agent-tower`);

// Per area, what to come back to: {area: {selected, focus, layout}}.
const AREA_MEMORY = "agent-tower.areaMemory";
// After an area switch: what the copies of the new window restore once ({area, selected, focus, at}).
const ARRIVE = "agent-tower.arrive";
// The last layout used that is not an area's own (where an area without one returns to).
const BASE_LAYOUT = "agent-tower.baseLayout";
// Eyes starting, by area ({area: ms}), so every copy (the list, the bar alone) dims its start.
const EYE_STARTING = "agent-tower.eyeStarting";
const markEyeStarting = (area, on) => {
  const now = { ...(shared(EYE_STARTING) ?? {}) };
  if (on) now[area] = Date.now();
  else delete now[area];
  setShared(EYE_STARTING, now);
};
// The area menu's New task: the list opens its composer ({recipe, at}).
const COMPOSE = "agent-tower.compose";

// Settings warnings already shown, and when: {key: ms} (once a day each).
const WARNED = "agent-tower.warned";
// A new space was made from the composer's "New space on…" menu: the list closes its composer.
const COMPOSE_CLOSE = "agent-tower.composeClose";
// The list's folds and opened rows: {folded, opened}.
const FOLDS = "agent-tower.folds";
// A composer's words while an area switch restarts the list: {area, text, at}.
const DRAFT = "agent-tower.draft";
// Workers just kept, whose new tab the list names after them: [{address, name}].
const KEPT = "agent-tower.kept";

// Another area: what is left is remembered (selected task, focused terminal, layout), the area's
// own window opens if it names one (a layout switch: the one restart), and what it was left on
// comes back.
function goArea(to) {
  const from = shared(AREA) ?? null;
  if (!to || to === from) return;
  const now = Date.now();
  // Two copies hearing one key must not move two areas.
  if (now - (shared(AREA_SWITCHED) ?? 0) < 400) return;
  setShared(AREA_SWITCHED, now);
  const memory = { ...(shared(AREA_MEMORY) ?? {}) };
  // Only what belongs to the area left is its memory: another area's task or terminal never is.
  const sel = shared(SELECTED);
  const focus = focused()?.terminal ?? null;
  const layoutNow = shared("layout");
  if (from) memory[from] = { selected: sel?.area === from ? sel.key : null, focus: focus && areaOfAddress(focus) === from ? focus : null,
    layout: layoutNow && !liveConfig.areas.some((x) => x.layout === layoutNow && x.id !== from) ? layoutNow : null };
  setShared(AREA_MEMORY, memory);
  if (from) setShared(AREA_LEFT, { ...(sharedOr(AREA_LEFT) ?? {}), [from]: now });
  const back = memory[to] ?? {};
  setShared(AREA, to);
  setShared(ARRIVE, { area: to, selected: back.selected ?? null, focus: back.focus ?? null, at: now });
  const want = back.layout ?? liveConfig.areas.find((a) => a.id === to)?.layout ?? shared(BASE_LAYOUT) ?? null;
  if (want && want !== shared("layout") && layouts().includes(want)) run("layout.switch", { name: want });
}

// When the last area switch happened (one per key, whichever copy hears it).
const AREA_SWITCHED = "agent-tower.areaSwitched";

// The area a terminal's task is shown in, or null.
function areaOfAddress(address) {
  const items = model.workItems(terminals(), new Map(agents().map((a) => [a.address, a.status])), spaces());
  const item = model.itemHolding(items, address);
  return item ? model.itemArea(liveConfig, item) : null;
}

// The next area in the settings' order (ctrl-s a).
function nextArea() {
  const areas = liveConfig.areas;
  const at = areas.findIndex((a) => a.id === shared(AREA));
  if (areas.length > 1) goArea(areas[(at + 1) % areas.length].id);
}

const eyeIcon = (size, color) => svg("mods/agent-tower/eye.svg").size(size).flex_none().text_color(color);
const shownSpace = () => spaces().find((s) => s.active)?.id ?? null;
// Task titles by task id, so a title outlives its lead's record.
const TITLES = "agent-tower.titles";
// A found lead's (or Eye's) one label call, with the names its space.new gave, so they stay ours to
// keep in step (model.wantedNames).
const leadLabels = (p) => [
  ...(p.eye ? ["tower.eye=1", `tower.area=${p.eyeArea}`] : [...model.leadPairs(p), `${model.TAB_NAME}=${model.LEAD_TAB}`]),
  `${model.SPACE_NAME}=${p.name}`,
];
// Before the rename these lived under agent-tasks.*; read them until the new key is written.
const sharedOr = (key) => shared(key) ?? shared(key.replace("agent-tower.", "agent-tasks."));
const pad = (n) => String(n).padStart(2, "0");
const clock = (ms) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
const here = () => (window()?.platform === "macos" ? "this Mac" : "this computer");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Herdr's rail: the sidebar goes by its width (agents and spaces mods). A window is never a rail.
const narrow = () => !props()?.overlay && (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;


// A setting in the wrong shape falls back to its default, with a toast saying which.
// The settings file the mod read (else the one it would read first), for the Eye's message.
let settingsFile = null;
// The settings file's text as last read (null: none), to tell when it changed.
let settingsText = null;
// The settings changed and were read again: every copy reads them too ({at}).
const CONFIG_AT = "agent-tower.configAt";
// The settings as last read by this copy (areas are read outside a View).
let liveConfig = model.DEFAULTS;

async function loadConfig(quiet = false) {
  let own;
  settingsText = null;
  // A sandboxed Herdr (its own app home) reads its own settings first. The mod was called
  // agent-tasks: that settings folder still counts until there is a new one.
  const folders = [...new Set([towerDir(), `${home()}/.config/agent-tower`, `${home()}/.config/agent-tasks`])];
  for (const folder of folders) {
    const file = `${folder}/config.json`;
    // readTextFile gives null for a missing file.
    const text = await readTextFile(file).catch(() => null);
    if (text == null) continue;
    settingsFile = file;
    settingsText = text;
    try {
      own = JSON.parse(text);
    } catch (e) {
      notify({ title: "agent-tower settings were not read", body: `${file} is not valid JSON (${e.message ?? e}); using the built-in settings.`, level: "warning" });
    }
    break;
  }
  const { config, bad } = model.parseConfig(own);
  liveConfig = config;
  if (perfLog.on !== (config.perf === true) || (perfLog.on && perfLog.file !== `${towerDir()}/${perf.FILE}`)) {
    perfLog.flush();
    perfLog = perf.perfLog({ on: config.perf === true, dir: towerDir(), exec: hostExec });
  }
  if (bad.length && !quiet) notify({ title: "Some agent-tower settings were ignored", body: `Not in the expected shape: ${bad.join(", ")}`, level: "warning" });
  return config;
}

// A press on a control is not a window drag. onClick also gets the press (its element's
// bounds, window-relative), kept outside the element since a redraw may come between.
let lastPress = null;
function control(el, onClick) {
  return el
    .cursor_pointer()
    .on_mouse_down("left", (e, cx) => {
      lastPress = e;
      cx.stop_propagation();
    })
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick(cx, lastPress);
    });
}

function iconButton(t, id, name, onClick, tip, on = false, glyph = null) {
  return control(
    h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6).text_color(on ? t.foreground : t.dim)
      .when(on, (el) => el.bg(t.hover))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .child((glyph ?? chrome(name)).size(14)),
    onClick,
  );
}

// A space that holds only shells: the terminal icon (a space's letter said nothing about it).
const spaceIcon = (t) => h_flex().size(18).flex_none().items_center().justify_center().child(chrome("terminal").size(14).text_color(t.dim));

// The machines among these addresses that do not answer now, by a fresh `hc machine ls`.
async function silentNow(addresses) {
  const wanted = [...new Set(addresses.map(model.machineOf).filter(Boolean))];
  if (!wanted.length) return [];
  let listed = [];
  try {
    const r = await hc(["machine", "ls", "--json"]);
    if (r.code === 0) listed = JSON.parse(r.stdout).machines ?? [];
  } catch {}
  const layouts = machines();
  return wanted.filter((m) => listed.find((k) => k.name === m)?.state !== "connected"
    || layouts.find((k) => k.name === m)?.layout === "unavailable");
}

const silentWords = (names, what) => `${names.join(", ")} ${names.length === 1 ? "does" : "do"} not answer; nothing was ${what}.`;

// Close on a merged row reaches every member.
// "End these 12 tasks (30 agents, 2 shells)?": a group's question names its plain shells and
// counts only live terminals (the ended ones it removes are not agents).
const groupQuestion = (tasks, addresses, terms) => {
  const asked = new Set(addresses);
  const live = terms.filter((t) => asked.has(t.address) && t.state === "live");
  const shells = live.filter((t) => t.labels?.["task.role"] === "shell").length;
  const agents = live.length - shells;
  return `End these ${tasks} tasks (${agents} agent${agents === 1 ? "" : "s"}${shells ? `, ${shells} shell${shells === 1 ? "" : "s"}` : ""})?`;
};
const ENDS_GROUP = new Set(["idle", "earlier", "done"]);
// A group End never takes a task with anything working, blocked or waiting on the person (a task
// whose lead ended while a worker waits on a prompt sits in Idle with top "blocked").
const endsInGroup = (i) => !model.needOf(i) && i.top !== "working" && i.top !== "blocked";
const closeAll = (keys, terms) => [...new Set(keys.flatMap((k) => model.closeSet(k, terms)))].sort();

// An agent with a pane is shown in place; one without (a worker started with hc run) opens in
// the list's own peek: Herdr's dialog with this mod as its header, which says on which machine
// and in which task the terminal runs, and keeps it where Keep can work (Herdr's peek can't).
function goTo(address) {
  if (hasPane(address)) {
    if (shared(PEEKED)) setShared(PEEKED, null);
    return run("pane.focus", { terminal: address });
  }
  peek(address);
}

// The list's own peek, whether or not the terminal has a pane.
function peek(address) {
  setShared(PEEKED, address);
  openOverlay({ kind: "dialog", width: 0.8, height: 0.8, layout: { type: "column", children: [
    { type: "block", size: { px: 36 }, content: { mod: "agent-tower", props: { peekBar: address } } },
    // Hide text (DE10): Tower's own peek shows no terminal text; Herdr's panes can't be hidden by a mod.
    hidden() ? { type: "block", content: { mod: "agent-tower", props: { textHidden: true } } } : { type: "block", content: { terminal: address } },
  ] } });
}

// Whether a terminal has a pane: an agent's, or any pane showing it (a lead whose program ended and
// left a shell is no agent any more, but its pane is still there).
const hasPane = (address) => agents().some((a) => a.address === address && a.pane) || panes().some((p) => p.terminal === address);

// Open a terminal as a real tab where a pane of it can live (model.keepPlan): here, its task's space
// shown first, or a new space on its machine, made by labelling it; nameKeptTabs names and shows it.
// Resolves to whether Herdr was asked.
function keepAsTab(address, item, spaceName) {
  const plan = model.keepPlan(address, item, spaces());
  const sp = plan.how === "new" ? `sp${hex32()}` : null;
  const space = sp ? { id: plan.machine ? `${plan.machine}/${sp}` : sp, name: spaceName } : null;
  // Its tab is called by its number until named: the list names it after the terminal.
  const name = terminals().find((x) => x.address === address)?.name || null;
  const entry = { address, name, space, at: Date.now() };
  setShared(KEPT, [...(shared(KEPT) ?? []).filter((k) => k.address !== address), entry]);
  if (plan.how === "space") run("space.select", { id: plan.space.id });
  if (!sp) {
    run("terminal.keep", { terminal: address });
    return Promise.resolve(true);
  }
  return hc(["label", address, `herdr.space=${sp}`, `herdr.tab=tb${hex32()}`]).catch((e) => ({ code: 1, stderr: String(e) })).then((r) => {
    if (r.code === 0) return true;
    setShared(KEPT, (shared(KEPT) ?? []).filter((k) => k.address !== address));
    notify({ title: "Couldn't open it as a tab", body: model.errorWords(r), level: "error" });
    return false;
  });
}

// Asked for less than 10 s ago and not there yet: a second click waits instead of asking again.
const tabComing = (address) => (shared(KEPT) ?? []).some((k) => k.address === address && Date.now() - (k.at ?? 0) < 10000) && !hasPane(address);

// ── Notifications (notify.md): a tower layout names this mod as its toast ("toast": "agent-tower"),
// so Herdr's toasts and every notify() are drawn here. Its props: {title, body, level, icon, action,
// timeout, overlay}. ──
const isToast = () => {
  const p = props();
  return Boolean(p) && !p.menu && !p.peekBar && !p.paneHead && !gone(p) && p.overlay != null && ("level" in p || "title" in p);
};
// The blocks of the cut views (stage, the bar above the centre) in a layout file from before: drawn empty.
const gone = (p) => Boolean(p?.stage || p?.stageBar || p?.viewBar);
const TOAST_DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

// The shipped spaces mod's menu: a popup is as tall as its items; height is only the most.
function openSpaceMenu(spaceId) {
  openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: spaceId } } });
}

// What Details, a toast, a pane header or a peek asks the list to do (paths-grammar.md): {action,
// key?, address?, agent?, area?, at}. "enter": go into the task (agent: open that one instead of the
// lead); "open": an agent, in its task; "menu": the right-click menu of a task,
// an agent or an area. The docked list takes it once.
const ACT = "agent-tower.act";
const act = (req) => setShared(ACT, { ...req, at: Date.now() });
// The worker shown in a peek, so its row (not the pane behind) is the lit one.
const PEEKED = "agent-tower.peeked";

// Where a task opens: its lead, or (the lead ended) its first live terminal.
const leadOf = (item) => (item?.leadGone ? item.live[0]?.address : item?.lead?.address) ?? null;
const hex32 = () => Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

// The task a terminal belongs to (with remembered titles), and its machine's word.
function whereOf(address) {
  const terms = terminals();
  const listed = new Map(agents().map((a) => [a.address, a.status]));
  const items = model.workItems(terms, listed, spaces());
  model.rememberTitles(items, sharedOr(TITLES) ?? {}, terms);
  const item = model.itemHolding(items, address);
  return { item, title: item ? model.titleOf(item) : null, machine: model.machineOf(address), word: model.machineOf(address) ?? here(),
    t: terms.find((x) => x.address === address) ?? null, status: listed.get(address) ?? terms.find((x) => x.address === address)?.status ?? null };
}

// Outside the render cache, including after a cut-off frame.
function workerView() {
  const focus = hostFocused();
  return { terms: hostTerminals(), machines: hostMachines(), protectedAddresses: new Set([
    focus?.terminal, focus?.shown, focus?.agent, hostShared(PEEKED),
    ...hostPanes().map((p) => p.terminal), ...hostAgents().filter((a) => a.pane || a.pinned || a.focused || a.status !== "done").map((a) => a.address),
    ...(hostShared(KEPT) ?? []).map((k) => k.address),
  ]) };
}

export default class AgentTasks extends View {
  init(_props, cx) {
    this.h = cx.focus_handle();
    if (isToast()) return;
    if (props()?.menu) return this.initMenu();
    if (props()?.peekBar || props()?.paneHead) return this.initHead();
    if (props()?.textHidden || gone(props())) return;
    this.id = model.newId();
    this.config = model.DEFAULTS;
    // The area survives a restart (a layout switch, a reload): the docked list publishes it.
    this.area = shared(AREA) ?? null;
    this.recipeChoice = {};
    this.eyeDrafts = {}; // the Eye composer's words per area
    this.listedMachines = [];
    this.reach = [];
    this.pending = [];
    this.busy = null; // since when a send to the Eye or a start from the composer is in flight
    this.chosen = null; // the chip picked since the composer opened
    this.starting = new Map(); // name -> since when its start is between the checks and space.new (model.held)
    this.looker = null;
    // Explicit folds and opens, by group id or item key; an item's tree otherwise opens only while
    // something in it works or waits.
    // Kept in shared state, so an area switch (a restart) keeps them.
    const folds = shared(FOLDS);
    // Earlier is open unless closed: long-lived tasks are a glance away, no fold to discover.
    // Folds kept from before (no earlierShown) open it once; a close after that is kept.
    const folded = folds?.folded ?? ["spaces", "done-more", "leftover"];
    // The one fold for every area's Earlier ("earlier") gave way to one per area ("earlier:<area>").
    this.folded = new Set(folded.filter((f) => f !== "earlier"));
    this.opened = new Set(folds?.opened ?? []);
    this.reconnecting = {};
    this.copiedLogin = null;
    this.menuFor = null; // the row whose menu is open: its tooltip waits until the pointer leaves
    this.lastFocus = undefined; // the focus the selection last followed
    this.lastShown = undefined; // the space on screen at the last render
    this.renaming = null;
    this.refreshingMachines = null;
    this.scroll = ScrollHandle.new();
    this.scrollEarlier = ScrollHandle.new();
    // Search: every item in every area, group and fold (ctrl-s / or the magnifier).
    this.searching = false;
    this.searchInput = InputState.new({ placeholder: "Tasks, agents, machines" });
    this.searchInput.on("change", (_e, cx) => cx.notify());
    this.scrolledFor = null; // the selection and card size the list last scrolled to
    this.input = InputState.new({ placeholder: "What needs doing?" });
    this.input.on("submit", (_e, cx) => this.start(cx));
    this.eyeInput = InputState.new({ placeholder: "Tell the Eye" });
    this.eyeInput.on("submit", (_e, cx) => this.start(cx));

    this.eye = null;
    this.composeTo = "lead";
    this.renameInput = InputState.new({});
    this.renameInput.on("submit", (_e, cx) => this.saveRename(cx));
    // Opened as a window it starts with the composer and the keyboard; docked it never takes the keyboard by itself.
    this.composing = Boolean(props()?.overlay);
    // Words left in the composer by an area switch (the last copy's close) come back.
    const draft = shared(DRAFT);
    if (!props()?.overlay && (draft?.text || draft?.eyeText) && Date.now() - draft.at < 10 * 60000) {
      this.composing = Boolean(draft.text) || draft.area === this.area;
      if (draft.text) this.input.set_value(draft.text);
      // The Eye's words wait for their own area: here now, or when it is shown again.
      if (draft.eyeText) {
        this.eyeDrafts[draft.area] = draft.eyeText;
        if (draft.area === this.area) this.eyeInput.set_value(draft.eyeText);
      }
    }
    if (this.composing) {
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
    }
    cx.spawn(async (cx) => {
      this.config = await loadConfig();
      this.area ??= this.config.areas.find((a) => a.layout && a.layout === shared("layout"))?.id ?? null;
      this.configLoaded = true;
      // A settings warning shows once a day, from the docked list (it restarts on area switches).
      const warned = { ...(shared(WARNED) ?? {}) };
      const once = (key) => {
        if (props()?.overlay || Date.now() - (warned[key] ?? 0) < 86400000) return false;
        warned[key] = Date.now();
        return true;
      };
      // A recipe's argv quietly wins over its lead and roles.lead (README, Settings).
      for (const label of model.argvRecipes(this.config)) if (once(`argv:${label}`)) notify({ title: `Recipe ${label}: argv overrides lead`, level: "warning" });
      // A recipe naming an agent the settings don't have.
      for (const label of model.unknownEyeAgents(this.config).filter((l) => once(`eye-agent:${l}`))) {
        notify({ title: `${label}'s Eye: unknown agent`, level: "warning" });
      }
      for (const label of model.unknownAgents(this.config).filter((l) => once(`agent:${l}`))) {
        notify({ title: `Recipe ${label}: unknown agent`, level: "warning" });
      }
      if (JSON.stringify(warned) !== JSON.stringify(shared(WARNED) ?? {})) setShared(WARNED, warned);
      cx.notify();
    });
    // The app's program table, for the agent picker's icons.
    cx.spawn(async (cx) => {
      this.programs = await knownAgents().catch(() => []);
      cx.notify();
    });
    cx.timer.every(60000, (cx) => cx.notify());
    // Changes get their time every second, drawn or not: Herdr draws no covered, minimized or
    // hidden window, but runs its timers.
    this.trackTick(cx, false);
    // Between renders: render state still set was left by a cut-off render (the second line after
    // liveFrame), noticed and drawn again within a quarter of a second.
    cx.timer.every(250, (cx) => {
      noteCutOff();
      if (redrawAfterCut(this)) cx.notify();
    });
    cx.timer.every(1000, (cx) => {
      // A tick far behind is the only sign the app's thread was busy elsewhere (the docked list's only).
      const late = this.tickAt ? Date.now() - this.tickAt - 1000 : 0;
      this.tickAt = Date.now();
      if (late > 300 && !props()?.overlay) perfLog.late(late);
      // A cut render's frame, younger than FRAME_MS, would otherwise answer the tick's reads.
      noteCutOff();
      this.trackTick(cx);
    });
    this.refreshMachines(cx);
    cx.timer.every(30000, (cx) => {
      perfLog.flush();
      if (!props()?.overlay) this.checkSettings(cx);
      // An agent opened in a tab of a space whose one task came from New space or adopt joins it
      // (adopt.js); the docked list asks once per agent.
      if (!props()?.overlay) {
        for (const [a, ...pairs] of adopt.joinLabels({ terms: terminals(), spaces: spaces() })) {
          if ((this.joined ??= new Set()).has(a)) continue;
          this.joined.add(a);
          this.label(cx, a, pairs, "An agent could not join its space's task");
        }
      }
      // Herdr in the background: the machines every 2 minutes, not every 30 s.
      this.machineTick = (this.machineTick ?? 0) + 1;
      if (window()?.active || this.machineTick % 4 === 0) this.refreshMachines(cx);
    });
    // Only the docked list reads the inbox (a window comes and goes).
    if (!props()?.overlay) {
      this.watchInbox(cx);
      cx.timer.every(2000, (cx) => this.nameTick(cx));
    }
    // Keys: "agent-tower.search" opens the search, "agent-tower.area-next" shows the next area.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        apart(() => {
          if (c === "search") this.openSearch(cx);
          else if (c === "area-next" && !props()?.overlay) nextArea();
        });
      }
    });
  }

  // The settings file, every 30 s from the docked list: changed (or new, or gone), it is read again
  // here, and the other copies follow (one shared value, only on a change).
  checkSettings(cx) {
    if (model.held(this.checkingSettings)) return;
    const mine = (this.checkingSettings = Date.now());
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(settingsFile ?? `${towerDir()}/config.json`).catch(() => null);
        if (text === settingsText) return;
        this.config = await loadConfig();
        this.configAt = Date.now();
        setShared(CONFIG_AT, this.configAt);
        cx.notify();
      } finally {
        if (this.checkingSettings === mine) this.checkingSettings = null;
      }
    });
  }

  // A hung machine link can hang `hc machine ls`; never stack a second one behind it.
  refreshMachines(cx) {
    if (model.held(this.refreshingMachines, 10 * 60000)) return;
    const mine = (this.refreshingMachines = Date.now());
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const next = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
          // Drawn again only when something about the machines changed.
          if (JSON.stringify(next) !== JSON.stringify(this.listedMachines)) {
            this.listedMachines = next;
            cx.notify();
          }
        }
      } catch {}
      if (this.refreshingMachines === mine) this.refreshingMachines = null;
    });
  }

  // The lookup and labelling stop with the view; label what can be found now, warn about the rest.
  async close() {
    if (this.review) this.cancelWorkerReview();
    perfLog.flush();
    // A peek that closes is no longer what is shown.
    if (props()?.peekBar && shared(PEEKED) === props().peekBar) setShared(PEEKED, null);
    // A composer open with words in it: they come back in the next copy (an area switch).
    // The Eye's words too, for the area they were typed in (another area's Eye never gets them).
    if (this.composing && !props()?.overlay && (this.input?.value().trim() || this.eyeInput?.value().trim())) {
      setShared(DRAFT, { area: this.composeArea ?? this.area, text: this.input.value(), eyeText: this.eyeInput.value(), at: Date.now() });
    }
    // The inbox lease goes at once, so the next copy takes the requests.
    if (this.inboxKeeper?.held()) await this.inboxKeeper.release();
    if (!this.pending?.length) return;
    const terms = terminals();
    const spaceList = spaces();
    const labelling = [];
    for (const p of this.pending.filter((p) => !p.found)) {
      const found = model.findLead(p, spaceList, terms);
      if (found) labelling.push(hc(["label", found.terminal.address, ...leadLabels(p)]).catch(() => null));
      else notify({ title: "A task may start unlabelled", body: `"${p.words}" was still starting when the window closed, so it won't show as a task.`, level: "warning" });
    }
    await Promise.all(labelling);
  }

  dismiss() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  go(address) {
    goTo(address);
    this.dismiss();
  }

  label(cx, address, pairs, failure) {
    cx.spawn(async () => {
      const r = await hc(["label", address, ...pairs]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) notify({ title: failure, body: model.errorWords(r), level: "error" });
    });
  }

  shownArea() {
    const areas = this.config.areas;
    return areas.find((a) => a.id === this.area) ?? areas.find((a) => a.default) ?? areas[0];
  }

  // The lead agent a start with this recipe uses (model.leadAgent), with your last pick for it.
  leadFor(recipe) {
    return model.leadAgent(this.config, recipe, (shared(LEAD_PICK) ?? {})[recipe.id]);
  }

  chosenRecipe(area) {
    const recipes = this.config.recipes.filter((r) => r.area === area);
    return recipes.find((r) => r.id === this.recipeChoice[area]) ?? recipes[0] ?? null;
  }

  // While an Eye runs the composer opens on it; a recipe chip applies until it closes.
  openComposer(cx) {
    this.composing = true;
    this.chosen = null;
    this.composeTo = model.composeMode(null, Boolean(this.eye));
    (this.composeTo === "eye" ? this.eyeInput : this.input).focus();
    cx.notify();
  }

  closeComposer(cx) {
    this.composing = false;
    this.into = null;
    this.inProject = null;
    this.input.set_value("");
    if (shared(DRAFT)) setShared(DRAFT, null);
    cx.notify();
  }

  // Enter in the composer: to the Eye, or a lead from the chosen recipe.
  // One send or start at a time: while one is in flight Enter does nothing (the input dims).
  start(cx) {
    if (model.held(this.busy)) return;
    if (this.composeTo === "eye") return this.tellEye(cx);
    const words = model.oneLine(this.input.value());
    const recipe = this.chosenRecipe(this.shownArea()?.id);
    if (!words || !recipe) return;
    const mine = (this.busy = Date.now());
    // Only this start's mark: one that lapsed and was followed by another leaves that one alone.
    const free = () => {
      if (this.busy === mine) this.busy = null;
    };
    cx.notify();
    // "in <project>": a new task in that project.
    const project = this.inProject ? this.config.projects.find((x) => x.id === this.inProject && x.area === recipe.area) ?? null : null;
    // "in <title>": a new lead or worker inside that task instead of a new task.
    const into = project ? null : this.intoItem();
    if (into) {
      return this.joinTask(cx, into, recipe, words, this.intoAs === "lead" ? this.leadFor(recipe).id : null, this.intoAs, {
        launched: (cx) => {
          free();
          this.closeComposer(cx);
        },
        reply: (a) => {
          if (!a.ok) free();
        },
      });
    }
    this.startTask(cx, recipe, words, null, {
      project,
      launched: (cx) => {
        free();
        this.closeComposer(cx);
      },
      reply: (a) => {
        if (!a.ok) free();
      },
    });
  }

  // What adopt.js reads and how it labels (the row menu's "Make a task").
  adoptEnv() {
    return { terms: terminals(), spaces: spaces(), agents: agents(), config: this.config, home: home(),
      label: (a, pairs) => hc(["label", a, ...pairs]) };
  }

  // The one start path, for the composer and for the inbox. reply gets {ok, task, lead} once the
  // lead is labelled, or {ok: false, why}; launched runs when the space is asked for. Refusals
  // toast as before.
  // title, by: the name it starts with (tower-new --title); without one the list shows the words and
  // the space "New task" until its lead names it (tower title) or the person does.
  // accepted(cx, id) runs once the start goes ahead (its machine answers): from then on the only
  // refusal left is a folder that can't be made, said in a toast.
  // project: a project of the recipe's area; the recipe says where the lead runs and gives its agents
  // and rules, the project the folder there (model.projectStartWhy refuses a server that isn't home).
  startTask(cx, recipe, words, agentId, { title = null, by = null, project = null, reply = () => {}, launched = () => {}, accepted = () => {} } = {}) {
    if (this.pending.some((p) => !p.eye && p.words === words) || model.held(this.starting.get(`words:${words}`))) {
      notify({ title: "That task is still starting", body: "Wait for it, or use other words.", level: "warning" });
      reply({ ok: false, why: "a task with these words is still starting" });
      return;
    }
    const machine = recipe.machine ?? null;
    const mine = Date.now();
    this.starting.set(`words:${words}`, mine);
    let name = null;
    cx.spawn(async (cx) => {
      // The settings as they are now: a role or recipe changed since Herdr started counts.
      this.config = await loadConfig();
      recipe = this.config.recipes.find((r) => r.id === recipe.id) ?? recipe;
      const gone = project && !this.config.projects.some((p) => p.id === project.id);
      project = project ? this.config.projects.find((p) => p.id === project.id) ?? project : null;
      const away = project && !gone ? model.projectStartWhy(project, machine) : null;
      // Never start on a machine that does not answer: say so and keep the words.
      const silent = machine ? await silentNow([`${machine}/x`]) : [];
      if (gone || away) {
        const why = away ?? `the project ${project.id} is no longer in the settings`;
        notify({ title: "The task didn't start", body: why, level: "error" });
        reply({ ok: false, why });
      } else if (silent.length) {
        notify({ title: "The task didn't start", body: silentWords(silent, "started"), level: "error" });
        // The words were the composer's; it wants them back.
        reply({ ok: false, why: silentWords(silent, "started") });
      } else {
        const id = model.newId();
        accepted(cx, id);
        // Never the words as a name: the title, else "New task" (model.wantedNames).
        // findLead tells two starts on one machine apart by name, so a second one is "<name> 2".
        const base = title ? model.plainName(title) : model.NEW_TASK;
        name = base;
        for (let n = 2; this.pending.some((p) => p.name === name) || model.held(this.starting.get(name)); n++) name = `${base} ${n}`;
        this.starting.set(name, mine);
        if (await this.launch(cx, recipe, words, name, agentId, reply, { id, title, by, project })) launched(cx, id);
      }
      for (const k of [name, `words:${words}`]) if (this.starting.get(k) === mine) this.starting.delete(k);
      cx.notify();
    });
  }

  // project: the lead starts in the project's folder on its machine (projectPlace) and keeps its papers
  // in <that folder>/tasks/<slug>-<id>, which is made first.
  async launch(cx, recipe, words, name, agentId, reply, { id = model.newId(), title = null, by = null, project = null } = {}) {
    const machine = recipe.machine ?? null;
    const lead = model.leadAgent(this.config, recipe, agentId ?? (shared(LEAD_PICK) ?? {})[recipe.id]);
    const worker = await this.workerCommand(machine, model.workerAgent(this.config, recipe));
    const refuse = (why) => {
      notify({ title: "The task didn't start", body: why, level: "error" });
      reply?.({ ok: false, why });
      return null;
    };
    // A task without a name yet takes its folder's name from the first words of the request.
    const named = title ?? words;
    let place = null;
    if (project) {
      const at = await this.projectPlace(project, machine);
      if (at.why) return refuse(at.why);
      const dir = model.projectTaskFolder(project, named, id, machine);
      const own = await this.makeFolder(machine, dir);
      if (!own) return refuse(`its folder could not be made in ${dir}`);
      place = { ...at, folder: own };
    }
    // The project's root, else the recipe's folder, else one of its own: never the shown space's (space.new's default).
    const folder = place?.root ?? recipe.folder ?? await this.makeFolder(machine, model.taskFolder(this.config, recipe.area, named, id));
    if (!folder) return refuse(`its folder could not be made in ${model.taskFolder(this.config, recipe.area, named, id)}`);
    const leadArgv = await this.trustArgv(machine, folder, lead.argv);
    this.pending.push({ id, name, words, title, by, machine, recipe: recipe.id, area: recipe.area, project: project?.id ?? null, lead: lead.id, reply,
      before: new Set(spaces().map((s) => s.id)), at: Date.now(), found: false });
    run("space.new", {
      name,
      tab: model.LEAD_TAB,
      folder,
      machine: machine ?? "",
      // Its task id and its workers' command in its environment (the skill reads them there).
      argv: model.withEnv({ TOWER_TASK: id, TOWER_WORKER: worker }, leadArgv),
      task: model.firstMessage(recipe, id, words, { place, folder, unnamed: !title }),
    });
    this.looker ??= cx.timer.every(1500, (cx) => this.lookForLeads(cx));
    return id;
  }

  // A project's place for a lead on machine (model.projectLine without the task's folder), or {why}:
  // the project's folder there, made on first use (its real path); for a lead on this computer, the
  // project's folders on its other machines, made too (one that doesn't answer is left out), and its
  // home's memory when home is elsewhere (home must answer: the lead reads it from there).
  async projectPlace(project, machine) {
    const why = model.projectStartWhy(project, machine);
    if (why) return { why };
    const home = model.projectHome(project);
    const make = (m) => exec("sh", ["-c", model.PROJECT_MKDIR_SCRIPT, "mk", model.projectFolderOn(project, m)], { on: m, timeout: 15000 })
      .then((r) => (r.code === 0 && r.stdout.trim() ? r.stdout.trim().split("\n") : null), () => null);
    const elsewhere = machine ? [] : model.projectMachines(project).filter((m) => m);
    const [here, ...there] = await Promise.all([make(machine), ...elsewhere.map(make)]);
    if (!here) return { why: `the project's folder ${model.projectFolderOn(project, machine)} could not be made on ${machine ?? "this computer"}` };
    const at = (m) => there[elsewhere.indexOf(m)];
    if (home !== machine && !at(home)) return { why: `the project's memory is on ${home}, which does not answer` };
    const away = home === machine ? null : { machine: home, root: at(home)[0], node: at(home)[1] || "node", chain: at(home)[2] || "~/.agents/skills/chains/chain.mjs" };
    return { project, root: here[0], away, others: elsewhere.filter((m) => at(m)).map((m) => ({ machine: m, folder: at(m)[0] })) };
  }

  // A task's folder made on its machine (~ is that machine's home): its full path, or null.
  async makeFolder(machine, dir) {
    const r = await exec("sh", ["-c", model.MKDIR_SCRIPT, "mk", dir], { on: machine, timeout: 15000 }).catch(() => null);
    return r?.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }

  // agy stops on its trust question in a folder its settings don't list: its argv trusts the folder's
  // real path, asked on the agent's machine (model.trustArgv); when that can't be asked, the path as given.
  async trustArgv(machine, folder, argv) {
    if (!model.needsTrust(argv)) return argv;
    const r = await exec("sh", ["-c", model.REAL_DIR_SCRIPT, "real", folder], { on: machine, timeout: 15000 }).catch(() => null);
    return model.trustArgv(argv, (r?.code === 0 && r.stdout.trim()) || folder);
  }

  // The workers' command for a lead on that machine: the path of a small script that runs the
  // agent's argv (model.guardedWorkerScript), written atomically there (this computer: the tower
  // folder's bin/; another: ~/.config/agent-tower/bin/ in its home). If it can't be written, the argv as text.
  async workerCommand(machine, agent) {
    const script = 'd="${2:-${HOME:+$HOME/.config/agent-tower/bin}}"; [ -n "$d" ] && mkdir -p "$d" || exit 1; t=$(mktemp "$d/.$1.XXXXXX") || exit 1; if printf "%s" "$3" > "$t" && chmod 0700 "$t" && [ ! -d "$d/$1" ] && mv -f "$t" "$d/$1"; then printf "%s" "$d/$1"; else rm -f "$t"; exit 1; fi';
    const dir = machine ? "" : `${towerDir()}/bin`;
    const r = await exec("sh", ["-c", script, "w", model.workerFile(agent.id), dir, model.guardedWorkerScript(agent.argv)], { on: machine, timeout: 15000 }).catch(() => null);
    return r?.code === 0 && r.stdout.trim() ? r.stdout.trim() : model.shellQuote(agent.argv);
  }

  lookForLeads(cx) {
    const terms = terminals();
    const spaceList = spaces();
    const now = Date.now();
    const fail = (p, why) => {
      p.failed = true;
      if (p.eye) markEyeStarting(p.eye, false);
      notify({ title: p.eye ? "The Eye didn't start" : "The task didn't start", body: why, level: "error" });
      p.reply?.({ ok: false, why });
    };
    for (const p of this.pending) {
      const found = p.found ? null : model.findLead(p, spaceList, terms);
      if (found) {
        p.found = true;
        this.labelLead(cx, p, found);
      } else if (p.machine && this.reach.some((m) => m.name === p.machine && !m.reachable)) {
        // Its machine stopped answering: the start has failed, no need to wait out the minute.
        fail(p, `${p.machine} does not answer.`);
      } else if (!p.found && now - p.at > START_GIVE_UP_MS) {
        // A labelled lead shows as an item within a second; one still pending by now has gone.
        fail(p, `No terminal showed up for "${p.words}" within a minute.`);
      }
    }
    this.pending = this.pending.filter((p) => !p.failed && !p.done);
    for (const j of this.joining ?? []) {
      if (j.found || !j.recipe) continue;
      const found = model.findJoined(j, spaceList, terms);
      if (found) {
        j.found = true;
        this.labelJoin(cx, j, found);
      } else if (now - j.at > START_GIVE_UP_MS) {
        j.done = true;
        notify({ title: "The agent didn't start", body: `No terminal showed up in "${j.title}" within a minute.`, level: "error" });
        j.reply({ ok: false, why: `no terminal showed up in "${j.title}" within a minute` });
      }
    }
    this.joining = (this.joining ?? []).filter((j) => !j.done);
    if (!this.pending.length && !this.joining.length) {
      this.looker?.cancel();
      this.looker = null;
    }
    cx.notify();
  }

  // A new lead or worker inside a task (model.checkJoin): a new tab in the task's space, on the
  // task's machine, in its folder, with its task.id. A new lead takes over (model.oldLeadPairs).
  joinTask(cx, item, recipe, words, agentId, as, { reply = () => {}, launched = () => {} } = {}) {
    this.joining ??= [];
    if (this.joining.some((j) => j.task === item.taskId)) {
      notify({ title: "That task's new agent is still starting", level: "warning" });
      reply({ ok: false, why: "a new agent in this task is still starting" });
      return;
    }
    const place = model.joinPlace(item);
    const machine = place.machine;
    const title = model.titleOf(item);
    const join = { task: item.taskId, item, as, title, machine, at: Date.now(), reply, found: false, members: new Set(item.live.map((t) => t.address)) };
    this.joining.push(join);
    const fail = (cx, why) => {
      this.joining = this.joining.filter((j) => j !== join);
      notify({ title: "The agent didn't start", body: why, level: "error" });
      reply({ ok: false, why });
      cx.notify();
    };
    cx.spawn(async (cx) => {
      this.config = await loadConfig();
      recipe = this.config.recipes.find((r) => r.id === recipe.id) ?? recipe;
      const silent = machine ? await silentNow([`${machine}/x`]) : [];
      if (silent.length) return fail(cx, silentWords(silent, "started"));
      const agent = as === "lead" ? model.leadAgent(this.config, recipe, agentId)
        : this.config.agents.find((a) => a.id === agentId) ?? model.workerAgent(this.config, recipe);
      const worker = as === "lead" ? await this.workerCommand(machine, model.workerAgent(this.config, recipe)) : null;
      const dir = model.taskFolder(this.config, item.area ?? recipe.area, title, item.taskId);
      // The first of the task's folders (else the recipe's) that exists on its machine; a check that
      // could not run takes the first. None there: refused here, not a space that fails to start.
      const known = place.folders.length ? place.folders : recipe.folder ? [recipe.folder] : [];
      const there = known.length ? await exec("sh", ["-c", model.FIRST_DIR_SCRIPT, "dir", ...known], { on: machine, timeout: 15000 }).catch(() => null) : null;
      if (there && there.code !== 0) return fail(cx, `${known[0]} does not exist on ${machine ?? "this computer"}`);
      const folder = known.length ? (there?.stdout || known[0]) : await this.makeFolder(machine, dir);
      if (!folder) return fail(cx, `its folder could not be made in ${dir}`);
      const argv = model.withEnv({ TOWER_TASK: item.taskId, TOWER_WORKER: worker }, await this.trustArgv(machine, folder, agent.argv));
      // A new lead of a project task: the project and the task's folder there, when it is found.
      const project = as === "lead" ? this.config.projects.find((p) => p.id === model.projectOf(item) && p.area === item.area) : null;
      let home = null;
      // Refused as a fresh start is: a lead on a server other than the project's home (it can't reach
      // the memory), a home that doesn't answer, a folder that can't be made.
      if (project) {
        const [at, own] = await Promise.all([
          this.projectPlace(project, machine),
          exec("sh", ["-c", model.PROJECT_TASK_DIR_SCRIPT, "dir", model.projectFolderOn(project, machine), item.taskId], { on: machine, timeout: 15000 }).catch(() => null),
        ]);
        if (at.why) return fail(cx, at.why);
        // A task moved into the project keeps its own folder (nothing moves): that is where its papers are.
        home = { ...at, folder: (own?.code === 0 && own.stdout.trim()) || folder };
      }
      const task = model.joinMessage(recipe, item, as, words, { place: home, folder });
      const tab = as === "lead" ? { name: model.LEAD_TAB } : {};
      const space = item.space && (item.space.machine ?? null) === machine ? spaces().find((s) => s.id === item.space.id) : null;
      if (space) {
        Object.assign(join, { space: space.id, tabsBefore: new Set((space.tabs ?? []).map((tb) => model.localOf(tb.id, space.machine))) });
        run("tab.new", { space: space.id, ...tab, folder, argv, task });
      } else {
        // Its space has gone: a new one on its machine, called after the task.
        Object.assign(join, { name: model.plainName(title), before: new Set(spaces().map((s) => s.id)), tabsBefore: new Set() });
        run("space.new", { name: join.name, ...(tab.name ? { tab: tab.name } : {}), folder, machine: machine ?? "", argv, task });
      }
      Object.assign(join, { recipe, agent: agent.id });
      launched(cx, item.taskId);
      this.looker ??= cx.timer.every(1500, (cx) => this.lookForLeads(cx));
    });
  }

  // The new member's labels in one call; then the lead before it becomes a worker or a shell.
  labelJoin(cx, j, { terminal }) {
    cx.spawn(async (cx) => {
      const pairs = [...model.joinPairs(j.item, j.as, j.recipe, j.agent), ...(j.name ? [`${model.SPACE_NAME}=${j.name}`] : [])];
      const r = await hc(["label", terminal.address, ...pairs]).catch((e) => ({ code: 1, stderr: String(e) }));
      j.done = true;
      if (r.code !== 0) {
        notify({ title: "Couldn't label the new agent", body: model.errorWords(r), level: "error" });
        j.reply({ ok: false, why: `it started but could not be labelled: ${model.errorWords(r)}` });
        cx.notify();
        return;
      }
      // The old lead as it is now (its program may have ended since the start).
      const before = j.as === "lead" && j.item.lead ? terminals().find((t) => t.address === j.item.lead.address) : null;
      const old = before ? model.oldLeadPairs({ lead: before, leadGone: false }) : null;
      if (old) await hc(["label", before.address, ...old]).catch(() => null);
      j.reply({ ok: true, task: j.task, [j.as]: terminal.address });
      cx.notify();
    });
  }

  // One label call: a lead's task labels, or an Eye's tower.eye=1 and tower.area (an Eye is not named);
  // with the name its space.new gave, so that name stays ours to keep in step (model.wantedNames).
  labelLead(cx, p, { terminal }) {
    cx.spawn(async (cx) => {
      const r = await hc(["label", terminal.address, ...leadLabels(p)])
        .catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) {
        this.pending = this.pending.filter((x) => x !== p);
        notify({ title: p.eye ? "Couldn't label the Eye" : "Couldn't label the new lead", body: model.errorWords(r), level: "error" });
        p.reply?.({ ok: false, why: `the lead started but could not be labelled: ${model.errorWords(r)}` });
        cx.notify();
        return;
      }
      p.reply?.({ ok: true, task: p.id, lead: terminal.address });
      if (p.eye) markEyeStarting(p.eye, false);
      if (!p.eye && !p.reply) this.selectNew = p.id;
      if (p.eye) {
        p.done = true;
        cx.notify();
        return;
      }
    });
  }

  // ── The Eye ──

  // "Start": the shown area's Eye, a space named "Eye · <area>" on this computer in its folder, its
  // agent (the area's own, else roles.eye) and its first message, with TOWER_AREA in its
  // environment; its terminal is then labelled tower.eye=1 tower.area=<area>. Only from Start.
  startEye(cx, area = this.shownArea()?.id, reply = null) {
    if (!area || this.eyeStarting(area) || model.eyeOff(this.config ?? liveConfig, area)) return reply?.({ ok: false, why: "it is starting already, or the area has no Eye" });
    const key = area;
    const own = area;
    const mine = Date.now();
    this.starting.set(`Eye:${key}`, mine);
    markEyeStarting(key, true);
    cx.spawn(async (cx) => {
      // The settings as they are now (you may have switched its agent since Herdr started).
      this.config = await loadConfig();
      const agent = model.eyeAgentOf(this.config, own);
      // A folder of its own (per area: the tower folder's eye/<area>), unless the settings name one.
      const dir = towerDir();
      const folder = model.eyeFolder(this.config, own, dir).replace(/^~(?=\/|$)/, home());
      const name = `Eye · ${model.areaLabel(this.config, own)}`;
      await exec("mkdir", ["-p", folder]).catch(() => null);
      // The start command and the settings go in its environment, not in the message you read.
      const argv = model.withEnv({
        TOWER_NEW: `${appHome()}/mods/agent-tower/tower-new`,
        TOWER_PROJECT: `${appHome()}/mods/agent-tower/tower-project`,
        TOWER_CONFIG: settingsFile ?? `${dir}/config.json`,
        AGENT_TOWER_DIR: dir === `${home()}/.config/agent-tower` ? null : dir,
        TOWER_AREA: own,
      }, await this.trustArgv(null, folder, agent.argv));
      this.pending.push({ id: model.newId(), eye: key, eyeArea: own, name, words: name, machine: null, before: new Set(spaces().map((s) => s.id)), at: Date.now(), found: false, reply });
      run("space.new", { name, folder, machine: "", argv, task: model.eyeMessage(this.config, own) });
      this.looker ??= cx.timer.every(1500, (cx) => this.lookForLeads(cx));
      if (this.starting.get(`Eye:${key}`) === mine) this.starting.delete(`Eye:${key}`);
      cx.notify();
    });
  }

  // Ends the Eye's terminal only; no task is touched. Gives whether it ended.
  async endEye(address) {
    await hc(["kill", address]).catch(() => null);
    const r = await hc(["rm", address]).catch(() => null);
    if (r && r.code !== 0 && terminals().some((t) => t.address === address)) {
      notify({ title: "Couldn't end the Eye", body: model.errorWords(r), level: "error" });
      return false;
    }
    return true;
  }

  // What you typed, to the Eye, with hc send (never --force; "--" so a leading dash is text).
  // Nothing is sent while the Eye waits, while it starts, or when it runs no agent (a shell
  // would run the words); the text stays and the hint says why.
  tellEye(cx) {
    const text = model.oneLine(this.eyeInput.value());
    const eye = this.eye;
    if (!text || !eye || model.held(this.busy)) return;
    if (model.eyeAgent(eye, Date.now(), this.changes ?? new Map()) !== "ok") return;
    if (model.eyeWait(eye, new Map(agents().map((a) => [a.address, a.status]))) === "open") return;
    const mine = (this.busy = Date.now());
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["send", "--", eye.address, text]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (this.busy === mine) this.busy = null;
      if (r.code !== 0) notify({ title: "Not sent to the Eye. Your text is kept.", body: model.errorWords(r), level: "error" });
      else {
        this.eyeInput.set_value("");
        this.closeComposer(cx);
      }
      cx.notify();
    });
  }

  // ── The inbox: requests to start a task (tower-new writes them). Only the docked copy holding
  // the lease acts; each request is taken once, deleted, and answered in the outbox. ──

  watchInbox(cx) {
    const dir = towerDir();
    this.inboxKeeper = model.leaseKeeper({ path: `${dir}/inbox.lease`, id: this.id, read: (p) => readTextFile(p), write: writeTextFile });
    cx.timer.every(5000, (cx) => this.inboxTick(cx));
    this.inbox = `${dir}/inbox`;
    this.outbox = `${dir}/outbox`;
    this.handled = new Set();
    cx.spawn(async (cx) => {
      // Only you may read or write requests and answers: 0700, narrowed when it is wider.
      await exec("mkdir", ["-p", "-m", "700", this.inbox, this.outbox]).catch(() => null);
      await exec("chmod", ["700", this.inbox, this.outbox]).catch(() => null);
      await this.readInbox(cx);
      for (;;) {
        const paths = await watchFolder(this.inbox).catch(() => new Promise((ok) => cx.timer.after(10000, () => ok(null))));
        // Only the requests in the batch are read; a batch with none (a removal, a stray file) does nothing.
        const batch = model.inboxBatch(paths, this.inbox);
        if (batch && !batch.length) continue;
        apart(() => this.readInbox(cx, batch));
      }
    });
  }

  // One read at a time (the watch and the tick both call this); a call meanwhile reads again after,
  // the paths asked for meanwhile together (paths null: the whole folder).
  async readInbox(cx, paths = null) {
    this.inboxAll ||= paths == null;
    this.inboxPaths = new Set([...(this.inboxPaths ?? []), ...(paths ?? [])]);
    if (model.held(this.readingInbox, 10 * 60000)) {
      this.readAgain = true;
      // The tick reads again too: a pass cut off never takes readAgain, and its mark lapses.
      this.inboxMissed = true;
      return;
    }
    const mine = (this.readingInbox = Date.now());
    try {
      do {
        this.readAgain = false;
        const want = this.inboxAll ? null : [...this.inboxPaths];
        this.inboxAll = false;
        this.inboxPaths = new Set();
        await this.readInboxOnce(cx, want);
      } while (this.readAgain);
    } finally {
      if (this.readingInbox === mine) this.readingInbox = null;
    }
  }

  // The inbox lease lives in <tower folder>/inbox.lease, outside the watched inbox (a write in it
  // would wake the watch): model.leaseKeeper, a compare-and-swap file, so no mod redraws. Every 5 s:
  // the holder renews it when due and reads the whole folder when a read was missed (a lost lease
  // write, a failed find, a request that landed while it was busy); a copy without it tries to take
  // it every 10 s (one left by a copy gone without closing is free after 20 s), then reads it all.
  inboxTick(cx) {
    const keeper = this.inboxKeeper;
    if (keeper.held()) {
      if (keeper.due()) keeper.take();
      if (this.inboxMissed) {
        this.inboxMissed = false;
        this.readInbox(cx);
      }
    } else if ((this.inboxTicks = (this.inboxTicks ?? 0) + 1) % 2 === 0) {
      keeper.take().then((ok) => ok && this.readInbox(cx));
    }
  }

  async readInboxOnce(cx, want = null) {
    if (want && !want.length) return;
    // Without the lease the batch is not read here: the holder reads the whole folder on its tick.
    if (!(await this.inboxKeeper.take())) {
      this.inboxMissed = true;
      return;
    }
    const now = Date.now();
    // Answers nobody fetched go after ten minutes (swept at most every ten).
    if (now - (this.outboxSwept ?? 0) > model.ANSWER_KEEP_MINUTES * 60000) {
      this.outboxSwept = now;
      await exec("find", [this.outbox, "-maxdepth", "1", "-type", "f", "-name", "*.json", "-mmin", `+${model.ANSWER_KEEP_MINUTES}`, "-delete"]).catch(() => null);
    }
    // Regular files only: a link or a folder is never followed or read. The whole folder, or just
    // the requests a watch batch named.
    const r = await exec("find", want ? [...want, "-maxdepth", "0", "-type", "f"] : [this.inbox, "-maxdepth", "1", "-type", "f", "-name", "*.json"]).catch(() => null);
    // A find that failed reads again on the tick (a batch naming removed paths is not a failure).
    if (!r) this.inboxMissed = true;
    const paths = (r?.stdout ?? "").split("\n").filter((p) => p && !p.split("/").pop().startsWith("."));
    // A request may have landed while these were handled (the watch tells only copies waiting then).
    if (paths.length) this.inboxMissed = true;
    for (const path of paths) {
      const name = path.split("/").pop();
      const id = name.slice(0, -5);
      const answer = (a) => this.answerRequest(id, a);
      const drop = () => exec("rm", ["-f", path]).catch(() => null);
      // Taken by an earlier pass, which answers it: an answer here could overwrite its "starting".
      if (this.handled.has(id)) {
        await drop();
        continue;
      }
      this.handled.add(id);
      // readTextFile gives null past 1 MiB.
      const text = await readTextFile(path).catch(() => null);
      if (text == null || text.length > model.REQUEST_MAX_BYTES) {
        await drop();
        answer({ ok: false, why: "too big" });
        continue;
      }
      let req = null;
      try {
        req = JSON.parse(text);
      } catch {}
      let at = typeof req?.at === "number" ? req.at : null;
      if (at == null) {
        const d = await exec("date", ["-r", path, "+%s"]).catch(() => null);
        at = d?.code === 0 ? Number(d.stdout.trim()) * 1000 : now;
      }
      await drop();
      if (req?.projects) {
        Promise.resolve(this.projectRequest(req.projects, req.by ?? null, now - at)).then(answer, (e) => answer({ ok: false, why: String(e?.message ?? e) }));
        continue;
      }
      if (req?.eye) {
        Promise.resolve(this.eyeRequest(cx, req.eye, now - at)).then(answer, (e) => answer({ ok: false, why: String(e?.message ?? e) }));
        continue;
      }
      const checked = model.checkRequest(req, this.config, now - at);
      // tower-new --task: a new lead (or worker) inside that task.
      if (checked.ok && req.task != null) {
        const join = model.checkJoin(req, this.items ?? [], this.config);
        if (!join.ok) answer({ ok: false, why: join.why });
        else this.joinTask(cx, join.item, checked.recipe, checked.words, checked.agent, join.as, {
          reply: (a) => {
            if (!a.ok && !this.answered?.has(id)) answer(a);
          },
          launched: (_cx, task) => {
            (this.answered ??= new Set()).add(id);
            answer({ ok: true, task, as: join.as, starting: true });
          },
        });
        continue;
      }
      if (!checked.ok) answer({ ok: false, why: checked.why });
      // Answered as soon as the start goes ahead, before the folder is made (tower-new
      // gives up after 25 s, and an Eye told "nothing was started" would start it twice); a later
      // failure shows in a toast.
      else this.startTask(cx, checked.recipe, checked.words, checked.agent, {
        title: checked.title,
        by: checked.by,
        project: checked.project,
        reply: (a) => {
          if (!a.ok && !this.answered?.has(id)) answer(a);
        },
        accepted: (_cx, task) => {
          (this.answered ??= new Set()).add(id);
          answer({ ok: true, task, starting: true });
        },
      });
    }
    cx.notify();
  }

  // ── Names in Herdr's own screens (model.wantedNames) ──

  // The inbox holder sets the names that are ours to set, every 2 s. A machine whose layout isn't
  // ready waits; each name is tried once a minute, so a rename Herdr refuses isn't asked again and again.
  nameTick(cx) {
    if (!this.configLoaded || !this.items || model.held(this.namingNow, 10 * 60000) || !this.inboxKeeper?.held()) return;
    const off = new Set(machines().filter((m) => m.layout !== "ready").map((m) => m.name));
    const now = Date.now();
    this.namesTried ??= new Map();
    for (const [k, at] of this.namesTried) if (now - at > 60000) this.namesTried.delete(k);
    const todo = model.nameChanges(model.wantedNames({ terms: terminals(), spaces: spaces(), items: this.items }))
      .filter((c) => !off.has(c.machine) && !this.namesTried.has(`${c.id}=${c.to}`));
    if (!todo.length) return;
    for (const c of todo) this.namesTried.set(`${c.id}=${c.to}`, now);
    // A stuck machine link can hang the labels: no second batch for 10 minutes, as for machines.
    const mine = (this.namingNow = Date.now());
    cx.spawn(async () => {
      try {
        await this.setNames(todo);
      } finally {
        if (this.namingNow === mine) this.namingNow = null;
      }
    });
  }

  // Our label first, then the rename: a name whose label failed is not set (it would read as typed
  // by a person and never change again). Gives how many failed.
  async setNames(changes) {
    let failed = 0;
    for (const c of changes) {
      const r = await hc(["label", c.anchor, `${c.kind === "space" ? model.SPACE_NAME : model.TAB_NAME}=${c.to}`]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) failed++;
      else run(c.kind === "space" ? "space.rename" : "tab.rename", { id: c.id, name: c.to });
    }
    return failed;
  }

  // tower-project (model.checkProjectRequest): new makes the folder (with tasks/ and .chains/) on its
  // home, folder on the machine named, then each writes the settings file only over the text it read
  // (a concurrent edit makes it read again); ls lists; move labels the task's lead and moves no files.
  async projectRequest(r, by, age) {
    this.config = await loadConfig(true);
    const c = model.checkProjectRequest(r, by, this.config, this.items ?? [], age);
    if (!c.ok) return c;
    if (c.do === "ls") return { ok: true, text: model.projectsText(this.config, c.projects, this.items ?? [], here()) };
    if (c.do === "move") {
      const w = await hc(["label", c.item.lead.address, ...c.pairs]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (w.code !== 0) return { ok: false, why: `couldn't label ${c.item.lead.address}: ${model.errorWords(w)}` };
      const title = model.titleOf(c.item);
      return { ok: true, task: c.item.taskId, project: c.project?.id ?? null,
        text: `${title} is ${c.project ? `in ${c.project.label}` : "in no project"} now; no files moved.` };
    }
    const p = c.project;
    const where = c.machine ?? here();
    const silent = c.machine ? await silentNow([`${c.machine}/x`]) : [];
    if (silent.length) return { ok: false, why: silentWords(silent, "made") };
    const made = await exec("sh", ["-c", model.PROJECT_MKDIR_SCRIPT, "mk", c.folder], { on: c.machine, timeout: 15000 }).catch((e) => ({ code: 1, stderr: String(e) }));
    const path = made.code === 0 ? made.stdout.trim().split("\n")[0] : "";
    if (!path) return { ok: false, why: `its folder could not be made in ${c.folder} on ${where}: ${model.errorWords(made).split("\n")[0]}; nothing was written` };
    const file = settingsFile ?? `${towerDir()}/config.json`;
    for (let tries = 1; ; tries++) {
      const text = await readTextFile(file).catch(() => null);
      const next = c.do === "new" ? model.addProjectText(text, p) : model.projectFolderText(text, p.id, c.machine, c.folder);
      if (!next.ok) return next;
      const err = await writeTextFile(file, next.text, text).then(() => null, (e) => e ?? "refused");
      if (!err) break;
      // Changed since it was read: read again and add to that. Unchanged, the write itself failed.
      const still = (await readTextFile(file).catch(() => null)) === text;
      if (still || tries === 5) return { ok: false, why: `${file} could not be written (${err?.message ?? err}); the folder ${path} is made, the project is not in the settings` };
    }
    this.config = await loadConfig();
    this.configAt = Date.now();
    setShared(CONFIG_AT, this.configAt);
    return { ok: true, project: p.id, folder: path, text: c.do === "new" ? `Made ${p.label} (${p.id}) in ${path} on ${where}.` : `${p.label} (${p.id}) is in ${path} on ${where}.` };
  }

  // tower-eye: an area's Eye without a click (model.checkEyeRequest). start answers once the Eye is
  // labelled; an Eye started by hand in its "Eye · <area>" space is labelled instead of a second.
  eyeRequest(cx, r, age) {
    const c = model.checkEyeRequest(r, this.config, terminals(), spaces(), age);
    if (!c.ok) return c;
    if (c.do === "status") return { ok: true, text: model.eyeStatusText(this.config, terminals(), (a) => this.eyeStarting(a)) };
    const label = model.areaLabel(this.config, c.area);
    if (c.do === "end") {
      if (!c.eye) return { ok: true, text: `${label} has no Eye running.` };
      return this.endEye(c.eye.address).then((ok) => (ok ? { ok: true, ended: c.eye.address, text: `Ended ${label}'s Eye (${c.eye.address}).` }
        : { ok: false, why: `couldn't end ${c.eye.address}` }));
    }
    if (c.eye) return { ok: true, address: c.eye.address, already: true, text: `${label}'s Eye is running: ${c.eye.address}.` };
    if (c.byHand) {
      return hc(["label", c.byHand.address, "tower.eye=1", `tower.area=${c.area}`, `${model.SPACE_NAME}=${c.name}`]).catch((e) => ({ code: 1, stderr: String(e) }))
        .then((w) => (w.code === 0 ? { ok: true, address: c.byHand.address, adopted: true, text: `${c.byHand.address} in "${c.name}" is ${label}'s Eye now; nothing was started.` }
          : { ok: false, why: `couldn't label ${c.byHand.address}: ${model.errorWords(w)}` }));
    }
    if (this.eyeStarting(c.area)) return { ok: true, starting: true, text: `${label}'s Eye is starting.` };
    return new Promise((done) => this.startEye(cx, c.area, (a) => done(a.ok ? { ok: true, address: a.lead, text: `Started ${label}'s Eye: ${a.lead}.` } : a)));
  }

  // The answer file, replacing one already there (a second request with the same id).
  async answerRequest(id, a) {
    const path = `${this.outbox}/${id}.json`;
    const text = `${JSON.stringify(a)}\n`;
    const ok = await writeTextFile(path, text, null).then(() => true).catch(() => false);
    if (ok) return;
    const old = await readTextFile(path).catch(() => null);
    if (old != null) await writeTextFile(path, text, old).catch(() => null);
  }

  // Also taken in a render (takeRequest), where cx.notify throws: state first, a redraw only when
  // not drawing (a double click).
  beginRename(key, cx, drawing = false) {
    const item = this.items?.find((i) => i.key === key);
    if (!item?.lead) return;
    this.renaming = key;
    const title = model.titleOf(item);
    this.renameInput.set_value(title);
    this.renameInput.focus();
    // The closing menu hands the keyboard back to the pane under it; take it after that, once the
    // input is drawn and can hold a selection.
    cx.timer.after(150, () => {
      this.renameInput.focus();
      this.renameInput.set_selected_range({ start: 0, end: title.length });
    });
    if (!drawing) cx.notify();
  }

  endRename(cx) {
    this.renaming = null;
    if (props()?.overlay) this.input.focus();
    cx.notify();
  }

  // A labelled lead gets a new title; an unlabelled agent becomes a task's lead, in one label call.
  // Its space follows when its name is ours to set (nameTick).
  saveRename(cx) {
    const item = this.items?.find((i) => i.key === this.renaming);
    const title = model.capTitle(this.renameInput.value().trim());
    this.endRename(cx);
    if (!item?.lead || !title) return;
    const taskId = item.taskId ?? model.newId();
    const pairs = item.taskId
      ? [`task.title=${title}`, "task.by=you"]
      : [`task.id=${taskId}`, "task.role=lead", `task.title=${title}`, "task.by=you"];
    this.label(cx, item.lead.address, pairs, "Couldn't rename");
    this.rememberTitle(taskId, title);
  }

  rememberTitle(taskId, title) {
    setShared(TITLES, { ...(sharedOr(TITLES) ?? {}), [taskId]: title });
  }

  // Only what the person confirmed: the terminals counted in the menu that still belong to its
  // items, and none at all if any of their machines does not answer (never half a task).
  closeItem(request, cx) {
    const still = new Set(closeAll(request.keys, terminals()));
    let addresses = request.addresses.filter((a) => still.has(a));
    cx.spawn(async (cx) => {
      const silent = await silentNow(addresses);
      if (silent.length) {
        notify({ title: "Nothing was ended", body: silentWords(silent, "ended"), level: "error" });
        return;
      }
      // A group End: a task that turned working, blocked or needing you since the question is kept.
      if (request.group) {
        const keep = new Set((this.items ?? []).filter((i) => request.keys.includes(i.key) && !endsInGroup(i))
          .flatMap((i) => model.closeSet(i.key, terminals())));
        addresses = addresses.filter((a) => !keep.has(a));
      }
      for (const address of addresses) {
        cx.spawn(async (cx) => {
          await hc(["kill", address]).catch(() => null);
          const r = await hc(["rm", address]).catch(() => null);
          if (r?.code === 0) return;
          cx.timer.after(2000, (cx) => cx.spawn(async () => {
            const again = await hc(["rm", address]).catch((e) => ({ code: 1, stderr: String(e) }));
            if (again.code !== 0 && terminals().some((x) => x.address === address)) {
              notify({ title: `Couldn't close ${address}`, body: model.errorWords(again), level: "error" });
            }
          }));
        });
      }
    });
  }

  // The item menu is another copy of this mod; what it asks for comes back through shared state.
  takeRequest(cx) {
    const request = shared(REQUEST);
    if (request?.from !== this.id) return;
    setShared(REQUEST, null);
    if (request.action === "rename") this.beginRename(request.keys[0], cx, true);
    else if (request.action === "newLead") this.composeInto(request.keys[0]);
    else if (request.action === "projectTask") this.composeProject(request.project);
    else if (request.action === "move") {
      const item = this.items?.find((i) => i.key === request.keys[0] && i.taskId);
      if (item?.lead && !item.leadGone && (request.project == null
        || this.config.projects.some((x) => x.id === request.project && x.area === item.area))) {
        this.label(cx, item.lead.address, [`task.project=${request.project ?? ""}`], "Couldn't move the task");
      }
    }
    else if (request.action === "restartLead") this.restartLead(cx, request.keys[0]);
    else if (request.action === "close") this.closeItem(request, cx);
    else if (request.action === "adopt") {
      cx.spawn(async (cx) => {
        const a = await adopt.makeTask(request.space, this.adoptEnv());
        const name = spaces().find((x) => x.id === request.space)?.name ?? "The space";
        notify(a.ok ? { title: `${name} is a task now`, level: "success" } : { title: `${name} is not a task yet`, body: a.why, level: "error" });
        cx.notify();
      });
    }
    // The agent popup gave the keyboard back to the pane under it: the composer takes it again.
    else if (request.action === "picked") cx.timer.after(150, () => this.input.focus());
    // An agent's End (its menu): only that terminal ends.
    else if (request.action === "agent-end") {
      cx.spawn(async (cx) => {
        await this.endEye(request.address);
        cx.notify();
      });
    }
    // The Eye's End: only its terminal ends.
    else if (request.action === "eye-end") {
      cx.spawn(async (cx) => {
        await this.endEye(request.eye);
        cx.notify();
      });
    }
  }

  // items: one, or every member of a merged row.
  // The row's tooltip is dropped while its menu is open, so it never sits over the menu.
  // leftOnly: the Left over group's menu, which only ends those agents.
  // leftOf: whose left-overs these are (an item's key, or null for the Left over group of
  // the shown area), so the question can count them again.
  // group: a group header's menu, which only ends its items.
  openItemMenu(items, rowKey, cx, leftOnly = false, leftOf = null, noRename = false, group = false) {
    const space = leftOnly || group ? null : items[0].space?.id ?? null;
    this.menuFor = rowKey;
    // From a render (the act channel) there is no cx to notify: the popup opens all the same.
    cx?.notify();
    const task = !group && !leftOnly && items.length === 1 && items[0].taskId;
    openOverlay({ mod: "agent-tower", kind: "popup", width: task ? 336 : 250, height: task ? 370 : 324, props: {
      menu: true, from: this.id, keys: items.map((i) => i.key), space, rail: narrow() || noRename, leftOnly, group,
      leftOf, area: this.shownArea()?.id, areas: this.config.areas,
      // Move to project: the projects of the task's area, and the one it is in.
      projects: leftOnly || group || items.length !== 1 ? [] : model.areaProjects(this.config, items[0].area).map((x) => ({ id: x.id, label: x.label })),
      project: leftOnly || group ? null : model.projectOf(items[0]),
    } });
  }

  // A row's tooltip, unless its menu was just opened; the hover leaving the row clears that.
  tip(el, key, text) {
    return el
      .when(this.menuFor !== key, (el) => el.tooltip(text))
      .on_hover((on, cx) => {
        if (!on && this.menuFor === key) {
          this.menuFor = null;
          cx.notify();
        }
      });
  }

  // Herdr's flat header: the areas as plain words; a count only on an area you are not looking at.
  // Leaving an area stamps it: what finished there before now is no longer news.
  switchArea(to) {
    const from = this.shownArea()?.id;
    if (to !== from) setShared(AREA_LEFT, { ...(sharedOr(AREA_LEFT) ?? {}), [from]: Date.now() });
    this.folded.delete("done");
    this.area = to;
    this.renaming = null;
    if (!props()?.overlay) setShared(AREA, to);
  }

  // "2 need you · 3 done in Personal", then the newest three and "+N more" (Herdr's word: Done).
  newsTip(label, count, done, now) {
    const head = [count > 0 ? `${count} need${count === 1 ? "s" : ""} you` : null, done.length ? `${done.length} done` : null]
      .filter(Boolean).join(" · ");
    return [`${head} in ${label}`,
      ...done.slice(0, 3).map((i) => `${model.titleOf(i)} · ${model.duration(now - model.changedAt(i, this.changes))}`),
      ...(done.length > 3 ? [`+${done.length - 3} more`] : [])].join("\n");
  }

  // Herdr's flat header: the areas as plain words; on an area you are not looking at, the red
  // count of what needs you and a done dot for what finished there unseen. A right-click opens the
  // area's menu.
  topRow(t, needCounts, news, now) {
    const areas = this.config.areas;
    const shown = this.shownArea()?.id;
    // Each word keeps a slot for its badge and dot so it never moves, while the words fit beside
    // the icons (an estimate: 6.5px a character at 11.5px); crowded (three areas at 268px), a slot
    // is only as wide as what it shows, so the words stay readable.
    const icons = (this.eye || !this.eyeAllowed() ? 0 : 1) + 2 + (props()?.overlay ? 1 : 0);
    const room = (Number.isFinite(this.listWidthNow) ? this.listWidthNow : 320) - 26 - icons * 28 - 8;
    const crowded = areas.reduce((w, a) => w + 6.5 * [...a.label].length + 26 + 6, 0) > room;
    // What the words need with only the badges they show; more than the room: a line of their own
    // (area words are never cut: a cut word is a letter again).
    const shownMarks = (a) => (a.id === shown ? 0 : ((needCounts.get(a.id) ?? 0) > 0 ? 19 : 0) + ((news.get(a.id)?.length ?? 0) > 0 ? 11 : 0));
    const ownLine = areas.length > 1 && areas.reduce((w, a) => w + 6.5 * [...a.label].length + shownMarks(a) + 6, 0) > room;
    const word = (a) => {
      const on = a.id === shown;
      const count = on ? 0 : needCounts.get(a.id) ?? 0;
      const allDone = on ? [] : news.get(a.id) ?? [];
      // Crowded, a count speaks for the area and the dot gives way to it.
      const done = crowded && count > 0 ? [] : allDone;
      return control(
        h_flex().id(`at-area-${a.id}`).h(28).flex_none().gap(5).items_center().text_size(11.5).font_medium()
          .text_color(on ? t.foreground : t.dim)
          .hover((s) => s.text_color(t.foreground))
          .when(count > 0 || allDone.length > 0, (el) => el.tooltip(this.newsTip(a.label, count, allDone, now)))
          .child(a.label)
          // A slot always kept for the badge and the dot, so the words never move when one appears.
          // Room for a badge and a dot together (14 + 4 + 7); crowded, just what it shows.
          .child(h_flex().when(!crowded, (el) => el.w(26)).flex_none().gap(4).items_center()
            // Herdr's tinted badge, not a solid red: quieter than the Needs you header.
            .when(count > 0, (el) => el.child(
              h_flex().h(14).min_w(14).px(4).items_center().justify_center().rounded(4).bg(t.blocked + "26")
                .text_size(10.5).font_bold().text_color(t.blocked).child(String(count))))
            // Herdr's done dot, never a number.
            .when(done.length > 0, (el) => el.child(div().id(`at-area-done-${a.id}`).size(7).flex_none().rounded(4).bg(t.done)))),
        (cx) => {
          goArea(a.id);
          this.switchArea(a.id);
          cx.notify();
        },
      );
    };
    const words = h_flex().flex_1().min_w(0).mr(8).gap(6).items_center().overflow_hidden().when(areas.length > 1, (el) => el.children(areas.map(word)));
    const switches = (el) => el.on_mouse_down("right", (_e, cx) => {
      cx.stop_propagation();
      this.openAreaMenu();
    });
    // The icons sit close (26px each has its own padding): the area words get the room; when the
    // words can't be whole beside them, the words take the line and the icons the next.
    const row = () => h_flex().id("at-top").h(31).flex_none().pl(16).pr(10).gap(2).items_center();
    if (ownLine) {
      return switches(v_flex().id("at-top-wrap").flex_none()
        .child(h_flex().h(28).flex_none().pl(16).pr(10).items_center().child(words))
        .child(this.topIcons(row().child(div().flex_1()), t)));
    }
    return switches(this.topIcons(row().child(words), t));
  }

  // The header's icons (on its first line or, crowded, its second), appended to row.
  topIcons(row, t) {
    return row
      // No Eye running: an eye icon starts it (dimmed while it starts).
      .when(!this.eye && this.eyeAllowed(), (el) => el.child(this.eyeStarting()
        ? h_flex().id("at-eye-start").size(26).flex_none().items_center().justify_center().rounded(6).opacity(0.5)
          .tooltip("Starting the Eye…").child(eyeIcon(14, t.dim))
        : control(h_flex().id("at-eye-start").size(26).flex_none().items_center().justify_center().rounded(6).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Start the Eye")
          .child(svg("mods/agent-tower/eye.svg").size(14)), (cx) => this.startEye(cx))))
      .child(iconButton(t, "at-find", "search", (cx) => (this.searching ? this.closeSearch(cx) : this.openSearch(cx)), "Search tasks, agents and machines in every area (Ctrl-S /)", this.searching))
      .child(iconButton(t, "at-new", "plus", (cx) => (this.composing ? !model.held(this.busy) && this.closeComposer(cx) : this.openComposer(cx)),
        this.eye ? "Tell the Eye, start a task or a space" : "New task or space", this.composing))
      .when(Boolean(props()?.overlay), (el) => el.child(iconButton(t, "at-close", "x", () => this.dismiss(), "Close (Esc)")));
  }

  // Whether the shown area's Eye is starting (another area's start doesn't count).
  eyeStarting(area = this.shownArea()?.id) {
    const key = area;
    return this.pending.some((p) => p.eye === key) || model.held(this.starting.get(`Eye:${key}`))
      || Date.now() - (shared(EYE_STARTING)?.[key] ?? 0) < START_GIVE_UP_MS;
  }

  // Whether the shown area may have an Eye (its settings may say eye: false).
  eyeAllowed() {
    return !model.eyeOff(this.config, this.shownArea()?.id);
  }

  // The task the composer starts in ("in <title>" on), or null for a new task.
  intoItem() {
    return this.into ? this.items?.find((i) => i.taskId === this.into) ?? null : null;
  }

  // The selected task, which the composer offers to start in.
  selectedTask() {
    const key = shared(SELECTED)?.key;
    return key ? this.items?.find((i) => i.key === key && i.taskId) ?? null : null;
  }

  // The row menu's New lead: the composer on that task, as its lead, with its own recipe. Taken in
  // a render (takeRequest), where cx.notify throws: the state is set here and drawn by that render.
  composeInto(key) {
    const item = this.items?.find((i) => i.key === key && i.taskId);
    if (!item) return;
    const area = this.shownArea()?.id;
    const own = item.lead?.labels?.["task.recipe"];
    if (this.config.recipes.some((r) => r.id === own && r.area === area)) this.recipeChoice[area] = own;
    Object.assign(this, { composing: true, chosen: "lead", composeTo: "lead", into: item.taskId, intoAs: "lead" });
    this.input.focus();
  }

  // A project row's New task: the composer, a new task in that project ("in <project>" on). Taken in
  // a render (takeRequest): state only.
  composeProject(id) {
    const project = this.config.projects.find((x) => x.id === id && x.area === this.shownArea()?.id);
    if (!project) return;
    Object.assign(this, { composing: true, chosen: "lead", composeTo: "lead", into: null, inProject: project.id });
    this.input.focus();
  }

  // The composer's chips: the Eye first (while one runs), then the area's recipes.
  composeChips(area) {
    const recipes = this.config.recipes.filter((r) => r.area === area);
    return [...(this.eye ? [{ id: "eye", label: "Eye" }] : []), ...recipes.map((r) => ({ id: r.id, label: r.label, recipe: r }))];
  }

  chooseChip(area, chip, cx) {
    const toEye = chip.id === "eye";
    this.chosen = toEye ? "eye" : "lead";
    this.composeTo = this.chosen;
    if (!toEye) this.recipeChoice[area] = chip.id;
    (toEye ? this.eyeInput : this.input).focus();
    cx.notify();
  }

  // One input at full width; a chip row (Eye, then recipes) when there is a choice; one hint
  // line, the same height in both modes so the list does not jump.
  composer(t, area, listed) {
    const toEye = this.composeTo === "eye";
    const chips = this.composeChips(area);
    const chosen = this.chosenRecipe(area);
    const current = toEye ? "eye" : chosen?.id;
    const showChips = chips.length > 1;
    const lead = !toEye && chosen ? this.leadFor(chosen) : null;
    const project = !toEye && this.inProject ? this.config.projects.find((x) => x.id === this.inProject) ?? null : null;
    const target = toEye || project ? null : this.intoItem() ?? this.selectedTask();
    const into = Boolean(target && this.into === target.taskId);
    const wait = toEye ? model.eyeWait(this.eye, listed) : null;
    const running = toEye ? model.eyeAgent(this.eye, Date.now(), this.changes) : null;
    const hint = div().h(15).flex_none().min_w(0).truncate().text_size(11).line_height("15px");
    const openIt = (words) => control(hint.id("at-eye-open").text_color(t.blocked).hover((s) => s.text_color(t.foreground))
      .child(words), () => this.go(this.eye.address));
    const hintLine = toEye
      ? running === "starting" ? hint.text_color(t.dim).child("Starting the Eye…")
        : running === "none" ? openIt("No agent in the Eye · Open it")
          // The pill and the kind already say it in red; this is the way there.
          : wait === "open" ? control(hint.id("at-eye-open").text_color(t.muted).hover((s) => s.text_color(t.foreground))
            .child("Open the Eye"), () => this.go(this.eye.address))
            : hint
      : chosen && into && this.intoAs === "worker"
        ? hint.text_color(t.dim).child(model.workerAgent(this.config, chosen).label)
      : !chosen
        // Two lines at most, whole words; the full path in the tooltip.
        ? div().id("at-no-recipe").flex_none().min_w(0).max_h(30).overflow_hidden().whitespace_normal().text_size(11)
          .line_height("15px").text_color(t.dim).tooltip(`Add one in ${towerDir()}/config.json`)
          .child("No recipe")
        // "[recipe · ]Led by <agent ▾>[ · on <machine>]": who leads
        // and where; the machine only when the recipe's name doesn't already say it.
        : h_flex().h(15).flex_none().min_w(0).items_center().text_size(11).text_color(t.dim)
          .child(div().min_w(0).truncate().child(`${showChips ? "" : `${chosen.label} · `}Led by`))
          .child(control(
            h_flex().id("at-lead-pick").flex_none().h(18).px(5).ml(4).mr(-5).gap(3).items_center().rounded(4)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .child(lead.label)
              .child(chrome("chevron-down").size(10)),
            // Under its button, so the popup never covers what opened it.
            (_cx, press) => openOverlay({ mod: "agent-tower", kind: "popup", width: 210, height: 23 + 31 * this.config.agents.length + 10,
              ...(press?.bounds ? { at: { x: press.bounds.x - 5, y: press.bounds.y + press.bounds.height + 4 } } : {}),
              props: {
                menu: true, agentPick: true, from: this.id, recipe: chosen.id, current: lead.id,
                agents: this.config.agents.map((a) => ({ id: a.id, label: a.label, program: this.programFor(a) })),
              } }),
          ))
          .when(Boolean(chosen.machine) && !chosen.label.includes(chosen.machine),
            (el) => el.child(div().flex_none().pl(8).child(`· on ${chosen.machine}`)));
    return v_flex().flex_none().pl(16).pr(10).pt(2).pb(8).gap(7).border_b(1).border_color(t.border)
      .on_key_down((e, cx) => {
        if (e.key !== "escape" || props()?.overlay) return;
        cx.stop_propagation();
        this.closeComposer(cx);
      })
      // shortcut: no focus border and no Tab between chips: Herdr 0.1.15's input fires no focus
      // events and keeps Tab; add both when it does.
      .child(h_flex().id("at-input").h(30).px(9).items_center().rounded(7).border_1()
        .border_color(t.input).bg(t.background)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .when(model.held(this.busy), (el) => el.opacity(0.6))
        .child(Input.new(toEye ? this.eyeInput : this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      // The Eye and the recipes, then Herdr's own "New space" (what Herdr's + does), with the
      // machines to pick from when there are others: one + for both.
      .child(h_flex().ml(-6).flex_wrap().gap(4).items_center()
        .when(showChips, (el) => el.children(chips.map((c) => {
          const on = c.id === current;
          return control(
            h_flex().id(`at-chip-${c.id}`).h(20).px(6).items_center().rounded(4).text_size(11)
              .when(on, (el) => el.bg(t.selected))
              .text_color(on ? t.foreground : t.muted)
              .hover((s) => s.text_color(t.foreground))
              .child(c.label),
            (cx) => this.chooseChip(area, c, cx),
          );
        })))
        .when(showChips && !into && !project, (el) => el.child(div().w(1).h(12).mx(2).bg(t.border)))
        .when(!into && !project, (el) => el.child(this.newSpaceChip(t))))
      // A project row's New task: "in <project>", on; off, a task as before.
      .when(Boolean(project), (el) => el.child(h_flex().ml(-6).gap(4).items_center().min_w(0)
        .child(this.composeChip(t, "at-in-project", `in ${project?.label}`, true, (cx) => {
          this.inProject = null;
          this.input.focus();
          cx.notify();
        }, 150))))
      // The selected task: start in it (as its new lead or a worker) instead of a new task.
      .when(Boolean(target), (el) => el.child(h_flex().ml(-6).gap(4).items_center().min_w(0)
        .child(this.composeChip(t, "at-into", `in ${model.titleOf(target)}`, into, (cx) => {
          this.into = into ? null : target.taskId;
          this.intoAs ??= "lead";
          this.input.focus();
          cx.notify();
        }, 150))
        .when(into, (el) => el.children(["lead", "worker"].map((as) => this.composeChip(t, `at-into-${as}`, as, this.intoAs === as, (cx) => {
          this.intoAs = as;
          this.input.focus();
          cx.notify();
        }))))))
      .child(hintLine);
  }

  // A chip of the composer's row (as the recipe chips are drawn); maxW cuts a long label.
  composeChip(t, id, label, on, act, maxW = null) {
    return control(
      h_flex().id(id).h(20).px(6).items_center().rounded(4).text_size(11).min_w(0)
        .when(on, (el) => el.bg(t.selected))
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .child(maxW ? div().max_w(maxW).truncate().child(label) : label),
      act,
    );
  }

  // Herdr's own new space: what its + does (space.new, on the shown space's machine); with other
  // machines connected, a chevron lists them (Herdr's "New space on <machine>").
  newSpaceChip(t) {
    const others = this.listedMachines.filter((m) => m.state === "connected").map((m) => m.name);
    const fresh = (machine) => {
      // A task from birth (adopt.js): the new space's first terminal is labelled once it shows.
      this.born = adopt.beforeNew(spaces(), machine === undefined ? spaces().find((x) => x.active)?.machine ?? null : machine);
      run("space.new", machine === undefined ? {} : { machine });
      this.composing = false;
      this.input.set_value("");
    };
    return h_flex().h(20).items_center().rounded(4).text_size(11).text_color(t.muted)
      .child(control(h_flex().id("at-space-new").h(20).px(6).gap(4).items_center().rounded(4).hover((s) => s.text_color(t.foreground).bg(t.hover))
        .child(chrome("plus").size(10)).child("New space"), (cx) => {
        fresh(undefined);
        cx.notify();
      }))
      .when(others.length > 0, (el) => el.child(control(h_flex().id("at-space-new-on").h(20).px(3).items_center().rounded(4)
        .hover((s) => s.text_color(t.foreground).bg(t.hover)).child(chrome("chevron-down").size(10)),
      (_cx, press) => openOverlay({ mod: "agent-tower", kind: "popup", width: 220, height: 10 + 31 * (others.length + 1),
        ...(press?.bounds ? { at: { x: press.bounds.x - 5, y: press.bounds.y + press.bounds.height + 4 } } : {}),
        props: { menu: true, spaceNew: true, machines: [null, ...others], word: here() } }))));
  }

  // The app's program for an agent (its icon), by the agent command's first word.
  programFor(agent) {
    const word = agent.argv[0].split("/").pop();
    const p = (this.programs ?? []).find((k) => k.key === word || k.run?.[0] === word);
    return p ? { icon: p.icon, tint: p.tint } : null;
  }

  // The running Eye's row, pinned above the area row (it covers every area), in an item row's
  // grammar. Working: one line, its sentence in the tooltip. Waiting: Herdr's "Needs you" pill
  // and the waits line. Not running: no row (the header's eye icon starts it).
  eyeRow(t, view) {
    const eye = this.eye;
    if (!eye) return null;
    const icon = h_flex().size(18).flex_none().items_center().justify_center().child(eyeIcon(16, t.foreground));
    const status = model.leadStatus(eye, view.listed);
    const line = model.eyeLine(eye, view.listed);
    const said = status === "working" ? eye.report?.msg?.trim() : null;
    const at = this.changes.get(eye.address)?.at;
    const selected = eye.address === view.focusedAgent;
    // Its program ended and a shell took its place: say so, in the muted style.
    const running = model.eyeAgent(eye, view.now, this.changes);
    const waiting = model.eyeWaiting(eye, view.listed) && running === "ok";
    const quiet = running !== "ok";
    const guides = model.guidesPending(eye);
    const name = h_flex().h(20).gap(9).items_center()
      .child(icon)
      .child(div().flex_1().min_w(0).truncate().text_color(quiet || (status === "idle" && !selected) ? t.muted : t.foreground)
        .child(running === "none" ? "Eye · no agent running" : "Eye"));
    return v_flex().id("at-eye").px(8).py(5).flex_none().rounded(8).cursor_pointer()

      .when(Boolean(said) && !quiet, (el) => el.tooltip(said))
      .when(selected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openEyeMenu(eye);
      })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.go(eye.address);
      })
      .child((guides ? name.child(this.guidesMark(t, "at-eye-guides", guides)) : name)
        .when(running === "starting", (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("Starting the Eye…")))
        .when(!waiting && !quiet, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(at ? model.duration(view.now - at) : ""))
          .child(markSlot(t, status === "done" ? "idle" : status)))
        // Herdr's full pill: the Eye sits above every group header, so the compact "!" would not read.
        .when(waiting, (el) => el.child(div().flex_none().h(18).px(6).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold()
          .text_color(t.blocked).flex().items_center().child("Needs you"))))
      .when(Boolean(line?.kind) && !quiet, (el) => el.child(this.waitLine(t, "at-eye-need", line, view)));
  }

  // The waits line, as in Needs you: the kind in red, then the agent's words in muted, at most two
  // lines; the second starts at the kind's left edge and ends in "…" when cut. Whole text in the
  // tooltip.
  waitLine(t, id, wait, view) {
    const need = hidden() ? { ...wait, msg: null } : wait;
    // The line's width: the list (the window is 320px) less its padding, the row's and the inset.
    const width = (Number.isFinite(view.listWidth) ? view.listWidth : 320) - 22 - 16 - 27 - 22;
    const { first, rest } = model.splitWait(need.kind, need.msg, width);
    return v_flex().id(id).pl(27).pr(22).pt(1).text_size(11.5).line_height("15px")
      .tooltip(need.msg ? `${need.kind}: ${need.msg}` : need.kind)
      .child(h_flex().min_w(0)
        .child(div().flex_none().text_color(t.blocked).child(need.msg ? `${need.kind} · ` : need.kind))
        .when(Boolean(first), (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(first))))
      .when(Boolean(rest), (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(rest)));
  }

  // The Eye's menu is an agent's menu (rule 5: the same thing, the same menu).
  openEyeMenu(eye) {
    this.openAgentMenu(eye.address);
  }

  // An agent's menu (a lead, a worker, the Eye): Open, then End…; End asks first.
  openAgentMenu(address) {
    const t = terminals().find((x) => x.address === address);
    const eye = t?.labels?.["tower.eye"] === "1";
    const name = eye ? "the Eye" : t?.name || t?.program?.name || address;
    openOverlay({ mod: "agent-tower", kind: "popup", width: 230, height: 10 + 2 * 31, props: { menu: true, agentActs: address, name, eye, from: this.id } });
  }

  // Right-click on the area row: the area's menu (a new task here).
  openAreaMenu(area = shared(AREA)) {
    openOverlay({ mod: "agent-tower", kind: "popup", width: 240, height: 10 + 31, props: { menu: true, areaActs: area, from: this.id } });
  }

  // Herdr's group label; a click folds it. A fixed gap above, whatever row came before.
  // A project's row: its label, then its tasks' counts in the list's words ("No tasks" when it has
  // none); a click folds it, a right-click opens its menu. The folder and machine in the tooltip.
  projectRow(t, b, first) {
    const id = b.project.id;
    const fold = `project:${id}`;
    const open = !this.folded.has(fold);
    const counts = model.projectCounts(b.items);
    return this.tip(h_flex().id(`at-p-${id}`).px(8).mt(first ? 0 : 10).h(24).flex_none().gap(6).items_center().text_size(11).cursor_pointer(),
      fold, `${model.projectFolderOn(b.project, model.projectHome(b.project))} · ${model.projectHome(b.project) ?? here()}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openProjectMenu(b.project);
        cx.notify();
      })
      .on_click((_e, cx) => {
        open ? this.folded.add(fold) : this.folded.delete(fold);
        cx.notify();
      })
      .child(chrome("folder").size(12).flex_none().text_color(t.dim))
      .child(div().flex_none().max_w(160).truncate().font_medium().text_color(t.foreground).child(b.project.label))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap()
        .children(counts.length ? counts.map((c, i) => div().flex_none().text_color(c.id === "needs" ? t.blocked : t.dim).child(`${i ? " · " : ""}${c.text}`))
          : [div().flex_none().text_color(t.dim).child("No tasks")]))
      .when(!open, (el) => el.child(chrome("chevron-right").size(11).flex_none().text_color(t.dim)));
  }

  openProjectMenu(project) {
    this.menuFor = `project:${project.id}`;
    openOverlay({ mod: "agent-tower", kind: "popup", width: 250, height: 41, props: { menu: true, projectActs: true, from: this.id, project: project.id } });
  }

  groupHeader(t, g, count, first, onRight) {
    const open = !this.folded.has(this.foldId(g.id));
    return h_flex().id(`at-g-${g.id}`).px(8).mt(first ? 0 : 10).h(24).flex_none().gap(6).items_center().text_size(11).font_medium()
      .cursor_pointer()
      .when(Boolean(onRight), (el) => el.on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        onRight(cx);
      }))
      .hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        open ? this.folded.add(this.foldId(g.id)) : this.folded.delete(this.foldId(g.id));
        cx.notify();
      })
      .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
      .when(count != null, (el) => el.child(div().text_color(t.dim).child(String(count))))
      .child(div().flex_1())
      .when(!open, (el) => el.child(chrome("chevron-right").size(11).flex_none().text_color(t.dim)));
  }

  // While the list scrolls, row tooltips stay quiet (one would keep naming the row that was under the
  // pointer); back 0.7 s after the last wheel step. Redrawn once at the start and once at the end.
  quietTips(cx) {
    this.wheelAt = Date.now();
    if (this.tipsQuiet) return;
    this.tipsQuiet = true;
    cx.notify();
    const wake = (cx) => {
      if (Date.now() - this.wheelAt < 700) return cx.timer.after(700, wake);
      this.tipsQuiet = false;
      cx.notify();
    };
    cx.timer.after(700, wake);
  }

  // Whether a row may show its tooltip: not while the list scrolls, nor while its own menu is open.
  tipFor(key) {
    // Herdr says nothing when a menu closes: its row's tooltip waits ten seconds at most.
    return !this.tipsQuiet && (this.menuFor !== key || Date.now() - (this.menuAt ?? 0) > 10000);
  }

  // A group's fold: Earlier's is the shown area's own ("earlier:<area>"), the others the list's.
  foldId(groupId) {
    return groupId === "earlier" ? `earlier:${this.shownArea()?.id ?? ""}` : groupId;
  }

  // An explicit open or fold wins; else a tree is open while its task is selected or something in
  // it works or waits.
  treeOpen(item) {
    if (this.matchedIn?.has(item.key)) return true;
    if (this.opened.has(item.key)) return true;
    if (this.folded.has(item.key)) return false;
    return item.activeTree.length > 0;
  }

  toggle(key, open) {
    this.opened.delete(key);
    this.folded.delete(key);
    (open ? this.folded : this.opened).add(key);
  }

  // The fold chip of an item with sub-agents; folded, their count in the most urgent one's colour.
  // count: false when the row needs the room for its title (the chevron alone stays).
  fold(t, key, open, members, urgent, count = true) {
    return control(
      div().id(`at-fold-${key}`).h(18).px(3).gap(3).flex().items_center().rounded(4).text_size(11)
        .text_color(open ? t.dim : t[urgent] ?? t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .child(chrome(`chevron-${open ? "down" : "right"}`).size(11).flex_none())
        .when(!open && count, (el) => el.child(String(members))),
      (cx) => {
        this.toggle(key, open);
        cx.notify();
      },
    );
  }

  // The right-hand columns: fold chip (only when some row in the area has one), age and mark the same
  // width on every row, so a machine name, on the rows that print one, ends at the same edge.
  // shortcut: the machine is not a column reserved on every row (62px of a 268px sidebar cut titles
  // to one letter in the sandbox); reserve it if names of different lengths must start aligned too.
  slots(t, view, machine, chip, age, mark, guides = null) {
    return [
      guides,
      // A machine name, or (the title needing the room) the server glyph with the names in its tooltip.
      machine?.glyph ? div().id(machine.id).flex_none().text_color(t.dim).when(!machine.quiet, (el) => el.tooltip(machine.tip)).child(chrome("server").size(11))
        : machine ? div().max_w(56).flex_none().text_right().truncate().text_size(10).text_color(t.dim).child(machine) : null,
      // Below 300px the title needs every pixel: no empty chip column, no minimum age width.
      (view.wide ? view.chipSlot : chip) ? div().min_w(18).flex_none().flex().justify_end().child(chip ?? "") : null,
      div().when(view.wide, (el) => el.min_w(28)).flex_none().text_right().text_size(11).text_color(age?.color ?? t.dim).child(age?.text ?? ""),
      // undefined: the state already stands at the left, so no mark column (the title gets the room).
      mark === undefined ? null : markSlot(t, mark),
    ].filter(Boolean);
  }

  // Printed only when it is not where the area lives.
  machineLabel(view, machine) {
    return (machine ?? null) === view.home ? null : machine ?? here();
  }

  // A row with only a machine beside its name: the machine, if the name still has its room.
  fitName(view, name, machine) {
    const f = model.fitRow(view.listWidth, view.lineWidth, name, { machine: this.machineLabel(view, machine) });
    return f.compact ? { glyph: f.machine, tip: f.machine, id: `at-mg-${name}` } : f.machine;
  }

  // Guides waiting on a lead or the Eye (model.guidesPending): one dim word, the id in its tooltip.
  // No click, no state: built only for a row that has it, so every other row draws as before.
  guidesMark(t, id, pending) {
    return div().id(id).flex_none().text_size(10.5).text_color(t.dim).tooltip(`Guides pending · ${pending}`).child("Guides");
  }

  // What stands at the left of a task row: its state as Herdr marks it. The space's letter said
  // nothing about the task.
  leadIcon(t, item, mark) {
    return rowMark(t, mark);
  }

  // The machines a task runs on other than where the area lives: "mac", or "mac +1".
  machinesLabel(view, item) {
    const others = (item.machines ?? [item.machine]).filter((m) => (m ?? null) !== view.home).map((m) => m ?? here());
    return others.length > 1 ? `${others[0]} +${others.length - 1}` : others[0] ?? null;
  }

  ageOf(t, item, view, stale) {
    const down = view.downOn(item.machine);
    // The model's time for it (same changes; its clock at most a minute older).
    const at = item.changed ?? model.changedAt(item, this.changes);
    if (item.leadGone) return { text: "lead gone", color: t.blocked };
    if (down) return { text: `as of ${clock(down)}` };
    // Its still clock already says quiet: the age alone, in the working colour.
    if (stale) return { text: model.duration(view.now - at), color: t.working };
    return at ? { text: model.duration(view.now - at) } : null;
  }

  // What the row's mark says (model.rowWord): a done lead reads as idle once seen, as Herdr shows it.
  markOf(item, _groupId, view) {
    // The model's word (same inputs; its clock at most a minute older), else worked out here.
    if (item.word !== undefined) return item.word;
    return model.rowWord(item, { listed: view.listed, seen: view.seen, now: view.now, changes: this.changes });
  }

  // A click on a Done row counts as seeing it: a lead without a pane leaves Done. So does a click
  // on a task Working by its workers whose lead is done: its Done stays seen when they stop.
  see(item, groupId) {
    if (!item.lead || (groupId !== "done" && !(groupId === "working" && item.status === "done"))) return;
    setShared(SEEN, { ...(sharedOr(SEEN) ?? {}), [item.lead.address]: this.changes.get(item.lead.address)?.at ?? 0 });
  }

  // The selected item, for the panel mod (see model.nextSelection). Shared, so the docked list
  // and the window agree. clickedTo: the address a click goes to; the click pins the item to the
  // space that address shows (its pane's space, else the space on screen: a peek stays here).
  select(item, clickedTo) {
    const value = model.selectionOf(item, this.wordCtx);
    if (JSON.stringify(value) !== JSON.stringify(shared(SELECTED) ?? null)) setShared(SELECTED, value);
    if (clickedTo !== undefined) {
      // A search result from another area shows that area, so Details follows.
      if (item?.area && !props()?.overlay && item.area !== this.shownArea()?.id) this.switchArea(item.area);
      const space = agents().find((a) => a.address === clickedTo)?.space ?? shownSpace();
      setShared(PIN, item ? { key: item.key, space } : null);
    }
    return value?.key ?? null;
  }

  followSelection(items, focusNow) {
    // Focus moving to the Eye is no task: the selection stays.
    const focus = this.eyeAddresses?.has(focusNow) ? this.lastFocus : focusNow;
    const shown = shownSpace();
    const pin = shared(PIN) ?? null;
    const next = model.nextSelection({ items, selectedKey: shared(SELECTED)?.key ?? null, pin, focus, lastFocus: this.lastFocus, shown, lastShown: this.lastShown });
    this.lastFocus = focus;
    this.lastShown = shown;
    if (JSON.stringify(next.pin) !== JSON.stringify(pin)) setShared(PIN, next.pin);
    return this.select(next.key ? items.find((i) => i.key === next.key) ?? null : null);
  }

  itemRow(t, item, view, groupId) {
    const need = model.needOf(item);
    // A finished lead's own last sentence, when it gave one.
    const said = groupId === "done" && !hidden() ? item.lead.report?.msg?.trim() || null : null;
    const down = view.downOn(item.machine);
    const mark = this.markOf(item, groupId, view);
    const renaming = this.renaming === item.key;
    const title = model.titleOf(item);
    const selected = item.key === view.selectedKey;
    // Earlier is a directory: one 24 px line per task, nothing under it (unless a search matched inside it).
    const compact = groupId === "earlier" && !this.matchedIn?.has(item.key);
    const open = !compact && this.treeOpen(item);
    const members = compact ? 0 : item.tree.length + item.leftOvers.length + item.shells.length;
    // Where it runs stays; the space note gives way to the title (model.fitRow). The fold chip
    // shows no count: "mac +1" beside "› 1" read as the same thing.
    // Where it runs: one form on every row, the server glyph with the machines in its tooltip.
    const machineLabel = this.machinesLabel(view, item);
    const fit = model.fitRow(view.listWidth, view.lineWidth - (!view.wide && members ? 27 : 0) - (machineLabel ? 17 : 0), title, {
      machine: null,
      note: view.notes.get(item.key) ?? model.spaceNote(item),
    });
    const note = fit.note;
    const idle = (mark ?? "idle") === "idle" && !selected;
    // A lead whose agent left (a shell now); a lead whose terminal ended says "lead gone" in its mark.
    const lost = !need && model.noAgent(item, view.now, this.changes);
    const urgent = item.tree.reduce((m, r) => ((RANK[r.status] ?? 0) > (RANK[m] ?? 0) ? r.status : m), null);
    const guides = model.guidesPending(item.lead);
    const line = h_flex().h(20).gap(9).items_center()
      .child(this.leadIcon(t, item, mark))
      .child(renaming
        ? h_flex().id("at-rename").flex_1().min_w(0).h(22).px(6).rounded(5).border_1().border_color(t.accent).bg(t.background)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => cx.stop_propagation())
          .child(Input.new(this.renameInput).flex_1().h_full().text_size(13).text_color(t.foreground))
        : h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().id(`at-title-${item.key}`).min_w(0).truncate().text_color(idle ? t.muted : t.foreground)
            // A title the row can't hold whole is named whole on hover (estimate, 7px a character).
            .when(this.tipFor(item.key) && 7 * [...title].length > view.lineWidth - (machineLabel ? 17 : 0), (el) => el.tooltip(title))
            .child(title))
          // The note gives way first: it shrinks twenty times faster than the title.
          .when(Boolean(note), (el) => el.child(div().min_w(0).max_w(90).flex_shrink(20).truncate().text_color(t.dim).child(`· ${note}`))))
      .when(!renaming, (el) => el.children(this.slots(t, view, machineLabel ? { glyph: machineLabel, tip: item.machines.map((x) => x ?? here()).join(", "), id: `at-mg-${item.key}`, quiet: !this.tipFor(item.key) } : null,
        members ? this.fold(t, item.key, open, members, urgent, false) : null,
        this.ageOf(t, item, view, mark === "stale"), undefined, guides ? this.guidesMark(t, `at-guides-${item.key}`, guides) : null)));
    // No tooltip: it covered the next row's wait line; the row names the machines, Details the rest.
    const row = v_flex().id(`at-item-${item.key}`).px(8).py(compact ? 2 : 5).flex_none().rounded(8).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(Boolean(down), (el) => el.opacity(0.6))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menuFor = item.key;
        this.menuAt = Date.now();
        this.openItemMenu([item], item.key, cx);
      })
      // A task row selects its task and opens its lead; its lead and
      // worker rows open their own. Folding is the chevron's alone.
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.enterRow(item, groupId);
        // The first click shows Details too, where the layout has it hidden.
        if (find(layout(), "tower-detail")?.hidden) run("layout.show", { id: "tower-detail" });
        cx.notify();
      })
      .child(line)
      // A lead whose program ended (a shell took its place) is not quietly idle.
      .when(lost, (el) => el.child(div().pl(27).pr(22).pt(1).truncate().text_size(11.5).line_height("15px").text_color(t.blocked).child("lead ended")))
      // The kind in red, the agent's own words after it, at most two lines.
      .when(Boolean(need), (el) => el.child(this.waitLine(t, `at-need-${item.key}`, need, view)))
      .when(Boolean(said), (el) => el.child(div().pl(27).pr(22).pt(1).truncate().text_size(11.5).line_height("15px").text_color(t.muted).child(said)));
    if (!open) return [row];
    // A search that matched inside the task opens its folds too.
    const drawn = model.displayRows(item, (k) => this.opened.has(k) || Boolean(this.matchedIn?.has(item.key)));
    return [
      row,
      ...(item.leadGone ? [] : [this.subRow(t, { t: item.lead, lines: [drawn.length ? "├" : "└"], status: item.leadWord ?? item.status }, view, item, "Lead")]),
      ...drawn.map((r) => (r.fold ? this.foldRow(t, item, r) : this.subRow(t, r, view, item))),
      // Its shells without a tab (started with hc run): reached from here only. An empty line box
      // lines their icons up with the top-level workers', with no tree line drawn.
      ...item.shells.map((k) => this.subRow(t, { t: k, lines: [""], word: "shell" }, view, item, k.name || k.program?.name || k.address)),
      // Agents whose starter is gone, that name this item's space: one folded line after its
      // real workers; open, their rows.
      ...(item.leftOvers.length ? this.leftOverRows(t, item, view) : []),
    ];
  }

  // Two or more quiet rows under one parent: one line in Herdr's words, "2 done · 10 idle".
  foldRow(t, item, r) {
    return control(h_flex().id(`at-fold-${r.key}`).pl(39).pr(8).h(26).flex_none().rounded(8).items_center()
      .text_size(12).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .children(r.lines.map((l) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6))))
      .child(chrome(`chevron-${r.open ? "down" : "right"}`).size(11).flex_none().mr(5))
      .child(model.quietWords(r.rows)),
    (cx) => {
      r.open ? this.opened.delete(r.key) : this.opened.add(r.key);
      cx.notify();
    });
  }

  // A left-over agent: the sub-row look, its program icon, name, machine when not home, age. A click
  // peeks at it like any agent without a pane.
  // "N left over", folded by default (this.opened holds "<item key>:left" when open).
  leftOverRows(t, item, view) {
    const key = `${item.key}:left`;
    const open = this.opened.has(key);
    const n = item.leftOvers.length;
    const line = this.tip(h_flex().id(`at-leftover-${item.key}`).pl(39).pr(8).h(26).flex_none().gap(5).rounded(8).items_center()
      .text_size(11.5).text_color(t.dim).cursor_pointer(), key, "Their starter has ended")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openItemMenu(item.leftOvers, key, cx, true, item.key);
      })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        open ? this.opened.delete(key) : this.opened.add(key);
        cx.notify();
      })
      .child(chrome(`chevron-${open ? "down" : "right"}`).size(11).flex_none())
      .child(`${n} agent${n === 1 ? "" : "s"} left over`);
    return [line, ...(open ? item.leftOvers.map((l) => this.leftRow(t, l, view, true)) : [])];
  }

  // A left-over agent: its program icon and name, the machine when not home; no age (it would
  // only say when Tower noticed it). Nested under an item at the worker inset; in the Left over
  // group at the item inset, the icon in an 18px box so names start with the titles.
  leftRow(t, li, view, nested = false) {
    const k = li.lead;
    const pic = programIcon(k.program, 14, t.foreground);
    const name = k.name || k.template || k.program?.name || model.memberName(li);
    return control(
      h_flex().id(`at-left-${k.address}`).when(nested, (el) => el.pl(39).gap(8)).when(!nested, (el) => el.pl(8).gap(9))
        .pr(8).h(26).flex_none().rounded(8).items_center().text_size(12.5)
        .hover((s) => s.bg(t.hover))
        .when(Boolean(view.downOn(li.machine)), (el) => el.opacity(0.6))
        .when(nested && Boolean(pic), (el) => el.child(pic))
        .when(!nested, (el) => el.child(h_flex().size(18).flex_none().items_center().justify_center().when(Boolean(pic), (el) => el.child(pic))))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(name))
        .children(this.slots(t, view, this.fitName(view, name, li.machine), null, null, null)),
      () => this.go(k.address),
    );
  }

  // Rows that read exactly alike: one row with "×N"; open, one line per member.
  dupRows(t, e, view, groupId) {
    const open = this.opened.has(e.key);
    const first = e.members[0];
    const marks = e.members.map((m) => this.markOf(m, groupId, view));
    const mark = marks.reduce((m, x) => ((RANK[x] ?? 0) > (RANK[m] ?? 0) ? x : m), null);
    const newest = e.members[0]; // groupItems sorts newest first
    const row = this.tip(h_flex().id(`at-dup-${e.key}`).px(8).h(30).flex_none().gap(9).items_center().rounded(8).cursor_pointer(),
      e.key, [e.title, first.space?.name, first.machine ?? here(), `${e.members.length} alike`].filter(Boolean).join(" · "))
      .hover((s) => s.bg(t.hover))
      .when(Boolean(view.downOn(first.machine)), (el) => el.opacity(0.6))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openItemMenu(e.members, e.key, cx);
      })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.enterRow(newest, groupId);
        cx.notify();
      })
      .child(this.leadIcon(t, first, mark))
      .child(h_flex().flex_1().min_w(0).gap(5).items_center()
        .child(div().min_w(0).truncate().text_color((mark ?? "idle") === "idle" ? t.muted : t.foreground).child(e.title))
        .child(div().flex_none().text_color(t.dim).child(`×${e.members.length}`))
        .child(div().flex_1()))
      .children(this.slots(t, view, this.fitName(view, e.title, first.machine),
        control(div().id(`at-dupfold-${e.key}`).h(18).px(3).flex().items_center().rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .child(chrome(`chevron-${open ? "down" : "right"}`).size(11)), (cx) => {
          this.toggle(e.key, open);
          cx.notify();
        }),
        this.ageOf(t, newest, view, mark === "stale"), undefined));
    if (!open) return [row];
    return [row, ...e.members.map((m, i) => {
      const at = this.ageOf(t, m, view, marks[i] === "stale");
      return h_flex().id(`at-member-${m.key}`).pl(39).pr(8).h(26).flex_none().gap(9).rounded(8).items_center().text_size(12.5).cursor_pointer()
        .when(m.key === view.selectedKey, (el) => el.bg(t.raised))
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.openItemMenu([m], m.key, cx);
        })
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.enterRow(m, groupId);
          if (find(layout(), "tower-detail")?.hidden) run("layout.show", { id: "tower-detail" });
          cx.notify();
        })
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(model.memberName(m)))
        .child(div().min_w(28).flex_none().text_right().text_size(11).text_color(at?.color ?? t.dim).child(at?.text ?? ""))
        .child(markSlot(t, marks[i]));
    })];
  }

  // Done shows DONE_SHOWN rows, then "N more" (a backstop: Done empties by itself).
  moreRow(t, hidden) {
    return control(
      h_flex().id("at-done-more").pl(39).pr(8).h(26).flex_none().items_center().rounded(8).text_size(12).text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .child(hidden ? `${hidden} more` : "Show fewer"),
      (cx) => {
        this.folded.has("done-more") ? this.folded.delete("done-more") : this.folded.add("done-more");
        cx.notify();
      },
    );
  }

  // A lead, worker or shell row (r.word in place of the status mark); a click opens that terminal
  // (and keeps its task selected).
  subRow(t, r, view, item, label = null) {
    const k = r.t;
    const pic = programIcon(k.program, 14, t.foreground);
    // Lit when shown (a peek wins over the pane behind it), only under the selected task.
    const peeked = shared(PEEKED);
    const on = (peeked ? k.address === peeked : k.address === view.focusedAgent || k.address === view.shownAgent) && item.key === view.selectedKey;
    // A worker names its machine when it is not where the area lives; the lead always names it.
    const where = label === "Lead" ? model.machineOf(k.address) ?? here() : this.machineLabel(view, model.machineOf(k.address));
    const marked = Boolean(this.matchedMembers?.has(k.address));
    return control(
      h_flex().id(`at-sub-${k.address}`)
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.openAgentMenu(k.address);
        })
        .pl(39).pr(8).h(26).flex_none().rounded(8).items_center().text_size(12.5)
        .when(on, (el) => el.bg(t.raised))
        // A search match in this member.
        .when(marked, (el) => el.bg(t.accent + "24"))
        .hover((s) => s.bg(t.hover))
        .when(Boolean(view.downOn(model.machineOf(k.address))), (el) => el.opacity(0.6))
        .children(r.lines.map((l) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
          .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
          .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6))))
        .when(Boolean(pic), (el) => el.child(pic.mr(8)))
        .child(div().flex_1().min_w(0).truncate().text_color(on || marked ? t.foreground : t.muted).child(label ?? (k.name || k.template || k.program?.name || k.address)))
        // A worker says where it runs when that is not where the area lives (the lead row says it in words).
        .when(Boolean(where), (el) => el.child(div().max_w(72).flex_none().ml(6).mr(5).truncate().text_size(10.5).text_color(t.dim).child(where)))
        .child(r.word ? div().flex_none().text_size(11).text_color(t.dim).child(r.word) : markSlot(t, r.status)),
      () => {
        this.select(item, k.address);
        this.go(k.address);
      },
    );
  }

  pendingRow(t, p) {
    return h_flex().id(`at-pending-${p.id}`).px(8).h(30).flex_none().gap(9).items_center().rounded(8)
      .child(h_flex().size(18).flex_none().items_center().justify_center().child(statusMark(t, "working")))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(p.words))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Starting…"))
      .child(markSlot(t, undefined));
  }

  selectSpace(space) {
    run("space.select", { id: space.id });
    this.dismiss();
  }

  shellRow(t, space, view) {
    return h_flex().id(`at-shell-${space.id}`).px(8).h(30).flex_none().gap(9).items_center().rounded(8).cursor_pointer()
      .when(space.active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(Boolean(view.downOn(space.machine)), (el) => el.opacity(0.6))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menuFor = `at-shell-${space.id}`;
        cx.notify();
        openOverlay({ mod: "agent-tower", kind: "popup", width: 250, height: 10 + 2 * 31 + 9, props: { menu: true, from: this.id, keys: [], space: space.id, shellSpace: true } });
      })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.selectSpace(space);
      })
      .child(spaceIcon(t))
      .child(div().flex_1().min_w(0).truncate().text_color(space.active ? t.foreground : t.muted).child(space.name))
      .children(this.slots(t, view, this.fitName(view, space.name, space.machine), null, null, null));
  }

  // The spaces mod's test for a machine that was rebuilt or replaced.
  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  // The spaces mod's Connect: forget the old machine and add the new one under the same name.
  reconnect(machine, cx) {
    const name = machine.name;
    if (model.held(this.reconnecting[name]?.busy, 10 * 60000)) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    const mine = (state.busy = Date.now());
    state.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
        }
        const args = ["machine", "add", ...(machine.via ? ["--via", machine.target] : [machine.target]), "--name", name];
        if (machine.session) args.push("--session", machine.session);
        await ask(args);
        if (state.busy === mine) delete this.reconnecting[name];
      } catch (e) {
        if (state.busy === mine) Object.assign(state, { error: String(e.message ?? e), busy: null });
      }
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // Herdr's machine line, only for machines this area uses and only while one is not connected.
  machineLines(t, onArea, rail) {
    const lines = this.reach.filter((m) => m.name && (!m.reachable || this.reconnecting[m.name]) && onArea(m.name)).map((m) => {
      const machine = this.listedMachines.find((k) => k.name === m.name) ?? this.reconnecting[m.name]?.machine;
      const repair = this.reconnecting[m.name];
      const rebuilt = this.rebuilt(machine) || Boolean(repair);
      const login = machine?.state === "needs_login" ? `hc machine login ${m.name}` : null;
      const word = rebuilt ? repair?.error || "rebuilt" : login ? "needs login" : `unreachable since ${clock(m.since)}`;
      const icon = chrome("server").size(13).flex_none();
      if (rail) {
        return h_flex().id(`at-machine-${m.name}`).w(32).h(26).flex_none().justify_center().items_center().rounded(6).text_color(t.dim)
          .tooltip(login ? `${m.name} needs a login: run ${login}` : `${m.name} · ${word}`)
          .child(div().relative().child(icon).child(div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(t.dim)));
      }
      return h_flex().id(`at-machine-${m.name}`).h(26).flex_none().px(8).gap(7).items_center().text_size(11).text_color(t.dim)
        .child(icon)
        .child(div().flex_1().min_w(0).truncate().child(m.name))
        .child(div().flex_none().max_w(140).truncate().child(word))
        .when(Boolean(login), (el) => el.child(div().id(`at-login-${m.name}`).flex_none().px(5).py(2).rounded(4)
          .text_color(t.foreground).bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
          .tooltip(login)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            cx.write_to_clipboard(login);
            this.copiedLogin = login;
            cx.notify();
          })
          .child(this.copiedLogin === login ? "Copied" : "Copy")))
        .when(rebuilt && Boolean(machine), (el) => el.child(div().id(`at-connect-${m.name}`).flex_none()
          .text_color(repair?.error ? t.blocked : t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.reconnect(machine, cx);
          })
          .child(model.held(repair?.busy, 10 * 60000) ? "Connecting…" : "Connect")))
        .child(div().size(6).rounded(3).flex_none().bg(t.dim));
    });
    if (!lines.length) return null;
    return v_flex().flex_none().py(4).border_t(1).border_color(t.border).when(rail, (el) => el.items_center()).px(rail ? 0 : 8).children(lines);
  }

  // The rail: one 26px cell per row, the mark as a badge, the title in the tooltip.
  railCell(t, id, content, mark, tip, onClick, onRight) {
    const badge = BADGE[mark];
    return this.tip(h_flex().id(id).w(32).h(26).flex_none().justify_center().items_center().rounded(6).cursor_pointer(), id, tip)
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(Boolean(onRight), (el) => el.on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        onRight(cx);
      }))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(div().relative().child(content)
        .when(Boolean(badge), (el) => el.child(div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(t[badge]))));
  }

  railRows(t, sections, shells, view) {
    const eye = this.eye;
    // The Eye first: a click goes to it, or (not running) starts it; its badge sits where the
    // tiles' badges sit.
    const starting = this.eyeStarting();
    const cells = !eye && !this.eyeAllowed() ? [] : [this.railCell(t, "at-rail-eye",
      h_flex().size(18).items_center().justify_center().when(starting, (el) => el.opacity(0.5)).child(eyeIcon(16, eye ? t.foreground : t.dim)),
      eye ? (model.eyeWaiting(eye, view.listed) ? "blocked" : model.leadStatus(eye, view.listed)) : null,
      eye ? "Eye" : starting ? "Starting the Eye…" : "Start the Eye",
      (cx) => (eye ? this.go(eye.address) : starting ? null : this.startEye(cx)),
      eye ? (cx) => {
        this.menuFor = "at-rail-eye";
        cx.notify();
        this.openEyeMenu(eye);
      } : null)];
    for (const { g, entries } of sections) {
      if (g.id === "earlier" && this.folded.has(this.foldId("earlier"))) continue;
      cells.push(div().w(20).h(1).my(4).flex_none().bg(t.border));
      for (const e of entries) {
        const item = e.dup ? e.members[0] : e;
        const mark = this.markOf(item, g.id, view);
        const tip = e.dup ? `${e.title} ×${e.members.length}` : model.titleOf(item);
        // The item keeps its tile; a wait shows as the same red badge as the Eye's.
        // The rail has no lead row to open: a click selects the task and opens its lead.
        cells.push(this.railCell(t, `at-rail-${e.key}`, this.leadIcon(t, item, mark), undefined, tip, () => {
          this.enterRow(item, g.id);
        }, (cx) => this.openItemMenu(e.dup ? e.members : [item], `at-rail-${e.key}`, cx)));
      }
    }
    if (shells.length && cells.length) cells.push(div().w(20).h(1).my(4).flex_none().bg(t.border));
    for (const s of shells) {
      cells.push(this.railCell(t, `at-rail-${s.id}`, spaceIcon(t), null, s.name, () => this.selectSpace(s), (cx) => {
        this.menuFor = `at-rail-${s.id}`;
        cx.notify();
        openSpaceMenu(s.id);
      }));
    }
    return cells;
  }

  // The list is timed for the perf log; the small copies are not.
  render(cx) {
    const p = props();
    const kind = p?.menu || p?.peekBar || p?.paneHead || gone(p) || p?.textHidden || isToast() ? null : "list";
    return inFrame(kind ?? "other", () => (kind ? timedRender(kind, () => this.draw(cx)) : this.draw(cx)));
  }

  draw(cx) {
    const t = theme();
    // The settings were read again by the list: this copy reads them too, quietly.
    const configAt = shared(CONFIG_AT) ?? 0;
    if (configAt !== (this.configAt ??= configAt)) {
      this.configAt = configAt;
      cx.spawn(async (cx) => {
        this.config = await loadConfig(true);
        cx.notify();
      });
    }
    if (isToast()) {
      // A broken toast would hide every notification: draw a plain one if anything throws.
      try {
        return this.renderToast(t);
      } catch {
        return div().size_full().px(18).flex().items_center().bg(t.popover).text_color(t.foreground).child(String(props()?.title ?? ""));
      }
    }
    if (props()?.menu) return this.renderMenu(t);
    if (props()?.peekBar) return this.renderPeekBar(t);
    if (props()?.paneHead) return this.renderPaneHead(t);
    if (gone(props())) return div().size_full().bg(t.background);
    if (props()?.textHidden) return div().size_full().flex().items_center().justify_center().bg(t.background).text_color(t.dim).child("Text hidden");
    this.takeRequest(cx);
    mark();
    if (!props()?.overlay) {
      // A layout file from before the views were cut: its bar above the centre hides, its centre
      // shows the terminals, not the stage; once per copy (Herdr's start, a layout switch).
      if (!this.placed) {
        this.placed = true;
        if (find(layout(), "tower-viewbar") && !find(layout(), "tower-viewbar").hidden) run("layout.hide", { id: "tower-viewbar" });
        const stack = find(layout(), "work-view");
        if (stack && stack.active === "tower-stage" && find(stack, "main")) run("layout.select", { stack: "work-view", child: "main" });
        if (find(layout(), "sidebar")?.hidden) run("layout.show", { id: "sidebar" });
      }
      // Folds and opened rows, as they are now, for the next copy.
      const folds = JSON.stringify({ folded: [...this.folded], opened: [...this.opened], earlierShown: true });
      if (folds !== this.savedFolds) {
        this.savedFolds = folds;
        setShared(FOLDS, JSON.parse(folds));
      }
      this.nameKeptTabs();
      this.noteLayout();
      // The shared area is the one shown: a search result or a toast in another area moves it.
      const want = shared(AREA);
      if (want && want !== this.area && this.config.areas.some((a) => a.id === want)) this.switchArea(want);
    }
    mark();
    const now = Date.now();
    const terms = terminals();
    const agentList = agents();
    const listed = new Map(agentList.map((a) => [a.address, a.status]));
    const spaceList = spaces();
    mark();
    // "New space" made a space: its first terminal leads a task from birth (adopt.js), once it shows.
    if (this.born) {
      const b = now - this.born.at < 60000 ? adopt.bornSpace(this.born, spaceList, terms) : null;
      if (b || now - this.born.at >= 60000) this.born = null;
      if (b) this.label(cx, b.address, adopt.birthLabels(b.space, this.shownArea().id), "The new space could not become a task");
    }
    // Changes tracked now too (the tick's notify is not allowed here).
    this.track(terms, now, null);
    mark();
    const seen = sharedOr(SEEN) ?? {};
    const unseen = new Set(model.forgettable(Object.keys(seen), terms, this.reach));
    if (unseen.size) setShared(SEEN, Object.fromEntries(Object.entries(seen).filter(([a]) => !unseen.has(a))));
    const downSince = new Map(this.reach.filter((m) => !m.reachable).map((m) => [m.name, m.since]));
    const f = focused();
    mark();

    const config = this.config;
    // The shown area's Eye (no Eye is ever a work item): its own row, chip, rail cell and start.
    this.eye = model.findEye(terms, this.shownArea()?.id, config);
    this.eyeAddresses = new Set(terms.filter((x) => model.isEye(x)).map((x) => x.address));
    // A starting Eye with no agent yet: draw again when its 20 s are up (no event would).
    if (this.eye && model.eyeAgent(this.eye, now, this.changes) === "starting" && this.eyeRecheck !== this.eye.address) {
      this.eyeRecheck = this.eye.address;
      cx.timer.after(model.NO_AGENT_MS + 500, (cx) => cx.notify());
    }
    // The one model the list draws from (model.taskModel).
    const m = modelOnce({ terms, listed, spaces: spaceList, config, changes: this.changes, changesVersion: this.changesVersion, seen, now,
      titles: sharedOr(TITLES) ?? {}, reach: this.reach, eye: this.eye }, (this.modelMemo ??= {}), "bookkeeping");
    const allItems = m.all;
    const composeTo = model.composeMode(this.chosen, Boolean(this.eye));
    if (composeTo !== this.composeTo) {
      this.composeTo = composeTo;
      if (this.composing) cx.timer.after(0, () => (composeTo === "eye" ? this.eyeInput : this.input).focus());
    }
    if (m.titles) setShared(TITLES, m.titles);
    this.items = allItems;
    this.pending = this.pending.filter((p) => !allItems.some((i) => i.taskId === p.id));
    // Left-over agents never count as work: they hang off their space's item or sit in Left over.
    const { items: workList, loose } = m;
    const areaOfItem = (item) => item.area;
    const needCounts = model.areaNeeds(workList, areaOfItem);
    // A waiting Eye adds 1 to its area's red count.
    for (const [a, n] of model.eyeNeeds(terms, config, listed)) needCounts.set(a, (needCounts.get(a) ?? 0) + n);

    const shownArea = this.shownArea();
    const area = shownArea?.id;
    // Words typed to one area's Eye never go to another's: each area keeps its own.
    if (this.composeArea !== area) {
      if (this.composeArea != null) {
        this.eyeDrafts[this.composeArea] = this.eyeInput.value();
        this.eyeInput.set_value(this.eyeDrafts[area] ?? "");
        this.chosen = null;
        this.inProject = null;
      }
      this.composeArea = area;
    }
    // Published on load and on every switch; the window keeps its own area and does not publish.
    // Not before the settings are read: the built-in areas would overwrite the shared one.
    if (!props()?.overlay && this.configLoaded && area && shared(AREA) !== area) setShared(AREA, area);
    // What finished unseen in the other areas since you last left them (the experiment's signal).
    const news = model.areaNews(workList, { shown: area, areaOfItem, left: sharedOr(AREA_LEFT) ?? {}, listed, seen, now, changes: this.changes });
    mark();
    const items = workList.filter((i) => areaOfItem(i) === area);
    const leftHere = loose.filter((i) => areaOfItem(i) === area);
    const pending = this.pending.filter((p) => p.area === area);
    // A started task's space shows as its "Starting…" row until its lead is labelled.
    // The spaces with only shells depend on what the model does (terms, spaces): kept with it.
    const shells = (m.shells ??= model.shellSpaces(spaceList, terms))
      .filter((s) => model.areaOf(config, s.machine, null) === area && !this.pending.some((p) => model.isPendingSpace(p, s)));
    if (this.renaming && !items.some((i) => i.key === this.renaming)) this.renaming = null;

    const home = model.homeMachine(shownArea);
    const view = {
      now,
      home,
      downOn: (machine) => (machine ? downSince.get(machine) ?? null : null),
      focusedAgent: agentList.find((a) => a.focused)?.address ?? f?.terminal ?? null,
      shownAgent: f?.agent ?? null,
      listed,
      seen,
    };
    this.wordCtx = { listed, seen, now, changes: this.changes };
    const started = this.selectNew ? allItems.find((i) => i.taskId === this.selectNew) : null;
    if (started) {
      this.selectNew = null;
      setShared(PIN, { key: started.key, space: null });
      this.select(started);
      const lead = leadOf(started);
      if (lead && hasPane(lead)) run("pane.focus", { terminal: lead });
    }
    view.selectedKey = this.followSelection(allItems, view.focusedAgent);
    mark();
    if (!props()?.overlay) {
      this.arrive(allItems);
      this.takeAct(allItems, cx);
      this.toastWaits(m.items);
      this.composeFromMenu(cx);
      if (shared(COMPOSE_CLOSE)) {
        setShared(COMPOSE_CLOSE, null);
        if (this.composing) this.closeComposer(cx);
      }
    }
    mark("groups");

    // An area with projects: Pinned and Needs you at the top, then each project's row with its tasks
    // under it, then the other loose groups as before. A project task that needs you is raised into
    // Needs you with its project's label as its note, and goes back under its project once it no
    // longer does; its project row counts it all along. Without projects nothing of this runs.
    const projects = model.areaProjects(config, area);
    const split = projects.length ? model.byProject(items, projects) : null;
    const inBlock = (p) => Boolean(split && p.project && projects.some((x) => x.id === p.project));
    const loosePending = split ? pending.filter((p) => !inBlock(p)) : pending;
    const raised = split ? split.projects.flatMap((b) => b.items.filter((i) => i.state === "needs").map((i) => [i, b.project.label])) : [];
    const groups = model.groupItems(split ? [...split.loose, ...raised.map((r) => r[0])] : items, this.changes, now, listed, seen);
    if (loosePending.length && !groups.some((g) => g.id === "working")) {
      const after = groups.findIndex((g) => g.id === "idle" || g.id === "earlier");
      groups.splice(after < 0 ? groups.length : after, 0, { id: "working", label: "Working", status: "working", items: [] });
    }
    const sections = groups.map((g) => ({ g, entries: model.mergeIdentical(g.id, g.items) }));
    const blocks = split ? split.projects.map((b) => ({ ...b, pending: pending.filter((p) => p.project === b.project.id),
      sections: model.groupItems(b.items.filter((i) => i.state !== "needs"), this.changes, now, listed, seen)
        .map((g) => ({ g, entries: model.mergeIdentical(g.id, g.items) })) })) : [];
    const head = blocks.length ? sections.filter((x) => x.g.id === "pinned" || x.g.id === "needs") : [];
    // What the list draws, in order: groups ({g, entries}) and, with projects, project blocks between them.
    const order = blocks.length ? [...head, ...blocks, ...sections.filter((x) => !head.includes(x))] : sections;
    const every = blocks.length ? order.flatMap((x) => x.sections ?? [x]) : sections;
    view.notes = model.repeatNotes(every.flatMap((s) => s.entries));
    for (const [i, label] of raised) if (!view.notes.has(i.key)) view.notes.set(i.key, label);
    view.chipSlot = every.some((s) => s.entries.some((e) => e.dup || e.tree.length || e.leftOvers.length));
    // The list's width (the window is 320px), and what a row's line has left for its title and
    // extras after the tile, age, mark, paddings and gaps (and the chip column when there is one).
    view.listWidth = props()?.overlay ? 320 : find(layout(), "sidebar")?.size?.px ?? Infinity;
    this.listWidthNow = view.listWidth;
    view.wide = view.listWidth >= model.NARROW_LIST;
    view.lineWidth = view.wide ? view.listWidth - 125 - (view.chipSlot ? 27 : 0) : view.listWidth - 117;
    const onArea = (name) => model.areaOf(config, name, null) === area
      || items.some((i) => i.machine === name) || shells.some((s) => s.machine === name);

    const root = v_flex()
      .id("at-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.h)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.renaming) this.endRename(cx);
        else if (this.searching) this.closeSearch(cx);
        else if (this.composing && !props()?.overlay) this.closeComposer(cx);
        else this.dismiss();
      });

    mark("rows");
    if (narrow()) {
      const down = this.machineLines(t, onArea, true);
      return root
        .child(v_flex().id("at-list").flex_1().min_h(0).pt(6).pb(6).items_center().overflow_y_scrollbar()
          .children(this.railRows(t, every, shells, view)))
        .when(Boolean(down), (el) => el.child(down));
    }

    const rows = [];
    let selectedRow = -1;
    const query = this.searching ? this.searchInput.value().trim() : "";
    const found = query ? model.searchItems([...workList, ...loose], query, here()) : null;
    this.matchedIn = new Set((found ?? []).filter((r) => r.inMember).map((r) => r.item.key));
    this.matchedMembers = new Set((found ?? []).flatMap((r) => [...r.members]));
    if (found) {
      // A result from another area says which.
      for (const { item } of found) {
        const ar = areaOfItem(item);
        if (ar !== area) view.notes.set(item.key, this.config.areas.find((a) => a.id === ar)?.label ?? ar);
      }
      // It counts tasks; a match in a worker is marked on that worker's row.
      rows.push(this.groupHeader(t, { id: "results", label: found.length ? (found.length === 1 ? "1 task" : `${found.length} tasks`) : "Nothing found", status: null }, null, true));
      for (const { item } of found) {
        if (item.key === view.selectedKey) selectedRow = rows.length;
        const g = model.groupItems([item], this.changes, now, listed, seen)[0]?.id ?? "idle";
        rows.push(...(item.leftOver ? [this.leftRow(t, item, view)] : this.itemRow(t, item, view, g)));
        mark();
      }
    }
    let earlierAt = -1;
    for (const part of found ? [] : order) {
      if (part.project) {
        const b = part;
        rows.push(this.projectRow(t, b, rows.length === 0));
        if (this.folded.has(`project:${b.project.id}`)) continue;
        rows.push(...b.pending.map((p) => this.pendingRow(t, p)));
        for (const { g, entries } of b.sections) {
          for (const e of entries) {
            if (e.key === view.selectedKey) selectedRow = rows.length;
            rows.push(...(e.dup ? this.dupRows(t, e, view, g.id) : this.itemRow(t, e, view, g.id)));
            mark();
          }
        }
        continue;
      }
      const { g, entries } = part;
      const extra = g.id === "working" ? loosePending : [];
      if (g.id === "earlier" && !this.folded.has(this.foldId("earlier"))) earlierAt = rows.length;
      // Idle, Earlier and Done: a right-click ends the whole group, after one question.
      rows.push(this.groupHeader(t, g, g.items.length + extra.length, rows.length === 0,
        ENDS_GROUP.has(g.id) ? (cx) => {
          const ends = g.items.filter(endsInGroup);
          if (ends.length) this.openItemMenu(ends, `group:${g.id}`, cx, false, null, false, true);
        } : null));
      if (this.folded.has(this.foldId(g.id))) continue;
      rows.push(...extra.map((p) => this.pendingRow(t, p)));
      const cut = g.id === "done" && entries.length > DONE_SHOWN;
      const shown = cut && this.folded.has("done-more") ? entries.slice(0, DONE_SHOWN) : entries;
      for (const e of shown) {
        if (e.key === view.selectedKey) selectedRow = rows.length;
        rows.push(...(e.dup ? this.dupRows(t, e, view, g.id) : this.itemRow(t, e, view, g.id)));
        mark();
      }
      if (cut) rows.push(this.moreRow(t, this.folded.has("done-more") ? entries.length - DONE_SHOWN : 0));
    }
    // One or two spaces with only shells: plain rows at the bottom; a group with its fold from three.
    if (shells.length >= 3 && !found) {
      rows.push(this.groupHeader(t, { id: "spaces", label: "Spaces", status: null }, shells.length, rows.length === 0));
      if (!this.folded.has("spaces")) rows.push(...shells.map((s) => this.shellRow(t, s, view)));
    }
    if (leftHere.length && !found) {
      rows.push(this.groupHeader(t, { id: "leftover", label: "Left over", status: null }, leftHere.length, rows.length === 0,
        (cx) => this.openItemMenu(leftHere, "leftover", cx, true)));
      if (!this.folded.has("leftover")) rows.push(...leftHere.map((i) => this.leftRow(t, i, view)));
    }
    if (shells.length && shells.length < 3 && !found) rows.push(div().h(10).flex_none(), ...shells.map((s) => this.shellRow(t, s, view)));
    mark("drawing");

    // The selected row stays in view when the selection changes or the card beside it resizes.
    const scrollFor = `${view.selectedKey}|${find(layout(), "tower-detail")?.size?.px ?? ""}`;
    // An open Earlier has its own scroll area under its header, which stays put while it scrolls;
    // what comes before it scrolls apart, at most a little over half the height.
    const apart = earlierAt >= 0;
    if (selectedRow >= 0 && scrollFor !== this.scrolledFor) {
      if (apart && selectedRow > earlierAt) this.scrollEarlier.scroll_to_item(selectedRow - earlierAt - 1);
      else this.scroll.scroll_to_item(selectedRow);
    }
    this.scrolledFor = scrollFor;

    mark();
    const down = this.machineLines(t, onArea, false);
    mark();
    return root
      // The Eye covers every area: its row sits above the area row, the composer under the plus.
      .when(Boolean(this.eye), (el) => el.child(div().flex_none().pl(8).pr(14).pb(4).child(this.eyeRow(t, view))))
      .child(this.topRow(t, needCounts, news, now))
      .when(this.composing, (el) => el.child(this.composer(t, area, listed)))
      .when(this.searching, (el) => el.child(this.searchRow(t)))
      .when(!apart, (el) => el.child(v_flex().id("at-list").flex_1().min_h(0).pl(8).pr(14).pb(8).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        .on_scroll_wheel((_e, cx) => this.quietTips(cx))
        .when(!items.length && !pending.length && !this.composing && !blocks.length, (el) => el.child(div().px(8).pt(4).pb(4).text_size(12).text_color(t.dim)
          .child("No tasks")))
        .children(rows)))
      .when(apart, (el) => el
        .child(v_flex().id("at-list").flex_none().max_h("55%").min_h(0).pl(8).pr(14).overflow_y_scroll().track_scroll(this.scroll)
          .on_scroll_wheel((_e, cx) => this.quietTips(cx))
          .children(rows.slice(0, earlierAt)))
        .child(div().flex_none().pl(8).pr(14).child(rows[earlierAt]))
        .child(v_flex().id("at-earlier").flex_1().min_h(0).pl(8).pr(14).pb(8).overflow_y_scrollbar().mode("always").track_scroll(this.scrollEarlier)
          .on_scroll_wheel((_e, cx) => this.quietTips(cx))
          .children(rows.slice(earlierAt + 1))))
      .when(Boolean(down), (el) => el.child(down));
  }

  // Every second in each list copy, drawn or not: changes get their time.
  trackTick(cx, redraw = true) {
    const now = Date.now();
    const terms = terminals();
    this.track(terms, now, redraw ? cx : null);
    this.findRestarts(cx, terms, now);
  }

  // Restart lead: the conversation each lead that ended left, asked once per quit on its machine
  // (read.py's lead_session).
  findRestarts(cx, terms, now) {
    for (const t of terms) {
      if (t.state !== "live" || t.labels?.["task.role"] !== "lead") continue;
      const start = model.restartable({ taskId: t.labels["task.id"], lead: t }, now, this.changes, this.config ?? liveConfig);
      const key = start && model.restartKey(t, this.changes);
      const had = key ? restartFound.get(key) : null;
      if (!key || (had !== undefined && !(had?.asking && now - had.asking > RESTART_WAIT_MS))) continue;
      restartFound.set(key, { asking: now });
      cx.spawn(async (cx) => {
        restartFound.set(key, await this.lookUpRestart(t, start, now).catch(() => null));
        cx.notify();
      });
    }
  }

  // Restart lead's lookup: when hc's core saw the agent end (its status_ms there: Tower may have seen it
  // late), the last exit line of its program in the lead's terminal (model.saidSession; the text is used
  // for that id only and not kept), then read.py on the lead's machine (lead_session). {session, path} or
  // null.
  async lookUpRestart(lead, start, now) {
    const got = await hc(["get", lead.address, "--json"]).then((r) => (r.code === 0 ? JSON.parse(r.stdout) : null), () => null);
    if (!got || got.status != null || !Number.isFinite(got.status_ms)) return null;
    const text = await hc(["read", lead.address, "--lines", "400"]).then((r) => (r.code === 0 ? r.stdout : ""), () => "");
    const named = model.saidSession(text, start.program);
    const script = await readTextFile(`${appHome()}/mods/agent-tower-panel/read.py`);
    const ask = JSON.stringify(model.restartAsk(lead, start, now, this.changes, named, got.status_ms));
    const r = await exec("sh", ["-c", 'python3 -c "$1" "$2"', "tower", script, ask], { on: model.machineOf(lead.address), timeout: 30000 });
    return JSON.parse(r.stdout).restart ?? null;
  }

  // Restart lead: typed into the lead's shell (hc send pastes and presses Enter; to a shell, as is).
  // Its labels stay: it is the same lead. One at a time per task: held until the send has returned and
  // a minute has shown whether its agent came back.
  restartLead(cx, key) {
    const now = Date.now();
    const item = this.items?.find((i) => i.key === key);
    const config = this.config ?? liveConfig;
    const fail = (why) => notify({ title: "The agent didn't start", body: why, level: "error" });
    if (restartUnderWay(item, now, this.changes)) return fail("a restart of this lead is under way");
    const r = restartOf(item, now, this.changes, config);
    if (!r) return fail("its last conversation is not known for sure");
    restarting.set(item.taskId, now);
    const address = item.lead.address;
    const done = (cx, why) => {
      if (restarting.get(item.taskId) === now) restarting.delete(item.taskId);
      if (why) fail(why);
      cx.notify();
    };
    cx.spawn(async (cx) => {
      // Looked up again: since the quit, another terminal may have taken that conversation up.
      const again = await this.lookUpRestart(item.lead, r.start, Date.now()).catch(() => null);
      if (again?.session !== r.session) return done(cx, "its last conversation is not known for sure");
      // What is in front, right before typing.
      const lead = terminals().find((t) => t.address === address);
      const shell = lead && model.restartable({ ...item, lead }, Date.now(), this.changes, config) ? model.shellKind(lead) : null;
      if (!shell) return done(cx, "its terminal runs something else now");
      const screen = await hc(["read", address]).then((x) => (x.code === 0 ? x.stdout : ""), () => "");
      if (!model.promptBare(screen)) return done(cx, "nothing was typed: its shell's last line is not a known empty prompt");
      const line = model.restartLine(r.start, lead.cwd, r.session, r.words, shell);
      const sent = await exec("hc", ["send", "--", address, line], { timeout: RESTART_SEND_MS }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (sent.code !== 0) return done(cx, /took longer/.test(sent.stderr) ? "nothing was typed: a line is being written in its shell" : model.errorWords(sent));
      cx.notify();
      cx.timer.after(RESTART_WAIT_MS, (cx) => done(cx, terminals().find((t) => t.address === address)?.status == null ? `${r.start.program} did not start in the lead's terminal` : null));
    });
  }

  // Changes get their time here, from the tick and at the start of each draw (so a draw never shows
  // a word a second old). Copies share one map: another copy's writing is folded in first
  // (model.mergeChanges: the earlier time for the same word and turn wins), so every copy ends with
  // the same times. Whether this map moved; cx: ask for a redraw when it did (never in a draw).
  track(terms, now, cx) {
    // Which machines answer, first: per-terminal memory is only dropped for those.
    this.reach = model.reachability(this.reach, this.listedMachines, machines(), now);
    if (!this.changes) {
      this.changes = new Map(Object.entries(sharedOr(CHANGES) ?? {}));
      this.changesVersion = 0;
    }
    let tell = false;
    let changed = false;
    // Set before the map is touched and cleared once it is published: a track cut off in between
    // (the map moved, the version or CHANGES_V not) is published by the next one.
    const owed = this.changesOwed === true;
    this.changesOwed = true;
    const v = shared(CHANGES_V) ?? null;
    if (v != null && v !== this.changesSeenV && !String(v).startsWith(`${this.id}:`)) ({ changed, tell } = model.mergeChanges(this.changes, sharedOr(CHANGES)));
    this.changesSeenV = v;
    const tracked = model.trackChanges(this.changes, terms, now, this.reach) || owed;
    // A new version for every writing, a correction too: readers convert the map only when it moves.
    if (tracked || changed || tell) this.changesVersion++;
    if (tracked || tell) {
      setShared(CHANGES, Object.fromEntries(this.changes));
      setShared(CHANGES_V, (this.changesSeenV = `${this.id}:${this.changesVersion}`));
    }
    this.changesOwed = false;
    const moved = tracked || changed;
    if (moved && cx) cx.notify();
    return moved;
  }

  // The last layout that is not an area's own: where an area without its own returns.
  noteLayout() {
    const now = shared("layout");
    if (now && !liveConfig.areas.some((a) => a.layout === now) && shared(BASE_LAYOUT) !== now) setShared(BASE_LAYOUT, now);
  }

  // After an area switch (in this copy, or in the copies of the area's own window): its selected
  // task and the terminal it was left on come back, once.
  arrive(items) {
    if (!this.configLoaded) return;
    const a = shared(ARRIVE);
    if (!a || a.area !== shared(AREA)) return;
    setShared(ARRIVE, null);
    // Arriving with nothing remembered: still the area's own first task.
    if (Date.now() - a.at > 30000) return;
    // Its own last task, else its first one (Needs you first): never another area's.
    const own = items.filter((i) => i.area === a.area && !i.leftOver);
    const order = ["needs", "pinned", "done", "working", "idle", "earlier"];
    const first = [...own].sort((x, y) => order.indexOf(x.state === "needs" ? "needs" : x.group) - order.indexOf(y.state === "needs" ? "needs" : y.group)
      || (y.changed ?? 0) - (x.changed ?? 0))[0] ?? null;
    const remembered = a.selected ? own.find((i) => i.key === a.selected) ?? null : null;
    const item = remembered ?? first;
    // No task of its own: one of its own spaces, if it has one, not the last area's terminal (AL4).
    if (!item) {
      const space = model.shellSpaces(spaces(), terminals()).find((sp) => model.areaOf(liveConfig, sp.machine, null) === a.area);
      if (space) run("space.select", { id: space.id });
    }
    this.select(item);
    setShared(PIN, item ? { key: item.key, space: null } : null);
    // Its own last terminal, else the selected task's lead; in its pane, on the list's screen.
    const focus = (a.focus && own.some((i) => i.live.some((t) => t.address === a.focus)) ? a.focus : null) ?? leadOf(item);
    if (focus && hasPane(focus)) run("pane.focus", { terminal: focus });
    else if (a.peek && focus) this.openTarget(item, focus);
  }

  // Into a task: its lead without a pane of its own gets a real tab and is gone to (so Details
  // stays readable, the agent has a place to return to); a worker peeks.
  openTarget(item, address) {
    if (!item || address !== leadOf(item) || hasPane(address)) return goTo(address);
    if (tabComing(address)) return;
    if (shared(PEEKED)) setShared(PEEKED, null);
    keepAsTab(address, item, model.titleOf(item));
  }

  // Into a task: selected, its lead open (a pane where it has one, else the peek). agent: open
  // this terminal instead of the lead. A task from another area brings that area's window first,
  // and the new window's list finishes it.
  goInto(item, { agent = null } = {}) {
    if (!item) return;
    const target = agent ?? leadOf(item);
    if (item.area && item.area !== shared(AREA)) {
      goArea(item.area);
      setShared(ARRIVE, { area: item.area, selected: item.key, focus: target, peek: true, at: Date.now() });
      return;
    }
    this.select(item);
    setShared(PIN, { key: item.key, space: null });
    if (target) this.openTarget(item, target);
  }

  // A request on the act channel (ACT), carried out here once, by the docked list.
  takeAct(items, cx) {
    if (!this.configLoaded || props()?.overlay) return;
    const req = shared(ACT);
    if (!req) return;
    setShared(ACT, null);
    if (Date.now() - (req.at ?? 0) > 10000) return;
    const byKey = req.key ? items.find((i) => i.key === req.key) ?? null : null;
    const byAddress = req.address ? model.itemHolding(items, req.address) : null;
    // A terminal of no task (the Eye): opened as it is.
    if ((req.action === "enter" || req.action === "open") && !byKey && !byAddress && req.address) goTo(req.address);
    else if (req.action === "enter") this.goInto(byKey ?? byAddress, { agent: req.agent ?? null });
    else if (req.action === "open") this.goInto(byAddress, { agent: req.address });
    else if (req.action === "menu") {
      if (req.area) this.openAreaMenu(req.area);
      else if (byKey) this.openItemMenu([byKey], byKey.key, null);
      else if (req.address) this.openAgentMenu(req.address);
    }
  }

  // A task clicked in the list (a row, a search hit, a merged member, a rail dot): into the task.
  enterRow(item, groupId = null) {
    if (!item) return;
    if (groupId) this.see(item, groupId);
    this.goInto(item);
  }

  // New task from the area's menu: the composer opens.
  composeFromMenu(cx) {
    const c = shared(COMPOSE);
    if (!c) return;
    setShared(COMPOSE, null);
    if (Date.now() - c.at < 10000) this.openComposer(cx);
  }

  // A kept terminal's new space is shown once Herdr has made it; the entry stays until its tab (its
  // herdr.tab label) is there. Names come from nameTick. A wish older than a minute is dropped.
  nameKeptTabs() {
    const kept = shared(KEPT) ?? [];
    if (!kept.length) return;
    const now = Date.now();
    let changed = false;
    const left = kept.filter((k) => {
      if (now - (k.at ?? 0) > 60000) return false;
      if (k.space && !k.shown && spaces().some((sp) => sp.id === k.space.id)) {
        run("space.select", { id: k.space.id });
        k.shown = changed = true;
      }
      const tab = terminals().find((x) => x.address === k.address)?.labels?.["herdr.tab"];
      const found = tab && spaces().flatMap((sp) => sp.tabs).find((tb) => tb.id === tab || tb.id.endsWith(`/${tab}`));
      return !found || Boolean(k.space && !k.shown);
    });
    if (changed || left.length !== kept.length) setShared(KEPT, left);
  }

  openSearch(cx) {
    this.searching = true;
    this.searchInput.focus();
    cx.timer.after(50, () => this.searchInput.focus());
    cx.notify();
  }

  closeSearch(cx) {
    this.searching = false;
    this.searchInput.set_value("");
    cx.notify();
  }

  searchRow(t) {
    return h_flex().id("at-search").flex_none().mx(16).mb(6).h(28).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.accent).bg(t.background)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(chrome("search").size(13).flex_none().text_color(t.dim))
      .child(Input.new(this.searchInput).flex_1().h_full().text_size(12.5).text_color(t.foreground))
      .child(control(div().id("at-search-x").flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground)).child(chrome("x").size(13)),
        (cx) => this.closeSearch(cx)));
  }

  // What Herdr's toast draws (its login and Copy case too); an agent's toast names its machine and
  // task. A click on an agent's goes into its task with that agent open, bringing its area's window,
  // through the act channel; any other runs its action as Herdr's would.
  renderToast(t) {
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const address = (p.action?.name === "agent.focus" || p.action?.name === "agent-tower.into") ? p.action.args?.terminal ?? null : null;
    const w = address ? whereOf(address) : null;
    const body = w?.title ? `${w.word} · ${w.title}` : p.body ?? "";
    return h_flex().id("toast").size_full().px(18).gap(12).items_center().bg(t.popover).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        // The request first: this copy goes with the toast.
        if (address && w?.item) act({ action: "enter", key: w.item.key, agent: address });
        else if (p.action?.name && p.action.name !== "agent-tower.into") run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[TOAST_DOT[p.level] ?? "accent"]))
      .child(v_flex().flex_1().overflow_hidden()
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(login ? `${login[1]} needs a login: run` : p.title ?? ""))
        .when(!login && Boolean(body), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(body)))
        .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
          .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
            .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              cx.write_to_clipboard(command);
              this.copied = true;
              cx.notify();
            })
            .child(this.copied ? "Copied" : "Copy")))));
  }

  // A worker (or a lead without a pane) that starts waiting gets a toast of its own: Herdr toasts
  // only agents with a pane and no parent. Once per wait, from the docked list.
  toastWaits(items) {
    this.waitToasts ??= new Set();
    const now = new Set();
    // Every agent that waits, not only the task's first (a second worker asking is news too).
    const waiting = items.flatMap((item) => (item.leadGone ? item.tree : [{ t: item.lead, status: item.status }, ...item.tree])
      .filter((r) => r.t && r.status === "blocked").map((r) => ({ item, t: r.t })));
    for (const { item, t } of waiting) {
      const key = `${t.address}:${t.turn ?? 0}`;
      now.add(key);
      if (this.waitToasts.has(key)) continue;
      this.waitToasts.add(key);
      // Herdr already toasts an agent with a pane and no parent.
      if (agents().some((a) => a.address === t.address && a.pane) && !t.parent) continue;
      if (!this.toastsReady) continue;
      notify({ title: `${t.name || t.program?.name || "An agent"} needs you`, body: `${model.machineOf(t.address) ?? here()} · ${model.titleOf(item)}`,
        level: "error", action: { name: "agent-tower.into", args: { terminal: t.address } } });
    }
    for (const k of this.waitToasts) if (!now.has(k)) this.waitToasts.delete(k);
    // The waits already there when the list starts are not news.
    this.toastsReady = true;
  }

  // ── Where a terminal runs: the header of the list's own peek, and of panes in the tower layouts. ──

  initHead() {
    this.want = false; // Keep asked Herdr for a new space, and this copy waits for the pane
    this.hovered = false;
  }

  // Keep the peeked terminal where a pane of it can live (keepAsTab), then close the peek.
  keep(address, plan, name, w, cx) {
    const overlay = props().overlay;
    const asked = keepAsTab(address, w.item, name);
    if (plan.how !== "new") return closeOverlay(overlay);
    // This copy stays open until the new space shows the terminal.
    this.want = true;
    asked.then((ok) => {
      if (!ok) this.want = false;
      cx.notify();
    });
    cx.notify();
  }

  renderPeekBar(t) {
    const address = props().peekBar;
    const overlay = props().overlay;
    if (this.want) {
      this.nameKeptTabs();
      if (hasPane(address)) {
        this.want = false;
        closeOverlay(overlay);
      }
    }
    const w = whereOf(address);
    const name = w.t?.name || w.t?.template || w.t?.program?.name || address;
    const plan = model.keepPlan(address, w.item, spaces());
    const silent = Boolean(w.machine) && machines().find((m) => m.name === w.machine)?.layout === "unavailable";
    const button = (id, label, onClick, tip) => control(h_flex().id(id).flex_none().h(24).px(8).items_center().rounded(6).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).when(Boolean(tip), (el) => el.tooltip(tip)).child(label), onClick);
    return h_flex().size_full().pl(12).pr(6).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12.5)
      .child(machineChip(t, w.word))
      .when(Boolean(w.title), (el) => el.child(div().flex_none().max_w(320).truncate().font_medium().text_color(t.foreground).child(w.title)))
      .child(div().min_w(0).truncate().text_color(t.muted).child(name))
      .when(Boolean(WORD[w.status]), (el) => el.child(div().flex_none().text_size(11.5).text_color(t[w.status] ?? t.dim).child(WORD[w.status])))
      .child(div().flex_1())
      // A terminal with a pane (a lead, peeked): go to it.
      .child(hasPane(address) ? button("at-goto", "Go to it", () => {
        closeOverlay(overlay);
        act({ action: "enter", address, agent: address });
      }, null)
      : this.want ? div().flex_none().text_color(t.dim).child(`Opening it on ${w.word}…`)
        : silent ? div().flex_none().text_color(t.dim).child(silentWords([w.machine], "kept"))
          : button("at-keep", model.keepWords(plan, w.word), (cx) => this.keep(address, plan, w.title ? `${w.title} · ${name}` : name, w, cx),
            plan.how === "space" ? `Beside ${plan.space.name}` : plan.how === "new" ? `A tab called “${w.title ? `${w.title} · ${name}` : name}”` : null))
      .child(button("at-peek-x", chrome("x").size(13), () => closeOverlay(overlay), "Close"));
  }

  // Herdr's pane header (the shipped pane mod: icon, name, folder, status, split, zoom, close),
  // with the machine and the task first. Props from Herdr: { pane, terminal }.
  renderPaneHead(t) {
    const p = panes().find((x) => x.pane === props().pane);
    const address = props().terminal ?? p?.terminal;
    if (!p || !address) return div();
    const w = whereOf(address);
    // Its hc name says which worker; the icon already says which program.
    const name = w.t?.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = programIcon(p.program, 14, t.dim);
    const h = home();
    const folder = !p.cwd ? "" : p.cwd === h ? "~" : p.cwd.startsWith(`${h}/`) ? `~${p.cwd.slice(h.length)}` : p.cwd;
    const pane = p.pane;
    const button = (id, icon, command, args) => div().id(id).p(3).rounded(4).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
    const st = p.status;
    return h_flex().id(`at-pane-${pane}`).size_full().px(10).gap(8).items_center().bg(t.background).border_b(1).border_color(t.border).text_size(12)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .child(machineChip(t, w.word))
      .when(Boolean(w.title), (el) => el.child(div().id(`at-ph-task-${pane}`).flex_none().max_w(260).truncate().font_medium().text_color(t.foreground)
        .cursor_pointer().hover((s) => s.text_color(t.accent))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (w.item) act({ action: "enter", key: w.item.key });
        })
        .child(w.title)))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(200).text_color(w.title ? t.muted : t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder))
      .when(st === "working", (el) => el.child(chrome("spinner").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, (el) => el
        .child(button(`at-ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(button(`at-ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(button(`at-ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(button(`at-ph-x-${pane}`, "close", "pane.close", { pane })));
  }

  // ── The item menu: a popup copy of this mod, opened on a right-click. ──

  initMenu() {
    this.h.focus();
    const p = props();
    this.at = p.signal ? 0
      : p.agentPick ? Math.max(0, p.agents.findIndex((a) => a.id === p.current)) : 0;
    this.review = null;
    this.asking = null; // the addresses "Close" would end, as counted for the question
    this.leadGone = null; // the ended lead's address when the task's lead is gone ("" if unknown)
    this.silent = null; // "<machine> does not answer; nothing was ended", in place of the question
    this.closeKeys = props().keys; // the items whose terminals the question is about
    this.leftOf = null; // whose left-overs the question is about (null: the Left over group)
    this.left = false; // the question is about left-over agents
    this.moving = false; // Move to project: the popup lists the projects
  }

  // The items the menu was opened on (several for a merged row) that are still there.
  menuItems() {
    const keys = props().keys;
    const terms = terminals();
    const listed = new Map(agents().map((a) => [a.address, a.status]));
    const spaceList = spaces();
    const all = model.workItems(terms, listed, spaceList);
    model.rememberTitles(all, sharedOr(TITLES) ?? {}, terms);
    model.placeLeftOvers(all, spaceList, listed);
    return all.filter((i) => keys.includes(i.key));
  }

  menuActions() {
    const items = this.menuItems();
    const p = props();
    const one = items.length === 1 ? items[0] : null;
    const endLeft = (left, leftOf) => ({ label: `End ${left.length} agent${left.length === 1 ? "" : "s"} left over…`, icon: "x", act: (cx) => {
      this.leftOf = leftOf;
      this.ask(cx, left.map((i) => i.key), true);
    } });
    if (p.leftOnly) return items.length ? [endLeft(items, p.leftOf)] : [];
    if (p.group) return items.length ? [{ label: items.length > 1 ? `End all ${items.length}…` : "End task…", icon: "x", act: (cx) => this.ask(cx) }] : [];
    return [
      ...(one ? [{ label: "Details", icon: "panel-right", act: () => this.details(one) }] : []),
      // Herdr's word: a look at the lead without going in (a click into the task opens it as a tab).
      ...(one && leadOf(one) ? [{ label: "Peek", icon: "monitor", act: () => {
        closeOverlay(p.overlay);
        peek(leadOf(one));
      } }] : []),
      // The rail has no row to rename in.
      // Herdr's pin, on the lead: the item stays at the top in Pinned.
      ...(one?.lead && !one.leadGone ? [{ label: one.pinned ? "Unpin" : "Pin to the top", icon: one.pinned ? "pin-off" : "pin", act: () => {
        run("terminal.pin", { terminal: one.lead.address, pinned: !one.pinned });
        closeOverlay(p.overlay);
      } }] : []),
      ...(one?.lead && !p.rail ? [{ label: "Rename", icon: "square-pen", act: () => this.request({ action: "rename" }) }] : []),
      ...(one?.taskId && !p.rail ? [{ label: "New lead", icon: "plus", act: () => this.request({ action: "newLead" }) }] : []),
      ...(restartOf(one, Date.now(), new Map(Object.entries(sharedOr(CHANGES) ?? {})), liveConfig) ? [{ label: "Restart lead", icon: "terminal", act: () => this.request({ action: "restartLead" }) }] : []),
      ...(one?.taskId && one.lead && !one.leadGone && p.projects?.length ? [{ label: "Move to project", icon: "folder", act: (cx) => {
        this.moving = true;
        // The keys start on where it is now ("No project" for a loose task).
        this.at = p.project ? Math.max(0, p.projects.findIndex((x) => x.id === p.project)) : p.projects.length;
        cx.notify();
      } }] : []),
      // Not a task yet (an agent's own row, a space with only shells): its space becomes one (adopt.js).
      ...(p.space && (p.shellSpace || (one && !one.taskId)) ? [{ label: "Make a task", icon: "plus", act: () => this.request({ action: "adopt", space: p.space }) }] : []),
      ...(p.keys.length === 1 && one?.taskId && !one.leadGone ? [{
        label: "End finished workers…", icon: "x", act: (cx) => this.reviewWorkers(one, cx),
      }] : []),
      // Herdr's words: "End" for terminals and what they started ("Close" is for spaces and panes).
      ...(items.length ? [{ label: one?.taskId ? "End task…" : items.length > 1 ? `End all ${items.length}…` : "End agent…", icon: "x", act: (cx) => this.ask(cx) }] : []),
      ...(one?.leftOvers.length ? [endLeft(one.leftOvers, one.key)] : []),
      ...(p.space ? [{ label: "Space menu", icon: "layers", divider: true, act: () => {
        closeOverlay(p.overlay);
        openSpaceMenu(p.space);
      } }] : []),
    ];
  }

  // Selects (and pins) the item and shows the panel mod's own column, tower-detail. Without that
  // node, nothing more: run() does not throw, Herdr would toast the failed layout.show.
  // Into the task (selected, lit, its lead in front: rule 10), with Details shown.
  details(item) {
    act({ action: "enter", key: item.key });
    if (find(layout(), "tower-detail")) run("layout.show", { id: "tower-detail" });
    closeOverlay(props().overlay);
  }

  request(fields) {
    const p = props();
    setShared(REQUEST, { from: p.from, keys: p.keys, ...fields });
    closeOverlay(p.overlay);
  }

  // This popup owns the review. Dismissing it invalidates any pending checks and the next end.
  cancelWorkerReview() {
    const r = this.review;
    this.review = null;
    if (r.inFlight) notify({ title: "Worker cleanup stopped", level: "warning", body: `${r.inFlight} end unconfirmed. ${r.ended} ended.` });
    else if (r.ended) notify({ title: `Stopped after ending ${r.ended} of ${r.page.length} workers` });
  }

  reviewWorkers(item, cx) {
    if (this.review) return;
    try {
      const pool = workers.candidates(item.taskId, workerView());
      this.workerPage({ ...pool, title: model.titleOf(item) }, 0, cx);
    } catch (e) {
      notify({ title: "Nothing was ended", body: e.message, level: "warning" });
      closeOverlay(props().overlay);
    }
  }

  workerPage(pool, offset, cx) {
    const page = pool.workers.slice(offset, offset + workers.PAGE);
    const review = this.review = { ...pool, offset, page, at: Date.now(), ended: 0, busy: "Checking workers…" };
    this.at = 0;
    cx.notify();
    if (!page.length) {
      review.busy = "No eligible finished workers";
      return;
    }
    const io = { view: workerView, exec, current: () => this.review === review,
      script: () => readTextFile(`${appHome()}/mods/agent-tower/worker-owner.py`) };
    const overlay = props().overlay;
    const finish = (error) => {
      if (!io.current()) return;
      this.review = null;
      notify({ title: review.ended ? `Ended ${review.ended} of ${review.page.length} workers` : "No ends confirmed",
        ...(error ? { level: "warning", body: error.message } : {}) });
      closeOverlay(overlay);
    };
    cx.spawn(async (cx) => {
      try {
        review.page = await workers.verify(review, page, io, true);
        review.busy = null;
        cx.notify();
      } catch (e) { finish(e); }
    });
    review.confirm = (cx) => {
      if (review.busy || !review.page.length || !io.current()) return;
      review.busy = "Rechecking workers…";
      this.at = 0;
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          await workers.verify(review, review.page, io);
          // Give a just-submitted turn hc's usual five seconds to start. Recheck each worker after.
          cx.timer.after(5000, (cx) => {
            if (!io.current()) return;
            review.ending = true;
            review.busy = "Ending workers…";
            cx.notify();
            cx.spawn(async () => {
              try {
                await workers.endWorkers(review, review.page, io);
                finish();
              } catch (e) { finish(e); }
            });
          });
        } catch (e) { finish(e); }
      });
    };
  }

  renderWorkerReview(t) {
    const r = this.review;
    const overlay = props().overlay;
    const cancel = () => {
      if (this.review !== r) return;
      this.cancelWorkerReview();
      closeOverlay(overlay);
    };
    const actions = [{ label: r.ending ? "Stop" : r.busy && r.page.length ? "Cancel" : "Keep running", act: cancel }];
    const end = r.offset + workers.PAGE;
    if (!r.busy) {
      if (r.offset) actions.push({ label: "Previous", act: (cx) => this.workerPage(r, r.offset - workers.PAGE, cx) });
      if (end < r.workers.length) actions.push({ label: "Next", act: (cx) => this.workerPage(r, end, cx) });
      if (r.page.length) actions.push({ label: `End ${r.page.length}`, act: r.confirm, danger: true });
    }
    const pages = Math.ceil(r.workers.length / workers.PAGE);
    const question = r.page.length ? "End finished workers?" : "No eligible finished workers";
    return v_flex().id("at-worker-review").track_focus(this.h).w_full().p(7).bg(t.popover).text_color(t.foreground).text_size(12)
      .on_key_down((e, cx) => {
        if (e.key === "escape") return cancel();
        if (e.key === "enter") return actions[this.at]?.act(cx);
        if (e.key === "down" || e.key === "right") this.at = (this.at + 1) % actions.length;
        else if (e.key === "up" || e.key === "left") this.at = (this.at + actions.length - 1) % actions.length;
        else return;
        cx.notify();
      })
      .child(div().px(5).h(20).font_medium().truncate().child(r.title))
      .child(div().px(5).h(22).text_color(t.muted).child(r.busy ?? (pages > 1 ? `${question}  ·  ${r.offset / workers.PAGE + 1} / ${pages}` : question)))
      .when(!r.busy, (el) => el.children(r.page.map((w) => h_flex().px(5).h(22).gap(8).items_center()
        .child(div().flex_none().text_size(w.address.length > 30 ? 10 : 12).child(w.address))
        .child(div().min_w(0).truncate().text_color(t.muted).child(w.name)))))
      .child(this.confirmButtons(t, actions));
  }

  // A machine that does not answer would leave half a task: then the question says so instead.
  checkMachines(cx, addresses, then) {
    cx.spawn(async (cx) => {
      const silent = await silentNow(addresses);
      if (silent.length) this.silent = silentWords(silent, "ended");
      else then();
      cx.notify();
    });
  }

  // keys: what to end (the menu's items, or their left-over agents with left).
  ask(cx, keys = props().keys, left = false) {
    const item = this.menuItems();
    this.closeKeys = keys;
    this.left = left;
    this.asking = closeAll(keys, terminals());
    this.leadGone = !left && item.length === 1 && item[0].taskId && item[0].leadGone ? item[0].lead?.address ?? "" : null;
    this.at = 0;
    this.checkMachines(cx, this.asking, () => {});
    cx.notify();
  }

  // The question was about these terminals; if the item changed since, ask again with the new count.
  // The left-over agents as they are now: an item's, or the Left over group's in that area.
  currentLeft() {
    const p = props();
    const listed = new Map(agents().map((a) => [a.address, a.status]));
    const spaceList = spaces();
    const all = model.workItems(terminals(), listed, spaceList);
    const { loose } = model.placeLeftOvers(all, spaceList, listed);
    if (this.leftOf) return (all.find((i) => i.key === this.leftOf)?.leftOvers ?? []).map((i) => i.key);
    return loose.filter((i) => model.areaOf({ areas: p.areas }, i.machine, i.taskArea) === p.area).map((i) => i.key);
  }

  confirmClose(cx) {
    // Left-overs: the set may have grown or shrunk while the question was open; ask again.
    if (this.left) {
      const keys = this.currentLeft();
      if ([...keys].sort().join("\n") !== [...this.closeKeys].sort().join("\n")) {
        this.closeKeys = keys;
        this.asking = closeAll(keys, terminals());
        if (!this.asking.length) {
          notify({ title: "Nothing was closed", body: "Those agents are gone.", level: "warning" });
          closeOverlay(props().overlay);
        }
        cx.notify();
        return;
      }
    }
    // A group: a task that started working, is blocked or now needs you is left out, and the question
    // asked again.
    if (props().group) {
      const keys = this.menuItems().filter(endsInGroup).map((i) => i.key);
      if ([...keys].sort().join("\n") !== [...this.closeKeys].sort().join("\n")) {
        this.closeKeys = keys;
        this.asking = closeAll(keys, terminals());
        if (!this.asking.length) {
          notify({ title: "Nothing was closed", body: "Those tasks are working or gone.", level: "warning" });
          closeOverlay(props().overlay);
        }
        cx.notify();
        return;
      }
    }
    const now = closeAll(this.closeKeys, terminals());
    if (!now.length) {
      notify({ title: "Nothing was closed", body: "That item is gone from the list.", level: "warning" });
      closeOverlay(props().overlay);
    } else if (now.join("\n") !== this.asking.join("\n")) {
      this.asking = now;
      cx.notify();
    } else this.checkMachines(cx, now, () => this.request({ action: "close", keys: this.closeKeys, addresses: now, group: Boolean(props().group) }));
  }

  // "New space on…": this computer and each connected machine, Herdr's words.
  renderSpaceNewMenu(t) {
    const p = props();
    const pick = (m) => {
      closeOverlay(p.overlay);
      run("space.new", { machine: m ?? "" });
      setShared(COMPOSE_CLOSE, Date.now());
    };
    return v_flex().id("at-spacenew").track_focus(this.h).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % p.machines.length;
        else if (e.key === "up") this.at = (this.at + p.machines.length - 1) % p.machines.length;
        else if (e.key === "enter") pick(p.machines[this.at]);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .children(p.machines.map((m, i) => h_flex().id(`at-sn-${m ?? "here"}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click(() => pick(m))
        .child(chrome("server").size(14).text_color(t.muted))
        .child(div().flex_1().child(`New space on ${m ?? p.word}`))));
  }

  // The End question's buttons, as in Herdr's menus: Keep running on `raised`, the ending one on
  // `solid`; every button has a border, the chosen one in `accent`.
  confirmButtons(t, actions) {
    return h_flex().px(3).pb(3).gap(6).justify_end().children(actions.map((a, i) => h_flex()
      .id(`at-confirm-${i}`).h(26).px(10).items_center().rounded(6).text_size(12).cursor_pointer()
      .border_1().border_color(i === this.at ? t.accent : t.input)
      .bg(a.danger ? t.solid : t.raised)
      .text_color(a.danger ? t.solid_foreground : t.foreground)
      .hover((s) => (a.danger ? s.opacity(0.9) : s.bg(t.hover)))
      .on_click((_e, cx) => a.act(cx))
      .child(a.label)));
  }

  // The Eye's menu is its End question (ending an agent cannot be undone).
  renderEyeMenu(t) {
    const p = props();
    const actions = [
      { label: "Keep the Eye", act: () => closeOverlay(p.overlay) },
      { label: "End the Eye", act: () => {
        setShared(REQUEST, { from: p.from, action: "eye-end", eye: p.eye });
        closeOverlay(p.overlay);
      }, danger: true },
    ];
    return v_flex().id("at-eye-menu").track_focus(this.h).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "right" || e.key === "down") this.at = (this.at + 1) % actions.length;
        else if (e.key === "left" || e.key === "up") this.at = (this.at + actions.length - 1) % actions.length;
        else if (e.key === "enter") actions[this.at]?.act(cx);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .child(div().px(8).pt(5).pb(9).whitespace_nowrap().text_color(t.foreground).child("End the Eye?"))
      .child(this.confirmButtons(t, actions));
  }

  // An agent's menu: Open (rule 2), End… (asks: "End <name>?").
  renderAgentActs(t) {
    const p = props();
    if (this.endAsk) {
      const actions = [
        { label: p.eye ? "Keep the Eye" : "Keep it", act: () => closeOverlay(p.overlay) },
        { label: p.eye ? "End the Eye" : "End it", act: () => {
          setShared(REQUEST, { from: p.from, action: "agent-end", address: p.agentActs });
          closeOverlay(p.overlay);
        }, danger: true },
      ];
      return v_flex().id("at-agent-end").track_focus(this.h).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
        .on_key_down((e, cx) => {
          if (e.key === "right" || e.key === "down") this.at = (this.at + 1) % actions.length;
          else if (e.key === "left" || e.key === "up") this.at = (this.at + actions.length - 1) % actions.length;
          else if (e.key === "enter") actions[this.at]?.act(cx);
          else if (e.key === "escape") closeOverlay(p.overlay);
          else return;
          cx.notify();
        })
        .child(div().px(8).pt(5).pb(9).whitespace_nowrap().text_color(t.foreground).child(`End ${p.name}?`))
        .child(this.confirmButtons(t, actions));
    }
    const rows = [
      { id: "open", label: "Open", icon: "terminal", act: () => {
        closeOverlay(p.overlay);
        act({ action: "open", address: p.agentActs });
      } },
      { id: "end", label: p.eye ? "End the Eye…" : "End…", icon: "x", act: (cx) => {
        this.endAsk = true;
        this.at = 1;
        cx.notify();
      } },
    ];
    return this.menuList(t, "at-agent-menu", rows);
  }

  // The area's menu: a new task here.
  renderAreaActs(t) {
    const p = props();
    return this.menuList(t, "at-area-menu", [{ id: "new", label: "New task", icon: "plus", act: () => {
      closeOverlay(p.overlay);
      setShared(COMPOSE, { at: Date.now() });
    } }]);
  }

  // A plain menu: rows {id, label, icon | glyph, key?, on?, divider?, act(cx)}, arrows and Enter.
  menuList(t, id, rows) {
    const p = props();
    return v_flex().id(id).track_focus(this.h).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % rows.length;
        else if (e.key === "up") this.at = (this.at + rows.length - 1) % rows.length;
        else if (e.key === "enter") rows[this.at]?.act(cx);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .children(rows.map((r, i) => v_flex()
        .when(Boolean(r.divider) && i > 0, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`${id}-${r.id}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => r.act(cx))
          .child((r.glyph ?? chrome(r.icon)).size(14).flex_none().text_color(r.on ? t.foreground : t.muted))
          .child(div().flex_1().when(Boolean(r.on), (el) => el.font_medium()).child(r.label))
          .when(Boolean(r.key), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.key))))));
  }

  // The composer's agent picker: the agents with their icons, the current one checked; a pick is
  // remembered for the recipe and used by the next start.
  renderAgentMenu(t) {
    const p = props();
    const pick = (id) => {
      setShared(LEAD_PICK, { ...(shared(LEAD_PICK) ?? {}), [p.recipe]: id });
      setShared(REQUEST, { from: p.from, action: "picked" });
      closeOverlay(p.overlay);
    };
    return v_flex().id("at-agents").track_focus(this.h).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % p.agents.length;
        else if (e.key === "up") this.at = (this.at + p.agents.length - 1) % p.agents.length;
        else if (e.key === "enter") pick(p.agents[this.at].id);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Lead agent"))
      .children(p.agents.map((a, i) => h_flex().id(`at-agent-${a.id}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click(() => pick(a.id))
        .child(div().w(14).flex_none().when(a.id === p.current, (el) => el.child(chrome("check").size(14).text_color(t.muted))))
        .child(div().w(14).flex_none().when(Boolean(a.program?.icon), (el) => el.child(programIcon(a.program, 14, t.foreground))))
        .child(div().flex_1().truncate().child(a.label))));
  }

  renderMenu(t) {
    const p = props();
    if (p.agentActs) return this.renderAgentActs(t);
    if (p.areaActs) return this.renderAreaActs(t);
    if (p.spaceNew) return this.renderSpaceNewMenu(t);
    if (p.agentPick) return this.renderAgentMenu(t);
    if (p.eyeMenu) return this.renderEyeMenu(t);
    if (p.projectActs) {
      return this.menuList(t, "at-project-menu", [{ id: "new", label: "New task", icon: "plus", act: () => {
        setShared(REQUEST, { from: p.from, action: "projectTask", project: p.project });
        closeOverlay(p.overlay);
      } }]);
    }
    // Move to project: its area's projects, then none; the one it is in stands out.
    if (this.moving) {
      return this.menuList(t, "at-move-menu", [...p.projects, { id: null, label: "No project" }].map((x) => ({
        id: x.id ?? "none", label: x.label, icon: x.id ? "folder" : "x", on: x.id === (p.project ?? null),
        act: () => this.request({ action: "move", project: x.id }),
      })));
    }
    if (this.review) return this.renderWorkerReview(t);
    const confirming = Boolean(this.asking);
    // A task whose lead is gone counts only its workers.
    const n = this.leadGone != null ? this.asking.filter((a) => a !== this.leadGone).length : this.asking?.length ?? 0;
    const actions = this.silent
      ? [{ label: "Close", act: () => closeOverlay(p.overlay) }]
      : confirming
        ? [{ label: this.left ? (n === 1 ? "Keep it" : "Keep them") : "Keep running", act: () => closeOverlay(p.overlay) },
          { label: p.group && this.closeKeys.length > 1 ? `End all ${this.closeKeys.length}` : n === 1 ? "End it" : this.left ? `End ${n} agents` : `End all ${n}`, act: (cx) => this.confirmClose(cx), danger: true }]
        : this.menuActions();
    // In lead and worker words; a merged row counts its agents.
    // A task is named by its title (rule 10: the question says which task, not "this agent").
    const task = !this.left && this.closeKeys.length === 1 && confirming ? this.menuItems().find((i) => i.key === this.closeKeys[0]) : null;
    const named = task?.taskId ? model.titleOf(task) : null;
    const short = named && [...named].length > 30 ? `${[...named].slice(0, 29).join("")}…` : named;
    const question = this.silent
      ?? (this.left ? (n === 1 ? "End this agent?" : `End these ${n} agents?`)
        : this.leadGone != null ? `End ${short ? `${short}'s` : "its"} ${n} worker${n === 1 ? "" : "s"}?`
        : p.group && confirming && this.closeKeys.length > 1 ? groupQuestion(this.closeKeys.length, this.asking, terminals())
        : short ? `End ${short}?`
        : n === 1 ? "End this agent?"
          : p.keys.length > 1 ? `End these ${n} agents?`
            : `End the lead and its ${n - 1} worker${n === 2 ? "" : "s"}?`);
    return v_flex()
      .id("at-menu")
      .track_focus(this.h)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down" || (confirming && e.key === "right")) this.at = (this.at + 1) % actions.length;
        else if (e.key === "up" || (confirming && e.key === "left")) this.at = (this.at + actions.length - 1) % actions.length;
        else if (e.key === "enter") actions[this.at]?.act(cx);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .when(confirming, (el) => el
        // The question stays on one line (the popup is wide enough); the machine notice and the
        // left-over question (two sentences) may wrap.
        .child(div().px(8).pt(5).pb(9).text_color(t.foreground).when(!this.silent && !this.left, (el) => el.whitespace_nowrap()).child(question))
        .child(this.confirmButtons(t, actions)))
      .when(!confirming, (el) => el.children(actions.map((a, i) => v_flex()
        .when(Boolean(a.divider) && i > 0, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`at-mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => a.act(cx))
          .child(chrome(a.icon).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(a.label))))));
  }
}
