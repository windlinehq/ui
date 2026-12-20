import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { exportTheme, type Theme, validateTheme } from "./themes";

export const bundled = join(import.meta.dir, "..", "themes");
const FALLBACK_MONO: Theme = {
  id: "mono",
  name: "Mono",
  scheme: "dark",
  colors: {
    bg: "#0a0a0b",
    panel: "#121214",
    surface: "#161617",
    raised: "#1f1f21",
    border: "#262628",
    strong: "#3a3a3d",
    text: "#ededee",
    muted: "#a0a0a6",
    faint: "#68686e",
    accent: "#f4f4f5",
    "on-accent": "#0a0a0b",
    user: "#222224",
    code: "#0f0f10",
    danger: "#f87171",
    warn: "#fbbf24",
    ok: "#4ade80",
    shadow: "rgba(0, 0, 0, 0.55)",
  },
};
type Warn = (message: string, data?: Record<string, unknown>) => void;

interface CachedTheme {
  cssSig: string;
  jsonSig: string;
  baseRef: Theme;
  theme: Theme;
  order: number;
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

async function statSig(path: string): Promise<string | null> {
  try {
    const s = await lstat(path);
    if (!s.isFile()) return null;
    return `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.ino}`;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return "missing";
    return null;
  }
}

async function seed(dir: string): Promise<void> {
  const entries = await readdir(dir).catch((error) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return [];
  });
  if (entries.length > 0) return;

  const hasBundled = await lstat(bundled).then((s) => s.isDirectory(), () => false);
  if (!hasBundled) {
    await mkdir(dir, { recursive: true });
    return;
  }

  await mkdir(dirname(dir), { recursive: true });
  const staging = await mkdtemp(join(dirname(dir), ".themes-"));
  try {
    await cp(bundled, staging, { recursive: true });
    await rename(staging, dir).catch((error) => {
      if (!hasCode(error, "ENOTEMPTY") && !hasCode(error, "EEXIST")) throw error;
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function readThemeFile(path: string): Promise<string> {
  if (!(await lstat(path)).isFile()) throw new Error("Expected a regular file");
  return readFile(path, "utf8");
}

async function readTheme(dir: string, id: string, base?: Theme) {
  const path = join(dir, id);
  const [css, json] = await Promise.all([
    readThemeFile(join(path, "theme.css")).catch((error) => {
      if (!hasCode(error, "ENOENT")) throw error;
      return "";
    }),
    readThemeFile(join(path, "theme.json")).catch((error) => {
      if (!hasCode(error, "ENOENT")) throw error;
      return "{}";
    }),
  ]);
  const raw: unknown = JSON.parse(json);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid theme.json");
  const { name = id, scheme = base?.scheme, colors, modes, fonts, effect, order } = raw as Record<string, unknown>;
  const theme = validateTheme({
    id,
    name,
    scheme,
    colors: colors === undefined && modes === undefined ? base?.colors : colors,
    modes,
    fonts,
    effect,
    css,
  });
  if (theme === null) throw new Error("Invalid theme metadata or stylesheet");
  return { theme, order: typeof order === "number" && Number.isFinite(order) ? order : Infinity };
}

let bundledMonoCache: { cssSig: string; jsonSig: string; theme: Theme } | null = null;

async function readBundledMono(): Promise<Theme> {
  const monoDir = join(bundled, "mono");
  const [cssSig, jsonSig] = await Promise.all([
    statSig(join(monoDir, "theme.css")),
    statSig(join(monoDir, "theme.json")),
  ]);
  if (
    bundledMonoCache !== null &&
    cssSig !== null &&
    jsonSig !== null &&
    bundledMonoCache.cssSig === cssSig &&
    bundledMonoCache.jsonSig === jsonSig
  ) {
    return bundledMonoCache.theme;
  }
  try {
    const { theme } = await readTheme(bundled, "mono");
    bundledMonoCache = cssSig !== null && jsonSig !== null ? { cssSig, jsonSig, theme } : null;
    return theme;
  } catch {
    bundledMonoCache = null;
    return FALLBACK_MONO;
  }
}

export async function loadThemes(dataDir?: string, warn: Warn = () => {}): Promise<Theme[]> {
  const dir = dataDir === undefined ? bundled : join(dataDir, "themes");
  if (dataDir !== undefined) await seed(dir);
  const res = await readLibrary(dir, warn, new Map(), undefined);
  return res.themes;
}

async function readLibrary(
  dir: string,
  warn: Warn,
  cache: Map<string, CachedTheme>,
  prevBase: undefined,
): Promise<{ changed: true; base: Theme; themes: Theme[] }>;
async function readLibrary(
  dir: string,
  warn: Warn,
  cache: Map<string, CachedTheme>,
  prevBase: Theme,
): Promise<{ changed: false; base: Theme } | { changed: true; base: Theme; themes: Theme[] }>;
async function readLibrary(
  dir: string,
  warn: Warn,
  cache: Map<string, CachedTheme>,
  prevBase: Theme | undefined,
): Promise<{ changed: false; base: Theme } | { changed: true; base: Theme; themes: Theme[] }> {
  const [base, entries] = await Promise.all([
    readBundledMono(),
    readdir(dir, { withFileTypes: true }).catch((error) => {
      if (!hasCode(error, "ENOENT")) throw error;
      return [];
    }),
  ]);
  const dirs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  const results = await Promise.all(
    dirs.map(async (entry) => {
      const id = entry.name;
      const themeDir = join(dir, id);
      const [cssSig, jsonSig] = await Promise.all([
        statSig(join(themeDir, "theme.css")),
        statSig(join(themeDir, "theme.json")),
      ]);
      const cached = cache.get(id);
      if (
        cached !== undefined &&
        cssSig !== null &&
        jsonSig !== null &&
        cached.cssSig === cssSig &&
        cached.jsonSig === jsonSig &&
        cached.baseRef === base
      ) {
        return { id, pack: { theme: cached.theme, order: cached.order }, hit: true as const, cachedEntry: cached };
      }
      try {
        const pack = await readTheme(dir, id, base);
        const cachedEntry: CachedTheme | null =
          cssSig !== null && jsonSig !== null
            ? { cssSig, jsonSig, baseRef: base, theme: pack.theme, order: pack.order }
            : null;
        return { id, pack, hit: false as const, cachedEntry };
      } catch (error) {
        return { id, error };
      }
    }),
  );

  const packs: Array<{ theme: Theme; order: number }> = [];
  const seen = new Set<string>();
  let allHits = prevBase !== undefined && base === prevBase;

  for (const result of results) {
    if ("error" in result) {
      cache.delete(result.id);
      allHits = false;
      warn(`Could not load theme ${result.id}: ${String(result.error)}`);
      continue;
    }
    seen.add(result.id);
    packs.push(result.pack);
    if (!result.hit) {
      allHits = false;
      if (result.cachedEntry !== null) cache.set(result.id, result.cachedEntry);
      else cache.delete(result.id);
    }
  }

  for (const id of cache.keys()) {
    if (!seen.has(id)) {
      cache.delete(id);
      allHits = false;
    }
  }

  if (allHits) return { changed: false, base };

  packs.sort((a, b) => a.order - b.order || a.theme.id.localeCompare(b.theme.id));
  const themes = packs.length === 0 ? [base] : packs.map(({ theme }) => theme);
  return { changed: true, base, themes };
}

export class ThemeConflict extends Error {}

export class ThemeLibrary {
  private pending: Promise<unknown> = Promise.resolve();
  private readonly cache: Map<string, CachedTheme>;
  private lastBase: Theme;
  private serializedJson: string;
  private serializedGzip: Uint8Array | null = null;
  themes: Theme[];

  private constructor(
    readonly dir: string,
    private warn: Warn,
    themes: Theme[],
    cache: Map<string, CachedTheme>,
    base: Theme,
  ) {
    this.themes = themes;
    this.cache = cache;
    this.lastBase = base;
    this.serializedJson = JSON.stringify(themes);
  }

  static async open(dataDir?: string, warn: Warn = () => {}): Promise<ThemeLibrary> {
    const dir = dataDir === undefined ? bundled : join(dataDir, "themes");
    if (dataDir !== undefined) await seed(dir);
    const cache = new Map<string, CachedTheme>();
    const res = await readLibrary(dir, warn, cache, undefined);
    return new ThemeLibrary(dir, warn, res.themes, cache, res.base);
  }

  private async reload(): Promise<Theme[]> {
    const res = await readLibrary(this.dir, this.warn, this.cache, this.lastBase);
    if (!res.changed) return this.themes;
    this.lastBase = res.base;
    const nextJson = JSON.stringify(res.themes);
    if (nextJson !== this.serializedJson) {
      this.themes = res.themes;
      this.serializedJson = nextJson;
      this.serializedGzip = null;
    }
    return this.themes;
  }

  private run(fn?: () => Promise<void>): Promise<Theme[]> {
    const result = this.pending.then(async () => {
      const themes = await this.reload();
      if (fn === undefined) return themes;
      await fn();
      return this.reload();
    });
    this.pending = result.catch(() => {});
    return result;
  }

  response(req: Request): Response {
    if (/\bgzip\b/.test(req.headers.get("accept-encoding") ?? "")) {
      this.serializedGzip ??= Bun.gzipSync(Buffer.from(this.serializedJson), { level: 3 });
      return new Response(this.serializedGzip as BodyInit, {
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
          "Cache-Control": "no-store",
          Vary: "Accept-Encoding",
        },
      });
    }
    return new Response(this.serializedJson, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Vary: "Accept-Encoding",
      },
    });
  }

  save(theme: Theme, previous?: string): Promise<Theme[]> {
    return this.run(async () => {
      const current = this.themes.find((t) => t.id === theme.id);
      const path = join(this.dir, theme.id);
      const entry = await lstat(path).catch((error) => {
        if (!hasCode(error, "ENOENT")) throw error;
        return undefined;
      });
      if (entry && (!entry.isDirectory() || current === undefined))
        throw new ThemeConflict("A folder with this theme ID already exists");
      if (entry && current !== undefined && exportTheme(current) === exportTheme(theme)) return;
      if (previous === undefined ? entry !== undefined : !current || exportTheme(current) !== previous)
        throw new ThemeConflict("This theme changed. Reopen Themes and try again.");

      const order = entry
        ? (this.cache.get(theme.id)?.order ?? (await readTheme(this.dir, theme.id, current)).order)
        : Infinity;
      const { css, id: _id, custom: _custom, ...meta } = theme;
      const staging = await mkdtemp(join(this.dir, ".edit-"));
      try {
        const cssPath = join(staging, "theme.css");
        const metaPath = join(staging, "theme.json");
        await writeFile(cssPath, css ?? "");
        const metadata = { ...meta, ...(Number.isFinite(order) ? { order } : {}) };
        await writeFile(metaPath, `${JSON.stringify(metadata, null, 2)}\n`);

        if (!entry) {
          await rename(staging, path);
          return;
        }
        const targetCss = join(path, "theme.css");
        await cp(targetCss, join(staging, "previous.css")).catch(() => {});
        await rename(cssPath, targetCss);
        try {
          await rename(metaPath, join(path, "theme.json"));
        } catch (error) {
          await rename(join(staging, "previous.css"), targetCss).catch(() => {});
          throw error;
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }

  remove(id: string, previous: string): Promise<Theme[]> {
    return this.run(async () => {
      const current = this.themes.find((t) => t.id === id);
      if (current === undefined || exportTheme(current) !== previous)
        throw new ThemeConflict("This theme changed. Reopen Themes and try again.");
      if (this.themes.length < 2) throw new ThemeConflict("Keep at least one theme in the library");
      const staging = await mkdtemp(join(this.dir, ".delete-"));
      try {
        await rename(join(this.dir, id), join(staging, "theme"));
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }

  refresh(): Promise<Theme[]> {
    return this.run();
  }
}
