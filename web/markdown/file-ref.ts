// Adapted from valet-ui (d7a56fa), AGPL-3.0-only.
export interface FileRef {
  path: string;
  line?: number;
  end?: number;
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const DRIVE = /^[A-Za-z]:[\\/]/;
/** `a.ts:12` looks like a scheme but is a bare file name with a line. */
const NAME_LINE = /^[^:/]+:\d+(?:[-:]\d+)?$/;
const HASH_LINES = /^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/;
const COLON_LINES = /:(\d+)(?:(?:-(\d+))|(?::\d+))?$/;

export function safePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim().replace(/\\/g, "/");
  if (!path || path.includes("\0") || /^(?:https?:|data:|javascript:|file:)/i.test(path)) return undefined;
  if (path.split("/").includes("..")) return undefined;
  return path;
}

function withLines(path: string, a: string | undefined, b: string | undefined): FileRef {
  const line = Number(a);
  const end = Number(b);
  if (!(line > 0)) return { path };
  return end > line ? { path, line, end } : { path, line };
}

/** Double-bracket references contain literal filenames, not URL-encoded destinations. */
export function fileRef(href: string, literal = false): FileRef | null {
  const raw = href.trim();
  if (!literal) {
    if (/^[?#]|&#|&(?:colon|Tab|NewLine);/i.test(raw)) return null;
    if (SCHEME.test(raw) && !DRIVE.test(raw) && !NAME_LINE.test(raw)) return null;
  }
  const hash = raw.indexOf("#");
  const lines = hash < 0 ? null : HASH_LINES.exec(raw.slice(hash + 1));
  let path: string;
  try {
    path = literal ? (lines ? raw.slice(0, hash) : raw) : decodeURIComponent(raw.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  const clean = safePath(path.replace(/^\.\//, ""));
  if (!clean || clean.startsWith("//") || /[\x00-\x1f\x7f]/.test(clean)) return null;
  if (lines) return withLines(clean, lines[1], lines[2]);
  const colon = COLON_LINES.exec(clean);
  if (colon && colon.index > 0) {
    const base = safePath(clean.slice(0, colon.index));
    return base ? withLines(base, colon[1], colon[2]) : null;
  }
  return { path: clean };
}

const LABEL_LINES = /:(\d+)(?:-(\d+))?$/;

/** A link whose destination has no lines takes them from a `:12` or `:12-20` ending its text. */
export function withLabelLines(ref: FileRef, label: string): FileRef {
  if (ref.line !== undefined) return ref;
  const m = LABEL_LINES.exec(label.trim().replace(/^`+|`+$/g, ""));
  return m === null ? ref : withLines(ref.path, m[1], m[2]);
}

export const baseName = (path: string): string =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path;

export const lineLabel = (ref: FileRef): string =>
  ref.line === undefined ? "" : ref.end === undefined ? `:${ref.line}` : `:${ref.line}-${ref.end}`;
