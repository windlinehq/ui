import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(new URL("../web/settings.js", import.meta.url), "utf8");

function editor(revision: number) {
  const requests: string[] = [];
  const sandbox = createContext({
    state: {},
    clearTimeout,
    api: async (_endpoint: string, { method }: { method: string }) => {
      requests.push(method);
      return { plugin: "agent", revision, writable: true, options: { models: [{ value: "new", label: "New" }] } };
    },
  });
  const run = (code: string) => runInContext(code, sandbox);
  run(source);
  const record = run(`
    const page = settingsRecord("agent");
    page.description = { plugin: "agent", revision: 1, writable: true, values: { model: "old" } };
    page.draft.model = "mine";
    page;
  `);
  return { record, run, requests };
}

test("a draft preview cannot silently adopt a new revision and overwrite someone else's edit", async () => {
  const { record, run, requests } = editor(2);
  await run("settingsDescribeDraft(page, 0, { model: 'mine' })");
  expect(record.description.revision).toBe(1);
  expect(record.stale).toBe(true);
  expect(record.draft.model).toBe("mine");
  await run("settingsSave(page)");
  expect(requests).toEqual(["describe"]);
});

test("an options refresh at the same revision preserves unsaved changes", async () => {
  const { record, run } = editor(1);
  await run("settingsChangedRecord(page)");
  expect(record.stale).toBe(false);
  expect(record.draft.model).toBe("mine");
  expect(record.description.options.models[0].value).toBe("new");
});

test("an action grant works on a read-only form and structured options compare by value", () => {
  const { run } = editor(1);
  const button = run(`
    page.description.writable = false;
    page.draft = {};
    renderConfigAction({ id: "refresh", title: "Refresh" }, page);
  `);
  expect(button).not.toContain(" disabled");
  expect(run('settingsSameValue({ model: "a", provider: "p" }, { provider: "p", model: "a" })')).toBe(true);
  expect(run('settingsSameValue(["a", "b"], ["b", "a"])')).toBe(false);
});
