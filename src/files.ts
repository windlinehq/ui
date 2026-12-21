import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { relative, resolve, isAbsolute, sep } from "node:path";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

// Keep filesystem errors out of browser responses.
export class PreviewPathError extends Error {}

// Only these messages are safe to forward after verifying the opened path.
export class PreviewFileError extends Error {}

export function inside(root: string, path: string) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

// Only return binary content for supported image paths with matching signatures.
function imageType(path: string, bytes: Buffer) {
  const ext = /\.([^.\/]+)$/.exec(path)?.[1].toLowerCase();
  const starts = (signature: string, offset = 0) =>
    bytes.toString("latin1", offset, offset + signature.length) === signature;
  if (ext === "png" && starts("\x89PNG\r\n\x1a\n")) return "image/png";
  if ((ext === "jpg" || ext === "jpeg") && starts("\xff\xd8\xff")) return "image/jpeg";
  if (ext === "gif" && (starts("GIF87a") || starts("GIF89a"))) return "image/gif";
  if (ext === "webp" && starts("RIFF") && starts("WEBP", 8)) return "image/webp";
  if (ext === "svg" && !bytes.includes(0) && /<svg[\s>]/.test(bytes.toString())) return "image/svg+xml";
}

export async function readPreview(
  workspace: string,
  path: string,
  options: { allowHardlinkedFiles?: boolean } = {},
) {
  const windows = process.platform === "win32";
  if ((!windows && process.platform !== "linux") || !isAbsolute(workspace)) throw new Error("Viewer disabled");
  const target = resolve(workspace, path);
  // Reject network/device paths, DOS devices and alternate data streams before opening.
  const localFile = (value: string) => /^[a-z]:\\/i.test(value) && !value.slice(2).includes(":") &&
    !/(?:^|\\)(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)[ .]*(?:\.|\\|$)/i.test(value);
  if (windows && !localFile(target)) throw new PreviewPathError("Unsupported path");
  const file = await realpath(target).catch(() => {
    throw new PreviewPathError("Cannot resolve file");
  });
  if (windows && !localFile(file)) throw new PreviewPathError("Unsupported path");
  const before = windows ? await lstat(file, { bigint: true }) : undefined;
  if (before && !before.isFile()) throw new PreviewFileError("The viewer can only open regular files.");
  const handle = await open(file, windows ? "r" : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (before) {
      // Match the opened Windows handle to the file on disk, including after path resolution.
      const opened = await handle.stat({ bigint: true });
      const after = await lstat(file, { bigint: true });
      if (!opened.ino || !after.isFile() || (await realpath(target)) !== file ||
          [before, after].some(s => s.dev !== opened.dev || s.ino !== opened.ino))
        throw new Error("File unavailable");
    } else if ((await realpath("/proc/self/fd/" + handle.fd)) !== file) throw new Error("File unavailable");
    if (!stat.isFile()) throw new PreviewFileError("The viewer can only open regular files.");
    if (stat.nlink === 0) throw new Error("File unavailable");
    if (stat.nlink > 1 && options.allowHardlinkedFiles !== true)
      throw new PreviewFileError("This file has multiple hard links. Open a standalone copy to preview it.");
    if (stat.size > 1_048_576) throw new PreviewFileError("This file exceeds the 1 MiB preview limit.");
    const buf = Buffer.allocUnsafe(stat.size);
    const { bytesRead } = await handle.read(buf);
    if (bytesRead !== stat.size) throw new Error("Incomplete read");
    const type = imageType(path, buf);
    if (type) return { image: `data:${type};base64,${buf.toString("base64")}` };
    const unsupported = "The viewer supports UTF-8 text and PNG, JPEG, GIF, WebP or SVG images.";
    if (buf.includes(0)) throw new PreviewFileError(unsupported);
    try {
      return { text: utf8Decoder.decode(buf) };
    } catch {
      throw new PreviewFileError(unsupported);
    }
  } finally {
    await handle.close();
  }
}
