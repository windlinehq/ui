import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(new URL("../web/settings.js", import.meta.url), "utf8");

function editor(revision: number) {
  const requests: string[] = [];
  const sandbox = createContext({
    state: {},
    pluginBrands: new Map(),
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

test("opening a plugin form triggers one request even when the busy state redraws synchronously", async () => {
  const { run, record, requests } = editor(1);
  run(`
    settingsInitialized = true;
    page.description = null;
    page.draft = {};
    settingsRecords.set(page.provider, page);
    state.route = { view: "settings", page: page.pageId };
    function render() { settingsSync(state.route); }
    render();
  `);
  await record.refreshing;
  expect(requests).toEqual(["describe"]);
  expect(record.description.plugin).toBe("agent");
});

test("invalid edits keep the draft available to correct, while revision conflicts require a refresh", async () => {
  const { record, run } = editor(1);
  await run(`
    api = async () => { throw Object.assign(new Error("Choose a model."), { status: 400 }); };
    settingsSave(page);
  `);
  expect(record.error).toBe("Choose a model.");
  expect(record.draft.model).toBe("mine");
  expect(record.stale).toBe(false);
  await run(`
    api = async () => { throw Object.assign(new Error("Another change was saved."), { status: 409 }); };
    settingsSave(page);
  `);
  expect(record.stale).toBe(true);
  expect(record.draft.model).toBe("mine");
});

test("a missing choice stays selected until the user replaces or resets it", () => {
  const { run } = editor(1);
  const html = run(`settingsSelectControl("model", [{ value: "new", label: "New" }], "old", "", "", "", false)`);
  expect(html).toContain('selected disabled');
  expect(html).toContain("Unavailable · old");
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
