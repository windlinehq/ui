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
const prismLanguages = [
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
];
const staticAssets = [
  "assets/ibm-plex-sans.woff2",
  "assets/public-sans.woff2",
  "assets/windline-mark.svg",
  "monaspace/Neon.woff2",
];
const file = (name: string) => Bun.file(join(root, name));
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 20);

type AssetHandler = (req: Request) => Response;

function buildAsset(path: string, type: string, data: Uint8Array, hashed = false): [string, AssetHandler] {
  const hash = digest(data);
  const url = hashed ? path.replace(".", "." + hash + ".") : path;
  const compressible =
    type.startsWith("text/") ||
    type === "image/svg+xml" ||
    type === "application/json" ||
    type.startsWith("application/json;");
  const zip = compressible ? gzipSync(data) : null;
  const etag = 'W/"' + hash + '"';
  const rawHeaders: Record<string, string> = {
    "Content-Type": type,
    ETag: etag,
    Vary: "Accept-Encoding",
    "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
  };
  const gzipHeaders: Record<string, string> | null = zip
    ? { ...rawHeaders, "Content-Encoding": "gzip" }
    : null;
  const rawBody = data as BodyInit;
  const zipBody = zip as BodyInit | null;
  return [
    url,
    (req) => {
      if (req.headers.get("if-none-match") === etag)
        return new Response(null, { status: 304, headers: rawHeaders });
      const gzip = zipBody !== null && /(?:^|,\s*)gzip(?:,|$)/.test(req.headers.get("accept-encoding") ?? "");
      return new Response(gzip ? zipBody : rawBody, { headers: gzip ? gzipHeaders! : rawHeaders });
    },
  ];
}

let vendorAssetsPromise: Promise<Array<[string, AssetHandler]>> | undefined;

function loadVendorAssets(): Promise<Array<[string, AssetHandler]>> {
  if (!vendorAssetsPromise) {
    vendorAssetsPromise = (async () => {
      const katex = dirname(Bun.resolveSync("katex", import.meta.dir));
      const mathFile = (path: string) => Bun.file(join(katex, path));
      const prismType = "text/javascript; charset=utf-8";
      const katexFonts = [...new Bun.Glob("fonts/*.woff2").scanSync(katex)];
      const specs: Array<{ url: string; type: string; bytes: Promise<Uint8Array> }> = [
        { url: "/katex/katex.js", type: "text/javascript; charset=utf-8", bytes: mathFile("katex.min.js").bytes() },
        { url: "/katex/katex.css", type: "text/css; charset=utf-8", bytes: mathFile("katex.min.css").bytes() },
        ...katexFonts.map((path) => ({ url: "/katex/" + path, type: "font/woff2", bytes: mathFile(path).bytes() })),
        { url: "/prism/core.js", type: prismType, bytes: Bun.file(join(prismRoot, "prism-core.min.js")).bytes() },
        ...prismLanguages.map((language) => ({
          url: "/prism/components/" + language + ".js",
          type: prismType,
          bytes: Bun.file(join(prismRoot, "prism-" + language + ".min.js")).bytes(),
        })),
        ...staticAssets.map((path) => ({
          url: "/" + path,
          type: path.endsWith(".svg") ? "image/svg+xml" : "font/woff2",
          bytes: file(path).bytes(),
        })),
      ];
      const loaded = await Promise.all(specs.map((spec) => spec.bytes));
      return specs.map((spec, index) => buildAsset(spec.url, spec.type, loaded[index]));
    })();
    vendorAssetsPromise.catch(() => {
      vendorAssetsPromise = undefined;
    });
  }
  return vendorAssetsPromise;
}

export async function assets(installedThemes: Theme[] = [], hotReload = false) {
  const table = new Map<string, AssetHandler>();
  function asset(path: string, type: string, data: Uint8Array, hashed = false) {
    const [url, handler] = buildAsset(path, type, data, hashed);
    table.set(url, handler);
    return url;
  }

  const [built, gpuBuilt, scriptTexts, hotReloadText, css, vendorAssets] = await Promise.all([
    Bun.build({
      entrypoints: [join(root, "transcript.ts")],
      target: "browser",
      format: "iife",
      minify: true,
    }),
    Bun.build({
      entrypoints: [join(root, "gpu/index.ts")],
      target: "browser",
      format: "iife",
      minify: true,
    }),
    Promise.all(scripts.map((name) => file(name + ".js").text())),
    hotReload ? file("hot-reload.js").text() : Promise.resolve(null),
    Promise.all(styles.map((name) => file(name + ".css").text())),
    loadVendorAssets(),
  ]);

  if (!built.success) throw new AggregateError(built.logs, "Could not bundle transcript renderer");
  if (!gpuBuilt.success) throw new AggregateError(gpuBuilt.logs, "Could not bundle WebGPU theme effects");

  const [transcriptJs, gpuJs] = await Promise.all([built.outputs[0].text(), gpuBuilt.outputs[0].text()]);
  const js = [transcriptJs, gpuJs, ...scriptTexts];
  if (hotReloadText !== null) js.push(hotReloadText);
  const source = js.join("\n;\n");
  // Bun.build only parses the TypeScript entry points. Check the classic scripts too.
  if (hotReload) new Script(source, { filename: "ui.js" });

  const script = asset("/ui.js", "text/javascript; charset=utf-8", Buffer.from(source), true);
  const style = asset("/ui.css", "text/css; charset=utf-8", Buffer.from(css.join("\n")), true);

  for (const [url, handler] of vendorAssets) table.set(url, handler);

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
