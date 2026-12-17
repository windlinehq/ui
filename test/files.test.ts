import { test, expect } from "bun:test";
import { mkdtemp, mkdir, symlink, writeFile, rm, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readText } from "../src/files";

test.skipIf(process.platform !== "linux")(
  "preview enforces both the configured root and the authorized project",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "ui-files-"));
    try {
      const work = join(home, "project");
      await mkdir(work);
      await writeFile(join(work, "hello"), "some text");
      await writeFile(join(work, "binary"), "\0");
      await writeFile(join(home, "private"), "hidden");
      await symlink(home, join(work, "out"));
      await link(join(home, "private"), join(work, "alias"));
      expect(await readText([home], work, "hello")).toEqual({ text: "some text" });
      for (const path of ["../private", join(home, "private"), "out/private", "alias", "binary", "."])
        await expect(readText([home], work, path)).rejects.toThrow();
      await expect(readText([], work, "hello")).rejects.toThrow();
      await expect(readText([work + "2"], work, "hello")).rejects.toThrow();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
