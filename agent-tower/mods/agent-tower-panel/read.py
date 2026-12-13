# One read for the tower panel on one machine: the lead's transcript, how long each worker's own
# transcript has been quiet, git for the members' folders, the branch's pull request and the newest
# chain link. argv[1]: JSON {lead?: {pid, argv, cwd}, workers: [{key, pid, argv, cwd}], cwds,
# lead_cwd?, launch? (the lead's launch folder: launch_gone when it is not there), chain,
# gh_skip: [root]}. Prints JSON (at most 64 KB). Every time is "seconds ago" on this machine's
# clock: the mod never compares clocks.
# find_transcript and its helpers come from agent-images/extract.py (same kit, MIT).
import concurrent.futures
import datetime
import glob
import json
import os
import re
import shlex
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
NOW = time.time()
TAIL = 2 * 1024 * 1024
MESSAGE_MAX = 4000
REPORT_MAX = 600
PROMPT_MAX = 300
HC_FROM = re.compile(r'<hc from="([^"]+)"[^>]*>(.*?)(?:</hc>|$)', re.S)
# Antigravity (agy) keeps its conversation's database open while it runs; the transcript of that
# conversation is a JSONL file beside it, under brain/<id>.
AGY_CONVERSATION = re.compile(r"^(.*/antigravity-cli)/conversations/([^/]+)\.db$")
AGY_REQUEST = re.compile(r"<USER_REQUEST>\n?(.*?)\n?</USER_REQUEST>", re.S)
AGY_HOME = f"{HOME}/.gemini/antigravity-cli"
# Typed into agy to leave a conversation for a new one (history.jsonl keeps the old one's id).
AGY_LEAVE = ("/clear", "/new", "/resume")


def held(path):
    return path.endswith(".jsonl") or bool(AGY_CONVERSATION.match(path))


# The process table, read once per run: one ps for every agent asked about, not one each.
KIDS = None
# {pid: program name} and {pid: seconds since it started}, from the same ps.
NAMES = {}
AGES = {}
AGY_NAMES = ("agy", ".agy-wrapped")


# ps's etime, [[dd-]hh:]mm:ss (Linux and macOS alike), in seconds.
def elapsed(etime):
    days, _, clock = etime.rpartition("-")
    try:
        return int(days or 0) * 86400 + sum(int(x) * 60 ** k for k, x in enumerate(reversed(clock.split(":"))))
    except ValueError:
        return None


def tree(root):
    global KIDS
    if KIDS is None:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,etime=,comm="], capture_output=True, text=True).stdout
        KIDS = {}
        for row in out.splitlines():
            parts = row.split(None, 3)
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                KIDS.setdefault(int(parts[1]), []).append(int(parts[0]))
                AGES[int(parts[0])] = elapsed(parts[2]) if len(parts) > 2 else None
                NAMES[int(parts[0])] = os.path.basename(parts[3].strip()) if len(parts) == 4 else ""
    kids = KIDS
    pids, todo = [], [root]
    while todo:
        p = todo.pop()
        pids.append(p)
        todo.extend(kids.get(p, []))
    return pids


# Without /proc (macOS): the transcripts (held) each process holds open, from one lsof for every agent's
# processes (open_prefetch), not one lsof per agent. {pid: [path]}.
OPEN = {}


def open_prefetch(pids):
    want = sorted({p for p in pids if p and p not in OPEN})
    if not want or os.path.isdir("/proc"):
        return
    try:
        out = subprocess.run(["lsof", "-Fpn", "-p", ",".join(map(str, want))], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return
    for p in want:
        OPEN[p] = []
    pid = None
    for row in out.splitlines():
        if row.startswith("p") and row[1:].isdigit():
            pid = int(row[1:])
        elif row.startswith("n") and held(row[1:]) and pid in OPEN:
            OPEN[pid].append(row[1:])


def open_jsonl(pids):
    # No pid, nothing to ask: on macOS `lsof -p ""` would list every open file on the machine.
    if not pids:
        return
    if not os.path.isdir("/proc") and all(p in OPEN for p in pids):
        for p in pids:
            yield from OPEN[p]
        return
    if os.path.isdir("/proc"):
        for p in pids:
            for fd in glob.glob(f"/proc/{p}/fd/*"):
                try:
                    path = os.readlink(fd)
                except OSError:
                    continue
                if held(path):
                    yield path
    else:
        out = subprocess.run(["lsof", "-Fn", "-p", ",".join(map(str, pids))], capture_output=True, text=True, timeout=10).stdout
        for row in out.splitlines():
            if row.startswith("n") and held(row[1:]):
                yield row[1:]


def newest(pattern):
    files = glob.glob(pattern)
    return max(files, key=os.path.getmtime) if files else None


def find_transcript(pid, argv, cwd):
    pids = tree(pid) if pid else []
    for p in pids:
        try:
            sid = json.load(open(f"{HOME}/.claude/sessions/{p}.json"))["sessionId"]
        except (OSError, ValueError, KeyError):
            continue
        hit = glob.glob(f"{HOME}/.claude/projects/*/{sid}.jsonl")
        if hit:
            return hit[0]
    for path in open_jsonl(pids):
        agy = AGY_CONVERSATION.match(path)
        if agy:
            # Not written yet in a session's first seconds: nothing, never another conversation's.
            path = f"{agy.group(1)}/brain/{agy.group(2)}/.system_generated/logs/transcript.jsonl"
            return path if os.path.isfile(path) else None
        if "/.codex/sessions/" in path or "/.pi/agent/sessions/" in path or "/.claude/projects/" in path:
            return path
    if "--session" in argv:
        path = os.path.expanduser(argv[argv.index("--session") + 1])
        if os.path.isfile(path):
            return path
    name = os.path.basename(argv[0]) if argv else ""
    if name == "pi" and cwd:
        return newest(f"{HOME}/.pi/agent/sessions/--{cwd.strip('/').replace('/', '-')}--/*.jsonl")
    agy = [p for p in pids if NAMES.get(p) in AGY_NAMES]
    if agy:
        return quiet(agy_idle, argv, cwd, AGES.get(agy[0]))
    return None


# What agy code raises (an odd record in agy's files) means nothing found: it never breaks the reply
# for other agents.
def quiet(f, *args):
    try:
        return f(*args)
    except Exception:
        return None


# agy's first messages, {transcript: (loose text, seconds ago it was sent)}, read once per run.
AGY_FIRST = {}
# ps's etime is whole seconds; created_at is not.
AGY_SLACK = 2


def agy_transcript(cid):
    return f"{AGY_HOME}/brain/{cid}/.system_generated/logs/transcript.jsonl"


def agy_cid(path):
    return path.split("/brain/")[1].split("/")[0]


# history.jsonl's rows (its last 256 KB), read once per run. agy writes a row per message typed after
# the start, with its folder; never the -i first message.
AGY_HISTORY = None
# {conversation id: {folder as written}}
AGY_WHERE = None


# A history row of the shape agy writes; any other is left out.
def agy_row(r):
    return isinstance(r, dict) and isinstance(r.get("conversationId"), str) \
        and (r.get("workspace") is None or isinstance(r["workspace"], str) and "\0" not in r["workspace"]) \
        and (r.get("timestamp") is None or type(r["timestamp"]) in (int, float)) \
        and (r.get("display") is None or isinstance(r["display"], str))


def agy_history():
    global AGY_HISTORY, AGY_WHERE
    if AGY_HISTORY is None:
        try:
            AGY_HISTORY = [r for r in records(f"{AGY_HOME}/history.jsonl", 262144) if agy_row(r)]
        except OSError:
            AGY_HISTORY = []
        AGY_WHERE = {}
        for r in AGY_HISTORY:
            if r.get("conversationId") and r.get("workspace"):
                AGY_WHERE.setdefault(r["conversationId"], set()).add(r["workspace"])
    return AGY_HISTORY


# The one folder history.jsonl puts a conversation in (real path); None when it names none or several.
def agy_folder(cid):
    agy_history()
    where = {os.path.realpath(w) for w in AGY_WHERE.get(cid, ())}
    return where.pop() if len(where) == 1 else None


# Whether history.jsonl puts a conversation in any folder other than `cwd`.
def agy_elsewhere(cid, cwd):
    agy_history()
    return any(os.path.realpath(w) != os.path.realpath(cwd) for w in AGY_WHERE.get(cid, ()))


# Conversations history.jsonl puts in exactly one folder, with their transcripts: the only agy
# conversations whose folder a record says for sure.
def agy_placed():
    agy_history()
    return [(cid, agy_transcript(cid)) for cid in AGY_WHERE if agy_folder(cid) and os.path.isfile(agy_transcript(cid))]


# The message agy was started with: the word after the run line's last -i (Herdr appends a task
# there), or the one after a Tower worker script ($TOWER_WORKER runs agy -i "$@").
def agy_brief(argv):
    for i in range(len(argv) - 2, -1, -1):
        if argv[i] == "-i":
            return argv[i + 1]
    if len(argv) >= 2 and os.path.basename(argv[-2]).startswith("worker-"):
        return argv[-1]
    return None


# Whether a run line runs agy: a word before the message is agy (Herdr's wrapper, a lead's argv), or
# it is a Tower worker script (on this machine) whose exec line runs agy. A script's name says only
# the agent's id in the settings.
def agy_named(argv):
    if any(os.path.basename(w) in AGY_NAMES for w in argv[:-1]):
        return True
    if len(argv) < 2 or not os.path.basename(argv[-2]).startswith("worker-"):
        return False
    try:
        with open(argv[-2], errors="replace") as f:
            lines = f.read(8192).splitlines()
        run = next(shlex.split(line) for line in lines if line.startswith("exec "))
        return os.path.basename(run[1]) in AGY_NAMES
    except (OSError, ValueError, StopIteration, IndexError):
        return False


def agy_first(path):
    if path not in AGY_FIRST:
        AGY_FIRST[path] = (None, None)
        try:
            with open(path, "rb") as f:
                d = json.loads(f.readline(TASK_HEAD["agy"]))
            said = [e[1] for e in events(d) if e[0] == "prompt"] if isinstance(d, dict) else []
            if said:
                AGY_FIRST[path] = (loose(said[0]), stamp(d))
        except (OSError, ValueError):
            pass
    return AGY_FIRST[path]


# An idle agy has closed its conversation's database: its conversation is then the one whose whole
# first message is the message it was started with and that began after this agy started (age: its
# seconds, from ps), if exactly one is. None when its folder is known and another, or when it has left
# that conversation since (/clear, or another conversation was typed into in its folder).
def agy_idle(argv, cwd, age):
    brief = loose(agy_brief(argv) or "")
    if not brief or age is None:
        return None
    started = NOW - age - AGY_SLACK
    fits = []
    for path in glob.glob(agy_transcript("*")):
        try:
            # Last written before this agy started: not its conversation, and never opened.
            if os.path.getmtime(path) < started:
                continue
        except OSError:
            continue
        said, at = agy_first(path)
        if said == brief and at is not None and at <= age + AGY_SLACK:
            fits.append(path)
    if len(fits) != 1:
        return None
    cid = agy_cid(fits[0])
    here = os.path.realpath(cwd) if cwd else None
    since = os.path.getmtime(fits[0])
    for row in agy_history():
        if row.get("conversationId") == cid:
            if str(row.get("display") or "").strip().split(" ")[0] in AGY_LEAVE:
                return None
            if here and row.get("workspace") and os.path.realpath(row["workspace"]) != here:
                return None
        elif row.get("conversationId") and here and os.path.realpath(row.get("workspace") or "/") == here \
                and (row.get("timestamp") or 0) / 1000 > since:
            return None
    return fits[0]


def ago(stamp):
    if not isinstance(stamp, str):
        return None
    try:
        # Python before 3.11 (macOS's own python3 is 3.9) takes only 3 or 6 fraction digits.
        stamp = re.sub(r"\.(\d+)", lambda m: "." + (m.group(1) + "000000")[:6], stamp.replace("Z", "+00:00"))
        return max(0, NOW - datetime.datetime.fromisoformat(stamp).timestamp())
    except ValueError:
        return None


# A record's time: "timestamp" in Claude's, Codex's and pi's transcripts, "created_at" in agy's.
def stamp(d):
    return ago(d.get("timestamp") or d.get("created_at"))


def texts(content, kinds):
    if isinstance(content, str):
        return [content]
    if not isinstance(content, list):
        return []
    return [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") in kinds]


def records(path, tail):
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if size > tail:
            f.seek(size - tail)
            f.readline()
        for line in f:
            try:
                yield json.loads(line)
            except ValueError:
                continue


# One pass over the tail of a transcript, whatever wrote it, as a list of events:
# ("say", id, text, ago) an assistant's words; ("prompt", text, ago) a new turn; ("tool", name, call
# id, ago) a call was made; ("result", call id, ago) one was answered; ("compact", ago).
def events(d):
    if not isinstance(d, dict):
        return
    kind = d.get("type")
    at = stamp(d)
    # Claude Code
    if kind == "assistant" and isinstance(d.get("message"), dict):
        m = d["message"]
        for b in m.get("content") or []:
            if isinstance(b, dict) and b.get("type") == "text" and b.get("text", "").strip():
                yield ("say", m.get("id"), b["text"], at)
            elif isinstance(b, dict) and b.get("type") == "tool_use":
                yield ("tool", b.get("name"), b.get("id"), at)
        return
    if kind == "user" and isinstance(d.get("message"), dict):
        content = d["message"].get("content")
        if isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            for b in content:
                if isinstance(b, dict) and b.get("type") == "tool_result":
                    yield ("result", b.get("tool_use_id"), at)
        elif not d.get("isMeta") and not d.get("isCompactSummary"):
            yield ("prompt", "\n".join(texts(content, ("text",))), at)
        return
    if kind == "system" and d.get("subtype") == "compact_boundary":
        yield ("compact", at)
        return
    if kind == "summary":
        yield ("compact", None)
        return
    # Codex
    p = d.get("payload") if isinstance(d.get("payload"), dict) else {}
    if kind == "response_item":
        if p.get("type") == "message" and p.get("role") == "assistant":
            text = "\n".join(texts(p.get("content"), ("output_text",)))
            if text.strip():
                yield ("say", p.get("id"), text, at)
        elif p.get("type") == "message" and p.get("role") == "user":
            text = "\n".join(texts(p.get("content"), ("input_text",)))
            if "<hc from=" in text:
                yield ("prompt", text, at)
        elif p.get("type") in ("function_call", "custom_tool_call", "local_shell_call"):
            yield ("tool", p.get("name"), p.get("call_id"), at)
        elif p.get("type") in ("function_call_output", "custom_tool_call_output"):
            yield ("result", p.get("call_id"), at)
        return
    if kind == "event_msg":
        if p.get("type") in ("task_started", "user_message"):
            yield ("prompt", p.get("message") or "", at)
        elif p.get("type") == "context_compacted":
            yield ("compact", at)
        return
    if kind == "compacted":
        yield ("compact", at)
        return
    # pi
    if kind == "message" and isinstance(d.get("message"), dict):
        m = d["message"]
        role = m.get("role")
        if role == "assistant":
            for b in m.get("content") or []:
                if isinstance(b, dict) and b.get("type") == "text" and b.get("text", "").strip():
                    yield ("say", d.get("id"), b["text"], at)
                elif isinstance(b, dict) and b.get("type") == "toolCall":
                    yield ("tool", b.get("name"), b.get("id"), at)
        elif role == "toolResult":
            yield ("result", m.get("toolCallId"), at)
        elif role == "user":
            yield ("prompt", "\n".join(texts(m.get("content"), ("text",))), at)
        return
    if kind == "compaction":
        yield ("compact", at)
        return
    # agy: one record per step. A model step holds its words and its tool calls (no call ids); the
    # tools' output comes back as GENERIC steps.
    if "step_index" in d:
        text = d.get("content") if isinstance(d.get("content"), str) else ""
        if kind == "USER_INPUT":
            asked = AGY_REQUEST.search(text)
            yield ("prompt", asked.group(1) if asked else text, at)
        elif kind == "PLANNER_RESPONSE":
            if text.strip():
                yield ("say", d.get("step_index"), text, at)
            for call in d.get("tool_calls") if isinstance(d.get("tool_calls"), list) else []:
                yield ("tool", call.get("name") if isinstance(call, dict) else None, None, at)
        elif kind == "GENERIC" and d.get("source") == "MODEL":
            yield ("result", None, at)


def read_transcript(path, tail, with_text):
    out = {"written_s": None, "open_tool": False}
    last = None  # [id, [texts], ago]
    turn = compact = prompt = None
    reports = {}
    for d in records(path, tail):
        # Last moved: the newest timestamped record. Claude Code appends untimestamped ones
        # (mode, title, last-prompt) to sessions that sit idle, which would move the mtime.
        stamped = stamp(d) if isinstance(d, dict) else None
        if stamped is not None and (out["written_s"] is None or stamped < out["written_s"]):
            out["written_s"] = stamped
        for e in events(d):
            if e[0] == "say":
                if last and last[0] == e[1] and e[1] is not None:
                    last[1].append(e[2])
                    last[2] = e[3]
                else:
                    last = [e[1], [e[2]], e[3]]
                out["open_tool"] = False
            elif e[0] == "tool":
                out["open_tool"] = True
            elif e[0] == "result":
                out["open_tool"] = False
            elif e[0] == "prompt":
                out["open_tool"] = False
                turn = e[2]
                if e[1].strip():
                    prompt = [e[1].strip(), e[2]]
                if with_text:
                    for who, said in HC_FROM.findall(e[1]):
                        reports[who] = {"from": who, "text": said.strip()[:REPORT_MAX], "ago_s": e[2]}
            elif e[0] == "compact":
                compact = e[1] if e[1] is not None else out["written_s"]
    if out["written_s"] is None:
        out["written_s"] = max(0, NOW - os.path.getmtime(path))
    if not with_text:
        return out
    text = "\n\n".join(t.strip() for t in last[1]) if last else None
    out.update({
        "last": {"text": text[:MESSAGE_MAX], "cut": len(text) > MESSAGE_MAX, "ago_s": last[2]} if last else None,
        "turn_ago_s": turn,
        "prompt": {"text": prompt[0][:PROMPT_MAX], "ago_s": prompt[1]} if prompt else None,
        "compact_ago_s": compact,
        "reports": sorted(reports.values(), key=lambda r: r["ago_s"] if r["ago_s"] is not None else 1e12)[:40],
    })
    return out


# ---- Turns, for Timeline's backfill: when each turn started and ended, and how it ended.

# Tools that put a question to the person and wait for the answer.
QUESTION_TOOLS = {"AskUserQuestion", "request_user_input", "ask_user", "askUserQuestion", "question"}
# Turns read back from the end, a block more each time, until a record is older than since; never
# more than TURNS_CAP (the answer says when it stopped there).
TURNS_BLOCK = 1024 * 1024
TURNS_CAP = 256 * 1024 * 1024
TURNS_MAX = 500
QUESTION_MAX = 200


# The first timestamp at or after `offset` (a few lines in), as seconds ago; None if there is none.
def first_ago(path, offset):
    with open(path, "rb") as f:
        f.seek(offset)
        if offset:
            f.readline()
        for _ in range(200):
            line = f.readline()
            if not line:
                return None
            try:
                at = stamp(json.loads(line))
            except (ValueError, AttributeError):
                continue
            if at is not None:
                return at
    return None


# How much of a transcript's end to read so it reaches `since_ago` seconds back: blocks doubling
# from the end, each checked by its first timestamp only, until one is older or the file starts.
# Returns (bytes, capped).
def tail_since(path, since_ago):
    size = os.path.getsize(path)
    tail = TURNS_BLOCK
    while tail < size:
        if tail >= TURNS_CAP:
            return TURNS_CAP, True
        first = first_ago(path, size - tail)
        if first is not None and first >= since_ago:
            return tail, False
        tail *= 2
    return size, False


def ends_with_question(text):
    last = (text or "").strip().split("\n\n")[-1].strip()
    return last if last.endswith("?") else None


# (turns, covers): turns [{start, end, ended, question?, asks}] in epoch seconds on this clock, oldest
# first; covers: the earliest time read (the tail's start), so what lies before it shows as unknown.
# A turn starts at a prompt and ends at its last event. ended: "ask-tool" (a question tool left
# unanswered), "question" (its last words end on "?" and no tool call came after them), "answer", or
# None (it said nothing). asks: every question-tool wait in the turn, [from, to or None].
def turns_of(path, tail):
    out, cur, earliest = [], None, None
    epoch = lambda a: None if a is None else round(NOW - a, 3)

    def done(t):
        if t is None:
            return
        asks = [[epoch(a), epoch(t["answered"].get(cid))] for cid, a in t["asks"]]
        open_ask = any(to is None for _, to in asks)
        question = ends_with_question(t["said"]) if t["said"] is not None and t["said_last"] else None
        ended = "ask-tool" if open_ask else "question" if question else "answer" if t["said"] is not None else None
        row = {"start": epoch(t["start"]), "end": epoch(t["end"]), "ended": ended, "asks": asks}
        if question and not open_ask:
            row["question"] = question.split("\n")[-1][-QUESTION_MAX:]
        out.append(row)

    for d in records(path, tail):
        stamped = stamp(d) if isinstance(d, dict) else None
        if stamped is not None and (earliest is None or stamped > earliest):
            earliest = stamped
        for e in events(d):
            at = e[-1] if e[0] != "compact" else None
            if e[0] == "prompt":
                if at is None:
                    continue
                # Codex says task_started and user_message for one turn: the second joins the first.
                if cur and not cur["events"]:
                    continue
                done(cur)
                cur = {"start": at, "end": at, "said": None, "said_last": False, "asks": [], "answered": {}, "events": 0}
                continue
            if cur is None or at is None:
                continue
            cur["events"] += 1
            cur["end"] = min(cur["end"], at)
            if e[0] == "say":
                cur["said"], cur["said_last"] = e[2], True
            elif e[0] == "tool":
                cur["said_last"] = False
                if isinstance(e[1], str) and e[1] in QUESTION_TOOLS:
                    cur["asks"].append((e[2], at))
            elif e[0] == "result" and e[1] is not None:
                cur["answered"].setdefault(e[1], at)
    done(cur)
    return out[-TURNS_MAX:], epoch(earliest)


# A run line without the `env K=V ...` in front (the tower skill's spawn starts workers that way). A
# spawn --agent leaves the agent's words in TOWER_AGENT; for agy its run line is an sh -c that hides
# them, so those words stand in, with -i before the brief (the last word) as agy takes it.
def unwrapped(argv):
    if not argv or os.path.basename(argv[0]) != "env":
        return argv
    i, agent = 1, None
    while i < len(argv) and "=" in argv[i] and not argv[i].startswith("-"):
        key, value = argv[i].split("=", 1)
        agent = value if key == "TOWER_AGENT" else agent
        i += 1
    rest = argv[i:]
    words = (agent or "").split()
    if words and rest[:2] == ["sh", "-c"] and len(rest) >= 5 and os.path.basename(words[0]) in AGY_NAMES:
        return [w for w in words if w != "-i"] + ["-i", rest[-1]]
    return rest


def program_named(argv):
    name = os.path.basename(argv[0]) if argv else ""
    return name if name in ("claude", "codex", "pi") else None


def program_of(path):
    return "codex" if "/.codex/" in path else "pi" if "/.pi/" in path else "agy" if "/antigravity-cli/" in path else "claude"


def claude_dir(cwd):
    return f"{HOME}/.claude/projects/{re.sub(r'[^A-Za-z0-9]', '-', cwd)}"


def pi_dir(cwd):
    return f"{HOME}/.pi/agent/sessions/--{cwd.strip('/').replace('/', '-')}--"


# Codex sessions of these local days (YYYY/MM/DD) whose first line names this cwd.
def codex_in(cwd, days):
    found = []
    for day in days:
        for path in glob.glob(f"{HOME}/.codex/sessions/{day}/*.jsonl"):
            try:
                with open(path, "rb") as f:
                    first = json.loads(f.readline() or b"{}")
            except (OSError, ValueError):
                continue
            if (first.get("payload") or {}).get("cwd", "").rstrip("/") == cwd:
                found.append(path)
    return found


# Every transcript written in a folder since `since` (epoch seconds): Claude's and pi's by their
# folder-named directories, Codex's by the cwd in each recent session's first line, agy's by
# history.jsonl (agy_placed).
def folder_transcripts(cwd, since):
    cwd = cwd.rstrip("/") or "/"
    found = glob.glob(f"{claude_dir(cwd)}/*.jsonl") + glob.glob(f"{pi_dir(cwd)}/*.jsonl")
    found += codex_in(cwd, {time.strftime("%Y/%m/%d", time.localtime(t)) for t in (since, (since + NOW) / 2, NOW)})
    found += [p for cid, p in quiet(agy_placed) or [] if agy_folder(cid) == os.path.realpath(cwd)]
    return sorted({p for p in found if os.path.getmtime(p) >= since}, key=os.path.getmtime)


# The newest timestamp in a transcript's last 64 KB, as seconds ago.
def last_ago(path):
    stamps = [stamp(d) for d in records(path, 65536) if isinstance(d, dict)]
    stamps = [a for a in stamps if a is not None]
    return min(stamps) if stamps else None


# An agent hc lists as ended has no pid: its transcript is the one of its program in its folder whose
# first and last records sit inside [created, finished] (epoch seconds), give or take ENDED_SLACK.
# Several fit (agents started side by side in one folder): those whose first message is on the
# terminal's argv (a brief given on the run line), then those that started within ENDED_SLACK of
# created. Unless one is left, None: never a guess.
ENDED_SLACK = 120


def ended_transcript(program, cwd, created, finished, argv):
    cwd = cwd.rstrip("/") or "/"
    if program == "claude":
        found = glob.glob(f"{claude_dir(cwd)}/*.jsonl")
    elif program == "pi":
        found = glob.glob(f"{pi_dir(cwd)}/*.jsonl")
    elif program == "codex":
        found = codex_in(cwd, {time.strftime("%Y/%m/%d", time.localtime(created + d)) for d in (-86400, 0, 86400)})
    elif program in ("agy", None):
        # agy, or a run line that names no program (a worker script, Herdr's shell wrapper).
        return quiet(agy_ended, argv, cwd, created, finished)
    else:
        return None
    fits = []
    for path in found:
        if os.path.getmtime(path) < created - ENDED_SLACK:
            continue
        first, last = first_ago(path, 0), last_ago(path)
        if first is None or last is None:
            continue
        first, last = NOW - first, NOW - last
        if created - ENDED_SLACK <= first and last <= finished + ENDED_SLACK:
            fits.append((path, first))
    if len(fits) > 1:
        line = loose(" ".join(argv[1:]))
        said = [f for f in fits if (lambda t: bool(t) and t in line)(loose(opening(f[0], TASK_HEAD[program])[0] or "")[:100])]
        fits = said or fits
    if len(fits) > 1:
        fits = [f for f in fits if f[1] <= created + ENDED_SLACK]
    return fits[0][0] if len(fits) == 1 else None


# An ended agy (its run line names agy): the one conversation whose whole first message is the run
# line's, begun while the terminal ran and within ENDED_SLACK of its creation, last written by its end
# (give or take ENDED_SLACK), and that history.jsonl puts in no other folder. Twins are counted among
# every conversation written since the creation, before any other narrowing. Only those whose folder
# was made in that start window are opened (agy_born); where that time is unknown, more than
# AGY_OPEN_MAX candidates give nothing rather than opening them all.
AGY_OPEN_MAX = 256


def agy_ended(argv, cwd, created, finished):
    brief = loose(agy_brief(argv) or "")
    if not brief or not agy_named(argv):
        return None
    latest = min(created + ENDED_SLACK, finished + AGY_SLACK)
    paths = []
    for path in glob.glob(agy_transcript("*")):
        try:
            if os.path.getmtime(path) >= created - AGY_SLACK:
                paths.append(path)
        except OSError:
            continue
    born = agy_born([agy_dir(p) for p in paths])
    paths = [p for p in paths if born.get(agy_dir(p)) is None or created - AGY_SLACK - 2 <= born[agy_dir(p)] <= latest]
    if len(paths) > AGY_OPEN_MAX and any(born.get(agy_dir(p)) is None for p in paths):
        return None
    twins = []
    for path in paths:
        said, at = agy_first(path)
        if said == brief and at is not None and created - AGY_SLACK <= NOW - at <= created + ENDED_SLACK:
            twins.append((path, NOW - at))
    if len(twins) != 1:
        return None
    path, began = twins[0]
    if began > latest or os.path.getmtime(path) > finished + ENDED_SLACK:
        return None
    return None if cwd and agy_elsewhere(agy_cid(path), cwd) else path


# Restart lead: only the conversation the lead was started with, and only when nothing says it left it.
# created: the terminal's start; finished: when its agent quit (the earlier of hc's status_ms, quit_ms,
# and the time Tower saw it); epoch seconds on this machine. {session, path} or None.
# 1. The candidate: the one transcript of its program in its folder whose first message is the run
#    line's and that began within ENDED_SLACK of the start (agy: agy_ended, and not agy_left).
# 2. named, the last exit line of its program in the lead's terminal, must be the candidate's id: any
#    other (/clear, /new, /resume, an agent run there by hand, a line quoted) offers nothing.
# 3. No other transcript of that program there, a worker's apart, was written after the candidate.
# 4. Without an exit line (a crash, a cleared screen): the candidate was written within ENDED_SLACK
#    before the quit, as an agent that died at work leaves it.
# 5. Not written since the quit (RESTART_SLACK): another terminal may be in it now.
RESTART_SLACK = 15
SESSION_ID = re.compile(r"[0-9A-Za-z][0-9A-Za-z-]{0,63}")
# The first messages Tower and the skill give a worker: a brief's last sentence, or the list's first line.
WORKER_END = re.compile(r"You are a worker on task [A-Za-z0-9_-]+(?:; use the [\w.-]+ skill(?: if you have it)?)?\.\s*$")
WORKER_START = re.compile(r'^\s*You are a worker on task [A-Za-z0-9_-]+, "')


def a_worker(text):
    return bool(text) and bool(WORKER_END.search(text) or WORKER_START.search(text))


def first_said(path, program):
    text, meta = opening(path, TASK_HEAD[program])
    return text or (codex_said(path) if program == "codex" else None), meta


def lead_session(program, cwd, created, finished, argv, named=None):
    cwd = (cwd or "").rstrip("/") or "/"
    if not os.path.isdir(cwd) or not argv or (named is not None and not SESSION_ID.fullmatch(str(named))):
        return None
    if program == "agy":
        path = quiet(agy_ended, argv, cwd, created, finished)
        if not path or quiet(agy_left, path, cwd) is not False:
            return None
        session, others = agy_cid(path), []
    else:
        if program == "claude":
            found = glob.glob(f"{claude_dir(cwd)}/*.jsonl")
        elif program == "pi":
            found = glob.glob(f"{pi_dir(cwd)}/*.jsonl")
        elif program == "codex":
            days = range(int((NOW - created) // 86400) + 2)
            found = codex_in(cwd, {time.strftime("%Y/%m/%d", time.localtime(NOW - d * 86400)) for d in days})
        else:
            return None
        said = loose(argv[-1])
        mine, others = [], []
        for path in found:
            if os.path.getmtime(path) < created - ENDED_SLACK:
                continue
            text, meta = first_said(path, program)
            head = loose(text or "")[:100]
            first = first_ago(path, 0)
            if head and head in said and first is not None and abs(NOW - first - created) <= ENDED_SLACK:
                mine.append((path, meta))
            elif not a_worker(text):
                others.append(path)
        if len(mine) != 1:
            return None
        path, meta = mine[0]
        session = meta["session"] or os.path.basename(path)[:-6]
    written = os.path.getmtime(path)
    if named is not None and named != session:
        return None
    if any(os.path.getmtime(p) > written for p in others):
        return None
    if named is None and written < finished - ENDED_SLACK:
        return None
    if written > finished + RESTART_SLACK:
        return None
    return {"session": session, "path": path}


# Codex 0.166 writes no user_message event: its first message is the first UserMessage item.
def codex_said(path):
    with open(path, "rb") as f:
        data = f.read(TASK_HEAD["codex"])
    for line in data.split(b"\n"):
        try:
            item = (json.loads(line).get("payload") or {}).get("item") or {}
        except (ValueError, AttributeError):
            continue
        if isinstance(item, dict) and item.get("type") == "UserMessage":
            return "\n".join(texts(item.get("content"), ("text",)))
    return None


# agy_idle's check for an ended conversation: left with /clear, /new or /resume, typed into in another
# folder, or another conversation typed into in its folder after its last write.
def agy_left(path, cwd):
    cid, here, since = agy_cid(path), os.path.realpath(cwd), os.path.getmtime(path)
    for row in agy_history():
        if row.get("conversationId") == cid:
            if str(row.get("display") or "").strip().split(" ")[0] in AGY_LEAVE:
                return True
            if row.get("workspace") and os.path.realpath(row["workspace"]) != here:
                return True
        elif row.get("conversationId") and os.path.realpath(row.get("workspace") or "/") == here \
                and (row.get("timestamp") or 0) / 1000 > since:
            return True
    return False


def agy_dir(path):
    return path.split("/.system_generated/")[0]


# {conversation folder: when it was made, epoch seconds}, None where the file system doesn't say:
# st_birthtime on macOS, one GNU `stat` (%W) for all of them on Linux.
def agy_born(dirs):
    if not dirs:
        return {}
    try:
        return {d: os.stat(d).st_birthtime for d in dirs}
    except AttributeError:
        pass
    except OSError:
        return {}
    try:
        out = subprocess.run(["stat", "-c", "%W %n", "--", *dirs], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    born = {}
    for row in out.splitlines():
        when, _, name = row.partition(" ")
        if when.isdigit() and int(when) > 0:
            born[name] = int(when)
    return born


def turns_entry(path, since, have, tail):
    st = os.stat(path)
    entry = {"path": path, "program": program_of(path), "mtime": st.st_mtime, "size": st.st_size}
    if have.get(path) == [st.st_mtime, st.st_size]:
        entry["same"] = True
    else:
        read, capped = (tail, tail < st.st_size) if tail else tail_since(path, NOW - since)
        turns, covers = turns_of(path, read)
        entry["turns"] = [t for t in turns if t["end"] >= since]
        # covers: the earliest time read, the file's first record when it was read whole.
        entry.update({"covers": covers, "read": min(read, st.st_size), "capped": capped})
    return entry


def turns_request(req):
    since = NOW - float(req.get("since_s") or 86400)
    have = {k: list(v) for k, v in (req.get("have") or {}).items()}
    tail = int(req.get("tail") or 0)
    terminals, folders, ended = {}, {}, set()
    open_prefetch([p for spec in req.get("terminals") or [] if spec.get("pid") for p in tree(spec["pid"])])
    for spec in req.get("terminals") or []:
        argv = unwrapped(spec.get("argv") or [])
        # Ended (finished_s and created_s: seconds ago on the caller's clock): found by folder and time.
        if spec.get("finished_s") is not None and spec.get("created_s") is not None and spec.get("cwd") and "--session" not in argv:
            program = spec.get("program") or program_named(argv)
            path = ended_transcript(program, spec["cwd"], NOW - float(spec["created_s"]), NOW - float(spec["finished_s"]), argv)
            ended.add(spec.get("key"))
            # Another terminal began with the same message beside it (Timeline says so): not sure whose.
            if spec.get("twin") and path and program_of(path) == "agy":
                path = None
        else:
            path = find_transcript(spec.get("pid"), argv, spec.get("cwd"))
        terminals[spec.get("key")] = path
    # An agy conversation an ended terminal shares with another terminal of the request is not its for
    # sure. A live one keeps what it holds.
    paths = [p for p in terminals.values() if p and program_of(p) == "agy"]
    for key, path in terminals.items():
        lost = key in ended and paths.count(path) > 1
        terminals[key] = turns_entry(path, since, have, tail) if path and not lost else None
    for cwd in req.get("folders") or []:
        folders[cwd] = [turns_entry(p, since, have, tail) for p in folder_transcripts(cwd, since)]
    return {"terminals": terminals, "folders": folders}


# ---- Tasks, for Timeline's long past: transcripts whose first message names "on task <id>" (a
# worker's brief ends so), with their turns, found without hc (it forgets ended agents after a day).

TASK_NAMED = re.compile(r"\bon task `?([A-Za-z0-9_-]+)")
# Only the start of a file is read for its first message; Codex writes its instructions first.
TASK_HEAD = {"claude": 65536, "pi": 65536, "codex": 262144, "agy": 16384}
TASKS_SINCE = 30 * 86400
RUN_NAME = re.compile(r"--name[= ]+([A-Za-z0-9_.-]+)(?= |$)")
# The tower skill's spawn: `tower.mjs spawn <role> ... "<brief>"` names the worker <task>-<role>, the
# task its lead's (or sub-lead's) first message names; the brief it adds starts at SPAWN_END.
SPAWN = "tower.mjs spawn "
SPAWN_ROLE = re.compile(r"([a-z][a-z0-9-]*)(?= |$)")
SPAWN_END = re.compile(r"\s*When done or blocked, report with: .*$", re.S)
LEAD_TASK = re.compile(r"\b(?:lead|on) task `?([A-Za-z0-9_-]+)")


# The first message, the cwd and the session id, from the first `size` bytes.
def opening(path, size):
    with open(path, "rb") as f:
        data = f.read(size)
    lines = data.split(b"\n")
    if len(data) == size:
        lines.pop()
    meta = {"cwd": None, "session": None}
    for line in lines:
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if not isinstance(d, dict):
            continue
        p = d.get("payload") if isinstance(d.get("payload"), dict) else {}
        meta["cwd"] = meta["cwd"] or d.get("cwd") or p.get("cwd")
        meta["session"] = meta["session"] or d.get("sessionId") or (p.get("id") if d.get("type") == "session_meta" else None) \
            or (d.get("id") if d.get("type") == "session" else None)
        for e in events(d):
            if e[0] == "prompt" and e[1].strip():
                return e[1], meta
    return None, meta


def loose(text):
    return re.sub(r"[\s\\'\"`]+", " ", text).strip()


def strings(x):
    if isinstance(x, str):
        yield x
        if x.startswith("{"):
            try:
                yield from strings(json.loads(x))
            except ValueError:
                pass
    elif isinstance(x, dict):
        for v in x.values():
            yield from strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from strings(v)


# The task a transcript's agent leads or works on, from its first message.
def task_of(path):
    text, _ = opening(path, TASK_HEAD[program_of(path)])
    m = LEAD_TASK.search(text or "")
    return m.group(1) if m else None


# {command: name} from the `hc run ... --label task.id=<id> --name <name> ... "<brief>"` lines
# of every transcript here that names one of these ids that way, and from the tower skill's
# `tower.mjs spawn <role> ... "<brief>"` lines of the transcripts that lead one of these tasks.
def run_names(paths, ids):
    if not paths or not ids:
        return {}
    try:
        hits = subprocess.run(["grep", "-lF", "-e", SPAWN] + [a for i in ids for a in ("-e", f"task.id={i}")] + ["--"] + paths,
                              capture_output=True, text=True, timeout=20).stdout.splitlines()
    except (OSError, subprocess.SubprocessError):
        return {}
    names = {}
    for path in hits:
        task = False
        with open(path, "rb") as f:
            for line in f:
                spawns = SPAWN.encode() in line
                if not spawns and (b"--name" not in line or b"task.id=" not in line):
                    continue
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if spawns and task is False:
                    task = task_of(path)
                for text in strings(d):
                    text = loose(text)
                    if spawns and task in ids:
                        parts = text.split(SPAWN)[1:]
                        for part in parts:
                            role = SPAWN_ROLE.match(part)
                            if role:
                                names[text if len(parts) == 1 else part] = f"{task}-{role.group(1)}"
                    runs = text.split("hc run ")[1:]
                    for run in runs:
                        name = RUN_NAME.search(run)
                        if name and any(f"task.id={i}" in run for i in ids):
                            # One run in the command: its brief may sit before it, in a variable.
                            names[text if len(runs) == 1 else run] = name.group(1)
    return names


def tasks_request(req):
    since = NOW - float(req.get("since_s") or TASKS_SINCE)
    ids = set(req.get("ids") or [])
    have = {k: list(v) for k, v in (req.get("have") or {}).items()}
    paths = glob.glob(f"{HOME}/.claude/projects/*/*.jsonl") + glob.glob(f"{HOME}/.codex/sessions/*/*/*/*.jsonl") \
        + glob.glob(f"{HOME}/.pi/agent/sessions/*/*.jsonl") + [p for _, p in quiet(agy_placed) or []]
    paths = [p for p in paths if os.path.getmtime(p) >= since]
    found = []
    for path in paths:
        program = program_of(path)
        text, meta = opening(path, TASK_HEAD[program])
        if program == "agy":
            meta = {"cwd": agy_folder(agy_cid(path)), "session": agy_cid(path)}
        named = TASK_NAMED.search(text or "")
        if not named or (ids and named.group(1) not in ids):
            continue
        said = HC_FROM.search(text)
        said = said.group(2) if said else text
        # A spawned worker's brief without the ending spawn added (its lead's spawn line has none).
        core = loose(SPAWN_END.sub("", said))[:100] if SPAWN_END.search(said) else None
        found.append((path, named.group(1), loose(said)[:100], core, meta))
    names = run_names(paths, {f[1] for f in found})
    out = []
    for path, task, brief, core, meta in found:
        entry = turns_entry(path, since, have, 0)
        first, last = first_ago(path, 0), last_ago(path)
        entry.update({
            "task": task, "cwd": meta["cwd"], "session": meta["session"] or os.path.basename(path)[:-6],
            "first": None if first is None else round(NOW - first, 3), "last": None if last is None else round(NOW - last, 3),
        })
        name = next((n for run, n in names.items() if (brief and brief in run) or (core and core in run)), None)
        if name:
            entry["name"] = name
        out.append(entry)
    return sorted(out, key=lambda e: e["first"] or 0)


def agent(spec, with_text):
    path = find_transcript(spec.get("pid"), spec.get("argv") or [], spec.get("cwd"))
    if not path:
        return {"found": False}
    try:
        return {"found": True, **read_transcript(path, TAIL if with_text else 256 * 1024, with_text)}
    except OSError:
        return {"found": False}


def git(root, *args):
    r = subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, *args], capture_output=True, text=True, timeout=10)
    return r.stdout if r.returncode == 0 else None


# The repos the members' folders are in, and, under a member's folder that is not a repo, the repos
# one level down that hold work: changes or unpushed commits. A folder of clean repos says nothing
# about what the task touched.
def roots(cwds):
    found, under = [], []
    for cwd in cwds:
        if not cwd or not os.path.isdir(cwd):
            continue
        # Real paths: git gives the resolved one, a folder reached through a symlink (macOS's /tmp and
        # /var are links to /private) would otherwise list the same repo twice.
        top = git(cwd, "rev-parse", "--show-toplevel")
        if top:
            top = os.path.realpath(top.strip())
            if top not in found:
                found.append(top)
        else:
            under += [os.path.realpath(os.path.dirname(g)) for g in sorted(glob.glob(os.path.join(cwd, "*", ".git")))]
    return found, [r for r in dict.fromkeys(under) if r not in found]


def repos(cwds):
    found, under = roots(cwds)
    out = [repo(r) for r in found[:10]]
    for r in under:
        if len(out) >= 10:
            break
        info = repo(r)
        if info["changed"] or info["ahead"]:
            out.append(info)
    return out


def repo(root):
    status = git(root, "status", "--porcelain=v2", "-b", "-uall") or ""
    remote = bool((git(root, "remote") or "").strip())
    r = {"root": root, "name": os.path.basename(root), "branch": None, "upstream": None, "remote": remote, "ahead": 0, "changed": 0}
    for line in status.splitlines():
        if line.startswith("# branch.head "):
            r["branch"] = line[14:]
        elif line.startswith("# branch.upstream "):
            r["upstream"] = line[18:]
        elif line.startswith("# branch.ab "):
            r["ahead"] = int(line.split()[2].lstrip("+"))
        elif line and line[0] in "12u?":
            r["changed"] += 1
    stamp = (git(root, "log", "-1", "--format=%ct") or "").strip()
    r["commit_ago_s"] = max(0, NOW - int(stamp)) if stamp.isdigit() else None
    head = (git(root, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD") or "").strip()
    default = head.split("/", 1)[1] if "/" in head else None
    r["default"] = r["branch"] == default if default else r["branch"] in ("main", "master")
    return r


def login(script, *args, cwd=None, timeout=20):
    shell = os.environ.get("SHELL") or "sh"
    return subprocess.run([shell, "-lc", script, "tower", *args], capture_output=True, text=True, cwd=cwd, timeout=timeout)


FAILING = {"FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "ERROR", "STARTUP_FAILURE"}
RUNNING = {"IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED", "EXPECTED"}


# gh's answer reduced to counts and the URL; None: no pull request; "missing": no gh here.
def pull_request(root):
    r = login('command -v gh >/dev/null || exit 127; exec gh pr view --json number,state,reviewDecision,statusCheckRollup,url', cwd=root)
    if r.returncode == 127:
        return "missing"
    if r.returncode != 0:
        return None
    try:
        pr = json.loads(r.stdout)
    except ValueError:
        return None
    checks = pr.get("statusCheckRollup") or []
    word = lambda c: (c.get("conclusion") or c.get("state") or c.get("status") or "").upper()
    return {
        "number": pr.get("number"),
        "state": (pr.get("state") or "").lower(),
        "review": (pr.get("reviewDecision") or "").lower().replace("_", " ") or None,
        "failing": sum(1 for c in checks if word(c) in FAILING),
        "running": sum(1 for c in checks if word(c) in RUNNING or (c.get("status") or "").upper() in RUNNING),
        "checks": len(checks),
        "url": pr.get("url") if str(pr.get("url", "")).startswith("https://github.com/") else None,
    }


ROOT_MARK = "\n--tower-chains-root--\n"


# chain.mjs titles a link by its body's first "# " heading, else its file name. A link saved
# with --title whose text starts with "##" (or one with a frontmatter title) ends up titled by
# its file name: then the title comes from the file itself.
def link_title(path, file):
    try:
        with open(path, errors="replace") as f:
            text = f.read(65536)
    except OSError:
        text = ""
    front = re.match(r"^---\s*\n(.*?)\n---\s*\n?", text, re.S)
    if front:
        named = re.search(r"^title:\s*(.+)$", front.group(1), re.M)
        if named:
            return named.group(1).strip().strip('"').replace('\\"', '"')
        text = text[front.end():]
    # The file name holds the --title it was saved with (lower case, at most 80 characters),
    # unless it was saved without one ("chain-link").
    words = re.sub(r"^\d{4}-\d{2}-\d{2}-\d+-", "", file[:-3] if file.endswith(".md") else file)
    words = re.sub(r"-\d+$", "", words).replace("-", " ").strip()
    if words and words != "chain link":
        return words[:1].upper() + words[1:]
    heading = re.search(r"^#{1,6}\s+(.+)$", text, re.M)
    if heading:
        return heading.group(1).strip()
    for line in text.splitlines():
        line = line.strip().strip("#*_> ").strip()
        if line:
            return line[:120]
    return words


# The newest link the lead saved for this task: a chain named by one of the task's ids, its main
# branch (workers save on branches of their own). Never the folder's newest link of any chain.
def chain(cwd, names):
    script = os.path.join(HOME, ".agents/skills/chains/chain.mjs")
    if not os.path.isfile(script):
        return "missing"
    if not names:
        return None
    r = login(f's="$1"; shift; node "$s" root || exit 1; for n; do printf %s "{ROOT_MARK}"; node "$s" list "$n" --json --max 50 || echo "[]"; done',
              script, *names, cwd=cwd if cwd and os.path.isdir(cwd) else None)
    if r.returncode != 0:
        return None
    root, *lists = r.stdout.split(ROOT_MARK)
    links = []
    for text in lists:
        try:
            listed = json.loads(text)
        except ValueError:
            continue
        links += [c for c in listed if isinstance(c, dict) and (c.get("branch") or "main") == "main" and c.get("created")] if isinstance(listed, list) else []
    if not links:
        return None
    latest = max(links, key=lambda c: c["created"])
    title, file = latest.get("title"), latest.get("file") or ""
    if not title or title == file[:-3]:
        title = link_title(os.path.join(root.strip(), latest.get("chain") or "", file), file)
    return {"chain": latest.get("chain"), "title": title, "next": latest.get("nextStep"), "ago_s": ago(latest.get("created"))}


def main():
    req = json.loads(sys.argv[1])
    # Timeline's backfill asks for turns only.
    if "turns" in req:
        sys.stdout.write(json.dumps({"now": NOW, "turns": turns_request(req["turns"])}))
        return
    if "tasks" in req:
        sys.stdout.write(json.dumps({"now": NOW, "tasks": tasks_request(req["tasks"])}))
        return
    # Restart lead: {program, argv, cwd, created_s, finished_s, quit_ms, named?}: created_s and finished_s as
    # seconds ago on the caller's clock, quit_ms hc's status_ms for the lead on this machine.
    if "restart" in req:
        r = req["restart"]
        # The quit: the earlier of when Tower saw it and when hc's core did (quit_ms, this machine's clock).
        # Without hc's time, nothing: Tower may have seen the quit long after it.
        if not isinstance(r.get("quit_ms"), (int, float)):
            sys.stdout.write(json.dumps({"restart": None}))
            return
        finished = min(NOW - float(r["finished_s"]), float(r["quit_ms"]) / 1000)
        sys.stdout.write(json.dumps({"restart": lead_session(r.get("program"), r.get("cwd"), NOW - float(r["created_s"]),
                                                             finished, r.get("argv") or [], r.get("named"))}))
        return
    out = {}
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        linked = pool.submit(chain, req.get("lead_cwd"), req.get("chains") or []) if req.get("chain") else None
        specs = ([req["lead"]] if req.get("lead") else []) + list(req.get("workers") or [])
        open_prefetch([p for spec in specs if spec.get("pid") for p in tree(spec["pid"])])
        if req.get("lead"):
            out["lead"] = agent(req["lead"], True)
        out["workers"] = {w["key"]: agent(w, False) for w in req.get("workers") or []}
        out["repos"] = repos(req.get("cwds") or [])
        # The lead's launch folder gone (moved by hand: hc keeps the old path): the panel shows where it runs now.
        if req.get("launch"):
            out["launch_gone"] = not os.path.isdir(os.path.expanduser(req["launch"]))
        skip = set(req.get("gh_skip") or [])
        asks = {r["root"]: pool.submit(pull_request, r["root"]) for r in out["repos"]
                if r["upstream"] and not r["default"] and r["root"] not in skip}
        for r in out["repos"]:
            pr = asks[r["root"]].result() if r["root"] in asks else "skipped" if r["root"] in skip else None
            if pr == "missing":
                out["gh"] = False
                pr = None
            r["pr"] = pr
        if linked:
            out["chain"] = linked.result()
    text = json.dumps(out)
    while len(text) > 64000 and out.get("lead", {}).get("reports"):
        out["lead"]["reports"].pop()
        text = json.dumps(out)
    sys.stdout.write(text)


if __name__ == "__main__":
    main()
