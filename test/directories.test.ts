import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listProjectDirectories } from "../src/directories";

test("project browsing stays inside the configured roots and skips hidden folders, files and symlinks", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "windline-folder-test-"));
  const root = join(tmp, "projects");
  const outside = root + "-private";
  try {
    await mkdir(root);
    await mkdir(outside);
    await mkdir(join(root, "zeta"));
    await mkdir(join(root, "Alpha"));
    await mkdir(join(root, ".private"));
    await writeFile(join(root, "file.txt"), "not a folder");
    await symlink(outside, join(root, "linked"), "dir");
    const list = (path?: string) => listProjectDirectories({ path }, [root]);
    const listing = await list();
    expect(listing.path).toBe(root);
    expect(listing.parent).toBeNull();
    expect(listing.dirs.map(({ name }) => name)).toEqual(["Alpha", "zeta"]);
    expect((await list(join(root, "Alpha"))).parent).toBe(root);
    for (const path of ["relative", outside, join(root, "linked"), root + "/.."]) {
      await expect(list(path)).rejects.toThrow();
    }
    await expect(listProjectDirectories({}, [])).rejects.toThrow();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
