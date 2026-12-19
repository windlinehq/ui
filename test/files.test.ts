import { test, expect } from "bun:test";
import { mkdtemp, mkdir, symlink, writeFile, rm, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPreview } from "../src/files";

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
      expect(await readPreview([home], work, "hello")).toEqual({ text: "some text" });
      await writeFile(join(work, "invalid.png"), Buffer.from([0, 1, 2]));
      await writeFile(join(work, "invalid.txt"), Buffer.from([0xff]));
      await writeFile(join(work, "large.gif"), Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(1_048_576)]));
      await writeFile(join(home, "outside.png"), Buffer.from("89504e470d0a1a0a", "hex"));
      for (const path of ["binary", "invalid.png", "invalid.txt"])
        await expect(readPreview([home], work, path)).rejects.toThrow("UTF-8 text");
      await expect(readPreview([home], work, "large.gif")).rejects.toThrow("1 MiB");
      await expect(readPreview([home], work, ".")).rejects.toThrow("regular files");
      await expect(readPreview([home], work, "alias")).rejects.toThrow("multiple hard links");
      const allowLinks = { allowHardlinkedFiles: true };
      expect(await readPreview([home], work, "alias", allowLinks)).toEqual({ text: "hidden" });
      await expect(readPreview([home], work, "../private", allowLinks)).rejects.toThrow("Outside workspace");
      await link(join(work, "large.gif"), join(work, "large-copy.gif"));
      await expect(readPreview([home], work, "large-copy.gif", allowLinks)).rejects.toThrow("1 MiB");
      for (const path of ["out/outside.png", "../private", join(home, "private"), "out/private"])
        await expect(readPreview([home], work, path)).rejects.toThrow();
      await expect(readPreview([], work, "hello")).rejects.toThrow();
      await expect(readPreview([work + "2"], work, "hello")).rejects.toThrow();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== "linux")("loose workspace scope still enforces recursive file roots", async () => {
  const home = await mkdtemp(join(tmpdir(), "ui-roots-"));
  try {
    const root = join(home, "projects");
    const work = join(root, "app");
    const library = join(root, "shared", "src", "helpers");
    const shared = join(library, "format.ts");
    const other = join(home, "projects-other");
    await mkdir(work, { recursive: true });
    await mkdir(library, { recursive: true });
    await mkdir(other);
    await writeFile(shared, "shared");
    await writeFile(join(other, "private"), "private");
    await symlink(other, join(library, "escape"));
    const license = join(library, "LICENSE");
    await link(join(other, "private"), license);
    const rootsOnly = { restrictFilesToWorkspace: false };
    const allowLinks = { ...rootsOnly, allowHardlinkedFiles: true };
    await expect(readPreview([root], work, license, rootsOnly)).rejects.toThrow("multiple hard links");
    expect(await readPreview([root], work, license, allowLinks)).toEqual({ text: "private" });

    expect(await readPreview([root], library, "format.ts")).toEqual({ text: "shared" });
    await expect(readPreview([root], work, shared)).rejects.toThrow("Outside workspace");
    expect(await readPreview([root], work, shared, rootsOnly)).toEqual({ text: "shared" });
    expect(await readPreview([root], other, shared, rootsOnly)).toEqual({ text: "shared" });
    expect(await readPreview([work, library], work, shared, rootsOnly)).toEqual({ text: "shared" });
    for (const options of [rootsOnly, allowLinks]) {
      for (const path of [join(other, "private"), "../../projects-other/private", join(library, "escape/private")])
        await expect(readPreview([root], work, path, options)).rejects.toThrow("Outside permitted roots");
      await expect(readPreview([], work, shared, options)).rejects.toThrow();
      await expect(readPreview(["."], work, shared, options)).rejects.toThrow();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")("workspace images use only matching image types", async () => {
  const work = await mkdtemp(join(tmpdir(), "ui-images-"));
  try {
    for (const [name, type, signature] of [
      ["shot.PNG", "png", "\x89PNG\r\n\x1a\n"],
      ["photo.jpeg", "jpeg", "\xff\xd8\xff"],
      ["animation.gif", "gif", "GIF89a"],
      ["picture.webp", "webp", "RIFF\x00\x00\x00\x00WEBP"],
      ["logo.svg", "svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ]) {
      const bytes = Buffer.from(signature, "latin1");
      await writeFile(join(work, name), bytes);
      expect(await readPreview([work], work, name)).toEqual({ image: `data:image/${type};base64,${bytes.toString("base64")}` });
    }
    await writeFile(join(work, "notes.txt"), "<svg></svg>");
    expect(await readPreview([work], work, "notes.txt")).toEqual({ text: "<svg></svg>" });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
