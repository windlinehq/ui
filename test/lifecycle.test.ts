import { test, expect } from "bun:test";
import { mkdtemp, cp, mkdir, symlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPluginCliHost, startCore } from "@windline/core";

test("plugin starts without identity providers and unload releases the listener", async () => {
  const home = await mkdtemp(join(tmpdir(), "ui-lifecycle-"));
  try {
    for (const name of ["agent", "ui"]) {
      const repository = join(import.meta.dir, "../..", name);
      const directory = join(home, "plugins", "windline-" + name);
      await mkdir(directory, { recursive: true });
      for (const entry of ["windline.json", "src", ...(name === "ui" ? ["web"] : [])])
        await cp(join(repository, entry), join(directory, entry), { recursive: true });
      await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "dir");
    }
    const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = probe.port;
    probe.stop(true);
    await writeFile(join(home, "config.toml"), "[windline-ui]\nport=" + port + "\n");
    const core = await startCore({ home });
    try {
      expect(core.rejected).toEqual([]);
      const url = "http://127.0.0.1:" + port;
      const response = await fetch(url + "/api/auth/providers");
      expect(await response.json()).toMatchObject({ providers: [] });
      expect((await fetch(url + "/ui-version.json")).status).toBe(404);
      const page = await (await fetch(url)).text();
      const path = page.match(/src="(\/ui\.[a-f0-9]+\.js)"/)?.[1];
      expect(path).toBeDefined();
      const script = await fetch(url + path);
      expect(script.headers.get("cache-control")).toContain("immutable");
      const source = await script.text();
      expect(() => new Function(source)).not.toThrow();
      expect(source).not.toContain("windline-demo");
      expect(source).not.toContain("/ui-version.json");
      expect((await fetch(url + path, { headers: { "If-None-Match": script.headers.get("etag")! } })).status).toBe(
        304,
      );
      await core.unload("windline-ui");
      await expect(fetch(url)).rejects.toThrow();
    } finally {
      await core.stop();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

test("cliInvocation skips binding the UI port while preserving setup CLI and runtime binding", async () => {
  const home = await mkdtemp(join(tmpdir(), "ui-cli-lifecycle-"));
  const occupier = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    for (const name of ["agent", "ui"]) {
      const repository = join(import.meta.dir, "../..", name);
      const directory = join(home, "plugins", "windline-" + name);
      await mkdir(directory, { recursive: true });
      for (const entry of ["windline.json", "src", ...(name === "ui" ? ["web"] : [])])
        await cp(join(repository, entry), join(directory, entry), { recursive: true });
      await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "dir");
    }
    const localauthDir = join(home, "plugins", "localauth");
    await mkdir(localauthDir, { recursive: true });
    await writeFile(join(localauthDir, "windline.json"), JSON.stringify({
      name: "localauth", entry: "index.js", provides: ["auth@1"],
    }));
    await writeFile(join(localauthDir, "index.js"), `
      export default {
        init() {},
        scopes: { "auth@1": { getProviderInfo() { return { name: "localauth", label: "Local", kind: "credentials" }; } } },
      };
    `);
    const infDir = join(home, "plugins", "fixture-inf");
    await mkdir(infDir, { recursive: true });
    await writeFile(join(infDir, "windline.json"), JSON.stringify({
      name: "fixture-inf", entry: "index.js", provides: ["inference@1"],
    }));
    await writeFile(join(infDir, "index.js"), `
      export default {
        init() {},
        scopes: { "inference@1": { listModels() { return []; } } },
      };
    `);

    const port = occupier.port;
    await writeFile(join(home, "config.toml"), "[windline-ui]\nport=" + port + "\n");

    // Normal runtime start attempts to bind the port and fails while occupier holds it.
    const runtimeConflict = await startCore({ home, log() {} });
    try {
      expect(runtimeConflict.rejected.map((item) => item.name)).toContain("windline-ui");
    } finally {
      await runtimeConflict.stop();
    }

    // CLI invocation skips starting the HTTP server so it succeeds even with the port occupied.
    const cliCore = await startCore({ home, log() {}, cliInvocation: true });
    try {
      expect(cliCore.rejected).toEqual([]);
      cliCore.permissions.createUser("localauth-issuer");
      cliCore.permissions.attachPrincipal("plugin:localauth", "localauth-issuer");
      cliCore.permissions.createUser("alice");
      const out: string[] = [];
      const err: string[] = [];
      const cli = createPluginCliHost({
        interactive: false,
        io: { out: (line) => out.push(line), err: (line) => err.push(line) },
      });
      expect(await cliCore.runPlugin("windline-ui", ["setup", "alice", "fixture-inf", "--browse"], cli)).toBe(0);
      expect(err).toEqual([]);
      expect(out.at(-1)).toContain('Configured access for "alice" with fixture-inf.');
      expect(cliCore.permissions.check({ userId: "alice", permission: "ui.projects.browse" }).allowed).toBe(true);
    } finally {
      await cliCore.stop();
    }

    // Once the port is free, a normal runtime start still binds and serves HTTP.
    occupier.stop(true);
    const runtime = await startCore({ home, log() {} });
    try {
      expect(runtime.rejected).toEqual([]);
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/providers`);
      expect(res.status).toBe(200);
    } finally {
      await runtime.stop();
    }
  } finally {
    occupier.stop(true);
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
