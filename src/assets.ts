import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { Script } from "node:vm";
import { gzipSync } from "node:zlib";
import { themeCss, type Theme } from "./themes";

const root = join(import.meta.dir, "../web");
const prismRoot = dirname(Bun.resolveSync("prismjs/components/prism-core.min.js", import.meta.dir));
const scripts = [
  "icons",
  "logos",
  "motion",
  "stream",
  "theme-effects",
  "themes",
  "settings-picker",
  "settings",
  "notifications",
  "workspace",
  "children",
  "signin",
  "attach",
  "highlight",
  "rich-text",
  "viewer",
  "net",
  "state",
  "actions",
  "model-picker",
  "app",
  "choices",
];
const styles = ["style", "settings", "transcript", "live", "model-picker"];
const file = (name: string) => Bun.file(join(root, name));
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 20);

export async function assets(installedThemes: Theme[] = [], hotReload = false) {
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
  const gpuBuilt = await Bun.build({
    entrypoints: [join(root, "gpu/index.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!gpuBuilt.success) throw new AggregateError(gpuBuilt.logs, "Could not bundle WebGPU theme effects");
  const js = [
    await built.outputs[0].text(),
    await gpuBuilt.outputs[0].text(),
    ...(await Promise.all(scripts.map((name) => file(name + ".js").text()))),
  ];
  if (hotReload) js.push(await file("hot-reload.js").text());
  const source = js.join("\n;\n");
  // Bun.build only parses the TypeScript entry points. Check the classic scripts too.
  if (hotReload) new Script(source, { filename: "ui.js" });
  const css = await Promise.all(styles.map((name) => file(name + ".css").text()));
  const script = asset("/ui.js", "text/javascript; charset=utf-8", Buffer.from(source), true);
  const style = asset("/ui.css", "text/css; charset=utf-8", Buffer.from(css.join("\n")), true);
  const katex = dirname(Bun.resolveSync("katex", import.meta.dir));
  const mathFile = (path: string) => Bun.file(join(katex, path));
  asset("/katex/katex.js", "text/javascript; charset=utf-8", await mathFile("katex.min.js").bytes());
  asset("/katex/katex.css", "text/css; charset=utf-8", await mathFile("katex.min.css").bytes());
  for (const path of new Bun.Glob("fonts/*.woff2").scanSync(katex))
    asset("/katex/" + path, "font/woff2", await mathFile(path).bytes());
  const prismType = "text/javascript; charset=utf-8";
  asset("/prism/core.js", prismType, await Bun.file(join(prismRoot, "prism-core.min.js")).bytes());
  for (const language of [
    "markup",
    "clike",
    "javascript",
    "typescript",
    "jsx",
    "tsx",
    "json",
    "css",
    "markdown",
    "bash",
    "python",
    "go",
    "rust",
    "yaml",
    "toml",
  ])
    asset(
      "/prism/components/" + language + ".js",
      prismType,
      await Bun.file(join(prismRoot, "prism-" + language + ".min.js")).bytes(),
    );
  for (const path of ["assets/ibm-plex-sans.woff2", "assets/public-sans.woff2", "assets/windline-mark.svg", "monaspace/Neon.woff2"])
    asset("/" + path, path.endsWith(".svg") ? "image/svg+xml" : "font/woff2", await file(path).bytes());
  const catalogJson = JSON.stringify(installedThemes).replace(/</g, "\\u003c");
  let catalogAttr = "";
  if (hotReload) {
    const themes = asset("/themes.json", "application/json", Buffer.from(catalogJson), true);
    catalogAttr = ` data-src="${themes}"`;
    asset("/ui-version.json", "application/json", Buffer.from(JSON.stringify({ script, style, themes })));
  }
  const palettesCss = themeCss(installedThemes).replace(/<\/style/gi, "<\\/style");
  asset(
    "/",
    "text/html; charset=utf-8",
    Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Windline</title><link rel="icon" type="image/svg+xml" href="/assets/windline-mark.svg">
<link rel="stylesheet" href="${style}"><style id="installed-theme-palettes">${palettesCss}</style><style id="custom-themes"></style><style id="theme-css"></style><script id="installed-themes" type="application/json"${catalogAttr}>${catalogJson}</script><script defer src="${script}"></script></head>
<body><div class="app is-booting" id="app"><aside class="side" aria-hidden="true"></aside><div class="stage"><main class="main"></main></div></div></body></html>`),
  );
  return table;
}
