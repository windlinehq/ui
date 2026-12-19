import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelInfo, RunRecord, SettingsResult } from "@windline/sdk";
import { installation, type Installation } from "./installation";

async function signIn(site: Installation) {
  const cookies = new Map<string, string>();
  async function call<T>(method: string, body: unknown = {}): Promise<T> {
    const response = await fetch(site.url + "/api/" + method, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json", Origin: site.url,
        Cookie: [...cookies.values()].join("; "), "X-Windline-User": site.userId,
      },
    });
    for (const value of response.headers.getSetCookie()) cookies.set(value.split("=")[0], value.split(";")[0]);
    expect(response.status).toBe(200);
    return response.json() as Promise<T>;
  }
  const { attemptId } = await call<{ attemptId: string }>("auth/begin", { provider: "localauth" });
  await call("auth/complete", { attemptId, payload: { username: site.username, password: site.password } });
  return call;
}

for (const native of [false, true]) {
  test(`Local Codex chat and settings with native tools ${native ? "enabled" : "disabled"}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "windline-ui-codex-"));
    let site: Installation | undefined;
    try {
      const path = join(root, "codex");
      const fixture = join(import.meta.dir, "../../codex/test/fixtures/fake-codex.mjs");
      await writeFile(join(root, "scenario.json"), JSON.stringify({ turns: [{ textDeltas: ["Windline is ready."] }] }));
      await writeFile(path, `#!/usr/bin/env node
process.env.WINDLINE_CODEX_SCENARIO = ${JSON.stringify(join(root, "scenario.json"))};
process.env.WINDLINE_CODEX_LOG = ${JSON.stringify(join(root, "rpc.log"))};
import(${JSON.stringify(fixture)});
`, { mode: 0o700 });
      site = await installation({}, { path, native });
      const call = await signIn(site);
      for (const provider of ["windline-agent", "windline-codex"]) {
        const opened = await call<SettingsResult>("settings", { provider, method: "open" });
        if (!native) {
          expect(opened).toMatchObject({ ok: false, code: "DENIED" });
          if (!opened.ok) expect(opened.message).toContain(`settings.providers.${provider}.read`);
          continue;
        }
        if (!opened.ok) throw new Error(opened.message);
        const { sessionId, revision } = opened.snapshot;
        const change = provider === "windline-agent" ? { inputId: "queueMode", value: "interrupt" } :
          { inputId: "enabled", value: true };
        const result = await call<SettingsResult>("settings", {
          provider, method: "change", input: { sessionId, revision, mode: "live", op: "set", ...change },
        });
        expect(result.ok).toBeTrue();
      }
      const { models, plugins } = await call<{ models: ModelInfo[]; plugins: unknown[] }>("workspace");
      expect(plugins).toContainEqual({
        name: "windline-codex", displayName: "Codex",
        icon: { mimeType: "image/svg+xml", monochrome: true, data: expect.stringMatching(/^PHN2Zy/) },
      });
      expect(models.length).toBeGreaterThan(0);
      if (native) expect(models[0].runBlockedReason).toBeUndefined();
      else {
        expect(models[0].runBlockedReason).toContain("windline-agent.allowUnmediatedNativeTools");
        expect(models[0].runBlockedReason).toContain("windline-codex.allowNativeTools");
        expect(models[0].runBlockedReason).toContain("inference.native_tools.use");
      }
      const { provider, id } = models[0];
      const project = await call<{ id: string }>("createProject", { name: "Demo", workspaceDir: join(site.home, "workspace") });
      const session = await call<{ id: string }>("createSession", {
        projectId: project.id, title: "First chat", model: { provider, model: id },
      });
      const sessionId = session.id;
      await call("sendMessage", { sessionId, parts: [{ type: "text", text: "Hello" }] });
      let run: RunRecord | undefined;
      for (let attempt = 0; attempt < 100 && !run?.endedAt; attempt++) {
        await Bun.sleep(50);
        run = (await call<{ runs: RunRecord[] }>("history", { sessionId })).runs[0];
      }
      if (native) {
        if (run?.status !== "completed") throw new Error(run?.error ?? "Chat did not finish");
        const node = "inference.providers.windline-codex.run";
        site.core.permissions.revokeUserPermission(site.userId, node);
        const restricted = await call<{ models: ModelInfo[] }>("workspace");
        expect(restricted.models[0].runBlockedReason).toContain(node);
        site.core.permissions.grantUserPermission(site.userId, node);
        expect((await call<{ models: ModelInfo[] }>("workspace")).models[0].runBlockedReason).toBeUndefined();
        const settings = await call<SettingsResult>("settings", { provider, method: "open" });
        if (!settings.ok) throw new Error(settings.message);
        const { sessionId: settingsId, revision } = settings.snapshot;
        const paused = await call<SettingsResult>("settings", {
          provider, method: "change",
          input: { sessionId: settingsId, revision, mode: "live", op: "set", inputId: "enabled", value: false },
        });
        expect(paused.ok).toBeTrue();
        expect((await call<{ models: ModelInfo[] }>("workspace")).models[0].runBlockedReason).toContain("paused");
      } else {
        expect(run).toMatchObject({ status: "failed", errorCode: "permission_denied" });
        expect(run?.error).toMatch(/native tools/i);
      }
    } finally {
      await site?.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 20000);
}
