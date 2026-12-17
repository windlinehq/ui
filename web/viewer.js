(() => {
  "use strict";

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

  const icon = (name) => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';

  function render(input, filesArg, stateArg) {
    let sessionId = "";
    let files = [];
    let viewer = {};
    if (input && typeof input === "object") {
      sessionId = String(input.sessionId ?? input.id ?? input.route?.id ?? "");
      files = Array.isArray(input.files) ? input.files : Array.isArray(filesArg) ? filesArg : [];
      viewer = input.viewer ?? input.state?.viewer ?? stateArg?.viewer ?? input.state ?? stateArg ?? {};
    } else {
      sessionId = String(input ?? "");
      files = Array.isArray(filesArg) ? filesArg : [];
      viewer = stateArg?.viewer ?? stateArg ?? {};
    }
    const safeFiles = files.filter((file) => file && safePath(file.path));
    const tabs = Array.isArray(viewer.tabs)
      ? viewer.tabs.filter((path) => safeFiles.some((file) => file.path === path))
      : [];
    const active = tabs.includes(viewer.active) ? viewer.active : "__files";
    const opened = tabs.map((path) => safeFiles.find((file) => file.path === path));
    const activeFile = active === "__files" ? undefined : safeFiles.find((file) => file.path === active);
    const tabHtml = opened
      .map((file) => {
        const path = esc(file.path);
        const name = esc(file.path.split("/").filter(Boolean).at(-1) || file.path);
        return (
          '<button class="v-tab" data-k="tab:' +
          path +
          '" data-fx="tab" role="tab" aria-selected="' +
          String(active === file.path) +
          '" data-act="vtab" data-path="' +
          path +
          '">' +
          '<span class="nm">' +
          name +
          "</span>" +
          '<span class="x" data-act="vclose" data-path="' +
          path +
          '" role="button" tabindex="-1" aria-label="Close ' +
          name +
          '">' +
          icon("x") +
          "</span></button>"
        );
      })
      .join("");

    let head = "";
    let body = "";

    if (!activeFile) {
      body = safeFiles.length
        ? '<ul class="flist">' + safeFiles.map(fileRow).join("") + "</ul>"
        : '<p class="v-empty">No files in this session.</p>';
    } else {
      head = fileHeader(activeFile, viewer);

      body = fileBody(activeFile, viewer);
    }

    return (
      '<div class="v-tabs">' +
      '<div class="v-tablist" role="tablist" aria-label="Open files"><span class="v-ind" aria-hidden="true"></span>' +
      '<button class="v-tab list-tab" data-k="tab:__files" role="tab" aria-selected="' +
      String(active === "__files") +
      '" data-act="vtab" data-path="__files">' +
      icon("files") +
      '<span class="nm">All files</span></button>' +
      tabHtml +
      '</div><button class="ibtn" data-act="vhide" aria-label="Close files" title="Close files (Esc)">' +
      icon("x") +
      "</button></div>" +
      head +
      '<div class="v-body fade" data-k="vb:' +
      esc(active) +
      ":" +
      esc(active === "__files" ? "" : (viewer.mode?.[active] ?? "")) +
      '" data-fx="swap" tabindex="0" role="tabpanel" aria-label="File contents">' +
      body +
      "</div>"
    );
  }

  function fileRow(file) {
    const path = esc(file.path);
    const name = file.path.split("/").filter(Boolean).at(-1) || file.path;
    const change =
      file.change && (file.change.add || file.change.del)
        ? "+" + Number(file.change.add || 0) + (file.change.del ? " −" + Number(file.change.del) : "")
        : file.produced
          ? "changed"
          : "";
    const kind = file.lang === "HTML" ? "code" : "file-text";
    return (
      '<li><button type="button" data-open-file="' +
      path +
      '">' +
      icon(kind) +
      '<span class="p">' +
      path +
      '</span><span class="d" aria-label="' +
      esc(change) +
      '">' +
      esc(change) +
      "</span></button></li>"
    );
  }

  function fileHeader(file, viewer) {
    const pathParts = file.path.split("/").filter(Boolean);
    const name = pathParts.pop() || file.path;
    const directory = pathParts.join("/");
    const lines = validDiffLines(file.lines);
    const source = sourceText(file);
    const canSwitch = Boolean(lines && source !== undefined);
    const mode = canSwitch
      ? viewer.mode?.[file.path] === "source"
        ? "source"
        : "diff"
      : source !== undefined
        ? "source"
        : "diff";
    const count = mode === "diff" && lines ? lines.filter((line) => line[0] !== "-").length : lineCount(source);
    const changes =
      file.change && (file.change.add || file.change.del)
        ? " · +" + Number(file.change.add || 0) + (file.change.del ? " −" + Number(file.change.del) : "")
        : "";
    const switcher = canSwitch
      ? '<div class="seg" role="group" aria-label="View">' +
        '<span class="seg-thumb" aria-hidden="true"></span>' +
        '<button type="button" data-act="vmode" data-mode="diff" aria-pressed="' +
        String(mode === "diff") +
        '">Diff</button><button type="button" data-act="vmode" data-mode="source" aria-pressed="' +
        String(mode === "source") +
        '">Source</button></div>'
      : "";
    return (
      '<div class="v-head"><div class="v-path" title="' +
      esc(file.path) +
      '"><bdi>' +
      (directory ? esc(directory) + "/" : "") +
      "<b>" +
      esc(name) +
      "</b></bdi></div>" +
      '<span class="v-meta">' +
      count +
      (count === 1 ? " line" : " lines") +
      " · " +
      esc(file.lang || "Text") +
      esc(changes) +
      "</span>" +
      switcher +
      "</div>"
    );
  }

  function fileBody(file, viewer) {
    const lines = validDiffLines(file.lines);
    const source = sourceText(file);
    const mode = viewer.mode?.[file.path] === "source" && source !== undefined ? "source" : "diff";
    if (mode === "source" && source !== undefined) {
      return renderSource(file.path, source);
    }
    if (lines) return fileCodeHtml(file.path, lines);
    if (source !== undefined) {
      return renderSource(file.path, source);
    }
    return '<p class="v-empty">Source is unavailable for this file.</p>';
  }

  function renderSource(name, source) {
    // Avoid creating hundreds of thousands of DOM rows for generated text.
    if (source.length > 150000 || source.split("\n", 5001).length > 5000)
      return '<pre class="v-plain">' + esc(source) + "</pre>";
    return fileCodeHtml(
      name,
      source.split(/\r?\n/).map((line) => ["", line]),
    );
  }

  function fileCodeHtml(name, lines) {
    let lineNumber = 0;
    const rows = lines
      .map((item) => {
        const kind = item[0] === "+" || item[0] === "-" ? item[0] : "";
        const number = kind === "-" ? "" : String(++lineNumber);
        const sign = kind === "+" ? "+" : kind === "-" ? "−" : "";
        const text = item[1] === "" ? " " : item[1];
        return (
          '<div class="l" data-d="' +
          kind +
          '"><span class="n">' +
          number +
          '</span><span class="g">' +
          sign +
          '</span><span class="s">' +
          esc(text) +
          "</span></div>"
        );
      })
      .join("");
    return '<div class="code" role="region" aria-label="' + esc(name) + ' source">' + rows + "</div>";
  }

  function validDiffLines(lines) {
    if (!Array.isArray(lines)) return undefined;
    const clean = lines.filter(
      (line) =>
        Array.isArray(line) &&
        (line[0] === "" || line[0] === "+" || line[0] === "-") &&
        typeof line[1] === "string",
    );
    return clean.length ? clean : undefined;
  }

  function sourceText(file) {
    for (const key of ["source", "text", "content", "html"]) {
      if (typeof file[key] === "string") return file[key];
    }
    return undefined;
  }

  function lineCount(source) {
    return source === undefined ? 0 : source.split(/\r?\n/).length;
  }

  function safePath(path) {
    if (typeof path !== "string") return false;
    const normalized = path.trim().replace(/\\/g, "/");
    return (
      normalized.length > 0 &&
      !normalized.includes("\0") &&
      !normalized.split("/").includes("..") &&
      !/^(?:https?:|data:|javascript:|file:)/i.test(normalized)
    );
  }

  function openFile(path, state) {
    if (!safePath(path) || !state || typeof state !== "object") return false;
    if (!state.viewer) state.viewer = { open: false, tabs: [], active: "__files", mode: {} };
    const viewer = state.viewer;
    if (!Array.isArray(viewer.tabs)) viewer.tabs = [];
    if (!viewer.tabs.includes(path)) viewer.tabs.push(path);
    viewer.active = path;
    viewer.open = true;
    return true;
  }

  window.WindlineViewer = Object.freeze({ render, fileCodeHtml, openFile });
})();
