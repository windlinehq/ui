import {
  agentPermissions,
  configPermissions,
  inferencePermissions,
  type CliDocSpec,
  type PluginCliHost,
  type PluginRunInvocation,
} from "@windline/sdk";

const usage = `windline plugin ui setup <user-id> <inference-provider> [--native-tools] [--settings] [--context-settings] [--project-settings] [--browse] [--files]

Grant local project and chat access to an existing Core account.
--native-tools  Allow the user and Agent to use native provider tools. Requires separate config opt-ins.
--settings      Manage the shared Agent and selected provider configuration.
--context-settings  Manage Windline Context instructions and budgets.
--project-settings  Manage contextual project settings for installed Agent, Files, Shell and Context plugins.
--browse        List folder names under project roots or the server home.
--files         Preview supported files readable by the server account across the host.`;

const validFlags = [
  "--native-tools",
  "--settings",
  "--context-settings",
  "--project-settings",
  "--browse",
  "--files",
] as const;

export const uiCliDoc: CliDocSpec = {
  title: "Windline UI",
  command: "windline plugin ui",
  sections: [
    {
      title: "Access",
      commands: [
        {
          name: "setup",
          hint: "Grant local project and chat access to an existing Core user",
          args: "<user-id> <inference-provider> [options]",
          flags: [
            { flag: "--native-tools", hint: "Allow native provider tools (requires config opt-ins)" },
            { flag: "--settings", hint: "Manage shared Agent and selected provider configuration" },
            { flag: "--context-settings", hint: "Manage Windline Context instructions and budgets" },
            { flag: "--project-settings", hint: "Manage contextual project settings for installed plugins" },
            { flag: "--browse", hint: "List folder names under project roots or server home" },
            { flag: "--files", hint: "Preview readable host files through the UI" },
          ],
          tip: "Try windline plugin ui setup alice windline-claudecode --browse",
        },
      ],
    },
  ],
};

function out(cli: PluginCliHost | undefined, line: string): void {
  if (cli) cli.io.out(line);
  else console.log(line);
}

function err(cli: PluginCliHost | undefined, line: string): void {
  if (cli) cli.io.err(line);
  else console.error(line);
}

// Core invokes this entry point with the operator's token. Never expose it via HTTP.
export async function setup({ args: inputArgs, context, token, cli }: PluginRunInvocation): Promise<number> {
  const topic = cli
    ? cli.parseHelpTopic(inputArgs, uiCliDoc)
    : inputArgs[0] === "help"
      ? inputArgs.slice(1)
      : inputArgs.length === 1 && (inputArgs[0] === "--help" || inputArgs[0] === "-h")
        ? []
        : inputArgs.length === 2 && inputArgs[0] === "setup" && (inputArgs[1] === "--help" || inputArgs[1] === "-h")
          ? ["setup"]
          : undefined;

  if (topic) {
    if (!topic.length && !cli?.interactive) {
      out(cli, usage);
      return 0;
    }
    if (cli) {
      const rendered = cli.renderHelp(uiCliDoc, topic);
      if (rendered) {
        out(cli, rendered);
        return 0;
      }
      err(cli, cli.ui.pc.red("Unknown help topic. Try windline plugin ui --help."));
      return 2;
    }
    out(cli, usage);
    return 0;
  }

  let args = [...inputArgs];
  if (!args.length && !cli?.interactive) {
    out(cli, usage);
    return 0;
  }

  const { permissions: p, scopes } = context;
  const issuer = "localauth-issuer";
  const principal = "plugin:windline-agent";
  const bound = p.resolvePrincipal(principal);
  const service = bound ?? "windline-agent-service";

  try {
    if (cli?.interactive) {
      if (!args.length) {
        const picked = await cli.browseMenu(uiCliDoc);
        if (!picked) return 0;
        args = picked;
      }
      if (args[0] === "setup" && args.length < 3 && !args.slice(1).some((item) => item.startsWith("-"))) {
        const users = p.listUsers()
          .map((item) => item.id)
          .filter((id) => !["root", issuer, service].includes(id));
        const userId = args[1] ?? (users.length
          ? await cli.prompts.select("Core user", users.map((id) => ({ value: id })), true)
          : (() => { throw new Error("No eligible Core users found. Create one with windline user create <id> first."); })());
        const providers = scopes.providers("inference@1");
        const provider = args[2] ?? (providers.length
          ? await cli.prompts.select("Inference provider", providers.map((id) => ({ value: id })), true)
          : (() => { throw new Error("No inference providers are started. Check windline plugin list."); })());
        const chosenFlags = await cli.prompts.multiselect("Optional capabilities", [
          { value: "--native-tools", label: "--native-tools", hint: "Allow native provider tools" },
          { value: "--settings", label: "--settings", hint: "Manage Agent and provider settings" },
          { value: "--context-settings", label: "--context-settings", hint: "Manage Context instructions and budgets" },
          { value: "--project-settings", label: "--project-settings", hint: "Manage contextual project settings" },
          { value: "--browse", label: "--browse", hint: "Browse folder names under project roots" },
          { value: "--files", label: "--files", hint: "Preview readable host files" },
        ]);
        args = ["setup", userId, provider, ...chosenFlags];
      }
    }
  } catch (error) {
    if (cli?.isCancelled(error)) return cli.printError(error);
    throw error;
  }

  const [command, user, provider, ...flags] = args;
  if (command !== "setup" || !user || !provider ||
      flags.some((flag) => !(validFlags as readonly string[]).includes(flag))) {
    if (cli?.interactive) {
      return cli.printUsageError("Check the arguments for setup.", uiCliDoc, command === "setup" ? ["setup"] : []);
    }
    err(cli, usage);
    return 2;
  }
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
  const doneLine = `Configured access for ${JSON.stringify(user)} with ${provider}.`;
  out(cli, cli?.ui.color ? cli.ui.pc.green(cli.terminalLine(doneLine)) : doneLine);
  if (provider === "windline-codex") {
    if (!flags.includes("--native-tools")) {
      const warn = "Codex requires --native-tools for chat.";
      out(cli, cli?.ui.color ? cli.ui.pc.yellow(warn) : warn);
    }
    out(cli, "Codex also requires these operator config values before restarting Windline.");
    out(cli, cli?.ui.color ? cli.ui.pc.cyan("windline config set windline-agent allowUnmediatedNativeTools true") : "windline config set windline-agent allowUnmediatedNativeTools true");
    out(cli, cli?.ui.color ? cli.ui.pc.cyan("windline config set windline-codex allowNativeTools true") : "windline config set windline-codex allowNativeTools true");
  }
  return 0;
}
