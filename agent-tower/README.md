# agent-tower

A [Herdr](https://herdr.dev) sidebar that shows your work as tasks instead of terminals:
what needs you, what is done, what is working, on this computer and on every machine
herdr-core reaches. You start a task in a line of words; a lead agent plans it and starts
workers, and the panel beside the list shows where each task stands. Each area can have its
own Eye, one agent you tell what you want done there; it starts that area's leads and passes
messages on.

![Agent tower](preview.png)

## Install

```sh
git clone https://github.com/DeevsDeevs/deevs-herdr-kit
cd deevs-herdr-kit/agent-tower
cp -R mods/agent-tower mods/agent-tower-panel ~/.config/herdr-app/mods/
cp layouts/*.json ~/.config/herdr-app/layouts/
herdr-app check ~/.config/herdr-app/mods/agent-tower
```

`tower` puts the list in the sidebar and Details in its own column; `tower-solo` lets Files
and Details take turns; `tower-wide` gives Details 420px; `tower-stack` puts Details under the
list. `tower-work`, `tower-personal` and `tower-investing` are areas' own windows (an area's
`layout`; see [examples/investing](examples/investing)); `tower-window` is the old whole-window
layout, still understood but no longer switched to. The start script for the Eye,
`tower-new`, `tower-project`, `tower-adopt`, `tower-names` and `tower-eye` (below) ship inside the mod folder. Bind the window in `keys.json`
([keys.json](keys.json)): `{ "global": { "ctrl-s t": "mod.open:agent-tower" } }`.

Optional: the `tower` skill at `~/.agents/skills/tower/SKILL.md` on each machine where
leads run (without it a lead gets the same rules in its first message), and settings (below).

## Settings

`~/.config/agent-tower/config.json` (a Herdr with its own app home, such as a sandbox, reads
`<app home>/agent-tower/config.json` first). Every key is optional; a key in the wrong shape
falls back to its default and a toast names it.

- `agents`: what can be started, `[{ "id", "label", "argv" }]`. Default: Claude with Fable, Opus
  and Sonnet (`--permission-mode auto`), `pi`, Codex (`codex --no-daemon`) and Antigravity
  (`agy -i`: agy takes its first message only after `-i`). A settings file with its own
  `agents` list shows only those: add `{ "id": "agy", "label": "Antigravity", "argv": ["agy", "-i"] }`
  to it. An agent may give `resume`, the words Restart lead adds after its argv to continue a
  conversation, one of them holding `{session}` for its id (`null`: no Restart lead for it); a
  `resume` without `{session}` makes the whole `agents` setting fall back to the defaults. Its own
  words count only while its argv runs the program the lead was started with. Otherwise, by
  program: Claude `--resume {session}`, Codex `resume {session}`, pi `--session {session}`, agy
  `--conversation {session}`; another program gets none.
- `roles`: the default agent per role, by agent id: `eye`, `lead`, `worker` (default: Fable for
  the Eye and leads, Opus for workers); and `namer`, the command that names a new task (an argv;
  the task goes in after `-p`). A file may name just one.
- `areas`: `[{ "id", "label" }]`, plus per area:
  - `default`: true for the area shown first;
  - `machines`: hc machines whose tasks belong here (the first is where it "lives", so rows
    don't print it);
  - `layout`: its own window (a layout name, such as `tower-work`): switching to it switches
    layout;
  - `views`: the views it offers (`list`, `board`, `timeline`, `radar`, `watchlist`), the first
    where it opens;
  - `buttons`: recipe ids shown as buttons in its window;
  - `todo`: true keeps an empty Todo column for it in Board;
  - `eye`: its Eye, `{ "agent", "folder", "rules" }` (each optional: an agent id, where it
    starts, lines put first in its message after the global `eye.rules`), or `false` for an
    area without an Eye.
- `recipes`: what `+` starts, `[{ "id", "label", "area" }]`, plus `machine` (the hc machine for
  the lead), `folder`, `rules` (lines put first in the lead's message), `lead` and `worker`
  (agent ids), and the old `argv` (below).
- `eye`: for every area's Eye, `folder` (an area's Eye starts in `<folder>/<area id>`; default
  `<tower folder>/eye/<area id>`) and `rules` (lines put first in its message). Its agent is
  `roles.eye` unless the area names one.
- `taskRoot`: where a task lives when its recipe names no `folder`, at the top or per area
  (default `~/tasks`): `<taskRoot>/<slug>-<task id>`, the slug from the task's title at birth
  (never the words typed; `<taskRoot>/<task id>` when it has none yet), made on the lead's
  machine and never moved or renamed after. A start whose folder can't be made is refused; a task never
  takes the shown space's folder.
- `projects`: named homes that hold several tasks on any machines, `[{ "id", "label", "area" }]`
  plus `home` (the hc machine that keeps its plan, rules and chain; none or `""`: this computer) and
  `folders` (`{ "<machine>": "<folder>" }`, `""` for this computer; a machine without one uses
  `~/projects/<id>` there, made on first use). The older `machine` and `folder` still work and mean
  the same as `home` and that machine's entry in `folders`. `id`: letters, digits, `.`, `_`, `-`,
  never `none`; `label`: what the list shows; a folder: `~` is that machine's home (`tower-project`
  takes only absolute, `~` or `~/…`, never a home folder or `/`). A task is in a project when its
  lead carries `task.project=<id>`. `tower-project` (below) writes this key for you. Example:
  `{ "id": "kite", "label": "Kite", "area": "personal", "home": "vps", "folders": { "": "~/kite" } }`:
  plan and chain on vps in `~/projects/kite`; a lead here works in `~/kite`.
- `skill`: the skill leads and the Eye follow (default `"tower"`); `null` sends the full rules
  (`contract`) in the first message instead.
- `contract`: those full rules, as text (`{id}` is the task id).
- `perf`: `true` appends one line per render (view, milliseconds, elements; for the list and the
  stage also the model pass's milliseconds and one word for what made it run; for a list draw
  over 30 ms also each part's milliseconds and its largest single step), per command (its
  kind, milliseconds), per cut-off render (which view, how far it got; for the list also its
  parts and largest step so far) and per one-second tick
  that ran over 300 ms late (how late) to `<tower folder>/perf.jsonl`, no terminal text; past
  1 MiB the file moves to `perf.jsonl.1`. Off by default.
- `doneSignal`: how another area shows a finish: `dot`, `pulse`, `line` or `off` (the
  right-click on the area row sets it too).

**Which agent starts.** A lead: the agent picked in the composer for that recipe ("Led by"),
else the recipe's `argv`, else its `lead`, else `roles.lead`. Workers: the recipe's `worker`,
else `roles.worker`. An area's Eye: the area's `eye.agent`, else `roles.eye`.

**An old file with `argv` in its recipes** still loads, but that `argv` wins over the recipe's
`lead` and over `roles.lead`: changing either does nothing for that recipe, and nothing says so.
Workers and the Eye don't read `argv`, and a pick in the composer still wins over it. To move
such a recipe to roles, delete its `argv` (and give it a `lead`, or let `roles.lead` decide).

The Eye on Codex, leads on Opus, workers on Sonnet:

```json
{ "roles": { "eye": "codex", "lead": "claude-opus", "worker": "claude-sonnet" },
  "areas": [ { "id": "work", "label": "Work", "machines": ["vps"] },
             { "id": "personal", "label": "Personal", "default": true } ],
  "recipes": [ { "id": "vps-lead", "label": "Lead on vps", "area": "work", "machine": "vps" },
               { "id": "home-lead", "label": "A lead here", "area": "personal" } ] }
```

## What it reaches for

- **This computer:** `hc machine ls`, `label`, `kill`, `rm`, `ls --all` and `send` (to the
  shown area's Eye, only what you type; never `--force`); `claude -p --model haiku` to name a new task
  (`roles.namer`); `mkdir`, `ls`, `date`, `rm` on `~/.config/agent-tower/inbox` and
  `outbox`, which `tower-new`, `tower-adopt`, `tower-names` and `tower-eye` write; `grep -qx '## Eye'` on the tower skill before
  starting the Eye; Herdr's `knownAgents()` for the picker's icons; `open` or `xdg-open`
  for a pull request link; `sh -c 'mkdir -p … && printf … >> …'` to append a line to
  `~/.config/agent-tower/use.jsonl` when you switch a view, shape or variant; `mkdir` and
  `hc read <agent> --lines 18` for Timeline's record (above). It reads
  `~/.config/agent-tower/config.json` (else `~/.config/agent-tasks/`), and writes it only for
  `tower-project new` (one more project, over the text it read).
- **Herdr:** `terminal.pin` (Pin to the top), `terminal.keep` and `space.select` (Keep),
  `space.rename` and `tab.rename` (names, each after an `hc label` of `tower.space-name` or
  `tower.tab-name` on a terminal in it), and `hc label <worker> herdr.space=… herdr.tab=…` to give a worker on
  another machine a space of its own there.
- **A project's machines:** `sh -c 'mkdir -p <folder>/tasks <folder>/.chains'`, `pwd -P` there,
  `command -v node` and the chains script's path, for `tower-project new` and `folder`, and at a start
  in it on the lead's machine (then `mkdir -p` of the task's folder under `tasks/`); for a lead on
  this computer also on the project's home and its other machines (their folders go in its first
  message).
- **The machine a task's lead runs on:** before a start, one small script per worker agent,
  `~/.config/agent-tower/bin/worker-<agent id>` (`exec <the agent's argv> "$@"`), which the lead
  gets as `$TOWER_WORKER`, so an argv with quotes in it reaches workers intact.
- **The machine an Antigravity agent starts on** (a lead, a new member, a worker through
  `$TOWER_WORKER`, the Eye): `sh` reads the folder's real path there (`pwd -P`), and agy starts
  with `--settings '{"trustedWorkspaces":["<that path>"]}'`, so it does not stop on "Do you trust
  the contents of this project?". agy adds that to its own settings for the session only: nothing
  is written, and `~/.gemini/antigravity-cli/settings.json` need not exist. An agent whose argv
  already carries `--settings` starts as written.
- **The machine a task runs on:** `sh -c 'test -f "$HOME/.agents/skills/$1/SKILL.md"' sh
  tower` once per session, and for the panel `python3` with
  [read.py](mods/agent-tower-panel/read.py), which reads
  the lead's and workers' transcripts under `~/.claude`, `~/.codex`, `~/.pi` or, for agy,
  `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` (found
  with `ps` and `lsof` or `/proc`; agy's conversation database is never opened, and an idle agy is
  matched by the message it was started with, the conversation's whole first message, begun
  after that agy started (`ps`); `history.jsonl` tells its folder and whether it left that
  conversation; transcripts last written before it started are not opened). For Timeline's past
  an ended agy (a run line naming agy, or a worker script whose `exec` line runs it) is matched
  the same way within the time hc gives for it; only conversations whose folder was made when it
  started are opened (`stat`). An ended agy shows nothing when another terminal started within 2
  minutes of it on its machine with the same message (a live one keeps its conversation), or when
  one started within 2 minutes of it there can no longer be looked up; an ended agy that wrote nothing can still be given a twin's
  conversation when Tower never saw that twin (started outside the shown tasks). An agy conversation counts for a task or a folder only
  when `history.jsonl` puts it in one folder, runs `git` in their folders, `gh pr view` there when `gh` is
  installed, and `node ~/.agents/skills/chains/chain.mjs` for the newest chain link.
- **Restart lead:** `hc get <lead>` for when hc saw its agent end; `hc read <lead> --lines 400` for the
  exit line its agent printed (only the conversation id in it is used); `python3` with read.py on the
  lead's machine to find the conversation it was started with (the transcripts above, by folder and
  time; agy as for an ended agy); once per quit and again when chosen. Right before typing, `hc read
  <lead>` for the screen's last line (only to see that it is an empty prompt). No terminal text is
  kept. Then `hc send <lead> "cd <its folder> && env TOWER_TASK=… TOWER_WORKER=… <its argv> <resume
  words>"`, which Herdr stops after 6 s: a terminal running no agent gets the text as typed, and a
  send hc has not typed by then is dropped.
- **Starting:** new spaces with the recipe's agent (default `claude --model fable
  --permission-mode auto` for leads and the Eye; workers `claude --model opus`). Nothing starts by itself, the Eye included. Closing ends only
  the terminals the question counted, and nothing at all if a machine does not answer.

## Use

- `+` opens the composer: pick the area's Eye or one of its recipes, type, Enter. The agent after "led by"
  picks who leads. "New space" beside them is Herdr's own new space (its ▾: on which machine).
- A row is a task, on every machine it runs on. Click it to select it (Details follows);
  click its lead or a worker under it to open that terminal. Right-click for Details, Pin to
  the top, Rename, New lead, Restart lead, End.
- A task's shell (`task.role=shell`) without a tab of its own (started with `hc run`, or parked: no
  `herdr.space` label, or an empty one) is listed under the task after the workers, and in Details
  under "Shells". A shell in a tab has no row. In a task with no live lead, Details lists its shells
  under "Workers" (they are all that is left of it); the list still shows them as shell rows.
- **New lead** gives a task a fresh lead in a new tab of its space and folder, as the same task.
  The old lead stays as a worker while its agent runs, else as a plain shell; its question is
  cleared. The new lead asks the old one for a handover (a chain) unless it is blocked on you, asks
  you again what still waits on you, and the task's workers report
  to the new lead from then on (tower skill). A row whose lead
  ended says "lead ended". With a task selected, the composer's "in <title>" chip starts a lead
  or a worker inside it instead of a new task.
- **Restart lead**, for a task whose lead says "lead ended" (its agent quit, its terminal kept a
  shell: sh, bash, zsh, dash, ksh or fish), runs the same agent again in that terminal, in the
  folder it started in, with its own flags and environment, on the conversation the lead was
  started with: no first message, same labels. Only when nothing says it left that conversation:
  the agent's exit line, when shown, names it; no other conversation of that agent in the folder
  (a worker's apart) was written after it; it was not written after the quit; with no exit line
  (a crash), it was written just before the quit. A conversation begun with `/clear` or `/new` is
  never restarted: use New lead. It is looked up again when chosen, and nothing is typed unless the
  shell shows an empty prompt.
- The magnifier (`ctrl-s /`) searches every task, agent and machine in every area.
- The eye icon in the header starts the shown area's Eye (in the whole window, the icon in the
  bar); right-click the Eye to end it.
- A right-click on the area row flips the variants (how "done in another area" shows, what
  stands at the left of a task); each flip is logged in `~/.config/agent-tower/use.jsonl`.
- Narrow the sidebar below 160px for the rail.
- A row that isn't a task yet has "Make a task" in its right-click menu.
- A space made with the list's "New space" is a task from birth: titled with the space's name, in
  the area shown. An agent you open later in one of its tabs joins it as a worker.
- Earlier lists its tasks newest first, one line each.
- A task is named at birth: by the Eye (`tower-new --title`), else by the namer, which a start
  from the list's box waits up to 8 s for (the composer stays dimmed meanwhile). Its lead names it
  again once it understands the work. A title you gave (Rename, `--yours`, adopt) is put back
  if an agent writes over it.
- Herdr's own screens name a task's space after its title and its tabs lead, a worker's role
  (its hc name without the task id), shell or Eye. A task with no title yet has a "New task"
  space with a "lead" tab until the namer's title comes (if the namer fails, until a Rename). A space still carrying Herdr's own name (its folder's) takes its task's title at
  once; only a name someone typed is kept. `tower-names` shows what it would rename
  (`--apply` does it; `--named` also replaces names you typed).
- `tower-eye status|start|end [--area <id>]` shows, starts or ends an area's Eye without a click.
- Right-click a task for Move to project (in an area with projects).

## Projects

A project is a named home for a field of work that lasts (a garden, a robot arm): many tasks over
months that share one memory. A task is still one piece of work; it sits loose or in one project,
and a project belongs to one area. Its tasks may run on any machines: on each it has a folder,
`~/projects/<id>/` unless the settings say otherwise, with `tasks/<slug>-<task id>/` per task (its
brief, notes, results) and `.chains/` (the task chains of leads there). Its memory, `PLAN.md`,
`AGENTS.md` and the project's chain (named after its id), is only in its folder on its **home**
machine: nothing is copied between machines. It may hold several repos or none.

- In an area with projects the list starts with Pinned and Needs you (a project task that needs you
  sits there, its project's label beside its title, until it no longer needs you), then a row per project (its tasks' counts; "No tasks"
  when it has none), its tasks under it, then the loose tasks as before. Click a project row to
  fold it; right-click for New task (the composer, "in <project>" on). A task's menu has Move to
  project.
- A project task's lead starts where its recipe says, in the project's folder there, and keeps its
  papers in its task folder; its first message says both. Following the skill it first loads the project's chain and reads
  `PLAN.md` and the project's `AGENTS.md` or `CLAUDE.md` (each if there; a new project has no chain
  until the first link saved to it), saves a first link in a chain named after its task id, and at
  the end saves a link to the project's chain and updates `PLAN.md`. A new lead of the task goes on
  from the task's chain, else from the project's chain and the task folder, never another task's. The recipe gives the machine,
  the agents and rules, the project the folder.
- **Across machines.** A lead on the home machine works as above. A lead on this computer in a
  project whose home is a server gets, in its first message, the exact lines for the memory there:
  `hc file read --on <home>` for `PLAN.md` and `AGENTS.md`, and `hc exec --on <home> --cwd <folder>`
  running the chains script there to load the project's chain and, with `-i` and the link piped in,
  to save one. Its own chain and papers stay here. A lead on a server that is not the home can't reach
  the memory (servers reach no other machine): that start is refused with its reason. A lead on this
  computer also gets, for each of the project's other machines (home and those in `folders`; no
  folder is made on any other), the folder there and the workers' agent command spelled out, since
  `$TOWER_WORKER` is a script on its own machine only (an agy command there trusts exactly that folder;
  the lead sets it to the `--cwd` it gives). A New lead is refused for the same reasons as
  a start: on a server that is not the home, or when the home doesn't answer.
- `tower-project new <id> --label <Label> [--area <id>] [--home <m>] [--folder <path>]` (`--machine`:
  the older name of `--home`) makes
  the folder (with `tasks/` and `.chains/`) on its home (default the area's first machine, else this
  computer; `""` is this computer), `~/projects/<id>` unless `--folder` registers another, and adds
  the project to the settings, keeping every other key and any save made meanwhile (the file is
  written back as JSON with 2-space indents). It refuses a taken id or a folder it can't make.
- `tower-project folder <project id> <machine> <path>` makes and sets the project's folder on one
  machine (`""`: this computer).
- `tower-project ls [--area <id>]` lists them; `tower-project move <task id> <project id | none>`
  relabels the task's lead, on any machine, and moves no files.
- `tower-new --project <id> <recipe id> "<words>"` starts a task in a project (the recipe must be
  of the project's area).

## The Eye

One Eye per area, started by hand: its icon, or `tower-eye start` (nothing starts by itself). The list shows and talks to the
shown area's Eye only: its row above the area row, the composer's Eye chip, the start icon and
End. A waiting Eye counts in its area's red number. It runs on this computer in a space
"Eye · <area>", labelled `tower.eye=1` and `tower.area=<area id>`, with `TOWER_AREA` in its
environment beside `TOWER_NEW` and `TOWER_CONFIG`.

An Eye names each task it starts: `tower-new --title "<Name>" [--yours] <recipe id> "<words>"`
(`--yours` when you gave the name). It starts work that belongs to a project of its area in it
(`--project`), loose when none fits, and asks when unsure; it makes a project only when you ask
(`tower-project new`) and moves a task only on your word. An Eye gives a task whose lead ended a fresh one with
`tower-new --task <id> <recipe id> "<words>"` (`--as worker` adds a worker instead), never a new
task.

An Eye keeps to its area by its rules and one check, not by a wall:
- **Checked:** `tower-new` sends the Eye's area with the request, and Agent Tower refuses a recipe
  of another area. An agent that unsets `TOWER_AREA` or writes the request file itself gets past
  it.
- **Rules only:** `hc ls --json` shows every terminal on every machine, and `hc send` reaches any
  of them. The skill tells an Eye to look at and message its own area's tasks only, and to send
  work for another area back to you.

An Eye started before Eyes were per area (no `tower.area`) still works: it shows in every area
that has no Eye of its own and doesn't say `eye: false`, until you end it. Each area keeps the
words you typed for its Eye, and an Eye's space never shows as a space row.

## Old spaces as tasks: tower-adopt

`tower-adopt` sits beside `tower-new` in the mod folder; Agent Tower must be showing.

- `tower-adopt` is a dry run: one line per space, and nothing changes.
  `name [space id] (machine, quiet 3d) → "title" in area: lead t4, workers t5 t6`, or why the
  space is left alone (it already hosts a task, nothing in it is live, it is the Eye's).
- `tower-adopt --apply` makes every space it can into a task, by labels only: no agent is started,
  stopped or messaged. Run again, it changes nothing.
- One space is one task, titled with the space's name. A home-folder name (`~`, your user name,
  `Downloads`) takes the lead's own title instead. No two tasks share a title: a clash adds the
  other machine's name, else a number. The area comes from the machine. The lead is the space's
  first agent (first tab, first pane); its other agents are workers. A plain shell belongs to the
  task quietly (it sits in a tab of the space, so it gets no row). Finished terminals are left alone.
- One space at a time, by hand:
  `tower-adopt [--apply] --space <id or name> [--title <words>] [--lead <address>] [--area <id>]`.
  The id is on each line of the dry run; a name several spaces share needs the id. The lead must
  be a live terminal of that space. A dry run with the same flags shows exactly what `--apply`
  will do.

## Views

The view switch changes what the centre shows, without restarting anything or losing the
selection: **List** (the terminals, as before), **Board** (every area at once, a column per
state), **Timeline** (each task's agents over time) or **Radar**. Keys: `ctrl-s s`, `ctrl-s o`,
`ctrl-s g`, `ctrl-s r` (and `ctrl-s v` for a watchlist where an area has one). Where the switch
sits is a variant (right-click on the area row): a bar above the centre (the default), one icon
in the list's header, or a row at the foot of the list. The monitor icon lets a view take the
whole window by hiding the list; the same icon brings it back. A task clicked in a view opens it
on the list's screen, and "‹ Board" goes back. Every view draws from the same model, marks and
words.

**Areas.** Clicking an area, or `ctrl-s a` for the next one, opens that area's own window when its
settings name a `layout` (the one moment Herdr restarts the mods), offers only its `views`, and
shows its `buttons` (recipes). Each area comes back on what it was left on: its view, its shape,
its selected task and the terminal in front, and the list's folds; an area visited for the first
time opens on its first task, Needs you first. Words typed in the composer come back too. Lost on
an area switch: a peek or the search that was open, scroll positions, and about half a second of
redraw.

Every switch of a view, a shape or a variant is appended to `~/.config/agent-tower/use.jsonl`
with its time and whether a click or a key made it, and `use.md` beside it sums it up: how often
each was chosen and, as an estimate, how long each view was on screen (counted only while the
Herdr window was in front).

### Timeline: what it keeps, and what it cannot know

The list records every change of an agent's state to `~/.config/agent-tower/timeline/`, once a
second from a timer, so it records while its window is covered or minimized and while the list
itself is hidden (the whole-window shape):
- `events.json`: states, where you looked and gaps, the last 2 days (7 until the first hourly move);
- `screens.json`: the last 18 lines of an agent's screen when it stopped, asked or finished, 26 hours;
- the long past, moved out of `events.json` once an hour:
  - `tasks/<task>.json`, one file per task, thinned with age. Past 7 days, working stretches
    under 10 minutes apart merge and messages keep 120 characters; past 30 days, under an hour
    and 60 characters. Where you looked stays exact for 7 days, then one per agent per hour.
  - `index.json` names the task files.
  - `ended.json`: 90 days after a task ended, its file goes and one line stays (title, area,
    from and to, agents, asks, time working, longest ask), kept a year.
  - The folder stays under 25 MiB: past it, old looks go first, then ended tasks fold into
    `ended.json` (oldest first), then live tasks thin a step further (oldest first).

They stay on this computer. `screens.json` holds what your agents printed, and the task files
keep their asks and Done messages cut short, so treat them like their transcripts. Timeline draws what was not recorded as a grey band, never as a quiet agent:

- **Before you installed it**, nothing. An agent already running gets "Before recording" up to
  the moment the list first saw it.
- **While Herdr is closed or the computer sleeps**, no one watches. hc keeps running, so when you
  come back each agent's state and since when are right, but changes in between are lost, and
  so are agents that ended and were removed meanwhile. A computer that wakes for a few seconds
  while asleep leaves one band: gaps under 10 seconds apart are joined, those seconds included.
- **While a machine does not answer**, nothing from it. After it comes back, the time of a change
  there is when Herdr saw it.
- **A layout without agent-tower** records nothing, because Herdr has no background mod. Every
  agent-tower layout has it.
- **Faster than a second:** an agent that asks and is answered within a second or two may not show.
  Its screen is read just after the change, not at it.
- **Where you looked** is focus inside Herdr with its window in front. Reading an agent elsewhere
  doesn't count, and what you typed is never recorded.

Words: an **Eye** is an area's agent you tell what you want; an **area** is Work or Personal; a **task**
is one piece of work; a **project** is a named home for many tasks, its memory on one machine; its **lead** plans and delegates; **workers** do the parts; a
**recipe** says where and with which agent a lead starts.
