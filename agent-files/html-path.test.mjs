// node agent-files/html-path.test.mjs. Only synthetic clicks, with a stand-in for the browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

const stub = `data:text/javascript,${encodeURIComponent(`
  export const calls = [];
  export const failures = [];
  export const reportFailure = body => failures.push(body);
  export async function openHTML(...args) {
    await new Promise(setImmediate);
    calls.push(args);
  }
`)}`;
const hook = registerHooks({ resolve: (s, c, next) => s === "./browser.js" ? { url: stub, shortCircuit: true } : next(s, c) });
const { handleLink } = await import("./mods/agent-files/link.js");
hook.deregister();
const { calls, failures } = await import(stub);

const local = { terminal: "t2", machine: null, cwd: "/local" };
const remote = { terminal: "box/t2", machine: "box", cwd: "/work/" };
const file = (raw, path = null) => ({ kind: "file", raw, path });
async function click(link, source, expected, path) {
  assert.equal(await handleLink({ link, source }), expected, link.raw);
  assert.equal(failures.splice(0).length, expected === "handled" && !path ? 1 : 0, link.raw);
  assert.deepEqual(calls.splice(0), path ? [[path, source.machine]] : [], link.raw);
}

test("import opens nothing and the manifest offers only HTML files", async () => {
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  const mod = JSON.parse(readFileSync(new URL("./mods/agent-files/mod.json", import.meta.url), "utf8"));
  assert.deepEqual(mod.link_handlers, [{ kind: "file", pattern: "(?i)\\.html?$" }]);
});

test("pass web and other URLs, non-HTML files and source locations", async () => {
  for (const raw of ["https://example.test/a.html", "file:///a.html", "ssh://box/a.htm"])
    await click({ kind: "url", raw, url: raw }, remote, "pass");
  for (const raw of ["https://example.test/a.html", "docs/a.html.txt", "/tmp/b.xhtml", "file:///tmp/x.txt?q=.html", "/tmp/x.html:3:7", "docs/x.htm#L7-L9"])
    await click(file(raw), remote, "pass");
  for (const coords of [{ line: 8 }, { line: 5, column: 7 }, { column: 3 }])
    await click({ ...file("docs/a.html", "/local/docs/a.html"), ...coords }, local, "pass");
});

test("local clicks use Herdr's verified literal path, including percent signs and shell punctuation", async () => {
  const name = "a%20 #? '$(x);.HTML";
  await click(file(`./${name}`, `/verified/${name}`), local, "handled", `/verified/${name}`);
  await click(file("report.htm.", "/verified/report.htm"), local, "handled", "/verified/report.htm");
  await click(file("file:///docs/a%2520b.htm", "/docs/a%20b.htm"), local, "handled", "/docs/a%20b.htm");
  for (const path of [null, "~/a.html", "relative/a.html", "/a.txt"])
    await click(file("/a.html", path), local, "handled");
});

test("remote paths keep the terminal machine and use its cwd only when needed", async () => {
  for (const [raw, path] of [["./docs/a.htm", "/work/docs/a.htm"], ["../a.html", "/work/../a.html"], ["docs/a%20b.html", "/work/docs/a%20b.html"]])
    await click(file(raw), remote, "handled", path);
  for (const raw of ["/tmp/a b.HTML", "~/out/x.htm"])
    await click(file(raw), { ...remote, cwd: null }, "handled", raw);
  for (const raw of ["a/b.html", ".//a/b.html"]) await click(file(raw), { ...remote, cwd: "/" }, "handled", "/a/b.html");
  for (const cwd of [null, "relative", "//share"]) await click(file("docs/a.html"), { ...remote, cwd }, "handled");
});

test("file URI paths decode once, after separating authority, query and fragment", async () => {
  await click(file("file:/tmp/a.htm"), remote, "handled", "/tmp/a.htm");
  await click(file("file:///tmp/a%20b%2520c%23d%3Fe%2Ehtm?x#part"), remote, "handled", "/tmp/a b%20c#d?e.htm");
  await click(file("FiLe://LOCALHOST/tmp/%C3%A9+one.HTML"), remote, "handled", "/tmp/é+one.HTML");
});

test("unsafe HTML clicks cannot fall through to a local opener", async () => {
  for (const raw of ["file://other/tmp/a.html", "file://localhost:80/a.htm", "file://user@localhost/a.htm", "file:relative/x.html",
    "file:////share/a.html", "file:///%2Fshare/a.html", "file:///bad%xx.html", "file:///%00.html", "file:///%0A.html", "file:///%5Cserver/a.html"]) {
    await click(file(raw), remote, "handled");
    await click(file(raw, "/local/a.html"), local, "handled");
  }
  for (const machine of ["other", "", undefined, null])
    await click(file("/a.html"), { ...remote, machine }, "handled");
  await click(file("/a.html", "/a.html"), { ...remote, machine: null }, "handled");
  await click(file("/a.html", "/a.html"), { ...local, terminal: undefined }, "handled");
  await click(file("/a.html"), { ...local, machine: "box" }, "handled");
  await click(file("/remote/a.html", "/local/a.html"), remote, "handled");
  for (const raw of ["//share/a.htm", "$HOME/a.html", "~other/a.html", "a\nb.html"])
    await click(file(raw), remote, "handled");
});
