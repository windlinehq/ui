import type { ConfigPatch, ConfigRecord, PluginContext } from "@windline/sdk";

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

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError("A config revision is required.");
  return value as number;
}

/** Route authenticated browser requests through the UI plugin's token-bound ConfigHandle. */
export async function config(ctx: PluginContext, token: string, body: unknown): Promise<unknown> {
  if (!isRecord(body)) throw new TypeError("Config request must be an object.");
  if (typeof body.method !== "string") throw new TypeError("A config method is required.");
  if (body.method === "list") {
    return body.includeTitles === true ? ctx.config.list(token, { includeTitles: true }) : ctx.config.list(token);
  }
  if (!["describe", "patch", "action"].includes(body.method)) throw new TypeError("Unsupported config method.");

  const plugin = pluginName(body.plugin);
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
