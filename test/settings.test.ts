import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { configPermissions, type PluginContext } from "@windline/sdk";
import { config } from "../src/config";
import { setup } from "../src/setup";

const pickerSource = readFileSync(new URL("../web/settings-picker.js", import.meta.url), "utf8");

test("model controls preserve only supported tuning when changing models and pass through opaque IDs", () => {
  const sandbox = createContext({});
  runInContext(pickerSource, sandbox);
  const run = (source: string) => runInContext(source, sandbox);
  run(`
    const current = { provider: "a", model: "same", effort: "high", fast: true };
    const choice = { value: { provider: "b", model: "same" }, efforts: ["high"] };
  `);
  expect(run("settingsModelMatches(choice, current)")).toBe(false);
  expect(run("settingsModelMatches(choice, { ...current, provider: 'b' })")).toBe(true);
  expect(run("settingsPickModel(choice, current)")).toEqual({ provider: "b", model: "same", effort: "high" });
  expect(run("settingsPickModel({ ...choice, efforts: [], supportsFast: true }, current)"))
    .toEqual({ provider: "b", model: "same", fast: true });
  expect(run("settingsPickModel({ value: 'id/with/slashes' }, current)")).toBe("id/with/slashes");
  expect(run("choice.value")).toEqual({ provider: "b", model: "same" });
});

function pickerContext() {
  const sandbox = createContext({
    pluginBrands: new Map(),
    icon: () => "",
    markFor: () => "",
    bolt: () => '<svg class="icon bolt"></svg>',
    model: ([provider, id]: string[]) => provider === "demo" && id === "one"
      ? { efforts: ["High", "Xhigh"], fast: true, logo: "claude" } : undefined,
    titleCase: (value: string) => value,
  });
  const run = (code: string) => runInContext(code, sandbox);
  run(readFileSync(new URL("../web/model-picker.js", import.meta.url), "utf8"));
  run(pickerSource);
  run(readFileSync(new URL("../web/settings.js", import.meta.url), "utf8"));
  return run;
}

test("missing tuning metadata falls back to the same provider and model without overriding draft restrictions", () => {
  const run = pickerContext();
  run(`
    const value = { provider: "demo", model: "one" };
    const current = { ...value, effort: "high", fast: true };
    const restricted = { value, efforts: [], supportsFast: false };
  `);
  expect(run("settingsPickModel({ value }, current)")).toEqual(run("current"));
  expect(run("settingsPickModel(restricted, current)")).toEqual(run("value"));
  expect(run("settingsPickModel({ value: { ...value, provider: 'other' } }, current)"))
    .toEqual({ provider: "other", model: "one" });
  const tuning = run("settingsModelTuning(current, { value }, {}, 'field')");
  expect(tuning).toContain('data-brand="claude"');
  expect(tuning).toContain('aria-pressed="true"');
  expect(tuning).toContain("xhigh");
  expect(tuning).not.toContain("Unavailable");
  expect(run("settingsModelTuning(current, restricted, {}, 'field')")).toContain("Unavailable · high");
  const unknown = run("settingsModelTuning({ ...current, model: 'new' }, { value: { ...value, model: 'new' } }, {}, 'field')");
  expect(unknown).toContain("high");
  expect(unknown).not.toContain("Unavailable");
});

test("picker fields respect read-only status, unavailable values and static array choices", () => {
  const run = pickerContext();
  run(`
    const item = { provider: "demo", model: "fast" };
    const option = { value: item, label: "<Example>", efforts: ["high"], supportsFast: true };
    const context = { provider: "demo", key: "primary", disabled: true, options: [option] };
  `);
  const readOnly = run('settingsPickerField("model", { ...item, effort: "low" }, context, "field")');
  expect(readOnly).toContain("&lt;Example&gt;");
  expect(readOnly).toContain("Unavailable · low");
  expect(readOnly).toMatch(/<button[^>]*data-settings-picker[^>]* disabled>/);
  expect(readOnly).toMatch(/<select[^>]* disabled>/);
  expect(readOnly).toMatch(/<button[^>]*class="ibtn mp-fast"[^>]*aria-pressed="false"[^>]* disabled>/);
  expect(readOnly).not.toContain('type="checkbox"');
  expect(run('settingsPickerField("model", { ...item, model: "<gone>" }, context, "field")'))
    .toContain("Unavailable · demo/&lt;gone&gt;");
  expect(run('settingsFieldOptions({}, { control: "multiselect" }, { items: { enum: ["x", "y"] } })'))
    .toEqual([{ value: "x", label: "x" }, { value: "y", label: "y" }]);
  expect(run('settingsFieldOptions({ options: { ids: [] } }, { control: "tools", options: "ids" }, { items: { enum: ["x"] } })'))
    .toEqual([]);
});

function contextFor() {
  const calls: unknown[][] = [];
  const handle = {
    list: async (...args: unknown[]) => { calls.push(["list", ...args]); return ["windline-agent", "windline-codex"]; },
    describe: async (...args: unknown[]) => { calls.push(["describe", ...args]); return { plugin: args[1], revision: 4 }; },
    patch: async (...args: unknown[]) => { calls.push(["patch", ...args]); return { plugin: args[1], revision: 5 }; },
    action: async (...args: unknown[]) => { calls.push(["action", ...args]); return { plugin: args[1], revision: 6 }; },
  };
  return { context: { config: handle } as unknown as PluginContext, calls };
}

describe("token-bound config route", () => {
  test("lists accessible plugin config using the signed-in token", async () => {
    const { context, calls } = contextFor();
    expect(await config(context, "user-token", { method: "list" })).toEqual(["windline-agent", "windline-codex"]);
    await config(context, "user-token", { method: "list", includeTitles: true });
    expect(calls).toEqual([["list", "user-token"], ["list", "user-token", { includeTitles: true }]]);
  });

  test("forwards describe drafts and patches with null reset values", async () => {
    const { context, calls } = contextFor();
    const draft = { defaultModel: { provider: "demo", model: "fast" } };
    expect(await config(context, "user-token", { method: "describe", plugin: "windline-agent", draft }))
      .toEqual({ plugin: "windline-agent", revision: 4 });
    expect(await config(context, "user-token", {
      method: "patch", plugin: "windline-agent", revision: 4, patch: { defaultModel: null },
    })).toEqual({ plugin: "windline-agent", revision: 5 });
    expect(calls).toEqual([
      ["describe", "user-token", "windline-agent", draft],
      ["patch", "user-token", "windline-agent", 4, { defaultModel: null }],
    ]);
  });

  test("forwards transient action inputs and explicit confirmation", async () => {
    const { context, calls } = contextFor();
    const input = { apiKey: "one-time-secret" };
    expect(await config(context, "user-token", {
      method: "action", plugin: "windline-codex", revision: 7, id: "test-connection", input, confirmed: true,
    })).toEqual({ plugin: "windline-codex", revision: 6 });
    expect(calls).toEqual([["action", "user-token", "windline-codex", 7, "test-connection", input, true]]);
  });

  test("rejects malformed requests before calling ConfigHandle", async () => {
    const { context, calls } = contextFor();
    await expect(config(context, "user-token", { method: "other" })).rejects.toThrow("Unsupported config method");
    await expect(config(context, "user-token", { method: "describe" })).rejects.toThrow("plugin is required");
    await expect(config(context, "user-token", { method: "patch", plugin: "demo", revision: -1, patch: {} })).rejects.toThrow("revision");
    await expect(config(context, "user-token", { method: "action", plugin: "demo", revision: 1, id: "   " })).rejects.toThrow("action is required");
    expect(calls).toHaveLength(0);
  });
});

function projectConfigDescription(plugin = "windline-agent", contextual = true) {
  return {
    plugin,
    title: "Agent settings",
    revision: 7,
    writable: false,
    schema: {
      type: "object",
      properties: {
        contextValue: {
          type: "string", title: "Context value", default: "schema default",
          "x-windline": { editable: true, live: true, contextual, group: "Project", options: "contextChoices" },
        },
        modelRef: {
          type: "string", title: "Model", "x-windline": { editable: true, live: true, contextual, options: "models" },
        },
        restartValue: {
          type: "string", "x-windline": { editable: true, live: false, contextual: true },
        },
        sharedValue: {
          type: "string", "x-windline": { editable: true, live: true },
        },
        hiddenCredential: {
          type: "string", writeOnly: true, "x-windline": { editable: true, live: true, contextual: true },
        },
      },
    },
    values: { contextValue: "installed value", modelRef: "installed model", sharedValue: "must not leak" },
    options: {
      models: [{ value: "fast", label: "Fast" }],
      contextChoices: [{ value: "global", label: "Global option" }],
      unrelated: [{ value: "private", label: "Private option" }],
    },
    actions: [{ id: "dangerous-action", title: "Dangerous" }],
    displays: [{ title: "Private status", text: "Do not show" }],
    restartPending: ["sharedValue"],
  };
}

function projectContextFor(options: {
  headings?: { plugin: string; title: string }[];
  descriptions?: Record<string, ReturnType<typeof projectConfigDescription>>;
  projectRevision?: number | null;
  overrides?: Record<string, unknown>;
} = {}) {
  const calls: unknown[][] = [];
  const headings = options.headings ?? [{ plugin: "windline-agent", title: "Agent settings" }];
  const descriptions = options.descriptions ?? { "windline-agent": projectConfigDescription() };
  let projectRevision = options.projectRevision === undefined ? 5 : options.projectRevision;
  let overrides: Record<string, unknown> = options.overrides ?? { contextValue: "project value", modelRef: "project model", stale: "private" };
  const configHandle = {
    list: async (...args: unknown[]) => {
      calls.push(["list", ...args]);
      return args[1] ? headings : headings.map(({ plugin }) => plugin);
    },
    describe: async (...args: unknown[]) => {
      calls.push(["describe", ...args]);
      const base = descriptions[args[1] as string];
      const draft = args[2] as Record<string, unknown> | undefined;
      return { ...base, values: { ...base.values, ...(draft ?? {}) } };
    },
    patch: async (...args: unknown[]) => {
      calls.push(["global-patch", ...args]);
      return {};
    },
    action: async (...args: unknown[]) => {
      calls.push(["action", ...args]);
      return {};
    },
  };
  const agent = {
    async call(method: string, ...args: unknown[]) {
      calls.push(["agent", method, ...args]);
      if (method === "getProject") return { id: args[0] };
      if (method === "getProjectConfig") return { revision: projectRevision, overrides, writable: true };
      if (method === "patchProjectConfig") {
        const patch = args[3] as Record<string, unknown>;
        overrides = { ...overrides };
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) delete overrides[key];
          else overrides[key] = value;
        }
        projectRevision = (projectRevision ?? 0) + 1;
        return { revision: projectRevision, overrides, writable: true };
      }
      throw new Error("Unexpected Agent method.");
    },
  };
  const context = {
    config: configHandle,
    scopes: { providers: (ref: string) => ref === "agent@1" ? ["windline-agent"] : [] },
    tokens: {
      signDelegation: (input: unknown) => {
        calls.push(["signDelegation", input]);
        return { delegation: "signed-proof" };
      },
    },
    scope: (ref: string) => {
      expect(ref).toBe("agent@1");
      return agent;
    },
  } as unknown as PluginContext;
  return { context, calls };
}

describe("project-scoped config route", () => {
  test("returns only contextual live settings and uses installation values as inheritance", async () => {
    const { context, calls } = projectContextFor();
    const result = await config(context, "user-token", {
      method: "describe", projectId: "project-1", plugin: "windline-agent",
    }) as Record<string, unknown>;

    expect(result).toMatchObject({
      plugin: "windline-agent",
      title: "Agent settings",
      revision: 7,
      projectRevision: 5,
      projectId: "project-1",
      values: { contextValue: "project value", modelRef: "project model" },
      inherited: { contextValue: "installed value", modelRef: "installed model" },
      writable: true,
      actions: [],
      displays: [],
      restartPending: [],
      options: { models: [{ value: "fast", label: "Fast" }] },
    });
    expect(JSON.stringify(result)).not.toContain("must not leak");
    expect(JSON.stringify(result)).not.toContain("Private option");
    expect(JSON.stringify(result)).not.toContain("Dangerous");
    expect(JSON.stringify(result)).not.toContain("Do not show");
    expect(JSON.stringify(result)).not.toContain("hiddenCredential");
    expect(calls).toContainEqual(["signDelegation", { token: "user-token", plugin: "windline-agent" }]);
    expect(calls).toContainEqual(["agent", "getProjectConfig", "project-1", "windline-agent", { delegation: "signed-proof" }]);
  });

  test("passes project drafts to dynamic descriptions and treats null as inherit", async () => {
    const { context, calls } = projectContextFor();
    const result = await config(context, "user-token", {
      method: "describe",
      projectId: "project-1",
      plugin: "windline-agent",
      draft: { contextValue: null, modelRef: "draft model" },
    }) as Record<string, unknown>;
    expect(result.values).toEqual({ contextValue: "project value", modelRef: "project model" });
    expect(calls).toContainEqual(["describe", "user-token", "windline-agent", { modelRef: "draft model" }]);
  });

  test("checks both revisions and writes only through Agent project settings", async () => {
    const staleGlobal = projectContextFor();
    await expect(config(staleGlobal.context, "user-token", {
      method: "patch", projectId: "project-1", plugin: "windline-agent",
      revision: 6, projectRevision: 5, patch: { contextValue: "new" },
    })).rejects.toThrow("revision is stale");
    expect(staleGlobal.calls.some(call => call[0] === "agent" && call[1] === "patchProjectConfig")).toBe(false);

    const staleProject = projectContextFor();
    await expect(config(staleProject.context, "user-token", {
      method: "patch", projectId: "project-1", plugin: "windline-agent",
      revision: 7, projectRevision: 4, patch: { contextValue: "new" },
    })).rejects.toThrow("revision is stale");
    expect(staleProject.calls.some(call => call[0] === "agent" && call[1] === "patchProjectConfig")).toBe(false);

    const current = projectContextFor();
    const result = await config(current.context, "user-token", {
      method: "patch", projectId: "project-1", plugin: "windline-agent",
      revision: 7, projectRevision: 5, patch: { contextValue: null },
    }) as Record<string, unknown>;
    expect(result).toMatchObject({ revision: 7, projectRevision: 6, values: { modelRef: "project model" } });
    expect(current.calls).toContainEqual([
      "agent", "patchProjectConfig", "project-1", "windline-agent", 5,
      { contextValue: null }, { delegation: "signed-proof" },
    ]);
    expect(current.calls.some(call => call[0] === "global-patch")).toBe(false);
  });

  test("checks project access and requests contextual headings without running descriptions", async () => {
    const { context, calls } = projectContextFor();
    expect(await config(context, "user-token", { method: "list", projectId: "project-1", includeTitles: true }))
      .toEqual([{ plugin: "windline-agent", title: "Agent settings" }]);
    expect(await config(context, "user-token", { method: "list", projectId: "project-1" }))
      .toEqual(["windline-agent"]);
    expect(calls).toContainEqual(["agent", "getProject", "project-1", { delegation: "signed-proof" }]);
    expect(calls).toContainEqual(["list", "user-token", { includeTitles: true, contextualOnly: true }]);
    expect(calls.some(call => call[0] === "describe")).toBeFalse();
  });

  test("rejects project actions and never treats malformed scope as a global request", async () => {
    const { context, calls } = projectContextFor();
    await expect(config(context, "user-token", {
      method: "action", projectId: "project-1", plugin: "windline-agent", revision: 7, id: "dangerous-action",
    })).rejects.toThrow("do not support config actions");
    await expect(config(context, "user-token", {
      method: "patch", projectRevision: null, plugin: "windline-agent", revision: 7, patch: {},
    })).rejects.toThrow("project ID is required");
    await expect(config(context, "user-token", { method: "describe", projectId: "", plugin: "windline-agent" }))
      .rejects.toThrow("project ID is required");
    expect(calls).toHaveLength(0);
  });
});

test("--project-settings grants read and override only for installed project config targets", async () => {
  const grants = new Map<string, Set<string>>();
  const permissions = {
    resolvePrincipal: (principal: string) => principal === "plugin:localauth" ? "localauth-issuer" : "windline-agent-service",
    getUser: (id: string) => ({ id }),
    listAuthAttachments: () => [],
    getUserPermissions: () => ({ allow: [], deny: [] }),
    getUserGroups: () => [],
    getGroupPermissions: () => ({ allow: [], deny: [] }),
    check: ({ userId, permission }: { userId: string; permission: string }) => ({
      allowed: grants.get(userId)?.has(permission) ?? false,
    }),
    grantUserPermission: (userId: string, permission: string) => {
      let current = grants.get(userId);
      if (!current) grants.set(userId, current = new Set());
      current.add(permission);
    },
  };
  const context = {
    permissions,
    scopes: { providers: (ref: string) => ref === "auth@1" ? ["localauth"]
      : ref === "agent@1" ? ["windline-agent"]
        : ref === "inference@1" ? ["windline-test-inference"] : [] },
    config: { list: async () => ["windline-agent", "windline-files", "windline-context"] },
  } as unknown as PluginContext;

  expect(await setup({
    args: ["setup", "alice", "windline-test-inference", "--project-settings"],
    context,
    token: "operator-token",
    userId: "root",
  })).toBe(0);

  const recipients = ["alice", "localauth-issuer", "windline-agent-service"];
  for (const recipient of recipients) {
    for (const plugin of ["windline-agent", "windline-files", "windline-context"]) {
      expect(grants.get(recipient)?.has(configPermissions.read(plugin))).toBe(true);
      expect(grants.get(recipient)?.has(configPermissions.override(plugin))).toBe(true);
      expect(grants.get(recipient)?.has(configPermissions.write(plugin))).not.toBe(true);
    }
    expect(grants.get(recipient)?.has(configPermissions.read("windline-shell"))).not.toBe(true);
    expect(grants.get(recipient)?.has(configPermissions.override("windline-shell"))).not.toBe(true);
  }
});

function configDescription() {
  return {
    plugin: "windline-agent",
    title: "Agent settings",
    revision: 2,
    writable: true,
    schema: {
      type: "object",
      required: ["enabled"],
      properties: {
        host: { type: "string", title: "Host", default: "127.0.0.1", description: "Bind address.", "x-windline": { editable: true, live: true, group: "Requests" } },
        enabled: { type: "boolean", title: "Enabled", default: false, "x-windline": { editable: true, live: true, group: "Requests" } },
        retries: { type: "integer", title: "Retries", minimum: 0, maximum: 5, "x-windline": { editable: true, live: false, group: "Requests" } },
        instructions: { type: "string", title: "Instructions", "x-windline": { editable: true, live: true, control: "multiline", group: "Requests" } },
        defaultModel: { title: "Default model", "x-windline": { editable: true, live: true, control: "select", options: "models", group: "Model catalog" } },
        hiddenModels: { type: "array", title: "Hidden models", items: { type: "string" }, "x-windline": { editable: true, live: true, control: "multiselect", options: "models", group: "Model catalog" } },
        commands: { type: "array", title: "Commands", items: { type: "object", properties: { name: { type: "string" }, args: { type: "array", items: { type: "string" } } }, additionalProperties: false }, "x-windline": { editable: true, live: true, group: "Tools" } },
        custom: { type: "object", title: "Custom values", additionalProperties: true, "x-windline": { editable: true, live: true, control: "json", group: "Tools" } },
        credential: { type: "string", title: "Credential", writeOnly: true, "x-windline": { editable: true, group: "Hidden" } },
        privateOnly: { type: "string", title: "Private", default: "must not render" },
      },
    },
    values: { host: "<img src=x onerror=alert(1)>", enabled: true, retries: 2, instructions: "line one", commands: [{ name: "build", args: ["--fast"] }], credential: "must not render" },
    options: { models: [{ value: { provider: "demo", model: "fast" }, label: "Fast & safe" }, { value: { provider: "demo", model: "deep" }, label: "Deep" }] },
    actions: [{
      id: "test-connection", title: "Test connection", description: "Check access.", confirmation: "Send one request?",
      input: { type: "object", required: ["apiKey"], properties: { apiKey: { type: "string", writeOnly: true, title: "API key" }, region: { type: "string", enum: ["east", "west"] } } },
    }],
    displays: [{ title: "Status", text: "Ready <b>", tone: "success" }, { title: "Docs", text: "Read guide", href: "javascript:alert(1)" }],
    restartPending: ["retries"],
  };
}

test("schema settings render safely and retain provider controls", async () => {
  const description = configDescription();
  const calls: unknown[][] = [];
  const sandbox = createContext({
    URL,
    setTimeout,
    clearTimeout,
    location: { href: "http://localhost/" },
    window: { confirm: () => true, addEventListener() {} },
    document: { addEventListener() {}, querySelector() {} },
    state: { settings: { theme: "System", enabled: {}, hidden: {} }, nav: "open", lastChat: "#/new", route: { view: "settings" } },
    sideTop: (html: string) => html,
    icon: (name: string) => `<i>${name}</i>`,
    logoSpan: (name: string) => `<span>${name}</span>`,
    pluginBrands: new Map(),
    phone: () => false,
    bar: (html: string) => `<header>${html}</header>`,
    render() {},
    api: async (operation: string, request: Record<string, unknown>) => {
      calls.push([operation, request]);
      if (request.method === "list") return ["windline-agent"];
      if (request.method === "patch") return { ...description, revision: 3, values: { enabled: true } };
      if (request.method === "action") return { ...description, revision: 4 };
      return description;
    },
  });
  runInContext(pickerSource, sandbox);
  runInContext(readFileSync(new URL("../web/settings.js", import.meta.url), "utf8"), sandbox);
  await runInContext("Settings.init()", sandbox);
  const record = runInContext('settingsRecords.get("windline-agent")', sandbox);
  runInContext(`Settings.sync({ view: "settings", page: "${record.pageId}" })`, sandbox);
  await runInContext('settingsRecords.get("windline-agent").refreshing', sandbox);
  const html = runInContext(`mainSettings({ page: "${record.pageId}" })`, sandbox) as string;
  for (const feature of [
    'type="text"', 'type="checkbox"', 'type="number"', "<textarea", "settings-list", "settings-object",
    "Fast &amp; safe", "Restart required for Retries", 'data-settings-action="test-connection"',
    "Ready &lt;b&gt;", "javascript:alert(1)", 'class="settings-panel"',
  ]) expect(html).toContain(feature);
  expect(html).not.toContain("privateOnly");
  expect(html).not.toContain("must not render");
  expect(html).not.toContain("<img");
  const modal = runInContext('settingsActionMarkup(settingsFindAction(settingsRecords.get("windline-agent"), "test-connection"), settingsRecords.get("windline-agent"))', sandbox) as string;
  expect(modal).toContain('type="password"');
  expect(modal).toContain("Send one request?");
  expect(modal).not.toContain("one-time-secret");

  runInContext('settingsPut(settingsRecords.get("windline-agent").draft, "host", null)', sandbox);
  const staged = runInContext(`mainSettings({ page: "${record.pageId}" })`, sandbox) as string;
  expect(staged).toContain("Reset on save");
  expect(staged).toContain("1 unsaved change");
  await runInContext('settingsSave(settingsRecords.get("windline-agent"))', sandbox);
  expect(calls.at(-1)).toEqual(["config", { method: "patch", plugin: "windline-agent", revision: 2, patch: { host: null } }]);

  runInContext('settingsWritePath({}, ["__proto__", "leak"], "unsafe")', sandbox);
  expect(runInContext("({}).leak", sandbox)).toBeUndefined();
  runInContext('settingsDeletePath({}, ["constructor", "prototype", "toString"])', sandbox);
  expect(runInContext("typeof Object.prototype.toString", sandbox)).toBe("function");
});

test("Settings keeps display names when Core returns a plugin ID as the page title", async () => {
  const plugins = ["windline-claudecode", "windline-opencode", "windline-files", "windline-search-exa"];
  const sandbox = createContext({
    pluginBrands: new Map([
      ["windline-claudecode", { displayName: "Claude Code" }],
      ["windline-opencode", { displayName: "OpenCode" }],
    ]),
    api: async (_operation: string, request: Record<string, unknown>) => {
      expect(request).toEqual({ method: "list", includeTitles: true });
      return plugins.map(plugin => ({ plugin, title: plugin === "windline-search-exa" ? "Exa Search" : plugin }));
    },
    icon: () => "",
    state: { nav: "open" },
    phone: () => false,
    bar: (html: string) => html,
  });
  const run = (code: string) => runInContext(code, sandbox);
  run(readFileSync(new URL("../web/settings.js", import.meta.url), "utf8"));
  await run("settingsReloadProviders()");
  const labels = () => run("[...NAV_MAP.values()].map(item => item.name)");
  const expected = ["Chat", "Appearance", "Files", "Claude Code", "OpenCode", "Exa Search"];
  expect(labels()).toEqual(expected);
  run(`
    for (const record of settingsRecords.values()) {
      const plugin = record.provider;
      const title = plugin === "windline-search-exa" ? "Exa Search" : plugin;
      settingsAccept(record, { plugin, title, revision: 1, writable: true, schema: {} });
    }
  `);
  expect(labels()).toEqual(expected);
  expect(run("navGroups(null)")).toContain("<span>Claude Code</span>");
  const html = run('mainSettings({ page: settingsPageId("windline-claudecode") })');
  expect(html).toContain("</span>Claude Code</h1>");
  expect(html).toContain("<h2>Claude Code</h2>");
});

test("local settings sections retain their headings and labeled controls", () => {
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
