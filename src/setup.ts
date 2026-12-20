import { agentPermissions, configPermissions, inferencePermissions, type PluginRunInvocation } from "@windline/sdk";

const usage = `windline plugin ui setup <user-id> <inference-provider> [--native-tools] [--settings] [--context-settings] [--project-settings] [--browse] [--files]

Grant local project and chat access to an existing Core account.
--native-tools  Allow the user and Agent to use native provider tools. Requires separate config opt-ins.
--settings      Manage the shared Agent and selected provider configuration.
--context-settings  Manage Windline Context instructions and budgets.
--project-settings  Manage contextual project settings for installed Agent, Files, Shell and Context plugins.
--browse        List folder names under project roots or the server home.
--files         Preview supported files readable by the server account across the host.`;

// Core invokes this entry point with the operator's token. Never expose it via HTTP.
export async function setup({ args, context, token }: PluginRunInvocation): Promise<number> {
  if (!args.length || args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  const [command, user, provider, ...flags] = args;
  if (command !== "setup" || !user || !provider ||
      flags.some((flag) => !["--native-tools", "--settings", "--context-settings", "--project-settings", "--browse", "--files"].includes(flag))) {
    console.error(usage);
    return 2;
  }
  const { permissions: p, scopes } = context;
  const issuer = "localauth-issuer";
  const principal = "plugin:windline-agent";
  const bound = p.resolvePrincipal(principal);
  const service = bound ?? "windline-agent-service";
  if (!scopes.providers("auth@1").includes("localauth") || p.resolvePrincipal("plugin:localauth") !== issuer)
    throw new Error("Run windline plugin localauth setup first.");
  if (!scopes.providers("agent@1").includes("windline-agent") || !scopes.providers("inference@1").includes(provider))
    throw new Error("Check the Agent and inference provider names with windline plugin list.");
  if (!p.getUser(user) || ["root", issuer, service].includes(user))
    throw new Error("Choose an existing, non-service Core user for local sign-in.");
  if ((!bound && p.getUser(service)) || ["root", issuer].includes(service) || (bound && p.listAuthAttachments(bound).length))
    throw new Error("Configure a dedicated windline-agent service account first.");

  const inference = [
    inferencePermissions.modelsRead, inferencePermissions.run, inferencePermissions.providerRun(provider),
    ...(flags.includes("--native-tools") ? [inferencePermissions.nativeToolsUse] : []),
  ];
  const chat = [
    agentPermissions.projectsRead, agentPermissions.projectsWrite, agentPermissions.sessionsCreate,
    ...inference,
  ];
  const account = [
    ...chat,
    ...(flags.includes("--browse") ? ["ui.projects.browse"] : []),
    ...(flags.includes("--files") ? ["ui.files.read"] : []),
  ];
  if (flags.includes("--project-settings")) {
    const installed = new Set(await context.config.list(token));
    const projectSettings = ["windline-agent", "windline-files", "windline-shell", "windline-context"]
      .filter(name => installed.has(name))
      .flatMap(name => [configPermissions.read(name), configPermissions.override(name)]);
    chat.push(...projectSettings);
    account.push(...projectSettings);
  }
  if (flags.includes("--settings")) {
    for (const name of ["windline-agent", provider])
      account.push(configPermissions.read(name), configPermissions.write(name));
  }

  if (flags.includes("--context-settings")) {
    account.push(configPermissions.read("windline-context"), configPermissions.write("windline-context"));
  }

  const grants = [[service, chat], [issuer, account], [user, account]] as const;
  // Check all explicit denials before creating the service or adding any grants.
  for (const [userId, permissions] of grants) {
    if (!bound && userId === service) continue;
    const denied = [
      ...p.getUserPermissions(userId).deny,
      ...p.getUserGroups(userId).flatMap(group => p.getGroupPermissions(group).deny),
    ];
    for (const permission of permissions) {
      if (denied.some(pattern => pattern === "*" || pattern === permission ||
          (pattern.endsWith(".*") && permission.startsWith(pattern.slice(0, -1)))))
        throw new Error(`Review the deny rules for ${JSON.stringify(userId)} and ${permission}.`);
    }
  }

  const actor = { token };
  if (!bound) {
    p.createUser(service, { actor });
    p.attachPrincipal(principal, service, actor);
  }
  for (const [userId, permissions] of grants) {
    for (const permission of permissions) {
      if (p.check({ userId, permission }).allowed) continue;
      p.grantUserPermission(userId, permission, actor);
      if (!p.check({ userId, permission }).allowed)
        throw new Error(`Review the deny rules for ${JSON.stringify(userId)} and ${permission}.`);
    }
  }
  console.log(`Configured access for ${JSON.stringify(user)} with ${provider}.`);
  if (provider === "windline-codex") {
    if (!flags.includes("--native-tools")) console.log("Codex requires --native-tools for chat.");
    console.log("Codex also requires these operator config values before restarting Windline.");
    console.log("windline config set windline-agent allowUnmediatedNativeTools true");
    console.log("windline config set windline-codex allowNativeTools true");
  }
  return 0;
}
