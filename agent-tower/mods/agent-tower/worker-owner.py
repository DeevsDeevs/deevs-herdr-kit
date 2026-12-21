"""Final owner check for Tower's reviewed workers. Run with python3 -IB -c."""
import hashlib
import json
import os
import re
import signal
import socket
import stat
import sys
import time


def require(ok):
    if not ok:
        raise ValueError()


def decode(raw):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj

    return json.loads(raw, object_pairs_hook=unique, parse_constant=lambda _: require(False))


def endpoint(path, kind):
    require(os.path.isabs(path) and os.path.normpath(path) == path)
    folder = os.lstat(os.path.dirname(path))
    item = os.lstat(path)
    require(folder.st_uid == item.st_uid == os.geteuid() and stat.S_ISDIR(folder.st_mode)
            and not folder.st_mode & 0o077 and kind(item.st_mode) and not item.st_mode & 0o002)
    return item


def socket_path():
    path = os.environ.get("HC_SOCKET")
    if not path:
        session = os.environ.get("HC_SESSION", "").strip() or "default"
        require(session not in (".", "..") and re.fullmatch(r"[a-zA-Z0-9._-]+", session))
        state = os.environ.get("XDG_STATE_HOME") or os.path.join(os.environ["HOME"], ".local/state")
        lock = os.path.join(state, "herdr-core", session, "core.lock")
        # hc writes the socket path here. The directory is private even with a 0664 lock.
        item = endpoint(lock, stat.S_ISREG)
        with os.fdopen(os.open(lock, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
            require(os.path.samestat(item, os.fstat(f.fileno())))
            path = os.fsdecode(f.read(256))
    endpoint(path, stat.S_ISSOCK)
    return path


def call(stream, seq, method, **params):
    request = {"jsonrpc": "2.0", "id": seq, "method": method, "params": params}
    stream.write(json.dumps(request).encode() + b"\n")
    stream.flush()
    line = stream.readline(16 * 1024 * 1024)
    require(line.endswith(b"\n"))
    reply = decode(line)
    require(reply["jsonrpc"] == "2.0" and type(reply["id"]) is int and reply["id"] == seq
            and "error" not in reply and isinstance(reply["result"], dict))
    return reply["result"]


LOCAL = r"t[1-9][0-9bcdfghjkmnpqrstvwxyz]{0,6}"
HOST = r"[a-z0-9][a-z0-9_.-]{0,31}"
CORE = r"[a-f0-9]{32}"
PROTECTED = {"task.lead", "herdr.pinned", "herdr.tab", "herdr.space", "herdr.seen", "tower.tab-name"}


def positive(n):
    return type(n) is int and 0 < n < 2**53


def launch(argv, app):
    # Direct command, Tower's own agent script, or its exact exec wrapper.
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
        return False
    if os.path.basename(argv[0]) == "env":
        script = 3 if len(argv) == 5 and argv[2].startswith("CHROME_BIN=/") else 2
        if len(argv) == script + 2 and argv[1] == "TOWER_WORKER=" + argv[script]:
            agent = "claude-(?:opus|sonnet|fable)" if app == "claude" else app
            return bool(re.fullmatch(r"/(?:.*/)?agent-tower/bin/worker-" + agent, argv[script]))
        i = 1
        while i < len(argv) and re.match(r"[a-zA-Z_]\w*=", argv[i]):
            i += 1
        return i < len(argv) and os.path.basename(argv[i]) == app
    if os.path.basename(argv[0]) == app:
        return True
    if len(argv) != 5 or argv[:2] != ["sh", "-c"] or argv[3] != "sh":
        return False
    # Inherited remote starts use the script itself. Accept only the exact
    # generated preamble, then require the same command as for older workers.
    script = argv[2]
    lines = script.splitlines(keepends=True)
    if hashlib.sha256("".join(lines[1:4]).encode()).hexdigest() == "aeaf97937bc36113fc4a62ffcdb00a904e34d78401c0ee68fea2b4bf2d6aa719":
        script = "".join(lines[:1] + lines[4:])
    if app == "agy":
        return script == r'''#!/bin/sh
d=$(pwd -P | sed 's/[\\"]/\\&/g')
exec agy --settings "{\"trustedWorkspaces\":[\"$d\"]}" -i "$@"
'''
    commands = {"codex": ["codex --no-daemon"], "pi": ["pi"], "claude": [
        f"claude --model {model} --permission-mode auto" for model in ("opus", "sonnet", "fable")]}
    return any(script == f'#!/bin/sh\nexec {cmd} "$@"\n' for cmd in commands.get(app, []))


def agent(t, worker):
    status = t.get("status")
    records = t.get("records", {})
    if not isinstance(status, dict) or not isinstance(records, dict):
        return False
    states = ("done",) if worker else ("done", "idle")
    for r in [status, *records.values()]:
        if not isinstance(r, dict) or r.get("state") not in states or r.get("kind"):
            return False
    first = t.get("first_message")
    if first is not None and (first.get("sent") is not True or first.get("started") is False):
        return False
    app = status.get("app")
    app = {"claude-code": "claude", "antigravity": "agy"}.get(app, app)
    if (app not in ("codex", "claude", "agy", "pi") or t.get("reported") is not True
            or not positive(t.get("pid")) or not positive(t.get("created_ms"))
            or not positive(t.get("status_ms")) or t["status_ms"] < t["created_ms"]
            or type(t.get("turn")) is not int or t["turn"] < 0
            or any(t.get(k) not in (None, False) for k in ("reason", "draft", "selection", "attention"))
            or any(t["labels"].get(k) for k in ("task.was", "task.ask", "tower.eye"))):
        return False
    # A kept lead can run its agent inside Herdr's shell wrapper.
    if worker or "foreground" not in t:
        args = t.get("argv", [])
        if (not worker and len(args) >= 8 and args[1] in ("-c", "-ic", "-lic")
                and ('"$@"' in args[2] or "$argv[2..]" in args[2])
                and args[4:6] == ["env", "TOWER_TASK=" + t["labels"]["task.id"]]):
            args = args[4:]
        if not launch(args, app):
            return False
    if "foreground" not in t:
        return True
    f = t["foreground"]
    if not isinstance(f, dict) or not positive(f.get("pid")) or (worker and f["pid"] != t["pid"]):
        return False
    args = f.get("argv")
    if not isinstance(args, list) or not args:
        return False
    exe = os.path.basename(args[0])
    if exe == "node":
        return f.get("name") == "node" and len(args) > 1 and os.path.basename(args[1]).removesuffix(".js") == app
    return exe == app and (f.get("name") == app or (app == "claude" and f.get("name") == ".claude-unwrapp"))


def proofs(req, owner, roster):
    rows, machines = roster["terminals"], roster["machines"]
    require(isinstance(rows, list) and isinstance(machines, list))
    peers, seen = {}, {owner}
    for m in machines:
        name, core = m["name"], m["id"]
        require(m["state"] == "connected" and re.fullmatch(HOST, name) and re.fullmatch(CORE, core)
                and name != core and name not in seen and core not in seen)
        peers[name] = core
        seen.update((name, core))

    by, hosts, parents, leads = {}, set(), set(), []
    for t in rows:
        address, parent, labels = t["address"], t["parent"], t["labels"]
        host, _, local = address.rpartition("/")
        require(t["state"] == "live" and address not in by and not address.startswith("/") and re.fullmatch(LOCAL, local)
                and isinstance(labels, dict) and all(isinstance(v, str) for v in labels.values()))
        by[address] = t
        if host:
            hosts.add(host)
        if parent is not None:
            # An unmapped peer name can survive localization. Veto matching suffixes too.
            require(re.fullmatch(r"(?:[^/]+/)?" + LOCAL, parent))
            parents.add(parent.split("/")[-1])
        if labels.get("task.id") == req["task"] and labels.get("task.role") == "lead":
            leads.append(address)
    # A slow machine can be "connected" yet silently omitted, just like an empty one.
    require(hosts == peers.keys() and leads == [req["lead"]])
    lead = by[req["lead"]]
    require(agent(lead, False))
    result = {}
    for w in req["workers"]:
        key = w["id"]
        t = by.get(key)
        if not t or key in parents or t["parent"] not in (None, lead["address"]):
            continue
        labels = t["labels"]
        if (labels.get("task.id") != req["task"] or labels.get("task.role") != "worker"
                or PROTECTED.intersection(labels) or t.get("keep") is not False or t.get("rm") is not False
                or t.get("created_ms") != w["created"] or t.get("turn") != w["turn"] or not agent(t, True)):
            continue
        # Pin both complete public records, including empty receipt tables, without returning them.
        data = json.dumps([owner, peers, lead, t], sort_keys=True, separators=(",", ":"))
        result[key] = hashlib.sha256(data.encode()).hexdigest()
    return result


def main():
    require(len(sys.argv) == 2)
    req = decode(sys.argv[1])
    action, owner, workers = req["action"], req["owner"], req["workers"]
    require(action in ("review", "end") and isinstance(req["task"], str) and req["task"].strip()
            and re.fullmatch(LOCAL, req["lead"]) and (owner is None or re.fullmatch(CORE, owner))
            and isinstance(workers, list) and workers)
    seen = {req["lead"]}
    for w in workers:
        require(re.fullmatch(LOCAL, w["id"]) and w["id"] not in seen and positive(w["created"]) and positive(w["turn"]))
        seen.add(w["id"])
    if action == "end":
        require(owner and len(workers) == 1 and re.fullmatch(r"[0-9a-f]{64}", req["proof"]))

    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(4)
        sock.connect(socket_path())
        with sock.makefile("rwb") as stream:
            actual = call(stream, 1, "hello")["core"]["id"]
            require(re.fullmatch(CORE, actual) and owner in (None, actual))
            start = time.monotonic()
            roster = call(stream, 2, "terminal.list")
            checked = proofs(req, actual, roster)
            if action == "review":
                return {"owner": actual, "proofs": checked}
            # hc captures local records before waiting on peers. Reject a slow scan and
            # refresh both records locally, worker last. hc has no atomic check-and-kill.
            key = workers[0]["id"]
            require(checked.get(key) == req["proof"] and time.monotonic() - start < 1)
            latest = [call(stream, 3, "terminal.get", terminal=req["lead"]),
                      call(stream, 4, "terminal.get", terminal=key)]
            for row, address in zip(latest, (req["lead"], key)):
                before = next(t for t in roster["terminals"] if t["address"] == address)
                require(json.dumps(row, sort_keys=True) == json.dumps(before, sort_keys=True))
            require(time.monotonic() - start < 1)
            ended = call(stream, 5, "terminal.kill", terminal=key)
            created = ended["created_ms"]
            require(ended["address"] == key and ended["state"] == "finished"
                    and positive(created) and created == workers[0]["created"])
            return {"id": key, "state": "finished", "created": created}


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, lambda *_: os._exit(1))
    signal.alarm(7)
    try:
        print(json.dumps(main()))
    except Exception:
        sys.exit(1)
