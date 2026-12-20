// Preview tabs belong to the current session. Only the file list comes from the
// transcript, so a history refresh cannot discard links opened from prose.
window.WindlineViewer = (() => {
  const create = () => ({ open: false, tabs: [], active: null, list: false });
  const imagePath = /\.(?:png|jpe?g|gif|webp|svg)$/i;
  const glyph = { web: "globe", image: "image", file: "file" };
  const objectIds = new WeakMap();
  let nextObjectId = 1;
  const objectId = (value) => {
    if (!value || typeof value !== "object") return 0;
    let id = objectIds.get(value);
    if (!id) objectIds.set(value, (id = nextObjectId++));
    return id;
  };
  const name = (tab) => tab.host || tab.ref.split(/[\\/]/).at(-1) || tab.ref;
  const address = (tab) => tab.line ? tab.ref + ":" + tab.line : tab.ref;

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

  function openTab(viewer, ref, web, line) {
    const kind = web ? "web" : imagePath.test(ref) ? "image" : "file";
    let host;
    if (web) {
      try {
        const url = new URL(ref);
        if (!["http:", "https:"].includes(url.protocol)) return;
        host = url.host;
      } catch {
        return;
      }
    } else if (!safePath(ref)) return;
    let tab = viewer.tabs.find((item) => item.kind === kind && item.ref === ref);
    if (!tab) {
      tab = { kind, ref, host };
      viewer.tabs.push(tab);
    }
    tab.line = kind === "file" && Number.isSafeInteger(line) && line > 0 ? line : undefined;
    if (tab.line) tab.mode = "source";
    return tab;
  }

  function signature(files, viewer) {
    const tabs = viewer.tabs.map((tab, index) => [
      index, objectId(tab), tab.kind, tab.ref, tab.mode || "", tab.line || 0, tab.version || 0,
      !!tab.loading, tab.size || "",
    ]);
    const active = viewer.active;
    const fileState = files.map((file) => [
      file.path, file.change?.add || 0, file.change?.del || 0, !!file.produced, objectId(file.lines),
    ]);
    return JSON.stringify([viewer.list ? 1 : 0, active ? objectId(active) : 0, tabs, fileState,
      active?.version || 0, active?.error || "", active?.image ? 1 : 0, active?.text == null ? "pending" : active.text.length,
    ]);
  }

  function render(files, viewer, sig = signature(files, viewer)) {
    const old = document.querySelector(".viewer");
    if (old?.getAttribute("data-sig") === "viewer:" + sig) return "";
    const { active, tabs, list } = viewer;
    const file = active && files.find((f) => f.path === active.ref);
    const lines = file?.lines;
    const source = active?.text;
    const diff = lines?.length && (active.mode !== "source" || source == null);
    const mode = diff ? "diff" : "source";
    const tabList = tabs.map((tab, index) => {
      const title = esc(name(tab));
      return `<button class="v-tab" data-k="tab:${esc(tab.ref)}" role="tab" aria-selected="${active === tab}"
        data-act="vtab" data-index="${index}" title="${esc(address(tab))}">
        ${icon(glyph[tab.kind])}<span class="nm">${title}</span>
        <span class="x" data-act="vclose" data-index="${index}" role="button" tabindex="-1" aria-label="Close ${title}">${icon("x")}</span>
      </button>`;
    }).join("");
    const all = list ? `<button class="v-tab list-tab" data-k="all" role="tab" aria-selected="${!active}" data-act="vtab">
      ${icon("files")}<span class="nm">All files</span></button>` : "";
    const head = active ? fileHeader(active, file, mode, lines?.length && source != null) : "";
    const body = active ? fileBody(active, source, diff ? lines : null)
      : `<ul class="flist">${files.filter(f => safePath(f.path)).map(fileRow).join("")}</ul>`;
    return `<div class="v-tabs">
      <div class="v-tablist" role="tablist" aria-label="Previews">${all}${tabList}</div>
      <button class="ibtn" data-act="vhide" aria-label="Close preview" title="Close preview (Esc)">${icon("x")}</button>
    </div>${head}
    <div class="v-body" data-mode="${mode}" data-k="vb:${active ? esc(active.ref) + ":" + mode : "all"}" tabindex="0"
      role="tabpanel" aria-label="${active ? esc(name(active)) : "All files"}">${body}</div>`;
  }

  function fileRow(file) {
    const change = file.change && (file.change.add || file.change.del)
      ? "+" + Number(file.change.add || 0) + (file.change.del ? " −" + Number(file.change.del) : "")
      : file.produced ? "changed" : "";
    return `<li><button type="button" data-open-file="${esc(file.path)}">
      ${icon(imagePath.test(file.path) ? "image" : "file-text")}<span class="p">${esc(file.path)}</span>
      <span class="d">${change}</span></button></li>`;
  }

  function fileHeader(tab, file, mode, canSwitch) {
    const ref = esc(tab.ref);
    const path = tab.host ? ref : esc(tab.ref.slice(0, -name(tab).length)) + "<b>" + esc(name(tab)) + "</b>";
    let meta = "";
    if (tab.kind === "file") {
      const lang = WindlineHighlight.language(tab.ref) || file?.lang || "Text";
      meta = `<span class="v-lang">${esc(lang)}</span>` + (tab.line && mode === "source" ? " · line " + tab.line : "");
    } else if (tab.size) meta = esc(tab.size);
    const switcher = canSwitch ? `<div class="seg" role="group" aria-label="View">
      <span class="seg-thumb" aria-hidden="true"></span>
      <button type="button" data-act="vmode" data-mode="diff" aria-pressed="${mode === "diff"}">Diff</button>
      <button type="button" data-act="vmode" data-mode="source" aria-pressed="${mode === "source"}">Source</button>
    </div>` : "";
    const open = tab.host ? `href="${ref}" target="_blank" rel="noopener noreferrer"`
      : `data-act="vopen" ${tab.text == null && !tab.image ? "disabled" : ""}`;
    const tag = tab.host ? "a" : "button";
    return `<div class="v-head" data-k="head:${esc(address(tab))}">
      <span class="v-addr" title="${ref}"><span class="p">${path}</span><span class="v-meta">${meta}</span></span>
      ${switcher}
      <button class="ibtn" data-act="copy" data-text="${esc(address(tab))}" title="Copy link" aria-label="Copy link">${icon("copy")}</button>
      <${tag} class="ibtn" ${open} title="Open in new window" aria-label="Open in new window">${icon("external-link")}</${tag}>
    </div>`;
  }

  function fileBody(tab, source, lines) {
    const ref = esc(tab.ref);
    if (tab.kind === "web") return `<div class="v-fallback">${icon("globe")}<strong>${esc(tab.host)}</strong>
      <p>${ref}</p><a class="btn" href="${ref}" target="_blank" rel="noopener noreferrer">Open in browser ${icon("external-link")}</a></div>`;
    if (tab.image) return `<div class="img"><img alt="${esc(name(tab))}" src="${esc(tab.image)}"></div>`;
    if (lines) return WindlineHighlight.fileCodeHtml(tab.ref, lines);
    if (source != null) return WindlineHighlight.renderSource(tab.ref, source, tab.line, tab);
    if (tab.error) return `<div class="v-fallback">${icon("file")}<strong>${esc(name(tab))}</strong><p>${esc(tab.error)}</p>
      <button class="btn" data-open-file="${ref}" data-line="${tab.line || ""}">Retry</button></div>`;
    return '<p class="v-empty" role="status">Loading…</p>';
  }

  function openWindow(tab) {
    // Keep even SVG in an image context. Never navigate to workspace markup.
    const blob = tab.image
      ? new Blob([`<!doctype html><meta charset="utf-8"><title>${esc(name(tab))}</title>
          <style>body{margin:0;display:grid;place-items:center;min-height:100vh}img{max-width:100%;max-height:100vh}</style>
          <img src="${esc(tab.image)}" alt="${esc(name(tab))}">`], { type: "text/html" })
      : new Blob([tab.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function markLinks(active, root) {
    for (const el of root.querySelectorAll("[data-open-file], [data-open-url]")) {
      const { openFile, openUrl, line } = el.dataset;
      if (active && (openUrl ?? openFile) === active.ref && (active.kind !== "file" || (+line || undefined) === active.line))
        el.setAttribute("aria-current", "true");
      else el.removeAttribute("aria-current");
    }
  }

  return Object.freeze({ create, openTab, signature, render, openWindow, markLinks });
})();
