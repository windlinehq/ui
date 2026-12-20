import { expect, test } from "bun:test";
import { createPluginCliHost } from "@windline/core";
import type { CliPrompts, PluginContext, PluginRunInvocation } from "@windline/sdk";
import { setup } from "../src/setup";

test("ui setup supports Core-style interactive menu, user/provider pickers, and capability multiselect", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  const granted = new Map<string, Set<string>>();
  const ensure = (id: string) => {
    let set = granted.get(id);
    if (!set) { set = new Set(); granted.set(id, set); }
    return set;
  };
  const answers = ["setup", "alice", "windline-claudecode"];
  const prompts: CliPrompts = {
    async select(_message, options) {
      const next = answers.shift()!;
      expect(options.map((o) => String(o.value))).toContain(next);
      return next as never;
    },
    async multiselect(_message, options) {
      const values = options.map((o) => String(o.value));
      expect(values).toContain("--browse");
      expect(values).toContain("--files");
      return ["--browse", "--files"] as never;
    },
    async text() { return ""; },
    async password() { return ""; },
    async confirm() { return false; },
  };
  const cli = createPluginCliHost({ interactive: true, io, prompts });
  const users = new Set(["root", "localauth-issuer", "windline-agent-service", "alice"]);
  const context = {
    name: "windline-ui",
    config: { list: async () => ["windline-agent"] },
    scopes: {
      providers(ref: string) {
        if (ref === "auth@1") return ["localauth"];
        if (ref === "agent@1") return ["windline-agent"];
        if (ref === "inference@1") return ["windline-claudecode"];
        return [];
      },
    },
    permissions: {
      resolvePrincipal(principal: string) {
        if (principal === "plugin:localauth") return "localauth-issuer";
        if (principal === "plugin:windline-agent") return "windline-agent-service";
        return null;
      },
      listUsers: () => [...users].map((id) => ({ id, displayName: null, createdAt: 1 })),
      getUser: (id: string) => (users.has(id) ? { id, displayName: null, createdAt: 1 } : null),
      listAuthAttachments: () => [],
      getUserPermissions: () => ({ allow: [], deny: [] }),
      getUserGroups: () => [],
      getGroupPermissions: () => ({ allow: [], deny: [] }),
      check: ({ userId, permission }: { userId?: string; permission: string }) => ({
        allowed: Boolean(userId && granted.get(userId)?.has(permission)),
      }),
      grantUserPermission: (userId: string, permission: string) => { ensure(userId).add(permission); },
    },
  } as unknown as PluginContext;
  const invoke = (args: string[]): PluginRunInvocation => ({
    args, userId: "root", token: "tok", context, cli,
  });

  expect(await setup(invoke(["--help"]))).toBe(0);
  expect(out[0]).toContain("Windline UI  windline plugin ui <command> [options]");
  expect(await setup(invoke(["setup", "--help"]))).toBe(0);
  expect(out.at(-1)).toContain("--project-settings");

  expect(await setup(invoke([]))).toBe(0);
  expect(answers).toHaveLength(0);
  expect(out.at(-1)).toContain('Configured access for "alice" with windline-claudecode.');
  expect(granted.get("alice")?.has("ui.projects.browse")).toBe(true);
  expect(granted.get("alice")?.has("ui.files.read")).toBe(true);
  expect(granted.get("alice")?.has("inference.native_tools.use")).toBe(false);
});
