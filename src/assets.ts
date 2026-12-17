import { join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

const root = join(import.meta.dir, "../web");
const scripts = [
  "icons",
  "logos",
  "motion",
  "settings",
  "workspace",
  "children",
  "signin",
  "attach",
  "viewer",
  "net",
  "state",
  "actions",
  "app",
  "choices",
];
const styles = ["style", "settings", "transcript", "live"];
const file = (name: string) => Bun.file(join(root, name));
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 20);

export async function assets() {
  const table = new Map<string, (req: Request) => Response>();
  function asset(path: string, type: string, data: Uint8Array, hashed = false) {
    const hash = digest(data);
    const url = hashed ? path.replace(".", "." + hash + ".") : path;
    const zip = type.startsWith("text/") ? gzipSync(data) : null;
    table.set(url, (req) => {
      const headers = new Headers({
        "Content-Type": type,
        ETag: 'W/"' + hash + '"',
        Vary: "Accept-Encoding",
        "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      });
      if (req.headers.get("if-none-match") === headers.get("etag"))
        return new Response(null, { status: 304, headers });
      const gzip = zip && /(?:^|,\s*)gzip(?:,|$)/.test(req.headers.get("accept-encoding") ?? "");
      if (gzip) headers.set("Content-Encoding", "gzip");
      return new Response(gzip ? zip : Buffer.from(data), { headers });
    });
    return url;
  }
  const built = await Bun.build({
    entrypoints: [join(root, "transcript.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!built.success) throw new AggregateError(built.logs, "Could not bundle transcript renderer");
  const js = [
    await built.outputs[0].text(),
    ...(await Promise.all(scripts.map((name) => file(name + ".js").text()))),
  ];
  const css = await Promise.all(styles.map((name) => file(name + ".css").text()));
  const script = asset("/ui.js", "text/javascript; charset=utf-8", Buffer.from(js.join("\n;\n")), true);
  const style = asset("/ui.css", "text/css; charset=utf-8", Buffer.from(css.join("\n")), true);
  for (const path of ["assets/ibm-plex-sans.woff2", "assets/windline-mark.svg", "monaspace/Neon.woff2"])
    asset("/" + path, path.endsWith(".svg") ? "image/svg+xml" : "font/woff2", await file(path).bytes());
  asset(
    "/",
    "text/html; charset=utf-8",
    Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Windline</title><link rel="icon" type="image/svg+xml" href="/assets/windline-mark.svg">
<link rel="stylesheet" href="${style}"><script defer src="${script}"></script></head>
<body><div class="app is-booting" id="app"><p class="list-empty" role="status">Opening Windline…</p></div></body></html>`),
  );
  return table;
}
