import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { relative, resolve, isAbsolute, sep } from "node:path";

export function inside(root: string, path: string) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

// Check the opened descriptor as well as the proposed path. A workspace
// checkout may swap a parent directory for a symlink between those calls.
export async function readText(roots: readonly string[], workspace: string, path: string) {
  if (process.platform !== "linux" || !roots.length || !isAbsolute(workspace)) throw new Error("Viewer disabled");
  const base = await realpath(workspace);
  if (!roots.some((root) => isAbsolute(root) && inside(resolve(root), base)))
    throw new Error("Outside permitted roots");
  const file = await realpath(resolve(base, path));
  if (!inside(base, file)) throw new Error("Outside workspace");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 1_048_576 ||
      (await realpath("/proc/self/fd/" + handle.fd)) !== file
    )
      throw new Error("File unavailable");
    const buf = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buf);
    if (buf.includes(0) || bytesRead !== stat.size) throw new Error("Cannot preview file");
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf) };
  } finally {
    await handle.close();
  }
}
