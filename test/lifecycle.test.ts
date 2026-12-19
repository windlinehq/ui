import { test, expect } from "bun:test";
import { mkdtemp, cp, mkdir, symlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCore } from "@windline/core";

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
