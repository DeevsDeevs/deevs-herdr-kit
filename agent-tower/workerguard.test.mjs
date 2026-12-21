// node workerguard.test.mjs — isolated HOME, fake hc and fake agents only. No real launches.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as model from "./mods/agent-tower/model.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "worker-guard-")));
const nodeDir = dirname(process.execPath);

function writeExec(file, body) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, 0o700);
}

function makeEnv(home, bin, extra = {}) {
  return {
    PATH: `${bin}:${nodeDir}:/usr/bin:/bin`,
    HOME: home,
    ...extra,
  };
}

try {
  // 1. Both workerScript (unchanged historic inline form) and guardedWorkerScript (guard before exec).
  const plainQuoted = model.workerScript(["codex", "-c", 'model_reasoning_effort="medium"']);
  const plainAgy = model.workerScript(["agy", "-i"]);
  assert.equal(plainQuoted, `#!/bin/sh\nexec codex -c 'model_reasoning_effort="medium"' "$@"\n`);
  assert.equal(plainAgy, '#!/bin/sh\nd=$(pwd -P | sed \'s/[\\\\"]/\\\\&/g\')\nexec agy --settings "{\\"trustedWorkspaces\\":[\\"$d\\"]}" -i "$@"\n');
  assert.ok(!plainQuoted.includes("refresh.mjs") && !plainAgy.includes("refresh.mjs"));

  const quotedScript = model.guardedWorkerScript(["codex", "-c", 'model_reasoning_effort="medium"']);
  const agyScript = model.guardedWorkerScript(["agy", "-i"]);
  const agyOwnScript = model.guardedWorkerScript(["agy", "--settings", "/made/up/s.json", "-i"]);
  assert.ok(quotedScript.startsWith("#!/bin/sh\n"));
  assert.ok(Buffer.byteLength(quotedScript) < 4096 && Buffer.byteLength(agyScript) < 4096);
  assert.ok(quotedScript.indexOf('refresh.mjs" worker') < quotedScript.indexOf("\nexec "));
  assert.ok(agyScript.indexOf('refresh.mjs" worker') < agyScript.indexOf("d=$(pwd -P"));
  assert.ok(agyScript.indexOf("d=$(pwd -P") < agyScript.indexOf("\nexec agy --settings"));
  assert.ok(!agyOwnScript.includes("trustedWorkspaces"));
  assert.ok(quotedScript.endsWith(plainQuoted.slice("#!/bin/sh\n".length)));
  assert.ok(agyScript.endsWith(plainAgy.slice("#!/bin/sh\n".length)));
  // No line in the guard begins with "exec ", so read.py's agy_named finds the real agent exec line.
  assert.equal(agyScript.split("\n").filter((l) => l.startsWith("exec ")).length, 1);

  // Set up fake agent, fake agy, and fake hc inside an isolated bin directory.
  const bin = join(root, "bin");
  mkdirSync(bin);
  const marker = join(root, "ran.json");
  const guardLog = join(root, "guard.json");

  writeExec(join(bin, "codex"), `#!/bin/sh
node -e 'require("fs").writeFileSync(process.env.MARKER, JSON.stringify({ argv: process.argv.slice(1), cwd: process.cwd() }))' -- "$@"
`);
  writeExec(join(bin, "agy"), `#!/bin/sh
node -e 'require("fs").writeFileSync(process.env.MARKER, JSON.stringify({ argv: process.argv.slice(1), cwd: process.cwd() }))' -- "$@"
`);
  writeExec(join(bin, "hc"), `#!/bin/sh
if [ "$1" = "get" ] && [ "$3" = "--json" ]; then
  if [ "$2" = "t7" ]; then
    printf '{"address":"t7","labels":{"task.id":"seed","task.role":"worker","tower.brief":"abc123"}}\\n'
    exit 0
  fi
  if [ "$2" = "t8" ]; then
    printf '{"address":"t8","labels":{"task.id":"seed","task.role":"worker"}}\\n'
    exit 0
  fi
fi
exit 1
`);

  const scriptCodex = join(bin, "worker-codex");
  const scriptAgy = join(bin, "worker-agy");
  writeExec(scriptCodex, quotedScript);
  writeExec(scriptAgy, agyScript);

  const brief = `Check "quotes", 'single', $HOME, \`ticks\`, and\nsecond line`;

  // 2. Backwards compatibility: missing preferences, missing helper, or empty HOME skips guard.
  for (const mode of ["none", "prefs-only", "helper-only", "empty-home"]) {
    const home = join(root, `home-${mode}`);
    mkdirSync(home, { recursive: true });
    if (mode === "prefs-only") {
      mkdirSync(join(home, ".config/agent-system"), { recursive: true });
      writeFileSync(join(home, ".config/agent-system/tower-workers.json"), "{}\n");
    }
    if (mode === "helper-only") {
      mkdirSync(join(home, ".agents/skills/tower"), { recursive: true });
      writeFileSync(join(home, ".agents/skills/tower/refresh.mjs"), "process.exit(9);\n");
    }
    rmSync(marker, { force: true });
    const r = spawnSync(scriptCodex, [brief, "--extra", "a b"], {
      env: makeEnv(mode === "empty-home" ? "" : home, bin, { MARKER: marker, HC_TERMINAL_ID: "t8" }),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `${mode}: ${r.stderr}`);
    assert.equal(r.stderr, "", `${mode}: no unexpected stderr`);
    const ran = JSON.parse(readFileSync(marker, "utf8"));
    assert.deepEqual(ran.argv, ["-c", 'model_reasoning_effort="medium"', brief, "--extra", "a b"], mode);
  }

  // 3. Guard active (both preferences and refresh.mjs exist), including HOME with spaces.
  const home = join(root, "home with spaces");
  mkdirSync(join(home, ".config/agent-system"), { recursive: true });
  mkdirSync(join(home, ".agents/skills/tower"), { recursive: true });
  writeFileSync(join(home, ".config/agent-system/tower-workers.json"), '{"profiles":{},"roles":{}}\n');
  writeFileSync(join(home, ".agents/skills/tower/refresh.mjs"), `
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.GUARD_LOG, JSON.stringify({ argv: process.argv, id: process.env.HC_TERMINAL_ID ?? null }));
if (process.argv[2] !== "worker") process.exit(3);
const id = process.env.HC_TERMINAL_ID;
if (!id) process.exit(2);
const t = JSON.parse(execFileSync("hc", ["get", id, "--json"], { encoding: "utf8" }));
if (!t.labels?.["tower.brief"]) process.exit(2);
`);

  // 3a. Legacy launch (no tower.brief label): guard rejects, original agent never runs, stderr routes to tower spawn.
  rmSync(marker, { force: true });
  rmSync(guardLog, { force: true });
  const denied = spawnSync(scriptCodex, [brief], {
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t8" }),
    encoding: "utf8",
  });
  assert.equal(denied.status, 2);
  assert.ok(!existsSync(marker), "original agent must not execute when guard fails");
  assert.match(denied.stderr, /node ~\/\.agents\/skills\/tower\/tower\.mjs spawn/);
  assert.ok(!denied.stderr.includes(brief), "stderr must not leak prompt");
  assert.ok(!denied.stderr.includes(home), "stderr must not leak HOME path");
  const seenDenied = JSON.parse(readFileSync(guardLog, "utf8"));
  assert.deepEqual(seenDenied.argv.slice(1), [join(home, ".agents/skills/tower/refresh.mjs"), "worker"]);
  assert.equal(seenDenied.id, "t8");

  // 3b. Managed launch (tower.brief present): guard allows, original agent executes with exact argv.
  rmSync(marker, { force: true });
  rmSync(guardLog, { force: true });
  const allowed = spawnSync(scriptCodex, [brief], {
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t7" }),
    encoding: "utf8",
  });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stderr, "");
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")).argv, ["-c", 'model_reasoning_effort="medium"', brief]);
  assert.deepEqual(JSON.parse(readFileSync(guardLog, "utf8")).argv.slice(1), [join(home, ".agents/skills/tower/refresh.mjs"), "worker"]);

  // 3c. Remote sh -c invocation form: same deny and allow behavior.
  rmSync(marker, { force: true });
  const remoteDenied = spawnSync("sh", ["-c", quotedScript, "sh", brief], {
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t8" }),
    encoding: "utf8",
  });
  assert.equal(remoteDenied.status, 2);
  assert.ok(!existsSync(marker));
  assert.match(remoteDenied.stderr, /tower\.mjs spawn/);

  rmSync(marker, { force: true });
  const remoteAllowed = spawnSync("sh", ["-c", quotedScript, "sh", brief], {
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t7" }),
    encoding: "utf8",
  });
  assert.equal(remoteAllowed.status, 0, remoteAllowed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")).argv, ["-c", 'model_reasoning_effort="medium"', brief]);

  // 3d. agy trust preserved through guard: denied aborts before agy, allowed trusts real path with quotes/backslashes.
  const sub = join(root, 'a "quoted" \\ dir');
  mkdirSync(sub);
  const subLink = join(root, "sub-link");
  symlinkSync(sub, subLink);

  rmSync(marker, { force: true });
  const agyDenied = spawnSync(scriptAgy, [brief], {
    cwd: subLink,
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t8" }),
    encoding: "utf8",
  });
  assert.equal(agyDenied.status, 2);
  assert.ok(!existsSync(marker), "agy must not execute when guard fails");

  rmSync(marker, { force: true });
  const agyAllowed = spawnSync(scriptAgy, [brief], {
    cwd: subLink,
    env: makeEnv(home, bin, { MARKER: marker, GUARD_LOG: guardLog, HC_TERMINAL_ID: "t7" }),
    encoding: "utf8",
  });
  assert.equal(agyAllowed.status, 0, agyAllowed.stderr);
  const agyRan = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(agyRan.argv[0], "--settings");
  assert.deepEqual(JSON.parse(agyRan.argv[1]), { trustedWorkspaces: [sub] });
  assert.deepEqual(agyRan.argv.slice(2), ["-i", brief]);

  // 3e. Fail-closed when node is missing from PATH while preferences and helper both exist.
  const noNodeBin = join(root, "no-node-bin");
  mkdirSync(noNodeBin);
  const ranMarker = join(root, "no-node-ran");
  writeExec(join(noNodeBin, "codex"), `#!/bin/sh\n: > "${ranMarker}"\n`);
  const missingNode = spawnSync(scriptCodex, [brief], {
    env: { PATH: `${noNodeBin}:/bin`, HOME: home, HC_TERMINAL_ID: "t7" },
    encoding: "utf8",
  });
  assert.notEqual(missingNode.status, 0);
  assert.ok(!existsSync(ranMarker), "must fail closed if node is unavailable");
  assert.match(missingNode.stderr, /tower\.mjs spawn/);

  // 4. main.js workerCommand uses guardedWorkerScript and writes atomically (0700, symlink-safe, cleans up on error).
  const mainSrc = readFileSync(new URL("./mods/agent-tower/main.js", import.meta.url), "utf8");
  const writerMatch = /async workerCommand\(machine, agent\) \{\n\s*const script = '([^']+)';([\s\S]*?)\n  \}/.exec(mainSrc);
  assert.ok(writerMatch, "workerCommand script snippet found in main.js");
  assert.ok(writerMatch[2].includes("model.guardedWorkerScript(agent.argv)"), "workerCommand generates guardedWorkerScript");
  assert.ok(!writerMatch[2].includes("model.workerScript("), "workerCommand does not use unguarded workerScript");
  const writerScript = writerMatch[1];

  const writeDir = join(root, "written/bin");
  const outPath = execFileSync("sh", ["-c", writerScript, "w", "worker-codex", writeDir, quotedScript], {
    env: { PATH: "/usr/bin:/bin", HOME: home },
    encoding: "utf8",
  });
  assert.equal(outPath, join(writeDir, "worker-codex"));
  assert.equal(readFileSync(outPath, "utf8"), quotedScript);
  assert.equal(statSync(outPath).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(writeDir), ["worker-codex"], "no leftover temp files");

  // Symlink target is untouched when replacing an existing symlink at the destination path.
  const victim = join(root, "victim.txt");
  writeFileSync(victim, "untouched\n");
  const linkDest = join(writeDir, "worker-link");
  symlinkSync(victim, linkDest);
  const linkOut = execFileSync("sh", ["-c", writerScript, "w", "worker-link", writeDir, agyScript], {
    env: { PATH: "/usr/bin:/bin", HOME: home },
    encoding: "utf8",
  });
  assert.equal(linkOut, linkDest);
  assert.equal(readFileSync(victim, "utf8"), "untouched\n");
  assert.ok(!lstatSync(linkDest).isSymbolicLink(), "symlink replaced atomically with regular file");
  assert.equal(readFileSync(linkDest, "utf8"), agyScript);

  // Destination directory refuses safely and cleans up its temp file.
  const dirDest = join(writeDir, "worker-dir");
  mkdirSync(dirDest);
  const badWrite = spawnSync("sh", ["-c", writerScript, "w", "worker-dir", writeDir, quotedScript], {
    env: { PATH: "/usr/bin:/bin", HOME: home },
    encoding: "utf8",
  });
  assert.notEqual(badWrite.status, 0);
  assert.equal(badWrite.stdout, "");
  assert.deepEqual(readdirSync(dirDest), [], "nothing moved into destination directory");
  assert.equal(readdirSync(writeDir).filter((f) => f.startsWith(".")).length, 0, "temp file cleaned up");

  // Empty dir arg and empty HOME fails closed without touching /.config.
  const noHomeWrite = spawnSync("sh", ["-c", writerScript, "w", "worker-codex", "", quotedScript], {
    env: { PATH: "/usr/bin:/bin", HOME: "" },
    encoding: "utf8",
  });
  assert.notEqual(noHomeWrite.status, 0);
  assert.equal(noHomeWrite.stdout, "");

  // 5. Panel read.py agy_named still recognizes the guarded worker script.
  const readPy = new URL("./mods/agent-tower-panel/read.py", import.meta.url).pathname;
  const agyNamed = JSON.parse(execFileSync("python3", ["-B", "-c", `
import importlib.util, json, sys
a, b = sys.argv[1], sys.argv[2]
sys.argv = ["read.py", "{}"]
spec = importlib.util.spec_from_file_location("read", ${JSON.stringify(readPy)})
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
print(json.dumps([r.agy_named([a, "brief"]), r.agy_named([b, "brief"])]))
`, scriptAgy, scriptCodex], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } }));
  assert.deepEqual(agyNamed, [true, false], "read.py agy_named matches guarded agy script only");
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("ok workerguard");
