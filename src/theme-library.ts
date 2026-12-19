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

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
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
  const css = await readThemeFile(join(path, "theme.css")).catch((error) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return "";
  });
  const json = await readThemeFile(join(path, "theme.json")).catch((error) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return "{}";
  });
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

export async function loadThemes(dataDir?: string, warn: Warn = () => {}): Promise<Theme[]> {
  const dir = dataDir === undefined ? bundled : join(dataDir, "themes");
  if (dataDir !== undefined) await seed(dir);
  return readLibrary(dir, warn);
}

async function readLibrary(dir: string, warn: Warn): Promise<Theme[]> {
  const base = await readTheme(bundled, "mono").then((r) => r.theme, () => FALLBACK_MONO);
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return [];
  });
  const packs: Awaited<ReturnType<typeof readTheme>>[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    try {
      packs.push(await readTheme(dir, entry.name, base));
    } catch (error) {
      warn(`Could not load theme ${entry.name}: ${String(error)}`);
    }
  }
  packs.sort((a, b) => a.order - b.order || a.theme.id.localeCompare(b.theme.id));
  return packs.length === 0 ? [base] : packs.map(({ theme }) => theme);
}

export class ThemeConflict extends Error {}

export class ThemeLibrary {
  private pending: Promise<unknown> = Promise.resolve();
  themes: Theme[];

  private constructor(
    readonly dir: string,
    private warn: Warn,
    themes: Theme[],
  ) {
    this.themes = themes;
  }

  static async open(dataDir?: string, warn: Warn = () => {}): Promise<ThemeLibrary> {
    const dir = dataDir === undefined ? bundled : join(dataDir, "themes");
    return new ThemeLibrary(dir, warn, await loadThemes(dataDir, warn));
  }

  private async reload(): Promise<Theme[]> {
    const themes = await readLibrary(this.dir, this.warn);
    if (JSON.stringify(themes) !== JSON.stringify(this.themes)) this.themes = themes;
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

      const order = entry ? (await readTheme(this.dir, theme.id, current)).order : Infinity;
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
