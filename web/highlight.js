(() => {
  "use strict";

  const languages = Object.freeze({
    ts: { grammar: "typescript", name: "TypeScript" },
    tsx: { grammar: "tsx", name: "TypeScript" },
    js: { grammar: "javascript", name: "JavaScript" },
    mjs: { grammar: "javascript", name: "JavaScript" },
    cjs: { grammar: "javascript", name: "JavaScript" },
    jsx: { grammar: "jsx", name: "JavaScript" },
    json: { grammar: "json", name: "JSON" },
    css: { grammar: "css", name: "CSS" },
    html: { grammar: "markup", name: "HTML" },
    htm: { grammar: "markup", name: "HTML" },
    md: { grammar: "markdown", name: "Markdown" },
    sh: { grammar: "bash", name: "Shell" },
    py: { grammar: "python", name: "Python" },
    go: { grammar: "go", name: "Go" },
    rs: { grammar: "rust", name: "Rust" },
    yaml: { grammar: "yaml", name: "YAML" },
    yml: { grammar: "yaml", name: "YAML" },
    toml: { grammar: "toml", name: "TOML" },
  });

  const dependencies = Object.freeze({
    javascript: ["markup", "clike"],
    typescript: ["javascript"],
    jsx: ["markup", "javascript"],
    tsx: ["jsx", "typescript"],
    css: ["markup"],
    markdown: ["markup", "yaml"],
    go: ["clike"],
  });
  // Resolve fence tags through the local allowlist, never through a URL from chat.
  const fences = new Map(Object.entries(languages).map(([ext, info]) => [ext, info.grammar]));
  for (const { grammar } of Object.values(languages)) fences.set(grammar, grammar);
  fences.set("shell", "bash");
  fences.set("zsh", "bash");
  fences.set("xml", "markup");

  async function highlightFence(tag, source) {
    const lang = fences.get(tag);
    if (!lang) return;
    await loadComponent(lang);
    return window.Prism.highlight(source, window.Prism.languages[lang], lang);
  }

  const componentPromises = new Map();
  const cache = new WeakMap();
  let corePromise;

  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );

  function language(path) {
    if (typeof path !== "string") return undefined;
    const filename = path.replace(/\\/g, "/").split("/").at(-1) || "";
    const dot = filename.lastIndexOf(".");
    if (dot < 0) return undefined;
    const ext = filename.slice(dot + 1).toLowerCase();
    return Object.hasOwn(languages, ext) ? languages[ext] : undefined;
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error("Could not load local syntax highlighter component."));
      };
      document.head.append(script);
    });
  }

  function loadCore() {
    if (window.Prism?.highlight && window.Prism.languages) return Promise.resolve();
    if (!corePromise) {
      window.Prism = window.Prism || {};
      window.Prism.manual = true;
      corePromise = loadScript("/prism/core.js").catch((error) => {
        corePromise = undefined;
        throw error;
      });
    }
    return corePromise;
  }

  async function loadComponent(name) {
    if (window.Prism?.languages?.[name]) return;
    if (componentPromises.has(name)) return componentPromises.get(name);
    const promise = (async () => {
      for (const dependency of dependencies[name] || []) await loadComponent(dependency);
      await loadCore();
      if (!window.Prism.languages[name]) await loadScript("/prism/components/" + name + ".js");
    })().catch((error) => {
      componentPromises.delete(name);
      throw error;
    });
    componentPromises.set(name, promise);
    return promise;
  }

  async function load(path) {
    const info = language(path);
    if (!info) return;
    await loadComponent(info.grammar);
    if (!window.Prism?.languages?.[info.grammar])
      throw new Error("The requested syntax language did not become available.");
  }

  // The tab and transcript diff objects own their cached rows. Closing a tab or
  // replacing a diff lets the browser reclaim the highlighted copy.
  function highlightedLines(path, source, diff, owner) {
    const lang = language(path)?.grammar;
    const grammar = lang && window.Prism?.languages?.[lang];
    const cached = cache.get(owner);
    if (cached && cached.grammar === grammar && cached.source === source) return cached.lines;
    const highlight = text => grammar ? window.Prism.highlight(text, grammar, lang) : esc(text);
    // Deleted and added rows are independent. An unmatched delimiter in one
    // version must not affect the syntax of the other.
    const lines = diff ? diff.map(row => highlight(row[1])) : balanceLines(highlight(source));
    if (owner) cache.set(owner, { grammar, source, lines });
    return lines;
  }

  // Prism returns a single HTML string. Reopen tokens at each line boundary so each row
  // stays valid HTML while multiline comments and template strings keep their highlighting.
  function balanceLines(html) {
    const open = [];
    return html.split("\n").map((line) => {
      const output = open.join("") + line;
      for (const match of line.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (match[0] === "</span>") open.pop();
        else open.push(match[0]);
      }
      return output + "</span>".repeat(open.length);
    });
  }

  function renderSource(path, source, lineNumber, tab) {
    // Avoid creating hundreds of thousands of DOM rows for generated text.
    if (source.length > 150000 || source.split("\n", 5001).length > 5000)
      return '<pre class="v-plain">' + esc(source) + "</pre>";
    const lines = highlightedLines(path, source.replace(/\r\n/g, "\n"), null, tab);
    return codeRows(path, lines, lineNumber);
  }

  function fileCodeHtml(path, diff, lineNumber) {
    return codeRows(path, highlightedLines(path, null, diff, diff), lineNumber, diff);
  }

  function codeRows(path, lines, lineNumber, diff) {
    let currentLine = 0;
    const rows = lines.map((html, index) => {
      const kind = diff?.[index][0] || "";
      const number = kind === "-" ? "" : ++currentLine;
      const sign = kind === "+" ? "+" : kind === "-" ? "−" : "";
      const active = number === lineNumber ? " hl" : "";
      return `<div class="l${active}" data-d="${esc(kind)}"><span class="n">${number}</span><span class="g">${sign}</span><span class="s">${html || " "}</span></div>`;
    });
    return `<div class="code" role="region" aria-label="${esc(path)} source">${rows.join("")}</div>`;
  }

  window.WindlineHighlight = Object.freeze({
    load,
    highlightFence,
    language: (path) => language(path)?.name,
    renderSource,
    fileCodeHtml,
  });
})();
