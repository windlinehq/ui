import { test, expect } from "bun:test";
import { mkdtemp, mkdir, symlink, writeFile, rm, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPreview } from "../src/files";

test.skipIf(process.platform !== "linux" && process.platform !== "win32")(
  "preview resolves relative and absolute paths and retains file checks",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "ui-files-"));
    try {
      const work = join(home, "project");
      await mkdir(work);
      await writeFile(join(work, "hello"), "some text");
      await writeFile(join(work, "binary"), "\0");
      await writeFile(join(home, "private"), "hidden");
      await symlink(home, join(work, "out"), process.platform === "win32" ? "junction" : "dir");
      await link(join(home, "private"), join(work, "alias"));
      expect(await readPreview(work, "hello")).toEqual({ text: "some text" });
      await writeFile(join(work, "invalid.png"), Buffer.from([0, 1, 2]));
      await writeFile(join(work, "invalid.txt"), Buffer.from([0xff]));
      await writeFile(join(work, "large.gif"), Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(1_048_576)]));
      await writeFile(join(home, "outside.png"), Buffer.from("89504e470d0a1a0a", "hex"));
      for (const path of ["binary", "invalid.png", "invalid.txt"])
        await expect(readPreview(work, path)).rejects.toThrow("UTF-8 text");
      await expect(readPreview(work, "large.gif")).rejects.toThrow("1 MiB");
      await expect(readPreview(work, ".")).rejects.toThrow("regular files");
      await expect(readPreview(work, "alias")).rejects.toThrow("multiple hard links");
      const allowLinks = { allowHardlinkedFiles: true };
      expect(await readPreview(work, "alias", allowLinks)).toEqual({ text: "hidden" });
      expect(await readPreview(work, "../private", allowLinks)).toEqual({ text: "hidden" });
      await link(join(work, "large.gif"), join(work, "large-copy.gif"));
      await expect(readPreview(work, "large-copy.gif", allowLinks)).rejects.toThrow("1 MiB");
      expect(await readPreview(work, join(home, "outside.png"))).toHaveProperty("image");
      expect(await readPreview(work, "out/outside.png")).toHaveProperty("image");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== "linux" && process.platform !== "win32")("workspace images use only matching image types", async () => {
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
      expect(await readPreview(work, name)).toEqual({ image: `data:image/${type};base64,${bytes.toString("base64")}` });
    }
    await writeFile(join(work, "notes.txt"), "<svg></svg>");
    expect(await readPreview(work, "notes.txt")).toEqual({ text: "<svg></svg>" });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32")("Windows previews reject device paths, shares and alternate streams", async () => {
  for (const path of ["C:\\NUL.txt", "\\\\server\\share\\file", "\\\\.\\pipe\\test", "notes.md:stream"]) {
    await expect(readPreview(tmpdir(), path)).rejects.toThrow("Unsupported path");
  }
});
