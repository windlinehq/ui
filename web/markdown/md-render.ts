// Adapted from valet-ui (d7a56fa), AGPL-3.0-only. Windline patches HTML strings
// into the transcript, so escape every text node and attribute at the boundary.
import { baseName, lineLabel } from "./file-ref";
import { type Block, type ListItem, parseMarkdown } from "./md-blocks";
import type { Inline } from "./md-inline";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (ch) => entities[ch]);

function renderFile({ ref, href, auto, children }: Extract<Inline, { type: "file" }>): string {
  const lines = lineLabel(ref);
  const title = escape(ref.path + lines);
  const label = auto ? escape(baseName(ref.path) + lines) : renderInlines(children);
  let attrs = `class="file-chip" data-open-file="${escape(ref.path)}"`;
  if (ref.line) attrs += ` data-line="${ref.line}"`;
  if (ref.end) attrs += ` data-end="${ref.end}"`;
  // Literal references and names like a.ts:12 must never become browser URL schemes.
  if (href && !/^[^/?#]*:/.test(href)) {
    return `<a href="${escape(href)}" ${attrs} title="${title}">${label}</a>`;
  }
  return `<button type="button" ${attrs} aria-label="Open ${title}" title="${title}">${label}</button>`;
}

function renderInlines(inlines: Inline[]): string {
  return inlines.map((inline) => {
    switch (inline.type) {
      case "text":
        return escape(inline.text);
      case "code":
        return `<code class="inline">${escape(inline.text)}</code>`;
      case "math":
        return renderMath(inline.text, inline.display);
      case "link": {
        const label = renderInlines(inline.children);
        const href = escape(inline.href);
        const title = inline.title ? ` title="${escape(inline.title)}"` : "";
        if (/^https?:\/\//i.test(inline.href)) {
          if (!URL.canParse(inline.href)) return label;
          return `<a href="${href}" data-open-url="${href}" rel="noopener noreferrer" target="_blank"${title}>${label}</a>`;
        }
        return `<a href="${href}"${title}>${label}</a>`;
      }
      case "file":
        return renderFile(inline);
      case "footnote":
        return `<sup>${inline.n}</sup>`;
      default:
        return `<${inline.type}>${renderInlines(inline.children)}</${inline.type}>`;
    }
  }).join("");
}

function renderItem({ checked, children }: ListItem): string {
  const [head, ...rest] = children;
  const body = head?.type === "p"
    ? renderInlines(head.children) + renderBlocks(rest)
    : renderBlocks(children);
  if (checked === null) return `<li>${body}</li>`;
  return `<li class="md-task"><input type="checkbox" disabled${checked ? " checked" : ""}>${body}</li>`;
}

function renderTable(block: Extract<Block, { type: "table" }>): string {
  function row(cells: Inline[][], tag: "td" | "th"): string {
    return "<tr>" + cells.map((cell, i) => {
      const align = block.align[i];
      const attr = align === "center" ? ' class="ta-c"' : align === "right" ? ' class="ta-r"' : "";
      return `<${tag}${attr}>${renderInlines(cell)}</${tag}>`;
    }).join("") + "</tr>";
  }
  const body = block.rows.map((cells) => row(cells, "td")).join("");
  return `<div class="md-table"><table><thead>${row(block.head, "th")}</thead><tbody>${body}</tbody></table></div>`;
}

const alerts = {
  note: ["Note", "circle-alert"],
  tip: ["Tip", "zap"],
  important: ["Important", "message-square"],
  warning: ["Warning", "triangle-alert"],
  caution: ["Caution", "hand"],
};

function renderMath(text: string, display: boolean): string {
  return `<wl-render data-kind="${display ? "display" : "inline"}">${escape(text)}</wl-render>`;
}

const copyButton = '<button type="button" class="ibtn sm code-copy" data-act="copy" aria-label="Copy code" title="Copy code">' +
  '<svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg></button>';

function blockSignature(html: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < html.length; i++) {
    const code = html.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ (code + i), 0x85ebca6b);
  }
  return `${html.length.toString(36)}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

function stampBlock(html: string): string {
  const end = html.indexOf(">");
  if (!html.startsWith("<") || end < 0) return html;
  return html.slice(0, end) + ` data-sig="${blockSignature(html)}"` + html.slice(end);
}

function renderBlocks(blocks: Block[], signatures = false): string {
  return blocks.map((block) => {
    const html = (() => {
      switch (block.type) {
      case "pre": {
        const source = escape(block.text);
        const lang = block.language && escape(block.language);
        const label = lang ? `<span class="code-language">${lang}</span>` : "";
        const body = lang && source && block.text.length <= 32000
          ? `<wl-render data-kind="code:${lang}">${source}</wl-render>` : source;
        return `<div class="code-block">${label}<pre><code>${body}</code></pre>${copyButton}</div>`;
      }
      case "math":
        return renderMath(block.text, true);
      case "alert": {
        const [title, icon] = alerts[block.kind];
        const heading = `<div class="md-alert-title"><svg class="icon" aria-hidden="true"><use href="#i-${icon}"/></svg>${title}</div>`;
        return `<aside class="md-alert md-${block.kind}">${heading}${renderBlocks(block.children)}</aside>`;
      }
      case "details":
        return `<details class="md-details"${block.open ? " open" : ""}><summary>${renderInlines(block.summary)}</summary>${renderBlocks(block.children)}</details>`;
      case "dl":
        return "<dl>" + block.entries.map(({ term, definitions }) =>
          `<dt>${renderInlines(term)}</dt>` + definitions.map(d => `<dd>${renderInlines(d)}</dd>`).join("")
        ).join("") + "</dl>";
      case "h":
        return `<h${block.level} class="md-h md-h${block.level}">${renderInlines(block.children)}</h${block.level}>`;
      case "ul":
      case "ol": {
        const start = block.type === "ol" && block.start !== 1 ? ` start="${block.start}"` : "";
        return `<${block.type}${start}>${block.items.map(renderItem).join("")}</${block.type}>`;
      }
      case "quote":
        return `<blockquote class="md-quote">${renderBlocks(block.children)}</blockquote>`;
      case "table":
        return renderTable(block);
      case "footnotes":
        return "<hr><ol>" + block.items.map((children) => renderItem({ checked: null, children })).join("") + "</ol>";
      case "hr":
        return "<hr>";
      case "p":
        return `<p>${renderInlines(block.children)}</p>`;
      }
      return "";
    })();
    return signatures ? stampBlock(html) : html;
  }).join("");
}

export function markdown(text: string): string {
  return renderBlocks(parseMarkdown(text, { emojiShortcodes: true }));
}

export function markdownStable(text: string): string {
  return renderBlocks(parseMarkdown(text, { emojiShortcodes: true }), true);
}

export interface MarkdownStreamCache {
  source: string;
  stableEnd: number;
  stableHtml: string;
}

export interface MarkdownStreamParts extends MarkdownStreamCache {
  tailHtml: string;
}

const STREAM_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const STREAM_DETAILS = /^ {0,3}<details(?: open)?>/i;
const STREAM_DETAILS_END = /<\/details>\s*$/i;
const STREAM_DISPLAY = /^ {0,3}(\$\$|\\\[)(.*)$/;
const STREAM_GLOBAL_DEF = /^ {0,3}\[(?:\^[^\]\s]+|[^\]\r\n]+)\]:/m;

function topLevelStreamLine(line: string): boolean {
  if (!line || /^\s/.test(line)) return false;
  return !/^(?:>|[-*+]\s|\d{1,9}[.)]\s)/.test(line);
}

function completedMarkdownPrefix(text: string): number {
  if (STREAM_GLOBAL_DEF.test(text)) return 0;
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.length + 1; }
  let stableEnd = 0;
  let fence: { ch: string; len: number } | null = null;
  let displayEnd: string | null = null;
  let details = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!line.trim() && !fence && !displayEnd && !details) {
      let next = i + 1;
      while (next < lines.length && !(lines[next] as string).trim()) next++;
      if (next < lines.length && topLevelStreamLine(lines[next] as string)) stableEnd = starts[next] as number;
    }

    if (fence) {
      const start = line.search(/[^ ]/);
      if (start >= 0 && start <= 3 && line[start] === fence.ch) {
        let end = start + 1;
        while (line[end] === fence.ch) end++;
        if (end - start >= fence.len && line.slice(end).trim() === "") fence = null;
      }
      continue;
    }
    const openedFence = STREAM_FENCE.exec(line);
    if (openedFence) {
      const marker = openedFence[1] as string;
      fence = { ch: marker[0] as string, len: marker.length };
      continue;
    }
    if (displayEnd) {
      if (line.trimEnd().endsWith(displayEnd)) displayEnd = null;
      continue;
    }
    const display = STREAM_DISPLAY.exec(line);
    if (display) {
      const end = display[1] === "$$" ? "$$" : "\\]";
      if (!line.slice(display[1].length).trimEnd().endsWith(end)) displayEnd = end;
      continue;
    }
    if (STREAM_DETAILS.test(line)) details++;
    if (details && STREAM_DETAILS_END.test(line)) details--;
  }
  return stableEnd;
}

/** Reparse only the unfinished markdown suffix while the source grows by appending text. */
export function markdownStream(text: string, previous?: MarkdownStreamCache): MarkdownStreamParts {
  const source = text.replace(/\r\n?/g, "\n");
  const hasGlobalDef = STREAM_GLOBAL_DEF.test(source);
  const stableEnd = hasGlobalDef ? 0 : completedMarkdownPrefix(source);
  const oldStableEnd = previous?.stableEnd || 0;
  const canAppend = previous !== undefined && source.startsWith(previous.source) && !hasGlobalDef && stableEnd >= oldStableEnd;
  const stableAppend = canAppend && stableEnd > oldStableEnd ? markdownStable(source.slice(oldStableEnd, stableEnd)) : "";
  const stableHtml = canAppend ? (previous?.stableHtml || "") + stableAppend : stableEnd ? markdownStable(source.slice(0, stableEnd)) : "";
  return {
    source,
    stableEnd,
    stableHtml,
    tailHtml: markdownStable(source.slice(stableEnd)),
  };
}
