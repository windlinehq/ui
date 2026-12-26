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

const capabilities = [
  { value: "--native-tools", hint: "Allow native provider tools, which can bypass Agent approval. Requires config opt-ins." },
  { value: "--settings", hint: "Edit shared Agent and provider settings for all users." },
  { value: "--context-settings", hint: "Edit shared Context instructions and budgets." },
  { value: "--project-settings", hint: "Read and override settings per project for installed plugins." },
  { value: "--browse", hint: "List folder names under project roots or the server account’s home." },
  { value: "--files", hint: "Preview supported files anywhere the server account can read." },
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
          flags: capabilities.map(({ value, hint }) => ({ flag: value, hint })),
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

  try {
    if (cli?.interactive && !args.length) {
      const picked = await cli.browseMenu(uiCliDoc);
      if (!picked) return 0;
      args = picked;
    }
    return await configureAccess(args, context, token, cli);
  } catch (error) {
    if (cli?.isCancelled(error)) return cli.printError(error);
    throw error;
  }
}

async function configureAccess(
  args: string[],
  context: PluginRunInvocation["context"],
  token: PluginRunInvocation["token"],
  cli: PluginCliHost | undefined,
): Promise<number> {
  const [command, suppliedUser, suppliedProvider, ...suppliedFlags] = args;
  const guided = cli?.interactive && args.length < 3 && !suppliedUser?.startsWith("-") ? cli : undefined;
  if (command !== "setup" || (!guided && (!suppliedUser || !suppliedProvider)) ||
      suppliedFlags.some((flag) => !capabilities.some(({ value }) => value === flag))) {
    if (cli?.interactive) {
      return cli.printUsageError("Check the arguments for setup.", uiCliDoc, command === "setup" ? ["setup"] : []);
    }
    err(cli, usage);
    return 2;
  }
  const { permissions: p, scopes } = context;
  const issuer = "localauth-issuer";
  const principal = "plugin:windline-agent";
  const bound = p.resolvePrincipal(principal);
  const service = bound ?? "windline-agent-service";
  if (!scopes.providers("auth@1").includes("localauth"))
    throw new Error("Localauth is unavailable. Check windline plugin list. If missing, run windline plugin install https://github.com/windlinehq/localauth, then windline plugin localauth setup.");
  if (p.resolvePrincipal("plugin:localauth") !== issuer)
    throw new Error("Run windline plugin localauth setup first.");
  if (!scopes.providers("agent@1").includes("windline-agent"))
    throw new Error("Windline Agent is unavailable. Check windline plugin list.");
  if ((!bound && p.getUser(service)) || ["root", issuer].includes(service) || (bound && p.listAuthAttachments(bound).length))
    throw new Error("Configure a dedicated windline-agent service account first.");

  const reserved = ["root", issuer, service];
  if (suppliedUser !== undefined && !p.getUser(suppliedUser))
    throw new Error(`Core user ${JSON.stringify(suppliedUser)} was not found. Check windline user list or create a user with windline user create <id>.`);
  if (reserved.includes(suppliedUser))
    throw new Error("Choose a non-service Core user for local sign-in. Check windline user list.");
  const users = guided && suppliedUser === undefined
    ? p.listUsers().map(({ id }) => id).filter((id) => !reserved.includes(id))
    : [];
  if (guided && suppliedUser === undefined && !users.length)
    throw new Error("No eligible Core users found. Create one with windline user create <id> first.");

  const providers = scopes.providers("inference@1");
  if (!providers.length)
    throw new Error("No inference providers are started. Check windline plugin list.");
  if (suppliedProvider !== undefined && !providers.includes(suppliedProvider))
    throw new Error(`Inference provider ${JSON.stringify(suppliedProvider)} is unavailable. Check windline plugin list.`);
  const user = guided && suppliedUser === undefined
    ? await guided.prompts.select("Core user", users.map((id) => ({ value: id })), true)
    : suppliedUser;
  const provider = guided
    ? await guided.prompts.select("Inference provider", providers.map((id) => ({ value: id })), true)
    : suppliedProvider;
  const flags = guided
    ? await guided.prompts.multiselect("Optional capabilities", capabilities)
    : suppliedFlags;

  const chat = [
    agentPermissions.projectsRead, agentPermissions.projectsWrite, agentPermissions.sessionsCreate,
    inferencePermissions.modelsRead, inferencePermissions.run, inferencePermissions.providerRun(provider),
    ...(flags.includes("--native-tools") ? [inferencePermissions.nativeToolsUse] : []),
  ];
  const account = [
    ...chat,
    ...(flags.includes("--browse") ? ["ui.projects.browse"] : []),
    ...(flags.includes("--files") ? ["ui.files.read"] : []),
  ];
  let projectPlugins: string[] = [];
  if (flags.includes("--project-settings")) {
    const installed = new Set(await context.config.list(token));
    projectPlugins = ["windline-agent", "windline-files", "windline-shell", "windline-context"]
      .filter(name => installed.has(name));
    const projectSettings = projectPlugins.flatMap(name => [configPermissions.read(name), configPermissions.override(name)]);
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
  const checkDenials = () => {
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
  };
  checkDenials();

  const codexNeedsNativeTools = provider === "windline-codex" && !flags.includes("--native-tools");
  if (guided) {
    const line = guided.terminalLine;
    const serviceAccount = bound
      ? `Use existing ${line(bound)}`
      : `Create ${line(service)} and bind it to ${principal}`;
    out(guided, guided.ui.pc.bold("Review UI access"));
    out(guided, guided.keyValues([
      ["Core user", line(user)],
      ["Inference provider", line(provider)],
      ["Local sign-in issuer", issuer],
      ["Agent service account", serviceAccount],
      ["All three accounts", "Read and manage projects, create chat sessions, list models and run inference with the selected provider."],
    ], "  "));
    out(guided, flags.length ? "Optional capabilities" : "No optional capabilities selected.");
    for (const { value, hint } of capabilities) {
      if (!flags.includes(value)) continue;
      const recipients = value === "--native-tools" || value === "--project-settings"
        ? "All three accounts"
        : "Core user and local sign-in issuer";
      const effect = value === "--project-settings"
        ? projectPlugins.length
          ? `Read and override project settings for ${projectPlugins.join(", ")}.`
          : "No supported project settings plugins are installed."
        : hint;
      out(guided, `  ${value} (${recipients}). ${effect}`);
    }
    out(guided, "Setup adds missing grants and keeps existing permissions.");
    if (codexNeedsNativeTools)
      out(guided, guided.badge("Codex requires --native-tools for chat. Rerun setup to select it.", "warning"));

    if (!await guided.prompts.confirm("Apply these access changes?", false)) {
      out(guided, "Setup cancelled. Run windline plugin ui setup to review your choices again.");
      return 0;
    }

    // Other CLI invocations can change accounts while the review is open.
    if (p.resolvePrincipal("plugin:localauth") !== issuer || p.resolvePrincipal(principal) !== bound ||
        !p.getUser(user) || (bound ? p.listAuthAttachments(bound).length : p.getUser(service)))
      throw new Error("Core accounts changed during setup. Run windline plugin ui setup again.");
    checkDenials();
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
    if (!guided && codexNeedsNativeTools) {
      const warn = "Codex requires --native-tools for chat.";
      out(cli, cli?.ui.color ? cli.ui.pc.yellow(warn) : warn);
    }
    out(cli, "Codex also requires these operator config values before restarting Windline.");
    out(cli, cli?.ui.color ? cli.ui.pc.cyan("windline config set windline-agent allowUnmediatedNativeTools true") : "windline config set windline-agent allowUnmediatedNativeTools true");
    out(cli, cli?.ui.color ? cli.ui.pc.cyan("windline config set windline-codex allowNativeTools true") : "windline config set windline-codex allowNativeTools true");
  }
  if (guided) {
    if (!p.listAuthAttachments(user).some(({ provider }) => provider === "localauth")) {
      out(guided, `To enable local sign-in for ${guided.terminalLine(JSON.stringify(user))}, run windline plugin localauth user attach and choose this Core user.`);
    }
    out(guided, "Start Windline with windline runtime start if needed, then open the UI and sign in.");
  }
  return 0;
}
