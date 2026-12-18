import { describe, expect, test } from "bun:test";
import { settings } from "../src/settings.ts";
import type { PluginContext } from "@windline/sdk";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

function contextFor(
  options: {
    providers?: string[];
    call?: (...args: unknown[]) => unknown;
  } = {},
) {
  const calls: unknown[][] = [];
  const tokens = {
    verify(token: string) {
      if (token !== "windline-user-token") throw new Error("invalid token");
      return { userId: "alice", expiresAt: 10_000 };
    },
    signDelegation({ token, plugin }: { token: string; plugin: string }) {
      if (token !== "windline-user-token") throw new Error("invalid token");
      return { delegation: `proof-for-${plugin}`, userId: "alice" };
    },
  };
  const scopes = {
    providers: () => options.providers ?? ["windline-agent"],
    call: (...args: unknown[]) => {
      calls.push(args);
      return options.call ? options.call(...args) : { ok: true };
    },
  };
  return { context: { tokens, scopes } as unknown as PluginContext, calls };
}

describe("settings proxy", () => {
  test("lists settings providers only for an authenticated request", async () => {
    const { context } = contextFor({ providers: ["windline-agent", "codex"] });
    expect(await settings(context, "windline-user-token", { method: "providers" })).toEqual([
      "windline-agent",
      "codex",
    ]);
    await expect(settings(context, "expired", { method: "providers" })).rejects.toThrow("invalid token");
  });

  test("signs a provider-specific delegation and replaces browser supplied proofs", async () => {
    const { context, calls } = contextFor({ call: () => ({ ok: true, snapshot: { sequence: 1 } }) });
    const result = await settings(context, "windline-user-token", {
      provider: "windline-agent",
      method: "change",
      input: {
        sessionId: "session-id",
        revision: 4,
        inputId: "api-key",
        mode: "configured",
        op: "set",
        value: "secret-value",
        delegation: "browser-forged-proof",
      },
    });
    expect(result).toEqual({ ok: true, snapshot: { sequence: 1 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 3)).toEqual(["settings@1", "windline-agent", "change"]);
    expect(calls[0]?.[3]).toMatchObject({
      sessionId: "session-id",
      revision: 4,
      value: "secret-value",
      delegation: "proof-for-windline-agent",
    });
    expect((calls[0]?.[3] as Record<string, unknown>).delegation).not.toBe("browser-forged-proof");
  });

  test("rejects unknown methods, missing providers, and providers outside settings@1", async () => {
    const { context } = contextFor();
    await expect(
      settings(context, "windline-user-token", { provider: "windline-agent", method: "deleteEverything" }),
    ).rejects.toThrow("Unsupported settings method");
    await expect(settings(context, "windline-user-token", { method: "open" })).rejects.toThrow(
      "provider is required",
    );
    await expect(
      settings(context, "windline-user-token", { provider: "other-plugin", method: "open" }),
    ).rejects.toThrow("unavailable");
  });

  test("reports uncertain saves without logging the patch or provider error", async () => {
    const result = { ok: false, code: "OUTCOME_UNKNOWN", message: "sensitive provider error" };
    const { context } = contextFor({ call: () => result });
    const logs: string[] = [];
    expect(await settings({ ...context, log: line => logs.push(line) }, "windline-user-token", {
      provider: "windline-agent", method: "save", input: { value: "private" },
    })).toEqual(result);
    expect(logs).toEqual(["Settings save failed for windline-agent code=OUTCOME_UNKNOWN"]);
  });

  test("returns a JSON-safe acknowledgement for close", async () => {
    const { context, calls } = contextFor({ call: () => undefined });
    expect(
      await settings(context, "windline-user-token", {
        provider: "windline-agent",
        method: "close",
        input: { sessionId: "session-id" },
      }),
    ).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBe("close");
  });
});

test("provider schemas render recursive inputs and every display kind", async () => {
  const snapshot = {
    sessionId: "settings-session",
    title: "Agent settings",
    sequence: 1,
    revision: 1,
    dirty: [],
    conflicts: [],
    issues: [{ inputId: "list", path: "/0/name", message: "Give the command a name." }],
    restartPending: false,
    items: [
      {
        kind: "group",
        id: "general",
        label: "General",
        items: [
          { kind: "input", id: "text", label: "Text", mode: "configured", type: "text", value: "value" },
          {
            kind: "input",
            id: "multiline",
            label: "Instructions",
            mode: "configured",
            type: "multiline",
            value: "line one",
          },
          { kind: "input", id: "boolean", label: "Enabled", mode: "live", type: "boolean", value: false },
          {
            kind: "input",
            id: "number",
            label: "Retries",
            mode: "live",
            type: "number",
            value: 2,
            min: 0,
            max: 5,
          },
          {
            kind: "input",
            id: "select",
            label: "Mode",
            mode: "configured",
            type: "select",
            value: "one",
            options: [{ value: "one", label: "One" }],
          },
          {
            kind: "input",
            id: "multi",
            label: "Modes",
            mode: "configured",
            type: "multiselect",
            value: ["one"],
            options: [{ value: "one", label: "One" }],
          },
          {
            kind: "input",
            id: "path",
            label: "Workspace",
            mode: "configured",
            type: "path",
            target: "directory",
            value: "/work",
          },
          {
            kind: "input",
            id: "duration",
            label: "Delay",
            mode: "live",
            type: "duration",
            value: 500,
            minMs: 0,
            maxMs: 1000,
          },
          { kind: "input", id: "date", label: "Date", mode: "configured", type: "date", value: "2026-12-16" },
          { kind: "input", id: "time", label: "Time", mode: "configured", type: "time", value: "09:30" },
          {
            kind: "input",
            id: "datetime",
            label: "Run at",
            mode: "configured",
            type: "datetime",
            value: "2026-12-16T09:30",
          },
          {
            kind: "input",
            id: "list",
            label: "Commands",
            mode: "configured",
            type: "list",
            items: {
              type: "object",
              fields: [
                { id: "name", label: "Name", type: "text", required: true },
                { id: "args", label: "Arguments", type: "list", items: { type: "text" } },
              ],
            },
            value: [{ name: "build", args: ["--fast"] }],
          },
          {
            kind: "input",
            id: "object",
            label: "Credentials",
            mode: "configured",
            type: "object",
            fields: [
              { id: "username", label: "Username", type: "text", required: true },
              { id: "timeout", label: "Timeout", type: "duration", minMs: 0 },
            ],
            value: { username: "alice", timeout: 300 },
          },
          { kind: "input", id: "secret", label: "API key", mode: "configured", type: "secret", isSet: true },
        ],
      },
      { kind: "display", id: "display-text", label: "Text", type: "text", text: "Status text" },
      { kind: "display", id: "display-code", label: "Code", type: "code", text: "windline run" },
      { kind: "display", id: "display-status", label: "Status", type: "status", tone: "info", text: "Ready" },
      {
        kind: "display",
        id: "display-notice",
        label: "Notice",
        type: "notice",
        tone: "warning",
        text: "Review this value",
      },
      {
        kind: "display",
        id: "display-progress",
        label: "Progress",
        type: "progress",
        value: 3,
        max: 5,
        unit: "runs",
      },
      { kind: "display", id: "display-stat", label: "Count", type: "stat", value: 4 },
      {
        kind: "display",
        id: "display-link",
        label: "Documentation",
        type: "link",
        href: "https://example.com/settings",
      },
      {
        kind: "display",
        id: "display-kv",
        label: "Account",
        type: "keyValue",
        entries: [{ label: "User", value: "alice" }],
      },
      {
        kind: "action",
        id: "reset",
        label: "Reset",
        confirmation: { title: "Reset settings", description: "This cannot be undone." },
      },
    ],
  };
  const source = readFileSync(new URL("../web/settings.js", import.meta.url), "utf8");
  const sandbox = createContext({
    URL,
    location: { href: "http://localhost/" },
    window: { confirm: () => true },
    document: { addEventListener() {}, querySelector() {} },
    state: { settings: { enabled: {}, hidden: {} }, nav: "open", lastChat: "#/new" },
    sideTop: (html: string) => html,
    icon: (name: string) => `<i>${name}</i>`,
    phone: () => false,
    bar: (html: string) => `<header>${html}</header>`,
    api: async (_operation: string, request: { method: string }) =>
      request.method === "providers" ? ["windline-agent"] : { ok: true, snapshot },
  });
  runInContext(source, sandbox);
  await runInContext("Settings.init()", sandbox);
  await runInContext('settingsRecords.get("windline-agent").refreshing', sandbox);
  expect(runInContext('settingsRecords.get("windline-agent").snapshot', sandbox)).toBe(snapshot);
  runInContext('settingsWritePath({}, ["__proto__", "leak"], "unsafe")', sandbox);
  expect(runInContext("({}).leak", sandbox)).toBeUndefined();
  runInContext('settingsDeletePath({}, ["constructor", "prototype", "toString"])', sandbox);
  expect(runInContext("typeof Object.prototype.toString", sandbox)).toBe("function");
  const html = runInContext(
    `mainSettings({ page: SETTINGS_NAV[0].items.find(item => item.provider).id })`,
    sandbox,
  ) as string;
  for (const feature of [
    'type="text"',
    "<textarea",
    'type="checkbox"',
    'type="number"',
    "multiple size=3",
    'type="password"',
    'type="date"',
    'type="time"',
    'type="datetime-local"',
    "settings-object",
    "settings-list",
    "<progress",
    "<dl",
    'target="_blank"',
    'data-settings-action="reset"',
    'aria-invalid="true"',
    "Give the command a name.",
  ])
    expect(html).toContain(feature);
  expect(html).not.toContain('value="secret-value"');
  expect(html).not.toMatch(/Applies now|Save to apply|settings-save-bar|data-settings-(field-)?clear/);
  expect(html).toContain('class="settings-panel"');
  expect(html).not.toContain('<div class="settings-input-meta"></div>');

  const staged = runInContext(`
    Object.assign(settingsRecords.get("windline-agent").snapshot, {
      dirty: ["text", "multiline"], conflicts: ["text"], restartPending: true,
    });
    mainSettings({ page: SETTINGS_NAV[0].items.find(item => item.provider).id });
  `, sandbox) as string;
  expect(staged).not.toMatch(/data-settings-(field-)?clear|settings-dirty/);
  expect(staged).toContain("2 unsaved changes");
  expect(staged).toContain("1 conflict");
  expect(staged).toContain("Changed elsewhere");
  expect(staged).toContain("Restart required");
  expect(staged).toContain('data-settings-op="discard"');
  expect(staged).toContain('data-settings-op="save"');
  expect(staged.indexOf("settings-save-bar")).toBeGreaterThan(staged.indexOf('data-settings-action="reset"'));
});

test("local settings sections expose their next-level heading and keep selects labeled", () => {
  const source = readFileSync(new URL("../web/settings.js", import.meta.url), "utf8");
  const sandbox = createContext({ state: { settings: { theme: "System" } } });
  runInContext(source, sandbox);
  const html = runInContext(
    `section({ title: "Display", rows: [{ key: "theme", type: "select", label: "Theme", options: ["System", "Light"] }] }, 1)`,
    sandbox,
  ) as string;
  expect(html).toContain('aria-labelledby="settings-section-1"');
  expect(html).toContain('<h2 id="settings-section-1">Display</h2>');
  expect(html).toContain('<label for="local-setting-theme">Theme</label>');
  expect(html).toContain('<select id="local-setting-theme" data-key="theme"');
});
