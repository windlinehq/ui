import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

test("sync events refresh settings choices and config events avoid a duplicate refresh", () => {
  const changed: unknown[] = [];
  const context = createContext({
    state: {},
    Settings: { changed: (plugin?: string) => changed.push(plugin) },
    setTimeout: () => 1,
  });
  runInContext(readFileSync(new URL("../web/state.js", import.meta.url), "utf8"), context);

  runInContext('handleEvent({ type: "sync" })', context);
  runInContext('handleEvent({ type: "config", plugin: "windline-agent" })', context);

  expect(changed).toEqual([undefined, "windline-agent"]);
});
