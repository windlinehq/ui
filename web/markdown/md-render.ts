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

function renderBlocks(blocks: Block[]): string {
  return blocks.map((block) => {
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
  }).join("");
}

export function markdown(text: string): string {
  return renderBlocks(parseMarkdown(text, { emojiShortcodes: true }));
}
