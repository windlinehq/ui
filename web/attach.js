// Windline attachments. Draft bytes stay in memory on this device. Sent messages keep SDK MessagePart
// metadata; historical bytes are retrieved only when a visible image needs a thumbnail, a preview is
// opened, or the user restores files into a draft.
//
// app.js owns rendering. This module keeps the draft lists, validates and reads files, builds the
// composer chips and the message strip, runs the preview, and frees object URLs nobody needs.
const WindlineAttach = (() => {
  const MAX_BYTES = 20 * 1024 * 1024;     // per composer upload
  const MAX_TOTAL = 50 * 1024 * 1024;     // per message
  const MAX_FILES = 10;                   // per message
  const TEXT_PREVIEW_BYTES = 1024 * 1024; // text previews read at most this much
  const SNIFF = 8000;
  const SAFE_IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;

  const blobs = new Map();  // blobId -> { file, url, kind, w, h, broken }
  const loading = new Map(); // blobId -> historical retrieval promise
  const autoTried = new Set(); // blobId + messageId pairs attempted by the lazy thumbnail loader
  const drafts = new Map(); // draft key (new session or a session id) -> items
  const notes = new Map();  // draft key -> message shown under the chips
  let hooks = { change() {}, announce() {}, toast() {}, referenced: () => new Set() };
  let seq = 0;
  const uid = (p) => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;

  // ---------- types ----------

  const EXT_MIME = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
    avif: "image/avif", heic: "image/heic", pdf: "application/pdf", zip: "application/zip", json: "application/json",
    md: "text/markdown", txt: "text/plain", csv: "text/csv", log: "text/plain", ts: "text/typescript", js: "text/javascript",
    html: "text/html", css: "text/css", yaml: "application/yaml", yml: "application/yaml", toml: "application/toml",
    mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav",
  };
  const TEXT_EXT = new Set(["txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonl", "ts", "tsx", "js", "jsx", "mjs", "cjs",
    "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "sh", "bash", "zsh", "fish", "sql",
    "html", "css", "scss", "xml", "yaml", "yml", "toml", "ini", "env", "diff", "patch", "gitignore", "dockerfile", "lock"]);
  const extOf = (name) => { const m = /\.([^./\\]+)$/.exec(name || ""); return m ? m[1].toLowerCase() : ""; };
  // Image formats, including SVG, stay in <img> elements; active formats never enter an HTML document.
  const isSafeImage = (mime) => SAFE_IMAGE_MIME.test(String(mime || "").split(";")[0].trim());
  function safeDownloadName(name) {
    const clean = String(name || "file").replace(/[\\/\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
    return clean || "file";
  }
  function canFetch(f) {
    const sid = f?.sessionId || f?.sid;
    const mid = f?.messageId || f?.mid;
    return !!(f && /^[a-f0-9]{64}$/.test(f.blobId || "") && typeof sid === "string" && sid.length > 0
      && typeof mid === "string" && mid.length > 0);
  }
  // Browsers label some source files by unrelated registrations (.ts as an MPEG transport stream); a known
  // text extension wins over those and over an empty or generic type.
  const GENERIC = /^(|application\/octet-stream|video\/mp2t|video\/vnd\.dlna\.mpeg-tts|video\/mpeg)$/;
  function mimeOf(file) {
    const ext = extOf(file.name);
    const type = (file.type || "").split(";")[0].trim().toLowerCase();
    if (GENERIC.test(type) && TEXT_EXT.has(ext)) return EXT_MIME[ext] || "text/plain";
    return type || (Object.hasOwn(EXT_MIME, ext) ? EXT_MIME[ext] : "application/octet-stream");
  }
  function kindOf(mime, name) {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("text/") || /\/(json|xml|yaml|x-yaml|toml|javascript|typescript|x-sh|x-ndjson)$/.test(mime) || /\+(json|xml)$/.test(mime) || TEXT_EXT.has(extOf(name))) return "text";
    if (mime === "application/pdf") return "pdf";
    if (/zip|tar|gzip|x-7z|rar|compressed/.test(mime)) return "archive";
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("video/")) return "video";
    return "binary";
  }
  const ICON = { image: "image", text: "file-text", pdf: "file-text", archive: "file", audio: "file", video: "file", binary: "file" };
  const badge = (m) => (extOf(m.name).slice(0, 4) || { image: "img", text: "txt", pdf: "pdf", archive: "zip", audio: "audio", video: "video" }[kindOf(m.mimeType, m.name)] || "file").toUpperCase();

  function size(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    const mb = n / 1024 / 1024;
    return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  }
  // A long name keeps its ending: the stem ellipsizes and the last few characters plus the extension stay put.
  function nameHtml(name) {
    name = String(name || "file");
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot) : "";
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const keep = stem.length > 14 ? 5 : 0;
    return `<span class="att-stem">${esc(stem.slice(0, stem.length - keep))}</span><span class="att-tail">${esc(stem.slice(stem.length - keep) + ext)}</span>`;
  }
  const meta = (m, b = blobs.get(m.blobId)) =>
    [badge(m), b && b.w ? `${b.w}×${b.h}` : "", size(m.sizeBytes)].filter(Boolean).join(" · ");

  // ---------- drafts ----------

  const list = (key) => drafts.get(key) || [];
  const note = (key) => notes.get(key) || "";
  const busy = (key) => list(key).some((it) => it.state === "reading");
  const has = (key) => list(key).length > 0;
  function set(key, items) { if (items.length) drafts.set(key, items); else drafts.delete(key); }

  function stamp() { const d = new Date(); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("."); }
  // Clipboard images arrive as "image.png" (or nameless); give them a name you can tell apart.
  function pastedName(file, i, n) {
    const ext = extOf(file.name) || (mimeOf(file).split("/")[1] || "png").replace("jpeg", "jpg").replace("svg+xml", "svg");
    return `Pasted image ${stamp()}${n > 1 ? ` (${i + 1})` : ""}.${ext}`;
  }

  function limitReason(count, total, bytes) {
    if (count >= MAX_FILES) return `limit ${MAX_FILES}`;
    if (!bytes) return "empty";
    if (bytes > MAX_BYTES) return `over ${size(MAX_BYTES)}`;
    if (total + bytes > MAX_TOTAL) return `message over ${size(MAX_TOTAL)}`;
  }

  /** Adds files to a draft. `source` is "picker", "paste" or "drop". Returns the number added. */
  function add(key, files, source = "picker") {
    const items = list(key).slice();
    const problems = [];
    let total = items.reduce((t, it) => t + it.sizeBytes, 0);
    let added = 0;
    const pastedImages = source === "paste" ? files.filter((f) => mimeOf(f).startsWith("image/") && (!f.name || /^image\.\w+$/i.test(f.name))) : [];
    for (let file of files) {
      if (pastedImages.includes(file)) file = new File([file], pastedName(file, pastedImages.indexOf(file), pastedImages.length), { type: mimeOf(file), lastModified: Date.now() });
      const name = file.name || "Untitled";
      const why = limitReason(items.length, total, file.size);
      if (why) { problems.push({ name, why }); continue; }
      if (items.some((it) => { const b = blobs.get(it.blobId); return b && b.file.name === file.name && b.file.size === file.size && b.file.lastModified === file.lastModified; })) {
        problems.push({ name, why: "already attached" }); continue;
      }
      const mimeType = mimeOf(file);
      const kind = kindOf(mimeType, name);
      const blobId = uid("blob");
      const url = isSafeImage(mimeType) ? URL.createObjectURL(new Blob([file], { type: mimeType })) : null;
      blobs.set(blobId, { file, url, kind, w: 0, h: 0, broken: false });
      const it = { id: uid("att"), blobId, name, mimeType, sizeBytes: file.size, state: kind === "image" && url ? "reading" : "ready" };
      items.push(it);
      total += file.size;
      added++;
      if (kind === "image" && url) decode(key, it);
    }
    set(key, items);
    notes.set(key, describe(problems));
    if (!notes.get(key)) notes.delete(key);
    if (added) hooks.announce(`${added === 1 ? items[items.length - 1].name : added + " files"} attached`);
    else if (problems.length) hooks.announce(notes.get(key));
    hooks.change();
    return added;
  }

  // One line that says what was skipped and why, grouped so ten oversized files don't make ten sentences.
  function describe(problems) {
    if (!problems.length) return "";
    const why = {
      empty: (n) => `${n} ${n.includes(",") ? "are" : "is"} empty`,
      "already attached": (n) => `${n} ${n.includes(",") ? "are" : "is"} already attached`,
    };
    const groups = new Map();
    for (const p of problems) groups.set(p.why, [...(groups.get(p.why) || []), p.name]);
    const parts = [];
    for (const [reason, names] of groups) {
      const who = names.length > 2 ? `${names.length} files` : names.join(", ");
      if (why[reason]) parts.push(why[reason](who));
      else if (reason.startsWith("limit")) parts.push(`${who} not added: up to ${MAX_FILES} files per message`);
      else if (reason.startsWith("message")) parts.push(`${who} not added: a message can carry ${size(MAX_TOTAL)} in all`);
      else parts.push(`${who} ${names.length > 2 ? "are" : "is"} over the ${size(MAX_BYTES)} limit`);
    }
    return parts.join(". ") + ".";
  }

  // Images are decoded locally for their size and to catch files a browser can't show (HEIC, corrupt data).
  function decode(key, it) {
    const b = blobs.get(it.blobId);
    const img = new Image();
    const done = (ok) => {
      if (ok) { b.w = img.naturalWidth; b.h = img.naturalHeight; }
      else b.broken = true;
      it.state = "ready";
      hooks.change();
    };
    img.onload = () => done(img.naturalWidth > 0);
    img.onerror = () => done(false);
    img.src = b.url;
  }

  function remove(key, id) {
    const items = list(key);
    const it = items.find((x) => x.id === id);
    if (!it) return;
    set(key, items.filter((x) => x.id !== id));
    notes.delete(key);
    hooks.announce(`Removed ${it.name}`);
    gc();
    hooks.change();
  }

  /** Empties a draft and returns its files as message parts (MessagePart "file" metadata). */
  function take(key) {
    const items = list(key).filter((it) => it.state === "ready");
    drafts.delete(key);
    notes.delete(key);
    return items.map(({ blobId, name, mimeType, sizeBytes }) => ({ type: "file", blobId, name, mimeType, sizeBytes }));
  }
  /** Moves a draft's attachments to another key (the new-session draft becoming a session). */
  function move(from, to) {
    if (!drafts.has(from)) return;
    set(to, [...list(to), ...list(from)]);
    drafts.delete(from);
    notes.delete(from);
  }
  // A reply file can use the entire message budget. Uploads keep their own per-file limit.
  function normalizeBase64(data) {
    if (typeof data !== "string" || data.length > Math.ceil(MAX_TOTAL / 3) * 4 || data.length % 4 !== 0
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
    try {
      const raw = atob(data);
      if (raw.length > MAX_TOTAL) return null;
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return bytes;
    } catch { return null; }
  }
  function decodeImage(file, entry) {
    if (!entry.url) return Promise.resolve();
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { entry.w = img.naturalWidth; entry.h = img.naturalHeight; resolve(); };
      img.onerror = () => { entry.broken = true; resolve(); };
      img.src = entry.url;
    });
  }
  /** Fetches historical bytes through the message-scoped API. The returned content is never rendered as markup. */
  function loadHistorical(f, retry = false) {
    if (blobs.has(f.blobId)) return Promise.resolve(blobs.get(f.blobId));
    if (!canFetch(f) || typeof api !== "function") return Promise.resolve(null);
    if (retry) autoTried.delete(`${f.blobId}:${f.messageId || f.mid}`);
    if (loading.has(f.blobId)) return loading.get(f.blobId);
    const request = (async () => {
      try {
        const result = await api("getMessageFile", {
          sessionId: f.sessionId || f.sid,
          messageId: f.messageId || f.mid,
          blobId: f.blobId,
        });
        if (!result || typeof result.data !== "string" || typeof result.mimeType !== "string") return null;
        const bytes = normalizeBase64(result.data);
        if (!bytes || (Number.isFinite(f.sizeBytes) && bytes.byteLength !== f.sizeBytes)) return null;
        const mimeType = String(f.mimeType || result.mimeType).split(";")[0].trim().toLowerCase();
        const name = String(f.name || result.name || "file");
        const file = new File([bytes], safeDownloadName(name), { type: mimeType, lastModified: 0 });
        const kind = kindOf(mimeType, name);
        const url = isSafeImage(mimeType) ? URL.createObjectURL(new Blob([bytes], { type: mimeType })) : null;
        const entry = { file, url, kind, w: 0, h: 0, broken: false };
        blobs.set(f.blobId, entry);
        await decodeImage(file, entry);
        for (const card of document.querySelectorAll("[data-att-blob]")) {
          if (card.dataset.attBlob === f.blobId) updateHistoricalCard(card, historicalFromCard(card), entry);
        }
        return entry;
      } catch { return null; }
      finally { loading.delete(f.blobId); }
    })();
    loading.set(f.blobId, request);
    return request;
  }
  /** Puts a sent message's files back into a draft, loading historical bytes on demand. Returns unavailable or skipped count. */
  async function restore(key, files = []) {
    const items = list(key).slice();
    let missing = 0;
    let total = items.reduce((sum, it) => sum + it.sizeBytes, 0);
    const skipped = [];
    for (const f of files) {
      if (items.some((it) => it.blobId === f.blobId)) continue;
      const displayName = f.name || "file";
      const why = limitReason(items.length, total, f.sizeBytes);
      if (why) { skipped.push({ name: displayName, why }); continue; }
      if (!blobs.has(f.blobId)) await loadHistorical(f);
      const restored = blobs.get(f.blobId);
      if (!restored) { missing++; continue; }
      total += f.sizeBytes;
      items.push({ id: uid("att"), blobId: f.blobId, name: f.name || restored.file.name || displayName, mimeType: f.mimeType || restored.file.type, sizeBytes: f.sizeBytes, state: "ready" });
    }
    set(key, items);
    const unavailable = missing ? `${missing === 1 ? "1 file couldn't" : missing + " files couldn't"} be loaded, so ${missing === 1 ? "it wasn't" : "they weren't"} added back.` : "";
    const note = [unavailable, describe(skipped)].filter(Boolean).join(" ");
    if (note) notes.set(key, note);
    else notes.delete(key);
    hooks.change();
    return missing + skipped.length;
  }
  function drop(key) { drafts.delete(key); notes.delete(key); gc(); }
  const clear = drop;

  // Frees every object URL that no draft and no message points at any more.
  function gc() {
    const keep = hooks.referenced() || new Set();
    for (const items of drafts.values()) for (const it of items) keep.add(it.blobId);
    if (peek) for (const f of peek.files) keep.add(f.blobId);
    for (const [id, b] of blobs) {
      if (keep.has(id)) continue;
      if (b.url) URL.revokeObjectURL(b.url);
      blobs.delete(id);
    }
  }
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    for (const b of blobs.values()) if (b.url) URL.revokeObjectURL(b.url);
    if (peek?.tempUrl) URL.revokeObjectURL(peek.tempUrl);
    imageObserver?.disconnect();
  });

  // ---------- the wire shape ----------

  // agent@1 SendMessagePart[] carries base64 file data. Encode only at the send boundary, in memory.
  function encode(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
      r.onerror = () => reject(r.error || new Error("Couldn't read the file"));
      r.readAsDataURL(file);
    });
  }
  async function toParts(text, files) {
    const parts = text ? [{ type: "text", text }] : [];
    for (const f of files) {
      const b = blobs.get(f.blobId) || await loadHistorical(f);
      if (!b) throw new Error(`${f.name || "This file"} couldn't be loaded`);
      parts.push({ type: "file", data: await encode(b.file), mimeType: f.mimeType, ...(f.name ? { name: f.name } : {}) });
    }
    return parts;
  }

  // ---------- markup ----------

  function thumb(m, cls) {
    const b = blobs.get(m.blobId);
    if (b && b.url && b.kind === "image" && !b.broken) return `<img class="${cls}" src="${b.url}" alt="" decoding="async" draggable="false">`;
    return `<span class="${cls} att-badge" data-kind="${kindOf(m.mimeType, m.name)}">${esc(badge(m))}</span>`;
  }

  /** The composer's chip row and its note. Empty string when there's nothing to show. */
  function composerHtml(key) {
    const items = list(key);
    const msg = note(key);
    const chips = items.map((it, i) => {
      const reading = it.state === "reading";
      const b = blobs.get(it.blobId);
      const desc = reading ? "Reading…" : b && b.broken ? `${badge(it)} · ${size(it.sizeBytes)} · No preview` : meta(it);
      return `<div class="att" role="listitem" data-k="a:${it.id}" data-fx="tab" data-state="${it.state}">`
        + `<button type="button" class="att-open" data-act="att-open" data-id="${it.id}" aria-label="${esc(`${it.name}, ${reading ? "reading" : meta(it)}. Open preview`)}" title="${esc(it.name)}" ${reading ? 'aria-disabled="true"' : ""}>`
        + `<span class="att-lead">${thumb(it, "att-thumb")}${reading ? `<span class="att-spin">${icon("loader", "spin")}</span>` : ""}</span>`
        + `<span class="att-txt"><span class="att-name">${nameHtml(it.name)}</span><span class="att-meta">${esc(desc)}</span></span></button>`
        + `<button type="button" class="att-x" data-act="att-remove" data-id="${it.id}" aria-label="Remove ${esc(it.name)}" title="Remove">${icon("x")}</button>`
        + `</div>`;
    }).join("");
    return (items.length ? `<div class="att-row" data-k="att-row" data-fx="fold" role="list" aria-label="${items.length === 1 ? "1 attachment" : items.length + " attachments"}"><div class="att-scroll">${chips}</div></div>` : "")
      + (msg ? `<p class="att-note" data-k="att-note:${esc(msg)}" data-fx="fold">${icon("circle-alert")}<span>${esc(msg)}</span></p>` : "");
  }

  // Every file is a square card in one deck, in the order it was attached: images show themselves, other
  // files their type and name. Previews step through the same order.
  const showsAsImage = (f) => { const b = blobs.get(f.blobId); return isSafeImage(f.mimeType) && !(b && b.broken); };
  const displayOrder = (files = []) => files.slice();
  function messageHtml(files, sid, turn) {
    if (!files || !files.length) return "";
    const cards = files.map((f, i) => {
      const b = blobs.get(f.blobId);
      const image = showsAsImage(f);
      const name = f.name || "file";
      const label = `${name}, ${b ? meta(f) : size(f.sizeBytes || 0)}. Open preview`;
      const face = image
        ? (b && b.url && !b.broken ? `<img src="${b.url}" alt="" decoding="async" draggable="false">` : `<span class="p-gone">${icon("image")}</span>`)
        : `<span class="p-file"><span class="p-file-type">${esc(badge(f))}</span><span class="p-file-name">${esc(name)}</span></span>`;
      return `<button type="button" class="p-card${image ? "" : " is-file"}" style="--i:${i}" data-act="att-peek" data-sid="${esc(sid)}" data-turn="${turn}" data-i="${i}"${image ? hydrationAttrs(f, sid) : ""} aria-label="${esc(label)}" title="${esc(name)}">${face}</button>`;
    });
    const single = files.length === 1 && showsAsImage(files[0]) && !!blobs.get(files[0].blobId)?.url;
    return `<div class="p-files" data-k="files" role="group" aria-label="${files.length === 1 ? "1 attachment" : files.length + " attachments"}">`
      + `<div class="p-deck${single ? " single" : ""}" style="--n:${files.length}">${cards.join("")}</div></div>`;
  }

  function hydrationAttrs(f, sid) {
    const fileSid = f.sessionId || sid;
    if (blobs.has(f.blobId) || !canFetch({ ...f, sessionId: fileSid })) return "";
    return ` data-att-hydrate="" data-att-blob="${esc(f.blobId)}" data-att-sid="${esc(fileSid)}" data-att-message="${esc(f.messageId)}" data-att-name="${esc(f.name || "file")}" data-att-mime="${esc(f.mimeType)}" data-att-size="${Number(f.sizeBytes) || 0}"`;
  }

  function replyHtml(files, sid, turn) {
    if (!files?.length) return "";
    const rows = files.map((f, i) => {
      const name = esc(f.name || "file");
      const attrs = `data-reply data-sid="${esc(sid)}" data-turn="${turn}" data-i="${i}"`;
      const image = showsAsImage(f) ? `<button type="button" class="reply-image" data-act="att-peek" ${attrs} aria-label="Preview ${name}"${hydrationAttrs(f, sid)}>${thumb(f, "att-thumb")}</button>` : "";
      return `<div class="reply-file" data-k="out:${esc(f.messageId)}:${i}">
        ${image}
        <div class="att">
          <button type="button" class="att-open" data-act="att-peek" ${attrs} title="${name}" aria-label="Open ${name}">
            ${image ? "" : thumb(f, "att-thumb")}
            <span class="att-txt"><span class="att-name">${nameHtml(f.name)}</span><span class="att-meta">${image ? esc(meta(f)) : size(f.sizeBytes)}</span></span>
          </button>
          <button type="button" class="ibtn" data-act="att-save" ${attrs} aria-label="Download ${name}" title="Download">${icon("download")}</button>
        </div>
      </div>`;
    });
    return `<div class="reply-files" data-k="reply-files" role="group" aria-label="Reply attachments">${rows.join("")}</div>`;
  }

  async function download(f, button) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const entry = await loadHistorical(f, true);
      if (!entry) return hooks.toast("Couldn’t load this file. Try again.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([entry.file], { type: "application/octet-stream" }));
      link.download = safeDownloadName(f.name);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } finally {
      button.disabled = false;
    }
  }

  let imageObserver = null;
  function historicalFromCard(el) {
    return {
      blobId: el.dataset.attBlob,
      sessionId: el.dataset.attSid,
      messageId: el.dataset.attMessage,
      name: el.dataset.attName,
      mimeType: el.dataset.attMime,
      sizeBytes: Number(el.dataset.attSize),
    };
  }
  function updateHistoricalCard(el, f, entry) {
    if (!el.isConnected) return;
    el.removeAttribute("data-att-hydrate");
    if (!entry || !entry.url || entry.broken) return;
    el.innerHTML = `<img src="${entry.url}" alt="" decoding="async" draggable="false">`;
    el.setAttribute("aria-label", `${f.name}, ${meta(f, entry)}. Open preview`);
    el.closest(".p-deck")?.classList.toggle("single", el.closest(".p-deck")?.querySelectorAll(".p-card").length === 1);
  }
  /** Called by the parent after each render. Fetches image bytes only as their message cards approach view. */
  function after() {
    const cards = document.querySelectorAll("[data-att-hydrate]");
    if (!cards.length) return;
    if (!imageObserver && "IntersectionObserver" in window) {
      imageObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          imageObserver.unobserve(el);
          const f = historicalFromCard(el);
          const key = `${f.blobId}:${f.messageId}`;
          if (autoTried.has(key)) continue;
          autoTried.add(key);
          void loadHistorical(f).then((result) => updateHistoricalCard(el, f, result));
        }
      }, { rootMargin: "160px" });
    }
    for (const card of cards) {
      const f = historicalFromCard(card);
      if (!canFetch(f) || autoTried.has(`${f.blobId}:${f.messageId}`)) { card.removeAttribute("data-att-hydrate"); continue; }
      if (imageObserver) imageObserver.observe(card);
      else {
        const r = card.getBoundingClientRect();
        if (r.bottom >= 0 && r.top <= innerHeight) {
          autoTried.add(`${f.blobId}:${f.messageId}`);
          void loadHistorical(f).then((result) => updateHistoricalCard(card, f, result));
        }
      }
    }
  }

  // ---------- picker, paste, drop ----------

  const pickers = {};
  function picker(kind, onFiles) {
    let input = pickers[kind];
    if (!input) {
      input = pickers[kind] = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
      if (kind === "image") input.accept = "image/*";
      input.setAttribute("aria-hidden", "true");
      input.tabIndex = -1;
      document.body.append(input);
    }
    input.onchange = () => { const files = [...(input.files || [])]; input.value = ""; if (files.length) onFiles(files); };
    input.click();
  }

  const dragHasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  // A dropped folder shows up as a zero-type File the browser can't read; entries tell us which are folders.
  function droppedFiles(dt) {
    const items = [...(dt.items || [])].filter((i) => i.kind === "file");
    const folders = [];
    const files = [];
    if (items.length && items[0].webkitGetAsEntry) {
      for (const i of items) {
        const entry = i.webkitGetAsEntry();
        const f = i.getAsFile();
        if (entry && entry.isDirectory) folders.push(entry.name);
        else if (f) files.push(f);
      }
    } else files.push(...(dt.files || []));
    return { files, folders };
  }

  /** Makes `zone` accept dropped files; `active()` says whether it can take them right now. */
  function dropZone(zone, active, onDrop) {
    let depth = 0;
    const show = (on) => { if (!on) depth = 0; zone.classList.toggle("is-drop", on); };
    zone.addEventListener("dragenter", (e) => { if (!dragHasFiles(e) || !active()) return; e.preventDefault(); depth++; show(true); });
    zone.addEventListener("dragover", (e) => { if (!dragHasFiles(e) || !active()) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    zone.addEventListener("dragleave", (e) => { if (!dragHasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) show(false); });
    zone.addEventListener("drop", (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      show(false);
      if (!active()) return;
      onDrop(droppedFiles(e.dataTransfer));
    });
    window.addEventListener("dragend", () => show(false));
    window.addEventListener("blur", () => show(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && zone.classList.contains("is-drop")) show(false); });
  }
  // A file dropped anywhere else must not navigate the tab away (and lose every draft).
  window.addEventListener("dragover", (e) => { if (dragHasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } });
  window.addEventListener("drop", (e) => { if (dragHasFiles(e)) { e.preventDefault(); hooks.toast("Drop files on the conversation to attach them"); } });

  // ---------- preview ----------

  let peek = null; // { el, scrim, files, index, trigger, editable, key }

  function openPeek({ files, index, trigger, key = null }) {
    closePeek(false);
    const scrim = document.createElement("div");
    scrim.className = "scrim peek-scrim";
    const el = document.createElement("div");
    el.className = "peek";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "peek-h");
    document.body.append(scrim, el);
    peek = { el, scrim, files, index, trigger, key, token: 0 };
    scrim.addEventListener("click", () => closePeek());
    el.addEventListener("click", onPeekClick);
    el.addEventListener("keydown", onPeekKey);
    swipe(el);
    paint();
  }

  function paint() {
    const p = peek;
    if (!p) return;
    const f = p.files[p.index];
    const b = blobs.get(f.blobId);
    const kind = b ? (b.kind === "image" && (!b.url || b.broken) ? "binary" : b.kind) : p.loadError ? "load-error" : canFetch(f) ? "loading" : "gone";
    const many = p.files.length > 1;
    const token = ++p.token;
    if (p.tempUrl) { URL.revokeObjectURL(p.tempUrl); p.tempUrl = null; }
    p.el.dataset.kind = kind;
    p.el.innerHTML = `
      <div class="peek-bar">
        <span class="peek-lead">${thumb(f, "peek-badge")}</span>
        <div class="peek-title"><h2 id="peek-h">${nameHtml(f.name || "file")}</h2><span class="peek-meta">${esc(b ? meta(f) : size(f.sizeBytes || 0))}</span></div>
        ${many ? `<span class="peek-count" aria-live="polite">${p.index + 1} of ${p.files.length}</span>` : ""}
        ${p.key !== null ? `<button type="button" class="ibtn" data-peek="remove" aria-label="Remove ${esc(f.name || "file")}" title="Remove from message">${icon("trash-2")}</button>` : ""}
        ${b ? `<a class="ibtn" data-peek="save" href="" rel="noopener noreferrer" download="${esc(safeDownloadName(f.name))}" aria-label="Save a copy of ${esc(f.name || "file")}" title="Save a copy">${icon("download")}</a>` : ""}
        <button type="button" class="ibtn" data-peek="close" aria-label="Close preview" title="Close (Esc)">${icon("x")}</button>
      </div>
      <div class="peek-body" tabindex="-1">${body(f, b, kind)}</div>
      ${many ? `<button type="button" class="peek-nav prev" data-peek="prev" aria-label="Previous file">${icon("chevron-left")}</button><button type="button" class="peek-nav next" data-peek="next" aria-label="Next file">${icon("chevron-right")}</button>` : ""}`;
    const save = p.el.querySelector("[data-peek=save]");
    if (save) {
      const u = URL.createObjectURL(new Blob([b.file], { type: "application/octet-stream" }));
      save.href = u;
      p.tempUrl = u;
    }
    if (!b && kind === "loading" && !p.loading) {
      p.loading = true;
      const idx = p.index;
      void loadHistorical(f).then((result) => {
        if (peek !== p || p.index !== idx || p.files[idx] !== f) { gc(); return; }
        p.loading = false;
        p.loadError = !result;
        paint();
      });
    }
    if (kind === "text") readText(b.file).then((r) => {
      if (!peek || peek.token !== token) return;
      const pre = p.el.querySelector(".peek-text");
      if (!r.binary && pre) { pre.textContent = r.text; pre.classList.remove("is-loading"); pre.style.touchAction=pre.scrollHeight>pre.clientHeight ? "pan-y pinch-zoom" : "pinch-zoom"; if (r.cut) pre.insertAdjacentHTML("afterend", `<p class="peek-cut">Showing the first ${size(TEXT_PREVIEW_BYTES)}.</p>`); }
      else { p.el.dataset.kind = "binary"; p.el.querySelector(".peek-body").innerHTML = info(f, "This looks like a binary file, so there's no text to show."); }
    }, () => { if (peek && peek.token === token) { p.el.dataset.kind = "binary"; p.el.querySelector(".peek-body").innerHTML = info(f, "Couldn't read this file."); } });
    (p.el.querySelector("[data-peek=close]")).focus({ preventScroll: true });
  }
  function body(f, b, kind) {
    if (kind === "loading") return `<div class="peek-info"><p>Loading file…</p></div>`;
    if (kind === "load-error") return `<div class="peek-info">${thumb({ ...f, blobId: "" }, "peek-big")}<p class="peek-info-name">${esc(f.name || "file")}</p><p>Couldn't load this file.</p><button type="button" class="btn" data-peek="retry">Try again</button></div>`;
    if (kind === "gone") return info(f, "This file isn't available in this session.");
    if (kind === "image") return `<img class="peek-img" src="${b.url}" alt="${esc(f.name || "file")}" draggable="false">`;
    if (kind === "text") return `<pre class="peek-text is-loading" aria-label="Contents of ${esc(f.name || "file")}">Reading…</pre>`;
    const why = b.kind === "image" ? "This browser can't show this image." : kind === "pdf" ? "Save a copy to open this PDF." : "No preview for this type of file.";
    return info(f, `${why} ${peek.key !== null ? "It will still be sent as a file." : "Save a copy to open it elsewhere."}`);
  }
  const info = (f, text) => `<div class="peek-info">${thumb({ ...f, blobId: "" }, "peek-big")}<p class="peek-info-name">${esc(f.name || "file")}</p><p>${esc(text)}</p></div>`;

  async function readText(file) {
    const cut = file.size > TEXT_PREVIEW_BYTES;
    const buf = new Uint8Array(await file.slice(0, TEXT_PREVIEW_BYTES).arrayBuffer());
    if (buf.subarray(0, SNIFF).includes(0)) return { binary: true };
    return { text: new TextDecoder().decode(buf), cut };
  }

  function step(d) {
    if (!peek || peek.files.length < 2) return;
    peek.index = (peek.index + d + peek.files.length) % peek.files.length;
    peek.loading = false; peek.loadError = false;
    if (peek.tempUrl) { URL.revokeObjectURL(peek.tempUrl); peek.tempUrl = null; }
    paint();
    const img = peek.el.querySelector(".peek-body");
    if (img && !Motion.reduced()) img.animate([{ opacity: 0, transform: `translate3d(${d * 14}px,0,0)` }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(.22, 1, .36, 1)" });
  }
  function onPeekClick(e) {
    const a = e.target.closest("[data-peek]")?.dataset.peek;
    if (a === "close") closePeek();
    else if (a === "prev") step(-1);
    else if (a === "next") step(1);
    else if (a === "retry") { peek.loadError = false; peek.loading = false; paint(); }
    else if (a === "remove") {
      const f = peek.files[peek.index];
      const it = list(peek.key).find((x) => x.blobId === f.blobId);
      const key = peek.key;
      peek.files = peek.files.filter((x) => x !== f);
      if (!peek.files.length) closePeek(false);
      else { peek.index = Math.min(peek.index, peek.files.length - 1); paint(); }
      if (it) remove(key, it.id);
      if (!peek) document.querySelector("#input")?.focus();
    } else if (e.target === peek.el.querySelector(".peek-body")) closePeek();
  }
  function onPeekKey(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePeek(); }
    else if (e.key === "ArrowLeft" && !e.target.closest("pre")) { e.preventDefault(); step(-1); }
    else if (e.key === "ArrowRight" && !e.target.closest("pre")) { e.preventDefault(); step(1); }
    else if (e.key === "Tab") {
      const f = [...peek.el.querySelectorAll("button, a[href], .peek-text")];
      if (!f.length) return;
      if (f.includes(peek.el.querySelector(".peek-text"))) peek.el.querySelector(".peek-text").tabIndex = 0;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  }
  // Touch: swipe sideways for the next file, down to close.
  function swipe(el) {
    let x0 = null, y0 = 0;
    el.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse" && !e.target.closest(".peek-bar")) { x0 = e.clientX; y0 = e.clientY; } });
    el.addEventListener("pointerup", (e) => {
      if (x0 === null) return;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) step(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) closePeek();
    });
    el.addEventListener("pointercancel", () => { x0 = null; });
  }
  function closePeek(refocus = true) {
    if (!peek) return;
    const { el, scrim, trigger, tempUrl } = peek;
    peek = null;
    if (tempUrl) URL.revokeObjectURL(tempUrl);
    Motion.leave(el);
    Motion.leave(scrim);
    if (refocus && trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    else if (refocus && trigger) document.querySelector("#input")?.focus();
    gc();
  }

  function init(h) { hooks = { ...hooks, ...h }; }

  return {
    MAX_BYTES, MAX_TOTAL, MAX_FILES,
    hasDrafts: () => drafts.size > 0,
    init, add, remove, take, move, restore, drop, clear, list, has, busy, note, gc, after,
    toParts, composerHtml, messageHtml, replyHtml, download, displayOrder, picker, dropZone, droppedFiles, dragHasFiles,
    openPeek, closePeek, isPeeking: () => !!peek, kindOf, size,
    _blobs: blobs, // for tests: proves bytes live in memory only
  };
})();
