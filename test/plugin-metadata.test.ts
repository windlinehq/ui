import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import type { PluginContext } from "@windline/sdk";
import { pluginMetadata } from "../src/plugin-metadata";

test("only visible plugin metadata is sent, once per name, and older hosts still work", () => {
  const names: string[] = [];
  const ctx = {
    pluginMetadata(name: string) {
      names.push(name);
      return { name, displayName: "Demo", config: "private" };
    },
  } as unknown as PluginContext;
  expect(pluginMetadata(ctx, ["demo", "demo"])).toEqual([{ name: "demo", displayName: "Demo", icon: undefined }]);
  expect(names).toEqual(["demo"]);
  expect(pluginMetadata({} as PluginContext, ["demo"])).toEqual([]);
});

test("plugin images support custom and settings-only providers, model pairs and refresh", async () => {
  const styles = new Map<string, { textContent: string }>();
  const ctx = createContext({
    atob,
    document: {
      getElementById: (id: string) => styles.get(id),
      createElement: () => ({}),
      head: { append: (style: { id: string; textContent: string }) => styles.set(style.id, style) },
    },
    Image: class {
      src = "";
      async decode() {
        if (this.src.endsWith(",YmFk")) throw new Error("Bad image");
      }
    },
  });
  for (const script of ["logos", "state"]) {
    runInContext(readFileSync(new URL(`../web/${script}.js`, import.meta.url), "utf8"), ctx);
  }
  runInContext("const harness = id => HARNESS_MAP.get(id);", ctx);
  const icon = { mimeType: "image/svg+xml", data: btoa("<svg/>") };
  ctx.plugins = [
    { name: "unknown", displayName: "Custom", icon },
    { name: "settings-only", icon: { ...icon, monochrome: true } },
    { name: "broken", icon: { ...icon, data: "YmFk" } },
    { name: "bad-url", icon: { ...icon, data: '");}body{color:red}' } },
    { name: "renamed", icon: {
      ...icon, monochrome: true, data: readFileSync(new URL("../../codex/src/icon.svg", import.meta.url)).toString("base64"),
    } },
  ];
  await runInContext("preparePluginBrands(plugins).then(installPluginBrands)", ctx);
  runInContext('catalog([{ provider: "unknown", id: "gpt-5", label: "GPT" }]);', ctx);
  expect(runInContext('harness("unknown")', ctx)).toMatchObject({ name: "Custom", logo: "plugin-0" });
  expect(runInContext('harness("unknown").models[0].logo', ctx)).toBe("openai");
  expect(runInContext('LOGOS[pluginBrands.get("settings-only").logo].mono', ctx)).toBeTrue();
  expect(runInContext('pluginBrands.get("renamed").logo', ctx)).toBe("openai");
  expect(runInContext('pluginBrands.get("broken").logo', ctx)).toBeUndefined();
  const css = styles.get("wl-plugin-logos")!;
  expect(css.textContent).toContain("data:image/svg+xml;base64,");
  expect(css.textContent).not.toContain("body");
  runInContext("installPluginBrands([])", ctx);
  expect(css.textContent).toBe("");
  expect(runInContext('LOGOS["plugin-0"]', ctx)).toBeUndefined();
});
