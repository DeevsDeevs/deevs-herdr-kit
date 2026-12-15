// node agent-files/browser.test.mjs. All files and resolvers are local fixtures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "html check "));
const remote = join(dir, "host"), data = join(dir, "data"), log = join(dir, "opened");
const script = fileURLToPath(new URL("./mods/agent-files/browser.sh", import.meta.url));
after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(remote, "desk"), { recursive: true });
function fixture(name, text) {
  writeFileSync(join(dir, name), "#!/bin/sh\nset -eu\n" + text + "\n", { mode: 0o700 });
}
fixture("uname", "echo Linux");
fixture("xdg-open", '[ "$#" = 1 ] && [ -f "$1" ] && [ -z "${REJECT:-}" ] || exit 1\nprintf "%s\\n" "$1" >>"$LOG"');
fixture("hc", `[ "$1 $2 $3 $4 $5 $6" = "exec --on box --timeout 15 --" ] || exit 41
shift 6
if [ -n "\${PARTIAL:-}" ]; then printf partial; exit 42; fi
exec "$@"`);
const opened = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
writeFileSync(log, "");
function run(expected, file, machine = "box", extra = {}, roots = ["~/desk"]) {
  const count = opened().length;
  const result = spawnSync("/bin/sh", [script, data, machine, file, ...roots], {
    cwd: dir, encoding: "utf8", timeout: 5000,
    env: { PATH: dir + ":/usr/bin:/bin", HOME: remote, LOG: log, ...extra },
  });
  assert.equal(result.status, expected, result.stderr || file);
  assert.equal(opened().length, count + Number(expected === 0), file);
  return opened().at(-1);
}

test("local file keeps its original path and the browser receives one literal argument", () => {
  const file = join(dir, "A 'report' $(echo test) *.htM");
  writeFileSync(file, "<h1>Local</h1>");
  assert.equal(run(0, file, ""), file);
  run(10, file + ".txt", "");
  run(10, "~/desk/page.html", "");
  run(10, join(dir, "missing.html"), "");
});

test("each remote click opens a different private, byte-identical copy", () => {
  const name = "100% $HOME 'a' [demo].HTML";
  const bytes = Buffer.alloc(1024 * 1024 + 17, 0x62);
  const original = join(remote, "desk", name);
  writeFileSync(original, bytes);
  const first = run(0, "~/desk/" + name);
  const second = run(0, original, "box", {}, ["/missing", join(remote, "desk")]);
  assert.notEqual(first, second);
  for (const file of [first, second]) {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(join(file, "..")).mode & 0o777, 0o700);
    assert.deepEqual(readFileSync(file), bytes);
  }
});

test("no partials or fallback after an error, a link, an empty file or the hc byte limit", () => {
  const before = readdirSync(join(data, "pages"));
  const file = join(remote, "desk", "size.html");
  writeFileSync(file, "");
  run(15, file);
  truncateSync(file, 8 * 1024 * 1024);
  run(12, file);
  writeFileSync(file, "<h1>OK</h1>");
  run(42, file, "box", { PARTIAL: "1" });
  run(14, file, "box", { REJECT: "1" });
  run(10, "~/desk/gone.html");
  symlinkSync(file, join(remote, "desk", "symlink.html"));
  run(10, "~/desk/symlink.html");
  mkdirSync(join(remote, "desk", "folder.html"));
  run(10, "~/desk/folder.html");
  run(11, file, "box", {}, []);
  mkdirSync(join(remote, "desk-backup"));
  writeFileSync(join(remote, "desk-backup", "page.html"), "Other");
  symlinkSync(join(remote, "desk-backup"), join(remote, "desk", "jump"));
  for (const path of ["~/desk-backup/page.html", "~/desk/../desk-backup/page.html", "~/desk/jump/page.html"])
    run(11, path);
  assert.deepEqual(readdirSync(join(data, "pages")), before);
});

test("the mod checks the exact source and allowed folders before executing the script", async () => {
  const stub = "data:text/javascript," + encodeURIComponent(`
    export const state = { calls: [], errors: [], config: null };
    export const checking = () => false, appHome = () => "/app", window = () => ({platform:"macos"});
    export const readTextFile = async () => state.config, notify = e => state.errors.push(e);
    export const exec = async (...args) => { state.calls.push(args); return {code:0}; };
  `);
  const hook = registerHooks({ resolve: (s, c, next) => s === "herdr" ? { url: stub, shortCircuit: true } : next(s, c) });
  const { openHTML } = await import("./mods/agent-files/browser.js");
  hook.deregister();
  const { state } = await import(stub);
  const allowed = JSON.stringify({ remotes: { box: ["~/desk"] } });
  for (const config of [null, "{", "{}", '{"remotes":{"box":[]}}', '{"remotes":{"box":["relative"]}}']) {
    state.config = config;
    await openHTML("~/desk/page.html", "box");
  }
  state.config = allowed;
  for (const machine of ["", "other", "box/other", "toString", undefined, "-box"]) await openHTML("~/desk/page.html", machine);
  for (const path of ["./page.html", "/bad\nname.html", "//other/page.html", "/note.txt"]) await openHTML(path, "box");
  assert.equal(state.errors.length, 15);
  assert.deepEqual(state.calls, []);
  await openHTML("~/desk/page.html", "box");
  await openHTML("/here/page.htm", null);
  assert.deepEqual(state.calls.map(call => call[1].slice(2)), [["box", "~/desk/page.html", "~/desk"], ["", "/here/page.htm"]]);
});
