import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { assets } from "./assets";
import { bundled, loadThemes, type ThemeLibrary } from "./theme-library";

// Preview source themes without writing over the user's installed library.
export async function watchAssets(
  library: ThemeLibrary,
  publish: (failed: boolean) => void,
  warn: (message: string) => void,
) {
  async function build() {
    const [installed, source] = await Promise.all([
      library.refresh(),
      existsSync(bundled)
        ? loadThemes(undefined, (message) => { throw new Error(message); })
        : Promise.resolve([]),
    ]);
    const ids = new Set(source.map((theme) => theme.id));
    return assets([...source, ...installed.filter((theme) => !ids.has(theme.id))], true);
  }

  let current = await build();
  let previous: typeof current | undefined;
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let revision = 0;

  async function rebuild(mine: number) {
    if (mine !== revision) return;
    try {
      const next = await build();
      if (mine !== revision) return;
      // A browser may still be fetching the assets named in the previous HTML.
      previous = current;
      current = next;
      publish(false);
    } catch (error) {
      if (mine !== revision) return;
      warn("UI rebuild failed, keeping the last good build. " + String(error));
      publish(true);
    }
  }

  function close() {
    revision++;
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  }

  try {
    for (const dir of new Set([join(import.meta.dir, "../web"), bundled, library.dir])) {
      if (!existsSync(dir)) continue;
      const watcher = watch(dir, { recursive: true }, (_, name) => {
        if (name && name.includes(".") && !/\.(?:css|js|ts|json)$/.test(name)) return;
        // Serialize builds and ignore stale results if another save arrives mid-build.
        const mine = ++revision;
        clearTimeout(timer);
        timer = setTimeout(() => {
          queue = queue.then(() => rebuild(mine));
        }, 80);
      });
      watcher.on("error", (error) => warn("UI watcher failed. " + String(error)));
      watchers.push(watcher);
    }
  } catch (error) {
    close();
    throw error;
  }

  return {
    get: (path: string) => current.get(path) ?? previous?.get(path),
    close,
  };
}
