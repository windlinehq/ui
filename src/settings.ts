import { settingsPermissions, type PluginContext, type SettingsScope } from "@windline/sdk";
import { warn } from "./log";

const SETTINGS_METHODS = new Set<keyof SettingsScope>([
  "open",
  "refresh",
  "change",
  "save",
  "discard",
  "action",
  "close",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJson(value: unknown, path = "input", seen = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path} must contain only finite numbers.`);
    return value;
  }
  if (typeof value !== "object") throw new TypeError(`${path} must contain JSON values.`);
  if (seen.has(value)) throw new TypeError(`${path} cannot contain a cycle.`);
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item, index) => cloneJson(item, `${path}[${index}]`, seen));
    if (!isRecord(value)) throw new TypeError(`${path} must contain plain objects.`);
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value)) {
      Object.defineProperty(copy, key, {
        value: cloneJson(value[key], `${path}.${key}`, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  } finally {
    seen.delete(value);
  }
}

/** Authenticated settings proxy. Raw Windline credentials and delegation proofs stay server-side. */
export async function settings(ctx: PluginContext, token: string, body: unknown): Promise<unknown> {
  if (typeof token !== "string" || token.length === 0) throw new TypeError("Authentication is required.");
  if (!isRecord(body)) throw new TypeError("Settings request must be an object.");
  if (typeof body.method !== "string") throw new TypeError("A settings method is required.");

  // Verify the session token even when only listing providers. Do not return or log its identity.
  ctx.tokens.verify(token);

  if (body.method === "providers") {
    if (body.provider !== undefined) throw new TypeError("Provider listing does not take a provider name.");
    return ctx.scopes.providers("settings@1");
  }

  if (!SETTINGS_METHODS.has(body.method as keyof SettingsScope)) {
    throw new TypeError(`Unsupported settings method: ${body.method}`);
  }
  if (typeof body.provider !== "string" || !body.provider.trim()) {
    throw new TypeError("A settings provider is required.");
  }

  const provider = body.provider;
  if (!ctx.scopes.providers("settings@1").includes(provider)) {
    throw new Error(`Settings provider ${JSON.stringify(provider)} is unavailable.`);
  }
  const input = body.input === undefined ? Object.create(null) : cloneJson(body.input);
  if (!isRecord(input)) throw new TypeError("Settings input must be an object.");

  const signed = ctx.tokens.signDelegation({ token, plugin: provider });
  const delegatedInput: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(input)) {
    if (key !== "delegation")
      Object.defineProperty(delegatedInput, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  Object.defineProperty(delegatedInput, "delegation", {
    value: signed.delegation,
    enumerable: true,
    writable: false,
    configurable: false,
  });

  const result = await ctx.scopes.call("settings@1", provider, body.method, delegatedInput);
  if (isRecord(result) && (result.code === "OUTCOME_UNKNOWN" || result.code === "UNAVAILABLE")) {
    warn(ctx, `Settings ${body.method} failed for ${provider} code=${result.code}`);
  }
  if (isRecord(result) && result.code === "DENIED") {
    const needed = [settingsPermissions.read(provider)];
    if (body.method === "save" || body.method === "change") needed.push(settingsPermissions.write(provider));
    if (body.method === "action" && typeof input.actionId === "string" && input.actionId)
      needed.push(settingsPermissions.action(provider, input.actionId));
    const missing = needed.filter((permission) => !ctx.permissions.check({ token, permission }).allowed);
    if (missing.length) {
      return { ok: false, code: "DENIED", message: `Ask your Windline operator for ${missing.join(" and ")}. Local sign-in also needs these grants on the issuer account.` };
    }
  }
  // Scope close has no payload; return a JSON-safe acknowledgement to the HTTP adapter.
  return body.method === "close" && result === undefined ? { ok: true } : result;
}
