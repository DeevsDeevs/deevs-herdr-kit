const html = /\.html?$/i;
const clean = (s) => typeof s === "string" && !/[\0-\x1f\x7f\\]/.test(s);
const absolute = (s) => clean(s) && s.startsWith("/") && !s.startsWith("//");

// undefined leaves a different kind of link alone. null refuses an unsafe HTML target.
export function htmlPath(link, source) {
  if (link.kind !== "file" || link.line != null || link.column != null) return;
  const raw = link.raw;
  if (typeof raw !== "string") return null;
  const uri = /^file:(?:\/\/([^/?#]*))?([^?#]*)/i.exec(raw);
  let path = raw;
  if (uri) {
    // Herdr matches the decoded path. Only URI text is escaped, never link.path.
    try { path = decodeURIComponent(uri[2]); } catch { return html.test(uri[2]) ? null : undefined; }
    if (!html.test(path)) return;
    if (uri[1] && uri[1].toLowerCase() !== "localhost") return null;
    if (!uri[2].startsWith("/") || !absolute(path)) return null;
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return;
    path = raw.replace(/\.$/, ""); // Herdr's plain-path punctuation fallback.
    if (!html.test(path)) return;
  }

  // Herdr gives the terminal as machine/id or a local id. Never switch machines.
  if (!clean(source?.terminal)) return null;
  const origin = /^(?:([^/\s]+)\/)?[^/\s]+$/.exec(source.terminal);
  if (!origin || (origin[1] ?? null) !== source.machine) return null;
  if (source.machine === null) return absolute(link.path) && html.test(link.path) ? link.path : null;

  // Remote clicks have no verified local path. Leave .. for the remote filesystem.
  if (link.path !== null || !clean(path)) return null;
  if (path.startsWith("/")) return absolute(path) ? path : null;
  if (path.startsWith("~/")) return path.startsWith("~//") ? null : path;
  if (/^[~$]/.test(path) || !absolute(source.cwd)) return null;
  return `${source.cwd.replace(/\/+$/, "")}/${path.replace(/^\.\/+/, "")}`;
}
