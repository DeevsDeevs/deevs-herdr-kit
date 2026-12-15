// Drive the real inbox scripts with a private folder and one fake tick per sleep.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(tmpdir(), "tower-timeout-"));
const commands = [
  ["tower-new", ["local", "sort notes"], { ok: true, task: "k4", starting: true }],
  ["tower-project", ["move", "k4", "notes"], { ok: true, text: "Moved." }],
  ["tower-eye", ["start"], { ok: true, text: "Started." }],
];
writeFileSync(join(root, "sleep"), `#!/bin/sh
set -eu
cd "$AGENT_TOWER_DIR"
n=$(($(cat ticks) + 1))
echo "$n" > ticks
[ "$MODE" != lease ] || exit 0
if [ "$n" = 1 ]; then
  set -- inbox/req-*.json
  basename "$1" > name
  [ "$MODE" = unclaimed ] || mv "$1" taken
fi
if { [ "$MODE" = last ] && [ "$n" = 25 ]; } || [ "$MODE" = refused ]; then
  printf '%s\\n' "$REPLY" > outbox/.tmp
  mv outbox/.tmp "outbox/$(cat name)"
fi
`, { mode: 0o700 });

function run([name, args, success], mode) {
  const dir = mkdtempSync(join(root, "case-"));
  for (const box of ["inbox", "outbox"]) {
    mkdirSync(join(dir, box));
    writeFileSync(join(dir, box, "other.json"), "{}");
  }
  writeFileSync(join(dir, "ticks"), "0");
  if (mode !== "lease") writeFileSync(join(dir, "inbox.lease"), "null");
  const reply = mode === "refused" ? { ok: false, why: "Refused." } : success;
  const r = spawnSync(fileURLToPath(new URL(`./mods/agent-tower/${name}`, import.meta.url)), args, {
    encoding: "utf8", timeout: 5000,
    env: { HOME: dir, AGENT_TOWER_DIR: dir, PATH: `${root}:/usr/bin:/bin`, MODE: mode, REPLY: JSON.stringify(reply) },
  });
  assert.ifError(r.error);
  const ticks = Number(readFileSync(join(dir, "ticks")));
  const file = mode === "lease" ? "" : readFileSync(join(dir, "name"), "utf8").trim();
  return { ...r, ticks, file, dir, reply };
}

try {
  for (const cmd of commands) {
    const json = cmd[0] === "tower-new";
    for (const mode of ["lease", "lost", "unclaimed", "last", "refused"]) {
      const { status, ticks, file, dir, reply, stdout, stderr } = run(cmd, mode);
      assert.equal(ticks, mode === "lease" ? 12 : mode === "refused" ? 1 : 25);
      assert.equal(status, mode === "last" ? 0 : 1, `${cmd[0]} ${mode} ${stdout}${stderr}`);
      for (const box of ["inbox", "outbox"]) assert.deepEqual(readdirSync(join(dir, box)), ["other.json"]);
      if (mode === "lease") {
        assert.match(stdout + stderr, /not showing/);
      } else if (mode === "last" || mode === "refused") {
        assert.equal(stderr, "");
        assert.equal(stdout.trim(), json ? JSON.stringify(reply) : reply.text ?? reply.why);
      } else {
        const message = json ? stdout : stderr;
        assert.equal(json ? stderr : stdout, "");
        assert.match(file, /^req-\d+-\d+\.json$/);
        assert.match(message, /outcome unknown/i);
        assert.ok(message.includes(`outbox/${file}`));
        assert.match(message, /before retrying/i);
        assert.doesNotMatch(message, /not showing|nothing was|did not show/i);
        if (json) {
          const a = JSON.parse(stdout);
          assert.deepEqual([a.ok, a.outcome, a.requestId], [false, "unknown", file.slice(0, -5)]);
        }
      }
    }
  }
  console.log("inbox timeouts ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
