import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportTheme, themeCss, validateTheme } from "../src/themes";
import { loadThemes, ThemeConflict, ThemeLibrary } from "../src/theme-library";

describe("theme library", () => {
  test("loads all bundled themes and generates Windline-mapped CSS", async () => {
    const themes = await loadThemes();
    expect(themes.length).toBeGreaterThanOrEqual(30);
    const tokyo = themes.find((t) => t.id === "tokyo-night");
    expect(tokyo).toBeDefined();
    expect(tokyo?.scheme).toBe("dark");
    const css = themeCss([tokyo!]);
    expect(css).toContain(':root[data-theme="tokyo-night"]');
    expect(css).toContain("--pane: #16161e;");
    expect(css).toContain("--solid: #7aa2f7;");
  });

  test("seeds dataDir, saves custom themes, and detects conflicts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wl-themes-"));
    try {
      const lib = await ThemeLibrary.open(dir);
      const base = lib.themes.find((t) => t.id === "mono")!;
      const custom = validateTheme({
        ...base,
        id: "my-custom",
        name: "My Custom",
      })!;
      expect(custom).not.toBeNull();
      const afterSave = await lib.save(custom);
      expect(afterSave.some((t) => t.id === "my-custom")).toBe(true);

      const updated = validateTheme({ ...custom, name: "My Custom 2" })!;
      await expect(lib.save(updated)).rejects.toBeInstanceOf(ThemeConflict);

      const afterUpdate = await lib.save(updated, exportTheme(custom));
      expect(afterUpdate.find((t) => t.id === "my-custom")?.name).toBe("My Custom 2");

      const afterRemove = await lib.remove("my-custom", exportTheme(updated));
      expect(afterRemove.some((t) => t.id === "my-custom")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
