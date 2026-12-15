import { openHTML, reportFailure } from "./browser.js";
import { htmlPath } from "./html-path.js";

export async function handleLink({ link, source }) {
  const path = htmlPath(link, source);
  if (path === undefined) return "pass";
  // Passing a rejected file URI could hand it to the local system opener.
  if (path === null) reportFailure("Check the path and source machine");
  else await openHTML(path, source.machine);
  return "handled";
}
