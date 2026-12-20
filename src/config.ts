import type {
  ProjectConfigResult,
  ConfigDescription,
  ConfigPatch,
  ConfigRecord,
  JsonSchema,
  PluginContext,
} from "@windline/sdk";

type ScopedConfigDescription = ConfigDescription & {
  inherited: ConfigRecord;
  projectRevision: number | null;
  projectId: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function record(value: unknown, label: string): ConfigRecord {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object.`);
  return value as ConfigRecord;
}

function pluginName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 256)
    throw new TypeError("A config plugin is required.");
  return value;
}

function projectId(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 256)
    throw new TypeError("A project ID is required.");
  return value;
}

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError("A config revision is required.");
  return value as number;
}

function projectRevision(value: unknown): number | null {
  if (value === null) return null;
  return revision(value);
}

// Core already projects the public schema and removes sensitive fields.
function contextualFields(schema: JsonSchema): Map<string, Record<string, unknown>> {
  if (!isRecord(schema) || !isRecord(schema.properties)) return new Map();
  const fields = new Map<string, Record<string, unknown>>();
  for (const [key, value] of Object.entries(schema.properties)) {
    if (!isRecord(value) || value.writeOnly === true || value.readOnly === true || !isRecord(value["x-windline"])) continue;
    const metadata = value["x-windline"];
    if (metadata.editable === true && metadata.live === true && metadata.contextual === true)
      fields.set(key, value);
  }
  return fields;
}

function referencedDefinitions(value: unknown, names: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) referencedDefinitions(item, names);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.$ref === "string") {
    const match = /^#\/(\$defs|definitions)\/([^/]+)(?:\/.*)?$/.exec(value.$ref);
    if (match) names.add(`${match[1]}/${match[2].replace(/~1/g, "/").replace(/~0/g, "~")}`);
  }
  for (const [key, item] of Object.entries(value)) {
    if (key !== "$ref") referencedDefinitions(item, names);
  }
}

function projectSchema(schema: JsonSchema, fields: Map<string, Record<string, unknown>>): JsonSchema {
  const result: Record<string, unknown> = { type: "object", properties: Object.fromEntries(fields) };
  for (const key of ["$schema", "title", "description"] as const) {
    if (typeof schema[key] === "string") result[key] = schema[key];
  }
  const required = schema.required;
  if (Array.isArray(required)) {
    const filtered = required.filter((key): key is string => typeof key === "string" && fields.has(key));
    if (filtered.length) result.required = filtered;
  }
  if (schema.additionalProperties === false) result.additionalProperties = false;

  const needed = new Set<string>();
  referencedDefinitions([...fields.values()], needed);
  // Set iteration also visits references discovered inside other definitions.
  for (const entry of needed) {
    const split = entry.indexOf("/");
    const definitions = schema[entry.slice(0, split)];
    const name = entry.slice(split + 1);
    if (isRecord(definitions) && Object.hasOwn(definitions, name))
      referencedDefinitions(definitions[name], needed);
  }
  for (const section of ["$defs", "definitions"] as const) {
    const source = schema[section];
    if (!isRecord(source)) continue;
    const keep = [...needed]
      .filter(entry => entry.startsWith(`${section}/`))
      .map(entry => entry.slice(section.length + 1))
      .filter(name => Object.hasOwn(source, name));
    if (keep.length) result[section] = Object.fromEntries(keep.map(name => [name, source[name]]));
  }
  return result as JsonSchema;
}

function filteredRecord(source: ConfigRecord, fields: Map<string, Record<string, unknown>>): ConfigRecord {
  const result: Record<string, unknown> = Object.create(null);
  for (const key of fields.keys()) {
    if (Object.hasOwn(source, key)) result[key] = source[key];
  }
  return result as ConfigRecord;
}

function filteredOptions(
  description: ConfigDescription,
  fields: Map<string, Record<string, unknown>>,
): ConfigDescription["options"] {
  if (!description.options) return undefined;
  const keys = new Set<string>();
  for (const property of fields.values()) {
    const metadata = property["x-windline"];
    if (isRecord(metadata) && typeof metadata.options === "string") keys.add(metadata.options);
  }
  const options = Object.fromEntries(
    Object.entries(description.options).filter(([key]) => keys.has(key)),
  );
  return Object.keys(options).length ? options : undefined;
}

function mergeProjectOverrides(
  current: ConfigRecord,
  patch: ConfigPatch | undefined,
  fields: Map<string, Record<string, unknown>>,
): ConfigPatch {
  const result: Record<string, unknown> = Object.create(null);
  for (const key of fields.keys()) {
    if (Object.hasOwn(current, key)) result[key] = current[key];
  }
  if (patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (!fields.has(key)) throw new TypeError(`Config field ${JSON.stringify(key)} does not allow project overrides.`);
      if (value === null) delete result[key];
      else result[key] = value;
    }
  }
  return result as ConfigPatch;
}

function agentSettings(ctx: PluginContext, token: string) {
  const plugin = ctx.scopes.providers("agent@1")[0];
  if (!plugin) throw new Error("Agent is unavailable.");
  const { delegation } = ctx.tokens.signDelegation({ token, plugin });
  return { agent: ctx.scope("agent@1"), auth: { delegation } };
}

function projectState(state: unknown): ProjectConfigResult {
  if (!isRecord(state) || !isRecord(state.overrides) || typeof state.writable !== "boolean")
    throw new TypeError("Agent returned an invalid project configuration.");
  return {
    revision: projectRevision(state.revision),
    overrides: state.overrides as ConfigRecord,
    writable: state.writable,
  };
}

function scopedDescription(
  description: ConfigDescription,
  base: ConfigDescription,
  state: ProjectConfigResult,
  project: string,
): ScopedConfigDescription {
  const fields = contextualFields(description.schema);
  return {
    plugin: description.plugin,
    title: description.title,
    revision: description.revision,
    schema: projectSchema(description.schema, fields),
    values: filteredRecord(state.overrides, fields),
    inherited: filteredRecord(base.values, fields),
    writable: state.writable,
    restartPending: [],
    actions: [],
    displays: [],
    options: filteredOptions(description, fields),
    projectRevision: state.revision,
    projectId: project,
  };
}

async function projectDescription(
  ctx: PluginContext,
  token: string,
  project: string,
  plugin: string,
  draft?: ConfigPatch,
  save?: { revision: number; projectRevision: number | null },
): Promise<ScopedConfigDescription> {
  const { agent, auth } = agentSettings(ctx, token);
  const [stateResult, baseResult] = await Promise.allSettled([
    agent.call("getProjectConfig", project, plugin, auth),
    ctx.config.describe(token, plugin),
  ]);
  if (stateResult.status === "rejected") throw stateResult.reason;
  let state = projectState(stateResult.value);
  if (save && state.revision !== save.projectRevision)
    throw new Error("Config context revision is stale. Reload and retry.");
  if (baseResult.status === "rejected") throw baseResult.reason;
  const base = baseResult.value;
  if (save && base.revision !== save.revision)
    throw new Error("Configuration revision is stale. Reload and retry.");
  // Dynamic choices follow the proposed values. The form keeps the saved
  // overrides and installation values separate until Agent accepts the write.
  const merged = mergeProjectOverrides(state.overrides, draft, contextualFields(base.schema));
  const details = Object.keys(merged).length ? await ctx.config.describe(token, plugin, merged) : base;
  if (details.revision !== base.revision)
    throw new Error("Configuration changed while describing project settings. Reload and retry.");
  if (save) {
    state = projectState(await agent.call("patchProjectConfig", project, plugin, save.projectRevision, draft, auth));
  }
  return scopedDescription(details, base, state, project);
}

async function projectList(ctx: PluginContext, token: string, project: string, includeTitles: boolean) {
  const { agent, auth } = agentSettings(ctx, token);
  const [projectResult, headingsResult] = await Promise.allSettled([
    agent.call("getProject", project, auth),
    ctx.config.list(token, { includeTitles: true, contextualOnly: true }),
  ]);
  if (projectResult.status === "rejected") throw projectResult.reason;
  if (!projectResult.value) throw new TypeError("Project is unavailable.");
  if (headingsResult.status === "rejected") throw headingsResult.reason;
  const headings = headingsResult.value;
  return includeTitles ? headings : headings.map(({ plugin }) => plugin);
}

/** Route authenticated browser requests through token-bound config and Agent handles. */
export async function config(ctx: PluginContext, token: string, body: unknown): Promise<unknown> {
  if (!isRecord(body)) throw new TypeError("Config request must be an object.");
  if (typeof body.method !== "string") throw new TypeError("A config method is required.");

  const scoped = Object.hasOwn(body, "projectId");
  if (!scoped && Object.hasOwn(body, "projectRevision")) throw new TypeError("A project ID is required.");
  if (scoped && body.method === "action") throw new TypeError("Project settings do not support config actions.");
  const project = scoped ? projectId(body.projectId) : undefined;

  if (body.method === "list") {
    if (!project) return body.includeTitles === true
      ? ctx.config.list(token, { includeTitles: true })
      : ctx.config.list(token);
    return projectList(ctx, token, project, body.includeTitles === true);
  }
  if (!["describe", "patch", "action"].includes(body.method)) throw new TypeError("Unsupported config method.");

  const plugin = pluginName(body.plugin);
  if (project) {
    if (body.method === "describe") {
      const draft = body.draft === undefined ? undefined : record(body.draft, "Config draft") as ConfigPatch;
      return projectDescription(ctx, token, project, plugin, draft);
    }
    if (body.method === "patch") {
      const patch = record(body.patch, "Config patch") as ConfigPatch;
      return projectDescription(ctx, token, project, plugin, patch, {
        revision: revision(body.revision), projectRevision: projectRevision(body.projectRevision),
      });
    }
    throw new TypeError("Unsupported project config method.");
  }

  switch (body.method) {
    case "describe":
      if (body.draft !== undefined) record(body.draft, "Config draft");
      return ctx.config.describe(token, plugin, body.draft as ConfigPatch | undefined);
    case "patch":
      return ctx.config.patch(token, plugin, revision(body.revision), record(body.patch, "Config patch") as ConfigPatch);
    case "action":
      if (typeof body.id !== "string" || !body.id.trim() || body.id.length > 256)
        throw new TypeError("A config action is required.");
      if (body.input !== undefined) record(body.input, "Config action input");
      if (body.confirmed !== undefined && typeof body.confirmed !== "boolean")
        throw new TypeError("Config action confirmation must be a boolean.");
      return ctx.config.action(
        token,
        plugin,
        revision(body.revision),
        body.id,
        body.input as ConfigRecord | undefined,
        body.confirmed as boolean | undefined,
      );
    default:
      throw new TypeError("Unsupported config method.");
  }
}
