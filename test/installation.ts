import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { access, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureHome, startCore } from "@windline/core";
import {
  agentPermissions,
  getAuthForm,
  inferencePermissions,
  isAuthFormPayload,
  settingsPermissions,
} from "@windline/sdk";
import type {
  AuthProviderInfo,
  BeginLoginResult,
  CompleteLoginResult,
  InferenceStreamEvent,
  PluginContext,
  TurnStreamDelta,
} from "@windline/sdk";
import { dispatch } from "../src/agent";
import { Events } from "../src/events";
import inferenceDefinition, { inferenceModel, inferenceProvider } from "./inference";

type Core = Awaited<ReturnType<typeof startCore>>;

export interface Installation {
  core: Core;
  home: string;
  url: string;
  username: string;
  password: string;
  userId: string;
  close: () => Promise<void>;
}

const root = resolve(import.meta.dir, "../..");
const cli = resolve(root, "core/bin/windline.ts");
const viewerPermissionNodes = [
  "ui.files.read",
  agentPermissions.projectsRead,
  agentPermissions.projectsWrite,
  agentPermissions.sessionsCreate,
  inferencePermissions.modelsRead,
  inferencePermissions.run,
  inferencePermissions.providerRun(inferenceProvider),
  settingsPermissions.read("windline-agent"),
  settingsPermissions.write("windline-agent"),
];

async function freeLoopbackPort(host = "127.0.0.1"): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen({ host, port: 0 }, () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not reserve a loopback port for the UI fixture.");
  }
  const port = address.port;
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return port;
}

async function linkDependencies(pluginDirectory: string, repository: string): Promise<void> {
  const dependencies = join(repository, "node_modules");
  try {
    await access(dependencies);
  } catch {
    return;
  }
  await symlink(dependencies, join(pluginDirectory, "node_modules"), "dir");
}

async function writeSiblingPlugin(
  home: string,
  repositoryName: "context" | "agent" | "localauth" | "ui" | "codex",
  copyUi = false,
): Promise<void> {
  const repository = join(root, repositoryName);
  const sourceManifest = JSON.parse(await readFile(join(repository, "windline.json"), "utf8")) as {
    name: string;
    entry: string;
    icon?: string | { path: string };
    [field: string]: unknown;
  };
  const pluginDirectory = join(home, "plugins", sourceManifest.name);
  await mkdir(pluginDirectory, { recursive: true });

  // File watching tests edit a private copy, never the working tree.
  if (copyUi) {
    for (const entry of ["src", "web", "themes"])
      await cp(join(repository, entry), join(pluginDirectory, entry), { recursive: true });
  }
  const sourceEntry = resolve(copyUi ? pluginDirectory : repository, sourceManifest.entry);
  if (sourceManifest.icon) {
    const icon = typeof sourceManifest.icon === "string" ? sourceManifest.icon : sourceManifest.icon.path;
    await Bun.write(join(pluginDirectory, icon), Bun.file(join(repository, icon)));
  }
  const manifest = { ...sourceManifest, entry: "index.ts" };
  await writeFile(join(pluginDirectory, "windline.json"), JSON.stringify(manifest, null, 2));
  const sourceUrl = JSON.stringify(pathToFileURL(sourceEntry).href);
  const entry =
    repositoryName === "ui"
      ? `import plugin from ${sourceUrl};\nexport let fixtureContext;\nexport default {\n  ...plugin,\n  async init(context) {\n    fixtureContext = context;\n    await plugin.init(context);\n  },\n};\n`
      : `export { default } from ${sourceUrl};\n`;
  await writeFile(join(pluginDirectory, "index.ts"), entry);
  await linkDependencies(pluginDirectory, repository);
}

async function writeInferencePlugin(home: string): Promise<void> {
  const pluginDirectory = join(home, "plugins", inferenceProvider);
  await mkdir(pluginDirectory, { recursive: true });
  await writeFile(
    join(pluginDirectory, "windline.json"),
    JSON.stringify(
      {
        name: inferenceProvider,
        entry: "index.ts",
        provides: ["inference@1"],
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(pluginDirectory, "index.ts"),
    `export { default } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "inference.ts")).href)};\n`,
  );
  await linkDependencies(pluginDirectory, join(root, "ui"));
}

function runLocalCli(home: string, args: string[], input = ""): void {
  const result = Bun.spawnSync([process.execPath, cli, ...args], {
    cwd: home,
    env: { ...process.env, WINDLINE_HOME: home },
    stdin: Buffer.from(input),
  });
  if (result.exitCode !== 0) {
    // Keep passwords and account details out of test output and thrown errors.
    throw new Error(`Local sign-in fixture command failed with exit code ${result.exitCode ?? "unknown"}.`);
  }
}

type TestListener = {
  hotReload?: boolean;
  host?: "127.0.0.1" | "127.0.0.2";
  hostnames?: string[];
  tls?: { certFile: string; keyFile: string };
};

type CodexFixture = { path: string; native: boolean };

function writeConfig(home: string, workspace: string, port: number, network: TestListener, codex?: CodexFixture): Promise<void> {
  const config = [
    "[windline-ui]",
    `port = ${port}`,
    ...(network.hotReload ? ["hotReload = true"] : []),
    ...(network.host ? [`host = ${JSON.stringify(network.host)}`] : []),
    ...(network.hostnames ? [`hostnames = ${JSON.stringify(network.hostnames)}`] : []),
    ...(network.tls ? [`tls = { certFile = ${JSON.stringify(network.tls.certFile)}, keyFile = ${JSON.stringify(network.tls.keyFile)} }`] : []),
    `projectRoots = [${JSON.stringify(workspace)}]`,
    "",
    "[windline-agent]",
    ...(codex ? [
      `allowUnmediatedNativeTools = ${codex.native}`,
      "[windline-codex]", `codexPath = ${JSON.stringify(codex.path)}`, `allowNativeTools = ${codex.native}`,
    ] : [`defaultModel = { provider = ${JSON.stringify(inferenceProvider)}, model = ${JSON.stringify(inferenceModel)}, effort = "medium", fast = true }`]),
    "",
  ].join("\n");
  return writeFile(join(home, "config.toml"), config);
}

async function seedWorkspace(workspace: string): Promise<void> {
  await mkdir(join(workspace, "src"), { recursive: true });
  await writeFile(
    join(workspace, "README.md"),
    `# Windline Sample Service\n\nA small TypeScript service used to preview project inspection in the Windline UI. Start with \`src/index.ts\`, then run the package checks.\n`,
  );
  await writeFile(
    join(workspace, "package.json"),
    JSON.stringify(
      {
        name: "windline-sample-service",
        private: true,
        type: "module",
        scripts: { test: "bun test", typecheck: "tsc --noEmit" },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    join(workspace, "src/index.ts"),
    `export function formatGreeting(name: string): string {\n  return \`Hello, \${name.trim()}!\`;\n}\n`,
  );
}

async function enrollLocalUser(home: string, userId: string, username: string, password: string): Promise<void> {
  runLocalCli(
    home,
    ["plugin", "run", "localauth", "user", "attach", userId, username, "--password-stdin"],
    `${password}\n`,
  );
}

/**
 * Creates an isolated local install with the real sibling plugins and test-only
 * inference. The home and credentials live until close() removes the fixture.
 */
export async function installation(network: TestListener = {}, codex?: CodexFixture, withContext = false): Promise<Installation> {
  const home = await mkdtemp(join(tmpdir(), "windline-ui-installation-"));
  let activeCore: Core | undefined;
  try {
    await ensureHome(home);
    const workspace = join(home, "workspace");
    await seedWorkspace(workspace);
    const port = await freeLoopbackPort(network.host);
    await Promise.all([
      writeSiblingPlugin(home, "localauth"),
      writeSiblingPlugin(home, "agent"),
      ...(withContext ? [writeSiblingPlugin(home, "context")] : []),
      writeSiblingPlugin(home, "ui", network.hotReload),
      codex ? writeSiblingPlugin(home, "codex") : writeInferencePlugin(home),
    ]);
    await writeConfig(home, workspace, port, network, codex);
    const provider = codex ? "windline-codex" : inferenceProvider;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const userId = `viewer-${suffix}`;
    const username = `viewer-${suffix}`;
    const password = randomBytes(32).toString("base64url");

    activeCore = await startCore({ home, log() {} });
    if (
      !activeCore.providers("auth@1").includes("localauth") ||
      !activeCore.providers("agent@1").includes("windline-agent") ||
      !activeCore.providers("inference@1").includes(provider)
    ) {
      throw new Error("The real Core, localauth, agent, or fixture inference plugin failed to start.");
    }

    const permissions = activeCore.permissions;
    permissions.createUser(userId);
    await activeCore.runPlugin("localauth", ["setup"]);
    const args = ["setup", userId, provider, "--files", "--browse"];
    if (!codex || codex.native) args.push("--settings");
    if (codex?.native) args.push("--native-tools");
    assert.equal(await activeCore.runPlugin("windline-ui", args), 0);

    await activeCore.stop();
    activeCore = undefined;
    // Also exercise the documented shorthand through Core on an existing setup.
    if (codex) runLocalCli(home, ["plugin", "ui", ...args]);
    await enrollLocalUser(home, userId, username, password);

    activeCore = await startCore({ home, log() {} });
    const core = activeCore;
    let closed = false;
    const fixture: Installation = {
      core,
      home,
      url: `${network.tls ? "https" : "http"}://${network.host ?? "127.0.0.1"}:${port}`,
      username,
      password,
      userId,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await core.stop();
        } finally {
          await rm(home, { recursive: true, force: true });
        }
      },
    };
    activeCore = undefined;
    return fixture;
  } catch (error) {
    try {
      await activeCore?.stop();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
    throw error;
  }
}

async function exerciseUiScopes(fixture: Installation): Promise<void> {
  const uiPluginEntry = pathToFileURL(join(fixture.home, "plugins", "windline-ui", "index.ts")).href;
  const uiModule = (await import(uiPluginEntry)) as { fixtureContext?: PluginContext };
  const context = uiModule.fixtureContext;
  if (!context) throw new Error("windline-ui did not expose its started fixture context.");
  assert.deepEqual(context.config.projectRoots, [join(fixture.home, "workspace")]);
  assert.equal(context.config.port, Number(new URL(fixture.url).port));

  const info = (await context.scopes.call("auth@1", "localauth", "describe")) as AuthProviderInfo;
  const challenge = (await context.scopes.call("auth@1", "localauth", "beginLogin")) as BeginLoginResult;
  const form = getAuthForm(info, challenge);
  if (!form) throw new Error("localauth did not return a supported credentials form.");
  const payload = Object.fromEntries(
    form.fields.map((field) => [
      field.id,
      field.id === "username" ? fixture.username : field.id === "password" ? fixture.password : "",
    ]),
  );
  if (!isAuthFormPayload(form, payload))
    throw new Error("The fixture credentials do not match the SDK auth form.");

  const result = (await context.scopes.call("auth@1", "localauth", "completeLogin", {
    challengeId: challenge.challengeId,
    payload,
  })) as CompleteLoginResult;
  if (result.status === "continue")
    throw new Error("The fixture local account unexpectedly requires another step.");
  const login = result;
  let settingsSessionId: string | undefined;
  let delegation: string | undefined;
  try {
    assert.equal(context.tokens.verify(login.token).userId, fixture.userId);
    delegation = context.tokens.signDelegation({ token: login.token, plugin: "windline-agent" }).delegation;
    assert.equal(
      context.tokens.verifyDelegation(delegation, { expectedPlugin: "windline-agent" }).userId,
      fixture.userId,
    );

    const opened = (await context.scopes.call("settings@1", "windline-agent", "open", { delegation })) as {
      ok: boolean;
      snapshot?: { sessionId: string };
    };
    assert.equal(opened.ok, true);
    settingsSessionId = opened.snapshot?.sessionId;

    const agent = context.scope("agent@1");
    const models = (await agent.call("listModels", { delegation })) as Array<{ provider: string; id: string }>;
    assert.ok(models.some(({ provider, id }) => provider === inferenceProvider && id === inferenceModel));
    const project = (await agent.call("createProject", {
      name: "Windline Sample Service",
      workspaceDir: join(fixture.home, "workspace"),
      delegation,
    })) as { id: string };
    const session = (await agent.call("createSession", {
      projectId: project.id,
      delegation,
    })) as { id: string };

    const events = new Events();
    try {
      const preview = (await dispatch(context, events, { token: login.token, userId: fixture.userId }, "file", {
        sessionId: session.id,
        path: "README.md",
      })) as { text: string };
      assert.match(preview.text, /Windline Sample Service/);
    } finally {
      events.close();
    }

    const deltas: TurnStreamDelta[] = [];
    const finish = Promise.withResolvers<Extract<TurnStreamDelta, { type: "finish" }>>();
    const startedAt = performance.now();
    await agent.call(
      "sendMessage",
      {
        sessionId: session.id,
        parts: [{ type: "text", text: "Inspect this project and recommend a first pass." }],
        delegation,
      },
      {
        onDelta(delta: TurnStreamDelta) {
          deltas.push(delta);
          if (delta.type === "finish") finish.resolve(delta);
        },
      },
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let completed: Extract<TurnStreamDelta, { type: "finish" }>;
    try {
      completed = await Promise.race([
        finish.promise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Fixture inference did not finish.")), 15_000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    assert.ok(performance.now() - startedAt >= 2_500);
    assert.ok(deltas.some((delta) => delta.type === "reasoning_delta"));
    assert.ok(deltas.some((delta) => delta.type === "usage"));
    assert.ok(deltas.some((delta) => delta.type === "text_delta" && delta.text.includes("```sh")));
    assert.equal(completed.outcome, "completed");
  } finally {
    if (settingsSessionId) {
      if (delegation) {
        await context.scopes
          .call("settings@1", "windline-agent", "close", { sessionId: settingsSessionId, delegation })
          .catch(() => {});
      }
    }
    fixture.core.tokens.revoke(login.tokenId);
  }
}

async function validateInferenceStream(): Promise<void> {
  const provider = inferenceDefinition.scopes["inference@1"];
  const events: InferenceStreamEvent[] = [];
  const startedAt = performance.now();
  const result = await provider.run(
    { caller: "plugin:fixture-validation" },
    {
      model: inferenceModel,
      messages: [
        {
          id: "fixture-input",
          role: "user",
          parts: [{ type: "text", text: "Inspect this project and recommend a first pass." }],
        },
      ],
    },
    { onEvent: (event) => events.push(event) },
  );

  assert.ok(performance.now() - startedAt >= 2_500);
  assert.equal(result.reason, "stop");
  assert.match(result.text, /```sh/);
  assert.match(result.reasoning ?? "", /README\.md/);
  assert.ok(events.some((event) => event.type === "reasoning_delta"));
  assert.ok(events.some((event) => event.type === "text_delta" && event.text.includes("```sh")));
  assert.ok(events.some((event) => event.type === "usage" && event.usage.outputTokens > 0));
}

export async function validateInstallation(): Promise<void> {
  await validateInferenceStream();
  const fixture = await installation();
  try {
    assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(fixture.core.providers("auth@1").includes("localauth"));
    assert.ok(fixture.core.providers("agent@1").includes("windline-agent"));
    assert.ok(fixture.core.providers("settings@1").includes("windline-agent"));
    assert.ok(fixture.core.providers("inference@1").includes(inferenceProvider));
    assert.deepEqual(fixture.core.rejected, []);
    assert.ok(fixture.core.plugins.some(({ manifest }) => manifest.name === "windline-ui"));
    const page = await fetch(fixture.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Windline<\/title>/);
    await exerciseUiScopes(fixture);

    const attachment = fixture.core.permissions
      .listAuthAttachments(fixture.userId)
      .find(({ provider }) => provider === "localauth");
    assert.ok(attachment);
    for (const permission of viewerPermissionNodes) {
      assert.equal(fixture.core.permissions.check({ userId: fixture.userId, permission }).allowed, true);
    }
    const login = fixture.core.tokens.mint({ userId: fixture.userId });
    try {
      const delegation = fixture.core.tokens.signDelegation({ token: login.token, plugin: "windline-agent" });
      assert.equal(
        fixture.core.tokens.verifyDelegation(delegation.delegation, { expectedPlugin: "windline-agent" }).userId,
        fixture.userId,
      );
      assert.equal(
        fixture.core.permissions.check({
          permission: agentPermissions.projectsRead,
          delegation: delegation.delegation,
          caller: "plugin:windline-agent",
        }).allowed,
        true,
      );
    } finally {
      fixture.core.tokens.revoke(login.tokenId);
    }
  } finally {
    await fixture.close();
  }
}

if (import.meta.main) {
  await validateInstallation();
  console.log("Windline UI installation fixture validated.");
}
