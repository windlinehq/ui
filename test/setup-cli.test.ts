import { expect, mock, test } from "bun:test";
import { createPluginCliHost } from "@windline/core";
import type { CliPrompts, PluginContext } from "@windline/sdk";
import { PromptCancelled } from "../../core/src/cli-prompts";
import { setup } from "../src/setup";

const issuer = "localauth-issuer";
const agent = "plugin:windline-agent";
const service = "windline-agent-service";
const user = "local-user";
const provider = "windline-claudecode";

function fixture() {
  const out: string[] = [];
  const err: string[] = [];
  const users = new Set(["root", issuer, user]);
  const principals = new Map([["plugin:localauth", issuer]]);
  const providers = new Map([
    ["auth@1", ["localauth"]],
    ["agent@1", ["windline-agent"]],
    ["inference@1", [provider]],
  ]);
  const grants = new Map<string, Set<string>>();
  const denies = new Map<string, string[]>();
  const authProviders = new Map<string, string[]>();
  const createUser = mock((id: string) => { users.add(id); });
  const attachPrincipal = mock((principal: string, id: string) => { principals.set(principal, id); });
  const grantUserPermission = mock((id: string, permission: string) => {
    if (!grants.has(id)) grants.set(id, new Set());
    grants.get(id)!.add(permission);
  });
  const configList = mock(async () => ["windline-agent", "windline-files"]);
  const context = {
    config: { list: configList },
    scopes: { providers: (ref: string) => providers.get(ref) ?? [] },
    permissions: {
      resolvePrincipal: (principal: string) => principals.get(principal) ?? null,
      listUsers: () => [...users].map((id) => ({ id })),
      getUser: (id: string) => users.has(id) ? { id } : null,
      listAuthAttachments: (id: string) => (authProviders.get(id) ?? []).map((provider) => ({ provider })),
      getUserPermissions: (id: string) => ({ allow: [], deny: denies.get(id) ?? [] }),
      getUserGroups: () => [],
      check: ({ userId, permission }: { userId: string; permission: string }) => ({
        allowed: grants.get(userId)?.has(permission) ?? false,
      }),
      createUser,
      attachPrincipal,
      grantUserPermission,
    },
  } as unknown as PluginContext;

  const answers = [user, provider];
  const flags: string[] = [];
  const select = mock(async (_message: string, options: readonly { value: string }[]) => {
    const next = answers.shift()!;
    expect(options.map(({ value }) => value)).toContain(next);
    return next as never;
  });
  const multiselect = mock(async (_message: string, options: readonly { value: string }[]) => {
    for (const flag of flags) expect(options.map(({ value }) => value)).toContain(flag);
    return flags as never[];
  });
  const confirm = mock(async (_message: string, _initialValue?: boolean) => false);
  const prompts: CliPrompts = {
    select, multiselect, confirm,
    async text() { throw new Error("Unexpected text prompt"); },
    async password() { throw new Error("Unexpected password prompt"); },
  };
  const invoke = (args: string[], interactive = true) => setup({
    args, userId: "root", token: "fixture-token", context,
    cli: createPluginCliHost({
      interactive, prompts, io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    }),
  });
  const expectNoChanges = () => {
    expect(createUser).not.toHaveBeenCalled();
    expect(attachPrincipal).not.toHaveBeenCalled();
    expect(grantUserPermission).not.toHaveBeenCalled();
  };
  const expectNoPrompts = () => {
    expect(select).not.toHaveBeenCalled();
    expect(multiselect).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  };

  return {
    invoke, out, err, users, principals, providers, grants, denies, authProviders, flags, answers,
    configList, select, multiselect, confirm, expectNoChanges, expectNoPrompts,
  };
}

test("UI setup help uses the Core command documentation", async () => {
  const f = fixture();
  expect(await f.invoke(["--help"])).toBe(0);
  expect(f.out[0]).toContain("Windline UI  windline plugin ui <command> [options]");
  expect(await f.invoke(["setup", "--help"])).toBe(0);
  expect(f.out.at(-1)).toContain("--project-settings");
  f.expectNoPrompts();
  f.expectNoChanges();
});

test("guided setup reviews grants and service creation before applying approved changes", async () => {
  const f = fixture();
  f.answers.unshift("setup");
  f.flags.push("--native-tools", "--settings", "--context-settings", "--project-settings", "--browse", "--files");
  f.confirm.mockImplementationOnce(async (_message, initialValue) => {
    expect(initialValue).toBe(false);
    f.expectNoChanges();
    const review = f.out.join("\n");
    expect(review).toContain(user);
    expect(review).toContain(provider);
    expect(review).toContain(issuer);
    expect(review).toContain(`Create ${service} and bind it to ${agent}`);
    expect(review).toContain("create chat sessions, list models and run inference");
    expect(review).toContain("native provider tools, which can bypass Agent approval");
    expect(review).toContain("shared Agent and provider settings for all users");
    expect(review).toContain("shared Context instructions and budgets");
    expect(review).toContain("project settings for windline-agent, windline-files.");
    expect(review).toContain("folder names under project roots or the server account’s home");
    expect(review).toContain("files anywhere the server account can read");
    return true;
  });

  expect(await f.invoke([])).toBe(0);
  expect(f.err).toEqual([]);
  expect(f.answers).toEqual([]);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(f.users.has(service)).toBe(true);
  expect(f.principals.get(agent)).toBe(service);
  expect(f.grants.get(user)).toContain("ui.projects.browse");
  expect(f.grants.get(user)).toContain("ui.files.read");
  expect(f.grants.get(issuer)).toContain("ui.files.read");
  expect(f.grants.get(service)).not.toContain("ui.files.read");
  expect(f.grants.get(service)).toContain("inference.native_tools.use");
  expect(f.out.join("\n")).toContain("windline plugin localauth user attach");
  expect(f.out.at(-1)).toContain("windline runtime start");
});

test("declining the default-No confirmation leaves all accounts and grants untouched", async () => {
  const f = fixture();
  f.flags.push("--files");
  expect(await f.invoke(["setup"])).toBe(0);
  expect(f.confirm).toHaveBeenCalledWith("Apply these access changes?", false);
  expect(f.out.at(-1)).toContain("Setup cancelled.");
  f.expectNoChanges();
});

test("prompt cancellation exits with Core's cancellation status before applying grants", async () => {
  for (const stage of ["select", "multiselect", "confirm"] as const) {
    const f = fixture();
    f[stage].mockImplementationOnce(async () => { throw new PromptCancelled("Cancelled."); });
    expect(await f.invoke(["setup"])).toBe(130);
    expect(f.err).toEqual(["Cancelled."]);
    f.expectNoChanges();
  }
});

test("guided setup with a supplied user reviews the existing Agent service", async () => {
  const f = fixture();
  const existingService = "existing-agent-service";
  f.users.add(existingService);
  f.principals.set(agent, existingService);
  f.authProviders.set(user, ["localauth"]);
  f.answers.shift();
  f.confirm.mockResolvedValueOnce(true);
  expect(await f.invoke(["setup", user])).toBe(0);
  expect(f.select).toHaveBeenCalledTimes(1);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(f.out.join("\n")).toContain(`Use existing ${existingService}`);
  expect(f.out.join("\n")).toContain("No optional capabilities selected.");
  expect(f.out.join("\n")).not.toContain("windline plugin localauth user attach");
  expect(f.grants.get(user)).not.toContain("ui.files.read");
  expect(f.principals.get(agent)).toBe(existingService);
});

test("fully specified and scripted setup apply the exact flags without prompting", async () => {
  for (const interactive of [true, false]) {
    const f = fixture();
    expect(await f.invoke(["setup", user, provider, "--browse"], interactive)).toBe(0);
    f.expectNoPrompts();
    expect(f.out).toEqual([`Configured access for "${user}" with ${provider}.`]);
    expect(f.grants.get(user)).toContain("ui.projects.browse");
    expect(f.grants.get(user)).not.toContain("ui.files.read");
    expect(f.configList).not.toHaveBeenCalled();

    expect(await f.invoke(["setup", user, provider], interactive)).toBe(0);
    expect(f.grants.get(user)).toContain("ui.projects.browse");
    expect(f.principals.get(agent)).toBe(service);
  }

  const f = fixture();
  expect(await f.invoke(["setup"], false)).toBe(2);
  expect(f.err[0]).toContain("windline plugin ui setup <user-id> <inference-provider>");
  f.expectNoPrompts();
  f.expectNoChanges();
});

test("setup gives recovery commands before prompting when prerequisites are missing", async () => {
  const missingAuth = fixture();
  missingAuth.providers.delete("auth@1");
  await expect(missingAuth.invoke(["setup"])).rejects.toThrow("windline plugin install https://github.com/windlinehq/localauth");

  const unboundAuth = fixture();
  unboundAuth.principals.delete("plugin:localauth");
  await expect(unboundAuth.invoke(["setup"])).rejects.toThrow("windline plugin localauth setup");

  const missingUser = fixture();
  missingUser.users.delete(user);
  await expect(missingUser.invoke(["setup"])).rejects.toThrow("windline user create <id>");
  await expect(missingUser.invoke(["setup", user])).rejects.toThrow("windline user list");

  const missingInference = fixture();
  missingInference.providers.delete("inference@1");
  await expect(missingInference.invoke(["setup"])).rejects.toThrow("windline plugin list");

  for (const f of [missingAuth, unboundAuth, missingUser, missingInference]) {
    f.expectNoPrompts();
    f.expectNoChanges();
  }
});

test("explicit denials block guided setup before confirmation", async () => {
  const f = fixture();
  f.denies.set(issuer, ["ui.*"]);
  f.flags.push("--files");
  await expect(f.invoke(["setup"])).rejects.toThrow(`Review the deny rules for "${issuer}" and ui.files.read.`);
  expect(f.confirm).not.toHaveBeenCalled();
  f.expectNoChanges();
});

test("setup stops if the Agent binding changes during review", async () => {
  const f = fixture();
  f.confirm.mockImplementationOnce(async () => {
    f.principals.set(agent, "another-service");
    return true;
  });
  await expect(f.invoke(["setup"])).rejects.toThrow("Core accounts changed during setup.");
  f.expectNoChanges();
});
