import { warn } from "./log";
import { isConfigValidationError, type PluginDefinition, type PluginContext, type EventEnd } from "@windline/sdk";
import { ZodError } from "zod";
import { homedir } from "node:os";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import manifest from "../windline.json";
import { assets } from "./assets";
import { watchAssets } from "./hot-reload";
import { Auth } from "./auth";
import { Events } from "./events";
import { listener, loadTls } from "./listener";
import { config } from "./config";
import { setup } from "./setup";
import { ClientError, dispatch } from "./agent";
import { DirectoryError, listProjectDirectories } from "./directories";
import { ThemeConflict, ThemeLibrary } from "./theme-library";
import { validateTheme } from "./themes";

const compress = promisify(gzip);
const error = (message: string, status: number) => Response.json({ error: message }, { status });
const mutations = new Set([
  "createProject",
  "updateProject",
  "deleteProject",
  "updateSession",
  "respondToInteraction",
  "cancelQueuedInput",
]);

async function start(ctx: PluginContext) {
  const configValues = ctx.config.get();
  const network = listener(configValues);
  const tls = await loadTls(configValues);
  const library = await ThemeLibrary.open(ctx.dataDir, (message) => warn(ctx, message));
  const files = configValues.hotReload === true
    ? await watchAssets(library, (failed) => events.send({ type: "assets", failed }), (message) => warn(ctx, message))
    : await assets(library.themes);
  const auth = new Auth(ctx);
  const events = new Events();
  const stopConfigInvalidation = ctx.config.onInvalidate((plugin) => events.send({ type: "config", plugin }));

  function dispose() {
    stopConfigInvalidation();
    if ("close" in files) files.close();
    events.close();
    auth.close();
  }

  async function handle(req: Request, port: number, url: URL) {
    if (!network.accepts(url, req.headers.get("host"), port)) return error("Invalid host.", 403);
    if (!url.pathname.startsWith("/api/")) {
      const asset = files.get(url.pathname);
      return asset && req.method === "GET" ? asset(req) : error("Not found.", 404);
    }
    const op = url.pathname.slice(5);
    const callback = ["auth/callback", "auth/session", "auth/providers", "auth/events"].includes(op) && req.method === "GET";
    if (
      !callback &&
      (req.method !== "POST" ||
        req.headers.get("origin") !== url.origin ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json")
    )
      return error("Invalid request origin or format.", 403);
    if (op === "auth/events" && req.method === "GET") return events.connectProviders(req.signal);
    if (op.startsWith("auth/")) return auth.handle(req);
    const identity = auth.verify(req);
    if (!identity || req.headers.get("x-windline-user") !== encodeURIComponent(identity.userId))
      return error("Sign in again.", 401);
    if (op !== "sendMessage" && Number(req.headers.get("content-length")) > 2_500_000)
      return error("Request too large.", 413);
    if (op === "listProjectDirectories") {
      const can = (permission: string) => ctx.permissions.check({ permission, token: identity.token }).allowed;
      const roots = ctx.config.get().projectRoots as string[] | undefined;
      if (!can("agent.projects.write") || !can("ui.projects.browse"))
        return error("Folder browsing needs ui.projects.browse and project write access. You can still enter a path.", 403);
      return Response.json(await listProjectDirectories(await req.json(), roots ?? [homedir()]), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (op === "events") {
      const sid = auth.sessionId(req);
      return events.connect(
        identity.userId,
        () => sid !== null && auth.verifySession(sid, identity.token),
        req.signal,
      );
    }
    if (op === "themes") {
      const body = (await req.json().catch(() => null)) as { action?: unknown; theme?: unknown; previous?: unknown } | null;
      const action = body?.action ?? "list";
      if (action === "list") {
        await library.refresh();
        return library.response(req);
      }
      if (action !== "save" && action !== "update" && action !== "delete") return error("Invalid theme action.", 400);
      const theme = validateTheme(body?.theme);
      const previous = body?.previous;
      if (theme === null || (action !== "save" && typeof previous !== "string")) return error("Invalid theme.", 400);
      try {
        if (action === "delete") await library.remove(theme.id, previous as string);
        else await library.save(theme, action === "update" ? (previous as string) : undefined);
        return library.response(req);
      } catch (cause) {
        if (cause instanceof ThemeConflict) return error(cause.message, 409);
        warn(ctx, `Could not write theme ${theme.id}: ${String(cause)}`);
        return error("Could not write the theme folder.", 500);
      }
    }
    const input = await req.json();
    const result =
      op === "config"
        ? await config(ctx, identity.token, input)
        : await dispatch(ctx, events, identity, op, input);
    if (mutations.has(op)) events.send({ type: "workspace" }, identity.userId);
    const data = JSON.stringify(result ?? null);
    if (
      op !== "config" &&
      op !== "getMessageFile" &&
      data.length > 4096 &&
      /\bgzip\b/.test(req.headers.get("accept-encoding") ?? "")
    ) {
      const body: BodyInit =
        data.length <= 262_144
          ? (Bun.gzipSync(Buffer.from(data), { level: 3 }) as BodyInit)
          : ((await compress(data, { level: 3 })) as BodyInit);
      return new Response(body, {
        headers: { "Content-Encoding": "gzip", "Content-Type": "application/json" },
      });
    }
    return new Response(data, { headers: { "Content-Type": "application/json" } });
  }

  try {
    const server = Bun.serve({
      hostname: network.hostname,
      tls,
      port: Number(configValues.port ?? 7418),
      idleTimeout: 0,
      maxRequestBodySize: 74 * 1024 * 1024,
      development: false,
      async fetch(req, server) {
        const url = new URL(req.url);
        let res: Response;
        try {
          res = await handle(req, server.port!, url);
        } catch (cause) {
          if (cause instanceof ClientError || (url.pathname === "/api/config" && isConfigValidationError(cause))) res = error(cause.message, 400);
          else if (cause instanceof ZodError || cause instanceof SyntaxError || cause instanceof TypeError)
            res = error("Check the submitted values.", 400);
          else if (cause instanceof DirectoryError) res = error(cause.message, 400);
          else if (cause instanceof Error && /permission|not allowed|denied|not authorized/i.test(cause.message))
            res = error("You don’t have permission for this action.", 403);
          else if (cause instanceof Error && /revision|stale|conflict|configuration.*changed/i.test(cause.message))
            res = error("Configuration changed. Reload it before saving.", 409);
          else if (cause instanceof Error && /^(Move or delete all sessions|Wait for all sessions|A busy session)/.test(cause.message))
            res = error(cause.message, 409);
          else if (cause instanceof Error && /workspace directory/i.test(cause.message))
            res = error("Use an absolute workspace path.", 400);
          else res = error("Windline couldn’t complete the request. Refresh to check the result.", 502);
        }
        if (res.status >= 500) {
          // Never log the URL, callback parameters, request payload, or upstream exception.
          const path = url.pathname;
          const area = path.startsWith("/api/auth/") ? "Authentication"
            : path === "/api/config" ? "Config"
            : path === "/api/listProjectDirectories" ? "Directory listing" : "Workspace";
          warn(ctx, `${area} request failed HTTP ${res.status}`);
        }
        res.headers.set("X-Content-Type-Options", "nosniff");
        res.headers.set("Referrer-Policy", "no-referrer");
        res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
        res.headers.set(
          "Content-Security-Policy",
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        );
        if (!res.headers.has("cache-control")) res.headers.set("Cache-Control", "no-store");
        return res;
      },
    });
    ctx.log(`Listening on ${server.url.origin}`);
    if (!tls && !network.loopback)
      ctx.log("HTTP sends passwords and session cookies in cleartext. Use HTTPS or an encrypted private network.");
    return {
      events,
      async close() {
        dispose();
        await server.stop(true);
      },
    };
  } catch (cause) {
    dispose();
    throw cause;
  }
}

let ui: Awaited<ReturnType<typeof start>> | undefined;
export default {
  run: setup,
  hooks: Object.fromEntries(
    manifest.hooks.map((name) => [name, { end: (end: EventEnd) => ui?.events.hook(end) }]),
  ),
  async init(ctx) {
    if (ctx.cliInvocation) return;
    ui = await start(ctx);
  },
  async unload() {
    await ui?.close();
    ui = undefined;
  },
} satisfies PluginDefinition;
