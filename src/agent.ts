import { pluginMetadata } from "./plugin-metadata";
import { warn } from "./log";
import type { AgentScope, PluginContext, SessionState } from "@windline/sdk";
import { z } from "zod";
import type { Events } from "./events";
import { historyReader } from "./history";
import { PreviewFileError, PreviewPathError, readPreview } from "./files";

const readHistory = historyReader();
const id = z.string().min(1).max(512);
const sid = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const approvalMode = z.enum(["manual", "auto", "bypass", "restricted"]);
const session = z.strictObject({ sessionId: sid });
const model = z.strictObject({
  provider: id,
  model: id,
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  fast: z.boolean().optional(),
});
const projectIcon = z.strictObject({
  mimeType: z.enum(["image/svg+xml", "image/png", "image/webp"]),
  data: z.base64().min(1).max(87_384),
  monochrome: z.boolean().optional(),
});
const project = z.strictObject({
  icon: projectIcon.optional(),
  name: id,
  workspaceDir: z.string().min(1).max(4096),
  defaultModel: model.optional(),
});
const part = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().max(2_000_000) }),
  z.strictObject({
    type: z.literal("file"),
    name: id.optional(),
    mimeType: id,
    data: z.string().min(1).max(27962028),
  }),
]);
const response = session.extend({
  interactionId: id,
  runId: id.optional(),
  operationRef: z.strictObject({ kind: z.enum(["tool_call", "turn", "custom"]), id }).optional(),
  approved: z.boolean().optional(),
  selectedOptionId: id.optional(),
  text: z.string().optional(),
});

export class ClientError extends Error {}

// There is deliberately no generic browser-to-scope proxy. Construct each
// call here so browser data can never supply proof, headers or trigger context.
export async function dispatch(
  ctx: PluginContext,
  events: Events,
  identity: { token: string; userId: string },
  method: string,
  body: unknown,
) {
  const { token, userId } = identity;
  const plugin = ctx.scopes.providers("agent@1")[0];
  if (!plugin) {
    warn(ctx, "No agent provider is available.");
    throw new ClientError("Agent is unavailable.");
  }
  const { delegation } = ctx.tokens.signDelegation({ token, plugin });
  const auth = { delegation };
  const handle = ctx.scope("agent@1");
  const call = <K extends keyof AgentScope>(name: K, ...args: Parameters<NonNullable<AgentScope[K]>>) =>
    handle.call(name, ...args) as ReturnType<NonNullable<AgentScope[K]>>;
  const getState = (sessionId: string) => call("getSessionState", sessionId, auth);
  switch (method) {
    case "workspace": {
      const { cursor } = z.strictObject({ cursor: id.optional() }).parse(body);
      const configPluginsPromise = cursor
        ? Promise.resolve(undefined)
        : ctx.config.list(token).catch((): string[] => []);
      const modelsPromise = cursor
        ? Promise.resolve(undefined)
        : call("listModels", { ...auth, checkAccess: true }).catch(() => {
            warn(ctx, "Model listing failed. Loading workspace without models.");
            return [];
          });
      // The composer sends its visible selection explicitly, so resolve the same
      // fallback as Agent without turning it into an explicit project selection.
      const projectsPromise = cursor
        ? Promise.resolve(undefined)
        : Promise.all([call("listProjects", auth), configPluginsPromise]).then(async ([projects, configPlugins]) => {
            if (!projects || !configPlugins?.includes(plugin)) return projects;
            return Promise.all(
              projects.map(async (project) => {
                if (project.defaultModel) return project;
                const layer = await call("getProjectConfig", project.id, plugin, auth).catch(() => undefined);
                const fallback = model.safeParse(layer?.overrides.defaultModel);
                return fallback.success ? { ...project, configDefaultModel: fallback.data } : project;
              }),
            );
          });
      const sessionsPromise = call("listSessions", { cursor, limit: 150, delegation }).then(async (page) => ({
        page,
        sessions: await Promise.all(
          page.sessions.map(async (s) => {
            const state = await getState(s.id);
            return { ...s, ...status(state) };
          }),
        ),
      }));
      const [workspaceProjects, models, { page, sessions }, configPlugins] = await Promise.all([
        projectsPromise,
        modelsPromise,
        sessionsPromise,
        configPluginsPromise,
      ]);
      const canBrowseProjects = !cursor && ["agent.projects.write", "ui.projects.browse"].every(
        permission => ctx.permissions.check({ permission, token }).allowed,
      );
      const plugins = models && pluginMetadata(ctx, [
        ...models.map(model => model.provider),
        ...(configPlugins ?? []),
      ]);
      return {
        projects: workspaceProjects, models, plugins, sessions, canBrowseProjects, nextCursor: page.nextCursor,
        defaultApprovalMode: page.defaultApprovalMode,
      };
    }
    case "statuses": {
      const { sessionIds } = z.strictObject({ sessionIds: z.array(sid).max(20) }).parse(body);
      return Promise.all(
        sessionIds.map(async (id) => {
          const state = await getState(id);
          return { ...state.session, ...status(state) };
        }),
      );
    }
    case "history": {
      const { sessionId, beforeSeq } = session
        .extend({ beforeSeq: z.number().int().positive().optional() })
        .parse(body);
      const limit = 50;
      const usagePromise = call("getSessionUsage", sessionId, auth);
      usagePromise.catch(() => {});
      const [state, messages] = await Promise.all([
        getState(sessionId),
        readHistory((id, opts) => call("getSessionMessages", id, opts), sessionId, delegation, beforeSeq, limit),
      ]);
      const ids = new Set(messages.flatMap((m) => (m.runId ? [m.runId] : [])));
      if (state.activeRunId) ids.add(state.activeRunId);
      let failedLookups = 0;
      const [usage, rawRuns] = await Promise.all([
        usagePromise,
        Promise.all(
          [...ids].map(async (runId) => {
            const run = await call("getRun", runId, auth).catch(() => {
              failedLookups++;
              return null;
            });
            if (!run || run.sessionId !== sessionId) return null;
            const { toolResult, ...small } = run;
            return { runId, small };
          }),
        ),
      ]);
      const references = new Map(usage.runs.map((r) => [r.runId, r.model]));
      const runs = [];
      for (const entry of rawRuns) {
        if (entry) runs.push({ ...entry.small, model: references.get(entry.runId) });
      }
      if (failedLookups) warn(ctx, `History loaded with ${failedLookups} failed run lookups.`);
      return {
        state,
        messages,
        runs,
        more: messages.length === limit,
        live: events.snapshot(userId, state.activeRunId),
      };
    }
    case "createProject":
      return call(method, { ...project.parse(body), delegation });
    case "updateProject": {
      const { projectId, patch } = z.strictObject({ projectId: sid, patch: project.partial().extend({ icon: projectIcon.nullish() }) }).parse(body);
      return call(method, projectId, patch, auth);
    }
    case "deleteProject":
      return call(method, z.strictObject({ projectId: sid }).parse(body).projectId, auth);
    case "createSession": {
      const data = z.strictObject({
        projectId: sid,
        title: id,
        model: model.optional(),
        approvalMode: approvalMode.optional(),
      }).parse(body);
      const input = { ...data, delegation };
      return call(method, input);
    }
    case "updateSession": {
      const { sessionId, patch, approvalMode: nextApprovalMode } = session
        .extend({
          patch: z.strictObject({
            title: id.optional(),
            status: z.enum(["active", "archived"]).optional(),
            projectId: sid.optional(),
            parentSessionId: sid.nullable().optional(),
            pinned: z.boolean().optional(),
          }).optional(),
          approvalMode: approvalMode.optional(),
        })
        .parse(body);
      if (!patch && nextApprovalMode === undefined) throw new ClientError("Provide session changes.");
      const { pinned, ...changes } = patch ?? {};
      const metadata =
        pinned === undefined ? undefined : { ...(await getState(sessionId)).session.metadata, uiPinned: pinned };
      const update = {
        ...changes,
        ...(nextApprovalMode === undefined ? {} : { approvalMode: nextApprovalMode }),
        ...(metadata ? { metadata } : {}),
      };
      return call(method, sessionId, update, auth);
    }
    case "deleteSession":
      return call(method, session.parse(body).sessionId, auth);
    case "forkSession": {
      const { sessionId, ...opts } = session
        .extend({ title: id.optional(), upToMessageId: id.optional(), projectId: sid.optional() })
        .parse(body);
      return call(method, sessionId, { ...opts, delegation });
    }
    case "rewindSession": {
      const { sessionId, messageId } = session.extend({ messageId: id }).parse(body);
      return call(method, sessionId, messageId, auth);
    }
    case "sendMessage": {
      const data = session
        .extend({ parts: z.array(part).min(1).max(11), delivery: z.enum(["queue", "interrupt"]).optional() })
        .parse(body);
      const files = data.parts.filter((p) => p.type === "file");
      if (
        files.length > 10 ||
        files.reduce((sum, f) => sum + Buffer.byteLength(f.data, "base64"), 0) > 50 * 1024 * 1024
      )
        throw new ClientError("Attach up to 10 files totalling 50 MB.");
      const current = await getState(data.sessionId);
      if (current.session.status === "archived") throw new ClientError("Restore this session before sending.");
      // A shared session can be unshared while the run is in progress.
      // Its readers must go through Agent again to obtain new content.
      if (current.session.ownerUserId !== userId) return call(method, { ...data, delegation });
      return events.capture(userId, data.sessionId, (onDelta) =>
        call(method, { ...data, delegation }, { onDelta }),
      );
    }
    case "setSessionModel": {
      const data = session.extend({ model: model.nullable() }).parse(body);
      return call(method, data.sessionId, data.model, auth);
    }
    case "interruptSession":
      return call(method, session.parse(body).sessionId, auth);
    case "cancelRun": {
      const { sessionId, runId } = session.extend({ runId: id }).parse(body);
      return call(method, sessionId, runId, auth);
    }
    case "cancelQueuedInput": {
      const { sessionId, inputId } = session.extend({ inputId: id }).parse(body);
      return call(method, sessionId, inputId, auth);
    }
    case "respondToInteraction": {
      const { interactionId, ...answer } = response.parse(body);
      return call(method, interactionId, { ...answer, delegation });
    }
    case "compactSession": {
      const { sessionId, instructions } = session.extend({ instructions: z.string().optional() }).parse(body);
      return call(method, sessionId, { instructions, delegation });
    }
    case "searchMessages": {
      const data = z
        .strictObject({
          text: z.string().min(1).max(4096),
          projectId: sid.optional(),
          sessionId: sid.optional(),
          limit: z.number().int().positive().max(500).optional(),
        })
        .parse(body);
      return call(method, { ...data, delegation });
    }
    case "getMessageFile": {
      const { sessionId, messageId, blobId } = session.extend({ messageId: id, blobId: id }).parse(body);
      return call(method, sessionId, messageId, blobId, auth);
    }
    case "file": {
      const { sessionId, path } = session.extend({ path: z.string().min(1).max(4096) }).parse(body);
      if (!ctx.permissions.check({ permission: "ui.files.read", token }).allowed)
        throw new ClientError("File access is disabled.");
      const s = await getState(sessionId);
      const p = await call("getProject", s.session.projectId, auth);
      if (!p) throw new ClientError("Project unavailable.");
      return readPreview(p.workspaceDir, path, {
        allowHardlinkedFiles: ctx.config.get().allowHardlinkedFiles === true,
      }).catch((error) => {
        if (error instanceof PreviewPathError)
          throw new ClientError("File not found. Check the path in the link.");
        if (error instanceof PreviewFileError) throw new ClientError(error.message);
        throw new ClientError("Cannot read this file. Check the server’s file access and preview settings.");
      });
    }
    default:
      throw new ClientError("Unknown request.");
  }
}

function status(state: SessionState) {
  return {
    effectiveModel: state.effectiveModel,
    activeRunId: state.activeRunId,
    compacting: state.compacting,
    needs: !!state.interactions?.length,
    lastStatus: state.lastRun?.status,
  };
}
