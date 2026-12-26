import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(new URL("../web/model-picker.js", import.meta.url), "utf8");

function helpers() {
  const sandbox = createContext({});
  runInContext(source, sandbox);
  const run = (code: string) => runInContext(code, sandbox);
  run(`const fusion = label => ({ name: label, metadata: { familyLabel: "Fusion", familyUid: "fusion" } });`);
  return run;
}

test("model families prefer the provider label, fall back to its id, and bucket unknown models", () => {
  const run = helpers();
  expect(run(`modelFamily({ metadata: { familyLabel: "Claude Opus 5.6", familyUid: "claude-opus-5-6" } })`))
    .toBe("Claude Opus 5.6");
  expect(run(`modelFamily({ metadata: { familyUid: "swe-2-1" } })`)).toBe("swe-2-1");
  expect(run(`modelFamily({ metadata: {} })`)).toBe("");
  expect(run(`modelFamilyKey({ metadata: {} })`)).toBe("\u0000other");
});

test("compound model names split into lead and sidekick and group by the lead model", () => {
  const run = helpers();
  expect(run(`modelCombo(fusion("Fusion (Claude Opus 5.6 Medium Fast + SWE-2.1 Medium)"))`))
    .toEqual({ main: "Claude Opus 5.6 Medium Fast", sub: "+ SWE-2.1 Medium" });
  expect(run(`modelSubfamily(fusion("Fusion (Claude Opus 5.6 Medium Fast + SWE-2.1 Medium)"))`))
    .toBe("Claude Opus 5.6");
  expect(run(`modelSubfamily(fusion("Fusion (GPT-6.3 Astra High Thinking Fast + SWE-2 Medium)"))`))
    .toBe("GPT-6.3 Astra");
  expect(run(`modelSubfamily(fusion("Fusion (SWE-2 Flash Max + GLM-5.2 High)"))`)).toBe("SWE-2 Flash");
  expect(run(`modelCombo({ name: "Atlas Mini", metadata: {} })`)).toBeNull();
  expect(run(`modelSubfamily({ name: "Atlas Mini", metadata: { familyLabel: "Atlas" } })`)).toBe("");
});
