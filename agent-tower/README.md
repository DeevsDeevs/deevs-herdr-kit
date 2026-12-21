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

`tower` puts the list in the sidebar and Details in its own column. An area may name a layout of
your own as its window (`layout`, below). A layout file from before the views went still works:
its bar above the centre is hidden and its stage stays empty. The start script for the Eye,
`tower-new`, `tower-project` and `tower-eye` (below) ship inside the mod folder. Bind the window in `keys.json`
([keys.json](keys.json)): `{ "global": { "ctrl-s t": "mod.open:agent-tower" } }`.

Install the entire `tower` skill at `~/.agents/skills/tower/` on every participating
machine. A lead's first message names it and gives the facts of its start.
Hover over a task’s status dot or the Eye icon to see whether new instructions
are waiting. The agent runs `node ~/.agents/skills/tower/tower.mjs sync` on its
next safe turn. The hint clears when Tower supplies the text. It cannot tell
how much of the output the agent read. Hovering never wakes an agent.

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
  the Eye and leads, Opus for workers). A file may name just one.
- `areas`: `[{ "id", "label" }]`, plus per area:
  - `default`: true for the area shown first;
  - `machines`: hc machines whose tasks belong here (the first is where it "lives", so rows
    don't print it);
  - `layout`: its own window (a layout name): switching to it switches layout;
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
  (default `~/tasks`): `<taskRoot>/<slug>-<task id>`, the slug from the task's title at birth,
  else from the first few words of the request, made on the lead's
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
- `perf`: `true` appends one line per render (the list or the panel, milliseconds, elements; for
  the list also the model pass's milliseconds and one word for what made it run, and for a draw
  over 30 ms each part's milliseconds and its largest single step), per command (its kind,
  milliseconds), per cut-off render (which copy, how far it got; for the list also its parts and
  largest step so far) and per one-second tick
  that ran over 300 ms late (how late) to `<tower folder>/perf.jsonl`, no terminal text; past
  1 MiB the file moves to `perf.jsonl.1`. Off by default.

Keys from older versions are ignored: `doneSignal`, and an area's `views`, `buttons` and `todo`.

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

- **This computer:** `hc machine ls`, `label`, `kill`, `rm`, `ls`, `get` and `send` (to the
  shown area's Eye, only what you type, never `--force`). Worker cleanup checks receipt IDs
  with local `sha256sum` or `shasum` when needed. It passes only a terminal ID and creation time
  to the checksum tool. When reviewing workers, Tower runs its bundled `worker-owner.py`
  via Python 3.9+ on their machine. It reads the existing private hc socket, checks the
  terminal roster and returns fingerprints without terminal text. After you confirm,
  it rechecks the fingerprint and requests each end on that same connection.
  Tower uses `mkdir`, `ls`, `date`, `rm` on
  `~/.config/agent-tower/inbox` and `outbox`, which `tower-new`, `tower-project` and `tower-eye`
  write; Herdr's `knownAgents()` for the picker's icons; `open` or `xdg-open`
  for a pull request link. It reads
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
  With private `tower-workers.json` preferences and the current `refresh.mjs`,
  this script requires an initial Tower worker receipt. An old direct launch
  stops before starting the model. Use `tower spawn` or `tower review` for the
  assigned job. This is a compatibility check. It cannot prevent intentional overrides.
- **The machine an Antigravity agent starts on** (a lead, a new member, a worker through
  `$TOWER_WORKER`, the Eye): `sh` reads the folder's real path there (`pwd -P`), and agy starts
  with `--settings '{"trustedWorkspaces":["<that path>"]}'`, so it does not stop on "Do you trust
  the contents of this project?". agy adds that to its own settings for the session only: nothing
  is written, and `~/.gemini/antigravity-cli/settings.json` need not exist. An agent whose argv
  already carries `--settings` starts as written.
- **The machine a task runs on:** for the panel `python3` with
  [read.py](mods/agent-tower-panel/read.py), which reads
  the lead's and workers' transcripts under `~/.claude`, `~/.codex`, `~/.pi` or, for agy,
  `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` (found
  with `ps` and `lsof` or `/proc`; agy's conversation database is never opened, and an idle agy is
  matched by the message it was started with, the conversation's whole first message, begun
  after that agy started (`ps`); `history.jsonl` tells its folder and whether it left that
  conversation; transcripts last written before it started are not opened), runs `git` in their
  folders, `gh pr view` there when `gh` is installed, and `node ~/.agents/skills/chains/chain.mjs`
  for the newest chain link.
- **Restart lead:** `hc get <lead>` for when hc saw its agent end; `hc read <lead> --lines 400` for the
  exit line its agent printed (only the conversation id in it is used); `python3` with read.py on the
  lead's machine to find the conversation it was started with (the transcripts above, by folder and
  time; an ended agy lead by the message it was started with, within the time hc gives for it, only
  conversations whose folder was made when it started opened (`stat`)); once per quit and again
  when chosen. Right before typing, `hc read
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
- **End finished workers…** on one task shows up to 12 names and exact addresses per page.
  Keep running is selected first. End applies only to the displayed page. It rechecks after
  five seconds and before each end. The lead must be idle or done with no open question.
  It skips workers on a different machine from the lead, open tabs, kept workers, parents,
  nested workers, unknown launches and unconfirmed reports. It leaves the lead running
  and keeps normal hc history.
  Every linked machine must return a live row so Tower can check for children. An empty
  machine can block cleanup too. Stop cancels the remaining workers. Avoid sending new
  work during cleanup. Stop cannot withdraw an end already sent. hc cannot check a
  turn and end it atomically, and unsent drafts may be invisible.
- Right-click the Idle, Earlier or Done header to end every task in it, after one question that
  counts them, their agents and plain shells. Working and Needs you have no such menu.
- A task's shell (`task.role=shell`) without a tab of its own (started with `hc run`, or parked: no
  `herdr.space` label, or an empty one) is listed under the task after the workers, and in Details
  under "Shells". A shell in a tab has no row. In a task with no live lead, Details lists its shells
  under "Workers" (they are all that is left of it); the list still shows them as shell rows.
- **New lead** gives a task a fresh lead in a new tab of its space and folder, as the same task.
  The old lead stays as a worker while its agent runs, else as a plain shell; its question is
  cleared. The new lead asks the old one for a handover (a chain link and its open question, the
  skill's `handover` command with the old lead's address from its first message) unless it is
  blocked on you; the old one answers and stops leading for good, passing on only the workers'
  reports that still reach it.
  The new lead asks you again what still waits on you, and the task's workers report to the new
  lead from then on (the skill's `report` command finds it). A row whose lead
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
- The eye icon in the header starts the shown area's Eye; right-click the Eye to end it.
- Another area with something done you have not seen shows a dot by its name. A right-click on
  the area row opens its menu (New task).
- Narrow the sidebar below 160px for the rail.
- A row that isn't a task yet has "Make a task" in its right-click menu.
- A space made with the list's "New space" is a task from birth: titled with the space's name, in
  the area shown. An agent you open later in one of its tabs joins it as a worker.
- Earlier lists its tasks newest first, one line each.
- A task is named once: at its start by the Eye (`tower-new --title`), else by its lead once it
  understands the work (the skill's `title` command, which never writes over your name or the
  Eye's); after that only you rename it (Rename). Until then the list shows your words.
- Herdr's own screens name a task's space after its title and its tabs lead, a worker's role
  (its hc name without the task id), shell or Eye. A task with no title yet has a "New task"
  space with a "lead" tab until it is named. A space still carrying Herdr's own name (its
  folder's) takes its task's title at once; only a name someone typed is kept.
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

If `tower-new`, `tower-project` or `tower-eye` times out after queueing, the action can still
finish. Check Tower and look for the reported request ID in `outbox/<requestId>.json` under
`AGENT_TOWER_DIR` (default `~/.config/agent-tower`). Uncollected replies expire after ten
minutes. A missing reply leaves the outcome unknown. Verify the result before retrying.

An Eye keeps to its area by its rules and one check, not by a wall:
- **Checked:** `tower-new` sends the Eye's area with the request, and Agent Tower refuses a recipe
  of another area. An agent that unsets `TOWER_AREA` or writes the request file itself gets past
  it.
- **Rules only:** `hc ls --json` shows every terminal on every machine, and `hc send` reaches any
  of them. The skill tells an Eye to look at and message its own area's tasks only, and to send
  work for another area back to you.

Each area keeps the words you typed for its Eye, and an Eye's space never shows as a space row.
An Eye from before Eyes were per area (no `tower.area`) is no area's and does not show: end it by
hand (`hc kill <address>`).

## A space as a task

A space made outside Tower (no task in it yet) has "Make a task" in its row's right-click menu. It
becomes one task by labels only: no agent is started, stopped or messaged. It is titled with the
space's name; a home-folder name (`~`, your user name, `Downloads`) takes the lead's own title
instead. No two tasks share a title: a clash adds the other machine's name, else a number. The area
comes from the machine. The lead is the space's first agent (first tab, first pane); its other agents
are workers. A plain shell belongs to the task quietly. Finished terminals are left alone. A space
that already holds a task is left alone, and an older agent beside it becomes a task of its own.
(`tower-adopt`, which did this for every space made before Tower, was removed.)

## Areas

Clicking an area, or `ctrl-s a` for the next one, shows it; an area whose settings name a `layout`
opens that window (the one moment Herdr restarts the mods). Each area comes back on what it was
left on: its selected task and the terminal in front, and the list's folds; an area visited for the
first time opens on its first task, Needs you first. Words typed in the composer come back too. Lost
on an area switch: a peek or the search that was open, scroll positions, and about half a second of
redraw.

Words: an **Eye** is an area's agent you tell what you want; an **area** is Work or Personal; a **task**
is one piece of work; a **project** is a named home for many tasks, its memory on one machine; its **lead** plans and delegates; **workers** do the parts; a
**recipe** says where and with which agent a lead starts.
