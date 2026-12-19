import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { relative, resolve, isAbsolute, sep } from "node:path";

// Missing and out-of-scope paths must be indistinguishable to the browser.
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

// Check the opened descriptor as well as the proposed path. A workspace
// checkout may swap a parent directory for a symlink between those calls.
export async function readPreview(
  roots: readonly string[],
  workspace: string,
  path: string,
  options: { restrictFilesToWorkspace?: boolean; allowHardlinkedFiles?: boolean } = {},
) {
  if (process.platform !== "linux" || !roots.length || !isAbsolute(workspace)) throw new Error("Viewer disabled");
  const restrictFilesToWorkspace = options.restrictFilesToWorkspace !== false;
  const permitted = (target: string) => roots.some((root) => isAbsolute(root) && inside(resolve(root), target));
  const base = restrictFilesToWorkspace ? await realpath(workspace) : workspace;
  if (restrictFilesToWorkspace && !permitted(base)) throw new Error("Outside permitted roots");
  const file = await realpath(resolve(base, path)).catch(() => {
    throw new PreviewPathError("Cannot resolve file");
  });
  if (!permitted(file)) throw new PreviewPathError("Outside permitted roots");
  if (restrictFilesToWorkspace && !inside(base, file)) throw new PreviewPathError("Outside workspace");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if ((await realpath("/proc/self/fd/" + handle.fd)) !== file) throw new Error("File unavailable");
    if (!stat.isFile()) throw new PreviewFileError("The viewer can only open regular files.");
    if (stat.nlink === 0) throw new Error("File unavailable");
    if (stat.nlink > 1 && options.allowHardlinkedFiles !== true)
      throw new PreviewFileError("This file has multiple hard links. Open a standalone copy to preview it.");
    if (stat.size > 1_048_576) throw new PreviewFileError("This file exceeds the 1 MiB preview limit.");
    const buf = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buf);
    if (bytesRead !== stat.size) throw new Error("Incomplete read");
    const type = imageType(path, buf);
    if (type) return { image: `data:${type};base64,${buf.toString("base64")}` };
    const unsupported = "The viewer supports UTF-8 text and PNG, JPEG, GIF, WebP or SVG images.";
    if (buf.includes(0)) throw new PreviewFileError(unsupported);
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf) };
    } catch {
      throw new PreviewFileError(unsupported);
    }
  } finally {
    await handle.close();
  }
}
