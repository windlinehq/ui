import { constants } from "node:fs";
import { open, realpath, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { inside } from "./files";

const request = z.strictObject({ path: z.string().max(4_096).optional() });
const MAX_DIRECTORIES = 500;
const directoryCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export class DirectoryError extends Error {}

// Only the explicit folder-browsing grant enables the home-directory fallback.
// List names, never file contents. Keep symlink targets out of the listing.
export async function listProjectDirectories(input: unknown, allowed: readonly string[]) {
  const { path: requested } = request.parse(input);
  const roots = allowed.filter(isAbsolute).map(root => resolve(root));
  if (!roots.length) throw new DirectoryError("No project folders are configured.");
  const value = requested?.trim() || roots[0];
  const absolute = value === "~" ? homedir() : value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
  if (absolute.includes("\0") || !isAbsolute(absolute)) throw new DirectoryError("Enter an absolute folder path.");
  const path = resolve(absolute);
  const home = roots.find(root => inside(root, path));
  if (!home) throw new DirectoryError("Choose a folder inside a configured project root.");
  let entries: import("node:fs").Dirent[];
  try {
    // On Linux read through the verified descriptor, even if an ancestor is renamed.
    if (process.platform === "linux") {
      const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        const fd = "/proc/self/fd/" + handle.fd;
        if (await realpath(fd) !== path) throw new Error();
        entries = await readdir(fd, { withFileTypes: true });
      } finally {
        await handle.close();
      }
    } else {
      if (await realpath(path) !== path) throw new Error();
      entries = await readdir(path, { withFileTypes: true });
    }
  } catch {
    throw new DirectoryError("This folder is unavailable. Check its path and access permissions.");
  }
  const names = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith(".")).map(entry => entry.name);
  names.sort(directoryCollator.compare);
  return {
    path,
    parent: path === home ? null : dirname(path),
    home,
    roots: roots.map(path => ({ name: basename(path) || path, path })),
    dirs: names.slice(0, MAX_DIRECTORIES).map(name => ({ name, path: join(path, name) })),
    truncated: names.length > MAX_DIRECTORIES,
  };
}
