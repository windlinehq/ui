import type { PluginDefinition, PluginContext, EventEnd } from "@windline/sdk";
import { ZodError } from "zod";
import { homedir } from "node:os";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import manifest from "../windline.json";
import { assets } from "./assets";
import { Auth } from "./auth";
import { Events } from "./events";
import { listener, loadTls } from "./listener";
import { settings } from "./settings";
import { setup } from "./setup";
import { ClientError, dispatch } from "./agent";
import { DirectoryError, listProjectDirectories } from "./directories";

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
  const network = listener(ctx.config);
  const tls = await loadTls(ctx.config);
  const files = await assets();
  const auth = new Auth(ctx);
  const events = new Events();
  async function handle(req: Request, port: number) {
    const url = new URL(req.url);
    if (!network.accepts(url, req.headers.get("host"), port)) return error("Invalid host.", 403);
    if (!url.pathname.startsWith("/api/")) {
      const asset = files.get(url.pathname);
      return asset && req.method === "GET" ? asset(req) : error("Not found.", 404);
    }
    const op = url.pathname.slice(5);
    const callback = ["auth/callback", "auth/session", "auth/providers"].includes(op) && req.method === "GET";
    if (
      !callback &&
      (req.method !== "POST" ||
        req.headers.get("origin") !== url.origin ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json")
    )
      return error("Invalid request origin or format.", 403);
    if (op.startsWith("auth/")) return auth.handle(req);
    const identity = auth.verify(req);
    if (!identity || req.headers.get("x-windline-user") !== encodeURIComponent(identity.userId))
      return error("Sign in again.", 401);
    if (op !== "sendMessage" && Number(req.headers.get("content-length")) > 2_500_000)
      return error("Request too large.", 413);
    if (op === "listProjectDirectories") {
      const can = (permission: string) => ctx.permissions.check({ permission, token: identity.token }).allowed;
      const roots = (ctx.config.projectRoots ?? ctx.config.fileRoots) as string[] | undefined;
      if (!can("agent.projects.write") || !can("ui.projects.browse"))
        return error("Folder browsing needs ui.projects.browse and project write access. You can still enter a path.", 403);
      return Response.json(await listProjectDirectories(await req.json(), roots ?? [homedir()]), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (op === "events")
      return events.connect(identity.userId, () => auth.verify(req)?.token === identity.token, req.signal);
    const input = await req.json();
    const result =
      op === "settings"
        ? await settings(ctx, identity.token, input)
        : await dispatch(ctx, events, identity, op, input);
    if (mutations.has(op)) events.send({ type: "workspace" }, identity.userId);
    const data = JSON.stringify(result ?? null);
    if (
      op !== "settings" &&
      op !== "getMessageFile" &&
      data.length > 4096 &&
      /\bgzip\b/.test(req.headers.get("accept-encoding") ?? "")
    )
      return new Response(await compress(data, { level: 3 }), {
        headers: { "Content-Encoding": "gzip", "Content-Type": "application/json" },
      });
    return new Response(data, { headers: { "Content-Type": "application/json" } });
  }

  try {
    const server = Bun.serve({
      hostname: network.hostname,
      tls,
      port: Number(ctx.config.port ?? 7418),
      idleTimeout: 0,
      maxRequestBodySize: 74 * 1024 * 1024,
      development: false,
      async fetch(req, server) {
        let res: Response;
        try {
          res = await handle(req, server.port!);
        } catch (cause) {
          if (cause instanceof ClientError) res = error(cause.message, 400);
          else if (cause instanceof ZodError || cause instanceof SyntaxError)
            res = error("Check the submitted values.", 400);
          else if (cause instanceof DirectoryError) res = error(cause.message, 400);
          else if (cause instanceof Error && /permission|not allowed|denied|not authorized/i.test(cause.message))
            res = error("You don’t have permission for this action.", 403);
          else if (cause instanceof Error && /workspace directory/i.test(cause.message))
            res = error("Use an absolute workspace path within the allowed roots.", 400);
          else res = error("Windline couldn’t complete the request. Refresh to check the result.", 502);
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
        events.close();
        auth.close();
        await server.stop(true);
      },
    };
  } catch (cause) {
    auth.close();
    events.close();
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
    ui = await start(ctx);
  },
  async unload() {
    await ui?.close();
    ui = undefined;
  },
} satisfies PluginDefinition;
