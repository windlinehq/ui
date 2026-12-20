import { expect, test } from "bun:test";
import { agentPermissions, configPermissions } from "@windline/sdk";
import type {
  PluginContext,
  Project,
  Session,
  Message,
  ModelInfo,
  RunRecord,
  ConfigDescription,
  SessionState,
} from "@windline/sdk";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { link, writeFile } from "node:fs/promises";
import { inferenceModel, inferenceProvider } from "./inference";
import { installation } from "./installation";

test("Core, localauth, UI and Agent exchange delegated messages, files and config", async () => {
  const site = await installation();
  const url = new URL(site.url).origin;
  const cookies = new Map<string, string>();
  async function post(method: string, body: unknown = {}, origin = url) {
    const response = await fetch(url + "/api/" + method, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: [...cookies.values()].join("; "),
        "X-Windline-User": encodeURIComponent(site.userId),
      },
    });
    for (const value of response.headers.getSetCookie()) {
      cookies.set(value.split("=")[0], value.split(";")[0]);
      expect(value).toContain("HttpOnly");
    }
    return response;
  }
  async function call<T>(method: string, body?: unknown): Promise<T> {
    const response = await post(method, body);
    const raw = await response.text();
    if (!response.ok) throw new Error(method + " failed (" + response.status + "): " + raw);
    expect(raw).not.toContain("wld1.");
    expect(raw).not.toContain("wlt_");
    expect(raw).not.toContain("challengeId");
    return JSON.parse(raw);
  }
  async function login() {
    const step = await call<{ attemptId: string }>("auth/begin", { provider: "localauth" });
    const result = await call<{ userId: string }>("auth/complete", {
      attemptId: step.attemptId,
      payload: { username: site.username, password: site.password },
    });
    expect(result.userId).toBe(site.userId);
  }
  try {
    expect((await post("workspace")).status).toBe(401);
    expect((await post("auth/begin", {}, "https://example.org")).status).toBe(403);
    expect((await fetch(url + "/src/auth.ts")).status).toBe(404);
    await login();
    expect((await post("workspace", { delegation: "override" })).status).toBe(400);
    const workspaceDir = join(site.home, "workspace");
    const folders = await call<{ path: string; home: string; dirs: { name: string }[] }>("listProjectDirectories");
    expect(folders.path).toBe(workspaceDir);
    expect(folders.dirs.map(({ name }) => name)).toContain("src");
    expect((await post("listProjectDirectories", { path: site.home })).status).toBe(400);
    site.core.permissions.revokeUserPermission(site.userId, "ui.projects.browse");
    expect((await post("listProjectDirectories")).status).toBe(403);
    site.core.permissions.grantUserPermission(site.userId, "ui.projects.browse");
    expect((await post("listProjectDirectories", {}, "https://example.org")).status).toBe(403);
    site.core.permissions.denyUserPermission(site.userId, "agent.projects.write");
    try {
      expect((await post("listProjectDirectories")).status).toBe(403);
    } finally {
      site.core.permissions.removeUserDeny(site.userId, "agent.projects.write");
    }
    const project = await call<Project>("createProject", { name: "Docs", workspaceDir });
    const other = await call<Project>("createProject", { name: "Archive", workspaceDir });
    const { models, defaultApprovalMode } = await call<{ models: ModelInfo[]; defaultApprovalMode: string }>("workspace");
    expect(defaultApprovalMode).toBe("manual");
    expect(models.length).toBeGreaterThan(0);
    const available = models.find((item) => item.id === inferenceModel)!;
    const model = { provider: available.provider, model: available.id };
    const session = await call<Session & { approvalMode?: string }>("createSession", {
      projectId: project.id, title: "Review notes", model, approvalMode: "auto",
    });
    expect(session.approvalMode).toBe("auto");
    const defaultApprovalSession = await call<Session & { approvalMode?: string }>("createSession", {
      projectId: project.id, title: "Default approval mode",
    });
    expect(defaultApprovalSession.approvalMode).toBe("manual");
    await call("deleteSession", { sessionId: defaultApprovalSession.id });
    const sessionId = session.id;
    await writeFile(join(workspaceDir, "notes.md"), "Hello");
    expect(await call("file", { sessionId, path: "notes.md" })).toEqual({ text: "Hello" });
    await writeFile(join(site.home, "license.txt"), "License text");
    await link(join(site.home, "license.txt"), join(workspaceDir, "LICENSE"));
    const blocked = await post("file", { sessionId, path: "LICENSE" });
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toEqual({
      error: "This file has multiple hard links. Open a standalone copy to preview it.",
    });
    expect(await call("file", { sessionId, path: "../config.toml" })).toMatchObject({ text: expect.stringContaining("[windline-ui]") });
    for (const path of [join(workspaceDir, "missing.md"), "../missing.md"]) {
      const result = await post("file", { sessionId, path });
      expect(result.status).toBe(400);
      expect(await result.json()).toEqual({ error: "File not found. Check the path in the link." });
    }
    expect(
      (await post("sendMessage", { sessionId, backgroundContext: {}, parts: [{ type: "text", text: "bypass" }] }))
        .status,
    ).toBe(400);
    const data = Buffer.from("Review this").toString("base64");
    const sent = await call<{ messageId: string; runId: string }>("sendMessage", {
      sessionId,
      parts: [
        { type: "text", text: "Review these notes" },
        { type: "file", data, mimeType: "text/plain", name: "notes.txt" },
      ],
    });
    type History = {
      messages: Message[];
      runs: RunRecord[];
      state: SessionState;
      live: { deltas: unknown[] } | null;
    };
    let history = await call<History>("history", { sessionId });
    const file = history.messages[0].parts.find((p) => p.type === "file")!;
    expect(file.type).toBe("file");
    expect(
      await call("getMessageFile", { sessionId, messageId: sent.messageId, blobId: file.blobId }),
    ).toMatchObject({ data });
    let streaming = false;
    for (let tries = 0; tries < 100; tries++) {
      if (history.live?.deltas.length) streaming = true;
      if (history.runs[0]?.endedAt) break;
      await Bun.sleep(120);
      history = await call<History>("history", { sessionId });
    }
    expect(history.runs[0]?.status).toBe("completed");
    expect(streaming).toBeTrue();
    expect(history.messages.some((m) => m.role === "assistant")).toBeTrue();
    const approvalUpdated = await call<Session & { approvalMode?: string }>("updateSession", {
      sessionId, approvalMode: "restricted",
    });
    expect(approvalUpdated.approvalMode).toBe("restricted");
    expect(
      (await call<History>("history", { sessionId, beforeSeq: history.messages[0].seq })).messages,
    ).toHaveLength(0);
    // Use a second real Core identity through the public scope, without
    // granting the browser permission to read anybody else's sessions.
    const outsider = "other-viewer";
    site.core.permissions.createUser(outsider);
    site.core.permissions.grantUserPermission(outsider, "agent.sessions.create");
    site.core.permissions.grantUserPermission(outsider, "agent.projects.read");
    const otherLogin = site.core.tokens.mint({ userId: outsider });
    try {
      const { fixtureContext } = (await import(join(site.home, "plugins", "windline-ui", "index.ts"))) as {
        fixtureContext: PluginContext;
      };
      const { delegation } = fixtureContext.tokens.signDelegation({
        token: otherLogin.token,
        plugin: "windline-agent",
      });
      const agent = fixtureContext.scope("agent@1");
      // Only the test driver can initiate requests, through the fixture
      // context. The production UI has no endpoint for this operation.
      const permissions = site.core.permissions;
      permissions.createUser("interaction-driver");
      permissions.attachPrincipal("plugin:windline-ui", "interaction-driver");
      permissions.grantUserPermission("interaction-driver", `agent.sessions.${sessionId}.write`);
      const pending = agent.call("requestInteraction", {
        sessionId,
        kind: "question",
        prompt: "Choose a file",
        timeoutMs: 3000,
        options: [{ id: "notes", label: "Notes" }],
        operationRef: { kind: "custom", id: "pick" },
      });
      let ask;
      for (let i = 0; i < 20 && !ask; i++) {
        await Bun.sleep(15);
        ask = (await call<History>("history", { sessionId })).state.interactions?.[0];
      }
      expect(ask?.prompt).toBe("Choose a file");
      const reply = {
        sessionId,
        interactionId: ask!.interactionId,
        operationRef: ask!.operationRef,
        selectedOptionId: "notes",
      };
      expect(await call("respondToInteraction", reply)).toEqual({ accepted: true });
      expect(await pending).toMatchObject({ status: "responded", selectedOptionId: "notes" });
      expect(await call("respondToInteraction", reply)).toEqual({ accepted: false, reason: "duplicate" });
      const expired = agent.call("requestInteraction", {
        sessionId,
        kind: "approval",
        prompt: "Confirm?",
        timeoutMs: 60,
      });
      const timedOut = (await expired) as { interactionId: string };
      expect(timedOut).toMatchObject({ status: "timed_out", approved: false });
      expect(
        await call("respondToInteraction", { sessionId, interactionId: timedOut.interactionId, approved: true }),
      ).toEqual({ accepted: false, reason: "expired" });
      permissions.detachPrincipal("plugin:windline-ui");
      const hidden = (await agent.call("createSession", {
        projectId: project.id,
        title: "Private",
        delegation,
      })) as Session;
      const list = await call<{ sessions: Session[] }>("workspace");
      expect(list.sessions.map((s) => s.id)).not.toContain(hidden.id);
      expect((await post("history", { sessionId: hidden.id })).ok).toBeFalse();
      expect((await post("file", { sessionId: hidden.id, path: "notes.md" })).ok).toBeFalse();
      await expect(
        agent.call("getMessageFile", sessionId, sent.messageId, file.blobId, { delegation }),
      ).rejects.toThrow();
    } finally {
      site.core.tokens.revoke(otherLogin.tokenId);
    }
    const moved = await call<Session>("updateSession", {
      sessionId,
      patch: { projectId: other.id, pinned: true },
    });
    expect(moved.projectId).toBe(other.id);
    expect(moved.metadata?.uiPinned).toBeTrue();
    const fork = await call<Session>("forkSession", { sessionId });
    expect(fork.forkedFrom?.sessionId).toBe(sessionId);
    await call("rewindSession", { sessionId, messageId: sent.messageId });
    expect((await call<History>("history", { sessionId })).messages).toHaveLength(1);
    const provider = "windline-agent";
    const current = await call<ConfigDescription>("config", { method: "describe", plugin: provider });
    const invalid = await post("config", {
      method: "patch", plugin: provider, revision: current.revision, patch: { queueMode: "invalid" },
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain("queueMode");
    const changed = await call<ConfigDescription>("config", {
      method: "patch", plugin: provider, revision: current.revision,
      patch: { queueMode: "interrupt", defaultApprovalMode: "auto" },
    });
    expect(changed.revision).toBeGreaterThan(current.revision);
    expect(changed.values.queueMode).toBe("interrupt");
    expect(changed.values.defaultApprovalMode).toBe("auto");
    site.core.permissions.revokeUserPermission(site.userId, "config.plugins.windline-agent.read");
    const workspace = await call<{ defaultApprovalMode: string; sessions: Session[] }>("workspace");
    expect(workspace.defaultApprovalMode).toBe("auto");
    expect(workspace.sessions.find(s => s.id === sessionId)?.approvalMode).toBe("restricted");
    const fresh = await call<Session>("createSession", { projectId: project.id, title: "After the change" });
    expect(fresh.approvalMode).toBe("auto");
    await call("deleteSession", { sessionId: fork.id });
    await call("auth/logout");
    expect((await post("workspace")).status).toBe(401);
    await login();
    site.core.tokens.revokeProviderTokens({ provider: "localauth", userId: site.userId });
    expect((await post("workspace")).status).toBe(401);
  } finally {
    await site.close();
  }
}, 40000);

test("project settings HTTP API scopes contextual Agent config", async () => {
  const withContext = existsSync(join(import.meta.dir, "../../context/src/index.ts"));
  const site = await installation({}, undefined, withContext, true);
  const url = new URL(site.url).origin;
  const cookies = new Map<string, string>();
  async function post(method: string, body: unknown = {}, origin = url) {
    const response = await fetch(url + "/api/" + method, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: [...cookies.values()].join("; "),
        "X-Windline-User": encodeURIComponent(site.userId),
      },
    });
    for (const value of response.headers.getSetCookie()) {
      cookies.set(value.split("=")[0], value.split(";")[0]);
      expect(value).toContain("HttpOnly");
    }
    return response;
  }
  async function call<T>(method: string, body?: unknown): Promise<T> {
    const response = await post(method, body);
    const raw = await response.text();
    if (!response.ok) throw new Error(method + " failed (" + response.status + "): " + raw);
    expect(raw).not.toContain("wld1.");
    expect(raw).not.toContain("wlt_");
    expect(raw).not.toContain("challengeId");
    return JSON.parse(raw);
  }
  async function login() {
    const step = await call<{ attemptId: string }>("auth/begin", { provider: "localauth" });
    const result = await call<{ userId: string }>("auth/complete", {
      attemptId: step.attemptId,
      payload: { username: site.username, password: site.password },
    });
    expect(result.userId).toBe(site.userId);
  }

  type ProjectConfigDescription = {
    plugin: string;
    title: string;
    revision: number;
    projectRevision: number | null;
    projectId?: string;
    schema: { properties?: Record<string, unknown> };
    values: Record<string, unknown>;
    inherited?: Record<string, unknown>;
    writable: boolean;
    options?: Record<string, { value: unknown; provider?: string; label: string }[]>;
  };

  try {
    await login();
    const service = site.core.permissions.resolvePrincipal("plugin:windline-agent");
    expect(service).toBeTruthy();
    const principals = [site.userId, "localauth-issuer", service!];
    const requiredPermissions = [
      agentPermissions.projectsRead,
      agentPermissions.projectsWrite,
      configPermissions.read("windline-agent"),
      configPermissions.override("windline-agent"),
    ];
    const missingPermissions = principals.flatMap((userId) =>
      requiredPermissions
        .filter((permission) => !site.core.permissions.check({ userId, permission }).allowed)
        .map((permission) => `${userId}: ${permission}`),
    );
    expect(missingPermissions).toEqual([]);

    const workspaceDir = join(site.home, "workspace");
    const projectA = await call<Project>("createProject", { name: "Project A", workspaceDir });
    const projectB = await call<Project>("createProject", { name: "Project B", workspaceDir });
    const plugin = "windline-agent";

    const global = await call<ProjectConfigDescription>("config", { method: "describe", plugin });
    expect(global.writable).toBeFalse();
    const denied = await post("config", {
      method: "patch", plugin, revision: global.revision, patch: { utilityModelEnabled: true },
    });
    expect(denied.status).toBe(403);

    const titles = await call<{ plugin: string; title: string }[]>("config", {
      method: "list",
      includeTitles: true,
      projectId: projectA.id,
    });
    expect(titles.some((item) => item.plugin === plugin)).toBeTrue();

    const initial = await call<ProjectConfigDescription>("config", {
      method: "describe",
      plugin,
      projectId: projectA.id,
    });
    expect(initial).toMatchObject({
      plugin,
      projectId: projectA.id,
      revision: global.revision,
      projectRevision: null,
      values: {},
      writable: true,
    });
    expect(initial.inherited?.utilityModelEnabled).toEqual(global.values.utilityModelEnabled);
    expect(initial.inherited?.defaultModel).toEqual(global.values.defaultModel);
    const properties = Object.keys(initial.schema.properties ?? {}).sort();
    expect(properties).toEqual([
      "compactionThreshold",
      "defaultModel",
      "summarizerModel",
      "utilityModel",
      "utilityModelEnabled",
    ]);
    expect(Object.keys(initial.options ?? {}).sort()).toEqual(["modelRefs"]);
    expect(initial.options?.modelRefs).toContainEqual(
      expect.objectContaining({ value: { provider: inferenceProvider, model: inferenceModel } }),
    );

    const preview = await call<ProjectConfigDescription>("config", {
      method: "describe", plugin, projectId: projectA.id, draft: { utilityModelEnabled: true },
    });
    expect(preview.values).toEqual({});
    expect(preview.projectRevision).toBeNull();

    const changed = await call<ProjectConfigDescription>("config", {
      method: "patch",
      plugin,
      projectId: projectA.id,
      revision: initial.revision,
      projectRevision: initial.projectRevision,
      patch: { utilityModelEnabled: true },
    });
    expect(changed.projectRevision).toBeNumber();
    expect(changed.values).toEqual({ utilityModelEnabled: true });
    expect(changed.inherited?.utilityModelEnabled).toEqual(global.values.utilityModelEnabled);

    const stale = await post("config", {
      method: "patch",
      plugin,
      projectId: projectA.id,
      revision: initial.revision,
      projectRevision: initial.projectRevision,
      patch: { utilityModelEnabled: true },
    });
    expect(stale.status).toBe(409);

    const restricted = await post("config", {
      method: "patch",
      plugin,
      projectId: projectA.id,
      revision: changed.revision,
      projectRevision: changed.projectRevision,
      patch: { modelCatalog: {} },
    });
    expect(restricted.status).toBe(400);
    const unchangedProject = await call<ProjectConfigDescription>("config", {
      method: "describe",
      plugin,
      projectId: projectA.id,
    });
    expect(unchangedProject.values).toEqual({ utilityModelEnabled: true });

    const otherProject = await call<ProjectConfigDescription>("config", {
      method: "describe",
      plugin,
      projectId: projectB.id,
    });
    expect(otherProject).toMatchObject({ projectId: projectB.id, projectRevision: null, values: {} });
    expect(otherProject.inherited?.utilityModelEnabled).toEqual(global.values.utilityModelEnabled);

    const reset = await call<ProjectConfigDescription>("config", {
      method: "patch",
      plugin,
      projectId: projectA.id,
      revision: unchangedProject.revision,
      projectRevision: unchangedProject.projectRevision,
      patch: { utilityModelEnabled: null },
    });
    expect(reset.values).toEqual({});
    expect(reset.inherited?.utilityModelEnabled).toEqual(global.values.utilityModelEnabled);

    if (withContext) {
      const context = { projectId: projectA.id, plugin: "windline-context" };
      expect(titles.some(item => item.plugin === context.plugin)).toBeTrue();
      const instructions = await call<ProjectConfigDescription>("config", { ...context, method: "describe" });
      expect(instructions.projectRevision).toBe(reset.projectRevision);
      expect(instructions.schema.properties).toHaveProperty("instructionGlobs");
      expect(instructions.schema.properties).not.toHaveProperty("persona");
      expect(instructions.schema).toHaveProperty("$defs.paths");
      const saved = await call<ProjectConfigDescription>("config", {
        ...context, method: "patch", revision: instructions.revision, projectRevision: instructions.projectRevision,
        patch: { instructionGlobs: ["PROJECT.md"] },
      });
      expect(saved.values).toEqual({ instructionGlobs: ["PROJECT.md"] });
      const staleSibling = await post("config", {
        method: "patch", plugin, projectId: projectA.id, revision: reset.revision,
        projectRevision: reset.projectRevision, patch: { utilityModelEnabled: true },
      });
      expect(staleSibling.status).toBe(409);
      const shared = await call<ProjectConfigDescription>("config", { plugin: context.plugin, method: "describe" });
      expect(shared.writable).toBeFalse();
      expect(shared.values.instructionGlobs).toEqual(instructions.inherited?.instructionGlobs);
    }

    const globalAfter = await call<ProjectConfigDescription>("config", { method: "describe", plugin });
    expect(globalAfter.revision).toBe(global.revision);
    expect(globalAfter.values).toEqual(global.values);
  } finally {
    await site.close();
  }
}, 30000);

test("setup respects explicit group denials without leaving partial grants", async () => {
  const site = await installation();
  try {
    const { permissions } = site.core;
    permissions.createUser("restricted");
    const original = permissions.getUserPermissions("restricted");
    permissions.createGroup("readers");
    permissions.addUserToGroup("restricted", "readers");
    permissions.denyGroupPermission("readers", "config.plugins.*");
    await expect(site.core.runPlugin("windline-ui", [
      "setup", "restricted", "windline-test-inference", "--native-tools", "--settings",
    ])).rejects.toThrow(/deny rules/);
    expect(permissions.getUserPermissions("restricted")).toEqual(original);
    expect(permissions.check({ userId: "localauth-issuer", permission: "inference.native_tools.use" }).allowed).toBeFalse();
  } finally {
    await site.close();
  }
}, 15000);

test.skipIf(!existsSync(join(import.meta.dir, "../../context/src/index.ts")))(
  "Context settings require an explicit grant for both the operator and local issuer", async () => {
    const site = await installation({}, undefined, true);
    try {
      const { permissions } = site.core;
      const access = (userId: string) => ["read", "write"].map(op =>
        permissions.check({ userId, permission: `config.plugins.windline-context.${op}` }).allowed);
      const issuer = "localauth-issuer";
      expect(access(site.userId)).toEqual([false, false]);
      expect(access(issuer)).toEqual([false, false]);
      expect(await site.core.runPlugin("windline-ui", [
        "setup", site.userId, "windline-test-inference", "--context-settings",
      ])).toBe(0);
      expect(access(site.userId)).toEqual([true, true]);
      expect(access(issuer)).toEqual([true, true]);
    } finally {
      await site.close();
    }
  }, 15000,
);
