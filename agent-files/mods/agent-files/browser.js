// Both terminal links and the Files panel use the machine the person clicked.
import { appHome, checking, exec, notify, readTextFile, window } from "herdr";

const errors = {
  10: "File missing, unreadable or linked",
  11: "Outside the allowed HTML folders",
  12: "Page too large. Download the file instead.",
  13: "Could not save a private copy",
  14: "Browser unavailable",
  15: "Empty HTML file",
};

const validPath = value => typeof value === "string" && /^~?\/(?!\/)/.test(value) && !/[\x00-\x1f\x7f]/.test(value);

export const reportFailure = body => notify({ title: "Cannot open HTML", body, level: "error" });

export async function openHTML(path, on) {
  if (checking()) return;
  if (!validPath(path) || !/\.html?$/i.test(path)) return reportFailure("Expected an HTML file");
  if (!["macos", "linux"].includes(window()?.platform)) return reportFailure("Unsupported desktop");
  const data = `${appHome()}/agent-files`;
  let roots = [];
  if (on !== null) {
    if (typeof on !== "string" || !on || on.startsWith("-") || /[\s\/\x00-\x1f]/.test(on))
      return reportFailure("Unknown source machine");
    try {
      const config = await readTextFile(`${data}/browser.json`);
      const allowed = config && JSON.parse(config)?.remotes;
      if (!allowed || !Object.hasOwn(allowed, on)) return reportFailure("Browser opening disabled for this machine");
      roots = allowed[on];
      if (!Array.isArray(roots) || !roots.length || !roots.every(validPath)) return reportFailure("Check agent-files/browser.json");
    } catch { return reportFailure("Check agent-files/browser.json"); }
  }

  try {
    const script = `${appHome()}/mods/agent-files/browser.sh`;
    const result = await exec("sh", [script, data, on ?? "", path, ...roots], { timeout: 23000 });
    if (result.code !== 0) reportFailure(errors[result.code] ?? "Check the file and machine connection");
  } catch { reportFailure("Check the browser and machine connection"); }
}
