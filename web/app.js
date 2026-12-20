
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const icon = (n, cls = "") => `<svg class="icon${cls ? " " + cls : ""}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const logoSpan = (id, extra = "") => !id ? mark(15) : `<span class="logo logo-${id}${LOGOS[id].mono ? " mono" : ""}${extra ? " " + extra : ""}"></span>`;
const mark = (width, alt = "") =>
  `<img class="mark" src="assets/windline-mark.svg" width="${width}" alt="${alt}">`;
const store = {
  get(k, d) { try { const v = localStorage.getItem("wl:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("wl:" + k, JSON.stringify(v)); } catch {} },
};
const mqReduce = matchMedia("(prefers-reduced-motion: reduce)");
const mqPhone = matchMedia("(max-width: 720px)");
const mqDark = matchMedia("(prefers-color-scheme: dark)");
const reduced = () => mqReduce.matches || state.settings.reduceMotion;
const phone = () => mqPhone.matches;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const NEW_KEY = isMac ? "⇧⌘O" : "Ctrl+Shift+O";
const FMT_SHORT = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const FMT_DAY = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });
const FMT_24 = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const FMT_12 = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

// ---------- state ----------

const state = {
  project: "",
  nav: store.get("nav", "open"),
  drawer: false,
  sessions: [],
  turns: Object.create(null),
  drafts: {},
  newModel: emptyModel,
  newEffort: "High",
  fast: false,
  defaultApprovalMode: "manual",
  viewer: WindlineViewer.create(),
  openTraces: new Map(),
  openGroups: new Map(),
  openSteps: new Set(),
  settings: { ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), ...store.get("settings", {}) },
  find: null,
  runs: {},
  context: Object.create(null),
};
const FALLBACK_PROJECT = { id: "", name: "Add project", path: "" };
const approvalChanges = new Set();
const APPROVAL_MODES = [
  { id: "manual", name: "Manual", icon: "hand", hint: "Ask before each tool request" },
  { id: "auto", name: "Auto", icon: "shield-check", hint: "Approve allowlisted tools, ask about the rest" },
  { id: "bypass", name: "Bypass", icon: "shield-off", hint: "Approve every permitted tool without asking" },
  { id: "restricted", name: "Restricted", icon: "lock", hint: "Decline every tool request" },
];
const approvalMode = (id) => APPROVAL_MODES.find((item) => item.id === id) || APPROVAL_MODES[0];
const newApprovalMode = () => state.approvalOverride?.mode ?? state.defaultApprovalMode;

const harness = (id) => HARNESS_MAP.get(id);
const model = ([h, m]) => MODEL_MAP.get(h)?.get(m);
const session = id => sessionsById.get(id);
const project = (id) => {
  for (let i = 0; i < PROJECTS.length; i++) if (PROJECTS[i].id === id) return PROJECTS[i];
  return FALLBACK_PROJECT;
};

function route() {
  const [h, query] = location.hash.replace(/^#\/?/, "").split("?");
  const [a, b] = h.split("/");
  // Sign-in is its own route; while signed out, every other route leads there (signin.js).
  if (a === "signin" && !WindlineAuth.signedIn) return { view: "signin", provider: b || "", query: query || "" };
  if (!WindlineAuth.signedIn) return { view: "signin", provider: "", query: "", gated: true };
  if (a === "s" && session(b)) return { view: "session", id: b };
  if (a === "settings") {
    const projectId = new URLSearchParams(query).get("project") || "";
    return { view: "settings", page: b || (phone() ? null : "chat"), projectId };
  }
  return { view: "new" };
}
const go = (hash) => { if (location.hash !== hash) location.hash = hash; else render(); };

// ---------- small helpers ----------

function rel(t) {
  const d = Date.now() - t;
  if (d < 2 * MIN) return "now";
  if (d < HOUR) return Math.round(d / MIN) + "m";
  if (d < DAY) return Math.round(d / HOUR) + "h";
  if (d < 7 * DAY) return Math.round(d / DAY) + "d";
  return FMT_SHORT.format(t);
}
function clock(t) {
  return state.settings.timeFormat === "24-hour" ? FMT_24.format(t) : FMT_12.format(t);
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// A model's mark. When another harness runs it, both show as a pair: the harness, then the model over it.
function markFor(ref, cls = "") {
  const h = harness(ref[0]);
  const m = model(ref);
  if (!m || !h) return mark(15);
  const own = m.logo || h.logo;
  if (!own || !h.logo || own === h.logo) return `<span class="mk ${cls}" aria-hidden="true">${logoSpan(own)}</span>`;
  return `<span class="mk logo-pair pair-${own} ${cls}" aria-hidden="true">${logoSpan(h.logo, "harness")}${logoSpan(own)}</span>`;
}
function modelLabel(ref) {
  const h = harness(ref[0]);
  const m = model(ref);
  if (!m || !h) return {name:ref[1] || (HARNESSES.length ? "Choose model" : "No models available"),via:ref[0]};
  const via = (m.logo || h.logo) !== h.logo;
  return { name: m.name, via: via ? h.name : "" };
}
function ring(pct, size = 16, w = 2) {
  const r = (size - w) / 2, c = 2 * Math.PI * r, h = size / 2;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${h}" cy="${h}" r="${r}" fill="none" stroke="var(--line-strong)" stroke-width="${w}"/><circle cx="${h}" cy="${h}" r="${r}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${((c * pct) / 100).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 ${h} ${h})"/></svg>`;
}
const bolt = () => `<svg class="icon bolt" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M13.5 2 4.6 13.4a.6.6 0 0 0 .5 1h5.6l-1.2 7.4c-.1.6.6.9 1 .4l8.9-11.4a.6.6 0 0 0-.5-1h-5.6l1.2-7.4c.1-.6-.6-.9-1-.4Z"/></svg>`;
const tokens = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n<1000?String(n):Math.round(n / 1000) + "K");
const ctxSize = m => m?.contextWindow;

// ---------- render ----------

const app = $("#app");
if (window.Notification?.permission !== "granted") state.settings.desktopNotifications = false;
applyReadingSettings(state.settings);

// A phone keyboard can cover part of the layout viewport without resizing it.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const layoutOverlays = () => {
    const style = document.documentElement.style;
    style.setProperty("--overlay-y", (viewport.offsetTop + viewport.height / 2) + "px");
    style.setProperty("--overlay-x", (viewport.offsetLeft + viewport.width / 2) + "px");
    style.setProperty("--overlay-height", viewport.height + "px");
  };
  layoutOverlays();
  viewport.addEventListener("resize", layoutOverlays);
  viewport.addEventListener("scroll", layoutOverlays);
}

// Settings pages sit deeper than chat, and a settings page deeper than the list; swaps slide that way.
const depth = (x) => (x.view === "settings" ? (x.page ? 2 : 1) : 0);
const sameRoute = (a, b) => !!a && !!b && a.view === b.view && a.id === b.id && a.page === b.page && a.projectId === b.projectId && a.provider === b.provider && a.query === b.query;

// The sign-in page replaces the whole frame; the shell swaps back in once you're signed in.
// Choosing a provider goes deeper (slides from the right); "Sign-in methods" comes back.
function renderSignin(r, prev, moved) {
  if (r.gated) { WindlineAuth.gate(location.hash); history.replaceState(null, "", "#/signin"); }
  const redirect = WindlineAuth.sync(r.provider, r.query);
  if (redirect) { history.replaceState(null, "", redirect); r = route(); WindlineAuth.sync(r.provider, r.query); }
  if (moved) { closeMenu(); closeDialog(); closePalette(); state.drawer = false; }
  const wasSignin = prev?.view === "signin";
  const way = !wasSignin ? "rise" : !prev.provider && r.provider ? "fwd" : prev.provider && !r.provider ? "back" : "rise";
  state.route = r;
  delete app.dataset.viewer; delete app.dataset.drawer; delete app.dataset.nav;
  app.dataset.view = "signin";
  document.documentElement.dataset.motion = reduced() ? "reduce" : "";
  applyTheme();
  Motion.patch(app, WindlineAuth.view(), { way, animate: !!prev && !app.classList.contains("is-booting"), flip: false });
  WindlineAuth.after(!wasSignin || prev.provider !== r.provider);
}

function render(opts = {}) {
  if (!state.ready) return;
  const r = route();
  const prev = state.route;
  const moved = !sameRoute(prev, r);
  if (r.view === "signin") {
    if (state.paintingAuth) return;
    state.paintingAuth=true;
    try { renderSignin(r, prev, moved); } finally { state.paintingAuth=false; }
    return;
  }
  Settings.sync(r);
  const fromSignin = prev?.view === "signin";
  delete app.dataset.view;
  if (moved) {
    const oldScroll = $("#scroll");
    const saved = histories.get(prev?.id);
    if (oldScroll && saved) saved.scrollTop = oldScroll.scrollTop + oldScroll.clientHeight >= oldScroll.scrollHeight - 48 ? null : oldScroll.scrollTop;
    closeMenu();
    closeProjects();
    if (state.find?.id !== r.id) { state.find = null; CSS.highlights?.delete("match"); }
    if (prev?.id !== r.id) state.viewer = WindlineViewer.create();
  }
  state.route = r;
  if (r.view === "new" && state.approvalOverride?.project !== state.project) delete state.approvalOverride;
  if (r.view === "new" && state.modelProject !== state.project) {
    state.modelProject=state.project;
    state.newModel=defaultModel();
    state.modelChosen=false;
    const defaults=modelDefaults();
    state.fast=!!defaults?.fast;
    state.newEffort=titleCase(defaults?.effort) || preferredEffort(model(state.newModel));
  }
  if (r.view === "session") { const s = session(r.id); if (s.project !== state.project) state.project = s.project; if (s.unread) delete s.unread; }
  const way = !prev ? "rise" : depth(r) > depth(prev) ? "fwd" : depth(r) < depth(prev) ? "back" : "rise";
  // Glide only the composer. Remove the greeting before the transcript appears.
  const comp = $("#composer");
  const chatSwap = prev && moved && !fromSignin && prev.view !== "settings" && r.view !== "settings" && (prev.view === "new") !== (r.view === "new");
  const compFrom = chatSwap && comp ? comp.getBoundingClientRect() : null;
  const sc = $("#scroll");
  state.atBottom = sc ? sc._atBottom ?? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 48 : true;
  const viewerOpen = state.viewer.open && r.view === "session";
  const viewerFiles = viewerOpen ? FILES[r.id] || [] : [];
  const viewerSig = viewerOpen ? WindlineViewer.signature(viewerFiles, state.viewer) : "closed";
  const prevViewer = app.dataset.viewer;
  const viewerToggled = prevViewer && prevViewer !== (viewerOpen ? "open" : "closed");
  app.dataset.nav = state.nav;
  app.dataset.viewer = viewerOpen ? "open" : "closed";
  app.dataset.drawer = state.drawer ? "open" : "closed";
  app.dataset.sidebar = state.settings.sidebarLayout === "Two-line" ? "two-line" : "one-line";
  document.documentElement.dataset.motion = reduced() ? "reduce" : "";
  applyTheme();
  Motion.patch(app, `
    <aside class="side" aria-label="${r.view === "settings" ? "Settings" : "Sessions"}" ${phone() && !state.drawer ? "inert" : ""}>
      <div class="side-full" data-k="side:${r.view === "settings" ? "settings" : "sessions"}" data-fx="swap">${r.view === "settings" ? sideSettings(r) : sideSessions(r)}</div>
      ${rail(r)}
    </aside>
    <div class="stage">
      <main class="main">${r.view === "settings" ? mainSettings(r) : mainChat(r)}</main>
    </div>
    <section class="viewer" data-sig="viewer:${esc(viewerSig)}" aria-label="Link preview" ${viewerOpen ? "" : "inert"}>${viewerOpen ? WindlineViewer.render(viewerFiles, state.viewer, viewerSig) : ""}</section>
    <div class="drawer-scrim" data-act="drawer-close" aria-hidden="true"></div>`, {
    way,
    animate: !!prev && !app.classList.contains("is-booting"),
    flip: opts.flip !== false,
    skipAttr: (el, name) => (el === menuTrigger && (name === "aria-expanded" || name === "aria-controls"))
      || (el.id === "model-blocker" && name === "open")
      || (name === "aria-expanded" && el.dataset.act === "approval-details"),
  });
  if (viewerToggled && viewerOpen && !reduced() && matchMedia("(min-width: 1181px)").matches) {
    const vEl = $(".viewer");
    if (vEl) vEl.animate([{ transform: "translate3d(24px, 0, 0)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.22, 1, .36, 1)" });
  }
  if (menuTrigger && (!menuTrigger.isConnected || (menuEl?.classList.contains("mp") && menuTrigger.disabled))) closeMenu();
  if (compFrom) Motion.glide($("#composer"), compFrom);
  if (chatSwap && r.view === "new") Motion.enter($(".empty"));
  if (fromSignin && !reduced()) Motion.enter($(".stage"));
  afterRender(r);
  WindlineAttach.after?.();
  if (moved && r.id) loadSession(r.id).catch(error=>sessionError(r.id,error));
}

function applyTheme() {
  if (window.WindlineThemes) {
    // Migrate legacy single-field themePack selection if someone had a theme ID stored in state.settings.theme
    if (!state.settings.themePack && state.settings.theme && !["System", "Light", "Dark"].includes(state.settings.theme)) {
      state.settings.themePack = state.settings.theme;
      state.settings.theme = "System";
    }
    return window.WindlineThemes.apply(state.settings.themePack || "mono", state.settings.theme, mqDark.matches);
  }
  const t = theme();
  document.documentElement.dataset.theme = t;
  return t;
}

function theme() {
  const m = state.settings.theme;
  const resolved = m === "Light" || m === "Dark" ? m.toLowerCase() : mqDark.matches ? "dark" : "light";
  const pack = window.WindlineThemes?.byId(state.settings.themePack || "mono");
  if (pack && !pack.modes) return pack.scheme;
  return resolved;
}

function sideTop(extra = "") {
  return `<div class="side-top">${extra || `<span class="brand">${mark(26, "Windline")}</span>`}
    ${extra ? "" : `<button class="ibtn" data-act="palette" title="Search (${isMac ? "⌘" : "Ctrl+"}K)" aria-label="Search" aria-haspopup="dialog">${icon("search")}</button>
    <button class="ibtn" data-act="new" title="New session (${NEW_KEY})" aria-label="New session" aria-keyshortcuts="${isMac ? "Meta" : "Control"}+Shift+O">${icon("square-pen")}</button>`}
    <button class="ibtn collapse" data-act="collapse" title="Collapse sidebar (${isMac ? "⌘" : "Ctrl+"}B)" aria-label="Collapse sidebar">${icon("panel-left")}</button></div>`;
}

const sidebarLimits = new Map();
function sideSessions(r) {
  const p = project(state.project);
  const list = state.sessions.filter((s) => s.project === state.project && !s.archived && !kidNested(s));
  const sorted = list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
  const limit = sidebarLimits.get(p.id) || 120;
  const visible = sorted.slice(0,limit);
  const active = session(r.id);
  if (active && sorted.length > limit) {
    const current = sorted.find(s => s===active || kidDescends(active,s.id));
    if (current && !visible.includes(current)) visible.push(current);
  }
  const groups = [
        ["Pinned", visible.filter((s) => s.pinned)],
        ["Today", visible.filter((s) => !s.pinned && Date.now() - s.at < 16 * HOUR)],
        ["This week", visible.filter((s) => !s.pinned && Date.now() - s.at >= 16 * HOUR && Date.now() - s.at < 7 * DAY)],
        ["Older", visible.filter((s) => !s.pinned && Date.now() - s.at >= 7 * DAY)],
      ];
  const rows = groups
    .filter(([, l]) => l.length)
    .map(([h, l]) => `<h2 class="group-h" data-k="g:${h}" data-fx="rise">${h}</h2>${l.map((s) => kidRow(s, r)).join("")}`)
    .join("") + (sorted.length>visible.length ? '<button class="btn quiet" data-act="more-sessions">Show more sessions</button>' : "");
  return `${sideTop()}
    <div class="session-stack">
      <div class="project-slot"><div class="project-content">
        <button class="row-btn project-btn" data-act="project-menu" aria-controls="projects" aria-expanded="${!!$(".project-menu")}">
          ${projectMark(p)}<span class="grow name">${esc(p.name)}</span>${icon("chevrons-up-down", "trail")}
        </button>
        <div class="is-frozen" id="projects" data-k="projects"></div>
      </div></div>
      <div class="session-viewport">
        <nav class="list fade" data-k="list:${p.id}" data-fx="stagger" data-flip aria-label="Sessions in ${esc(p.name)}">${rows || (p.id ? `<div class="list-empty">No active sessions<button class="btn quiet" data-act="history">View history</button></div>` : "")}</nav>
      </div>
    </div>
    <div class="detach-session">${icon("corner-left-up")}Move to top level</div>
    <div class="side-foot">
      <button class="row-btn account" data-act="account" aria-haspopup="menu" aria-expanded="false"><span class="avatar" aria-hidden="true">${esc(WindlineAuth.userId.slice(0,2).toUpperCase())}</span><span class="grow">${esc(WindlineAuth.userId)}</span></button>
      <a class="ibtn" href="#/settings" title="Settings" aria-label="Settings">${icon("settings")}</a>
    </div>`;
}

function statusOf(s) {
  if (s.compacting) return `<span class="status running" data-k="compacting">${icon("loader", "spin")}Compacting</span>`;
  const k = `data-k="st:${s.status}" data-fx="pop"`;
  if (s.status === "running") return `<span class="status running" ${k}>${icon("loader", "spin")}<span class="shim">Running</span></span>`;
  if (s.status === "needs") return `<span class="status needs" ${k}>${icon("hand")}Needs you</span>`;
  if (s.status === "failed") return `<span class="status failed" ${k}>${icon("circle-alert")}Failed</span>`;
  return "";
}

function srow(s, r) {
  const cur = r.view === "session" && r.id === s.id;
  const sig = sidebarChildren(s.id).length ? "" : ` data-sig="${esc(JSON.stringify([
    s.id, s.title, rel(s.at), s.status || "", !!s.compacting, !!s.unread, cur,
    s.parentSessionId || "", session(s.parentSessionId)?.title || "",
  ]))}"`;
  return `<div class="srow" data-session="${s.id}" data-k="s:${s.id}" data-fx="row"${sig} ${cur ? 'aria-current="page"' : ""} ${s.unread ? "data-unread" : ""}>
    <a href="#/s/${s.id}">${kidMark(s)}<span class="t">${esc(s.title)}</span>${statusOf(s)}<span class="when" data-k="when">${rel(s.at)}</span></a>
    <button class="ibtn sm more" data-act="row-menu" data-id="${s.id}" aria-label="Actions for ${esc(s.title)}" aria-haspopup="menu" aria-expanded="false">${icon("ellipsis")}</button>
  </div>`;
}

function rail(r) {
  const waiting = state.sessions.filter((s) => s.project === state.project && s.status === "needs").length;
  return `<div class="rail">
    <button class="ibtn" data-act="expand" aria-label="Expand sidebar" title="Expand sidebar (${isMac ? "⌘" : "Ctrl+"}B)">${icon("panel-left-open")}</button>
    <div class="sep"></div>
    <button class="ibtn" data-act="new" aria-label="New session" aria-keyshortcuts="${isMac ? "Meta" : "Control"}+Shift+O" title="New session (${NEW_KEY})">${icon("square-pen")}</button>
    <button class="ibtn" data-act="palette" aria-label="Search" aria-haspopup="dialog" title="Search (${isMac ? "⌘" : "Ctrl+"}K)">${icon("search")}</button>
    <button class="ibtn" data-act="expand" aria-label="Sessions${waiting ? `, ${waiting} waiting on you` : ""}" title="Sessions">${icon("list")}${waiting ? `<span class="badge" data-k="b:${waiting}" data-fx="pop">${waiting}</span>` : ""}</button>
    <div class="spacer"></div>
    <a class="ibtn" href="#/settings" aria-label="Settings" title="Settings" ${r.view === "settings" ? 'aria-pressed="true"' : ""}>${icon("settings")}</a>
  </div>`;
}

function bar(left, right = "") {
  return `<header class="bar">
    <button class="ibtn nav-open" data-act="drawer" aria-label="Open sidebar">${icon("panel-left")}</button>
    ${left}<span class="grow"></span>${right}</header>`;
}

// ---------- chat ----------

// Reveal the three strokes of the existing Windline mark independently.
function windMark(active = false) {
  return `<span class="wind-mark${active ? " active" : ""}" aria-hidden="true"><i></i><i></i><i></i></span>`;
}

function firstProjectEmpty() {
  return `<div class="empty first-project">${windMark()}<h2>Choose a workspace</h2><p class="sub">Start a chat in a folder on this server.</p><button data-act="add-project" class="btn solid">${icon("plus")}Add project</button></div>`;
}

// The landing's Add project opens the sidebar's editor in place, and Cancel or Escape puts the button back.
function firstProjectEditor() {
  const slot = $(".first-project-slot");
  if (!slot) return projectMenu(true);
  const content = $(".project-content", slot);
  const open = $(".project-editor", content);
  if (open) {
    // One draft: a second request returns to it, keeping the step, typing and any focus already inside.
    if (!open.contains(document.activeElement)) $(".project-browser:not([hidden]) [data-use-folder], [data-browse-folder]", open)?.focus({ preventScroll: true });
    return;
  }
  watchProjectHeight(slot);
  const editor = document.createElement("section");
  editor.className = "project-editor";
  editor.setAttribute("aria-label", "Add project");
  content.replaceChildren(editor);
  projectForm(editor, null, () => {
    content.innerHTML = firstProjectEmpty();
    Motion.enter(content.firstElementChild, "back");
    $("[data-act=add-project]", content).focus({ preventScroll: true });
  });
  Motion.enter(editor, "fwd");
  $(matchMedia("(pointer: coarse)").matches ? ".project-head button" : "[data-browse-folder]", editor).focus({ preventScroll: true });
}

function mainChat(r) {
  const s = r.view === "session" ? session(r.id) : null;
  const p = project(state.project);
  // Script owns the frozen slot, so a background render keeps an open editor.
  if (!p.id) return `${bar("<h1>Projects</h1>")}<div class="landing"><div class="first-project-slot is-frozen" data-k="first-project"><div class="project-content">${firstProjectEmpty()}</div></div></div>`;
  const files = s ? FILES[s.id] || [] : [];
  const right = s
    ? `${files.length ? `<button class="btn files-btn" data-act="files" aria-pressed="${state.viewer.open && !state.viewer.active}">${icon("files")}<span class="n" data-k="n:${files.length}" data-fx="pop">${files.length}</span><span class="lbl">${files.length === 1 ? "file" : "files"}</span></button>` : ""}
       <button class="ibtn" data-act="session-menu" data-id="${s.id}" aria-label="Session actions" aria-haspopup="menu" aria-expanded="false">${icon("ellipsis")}</button>`
    : "";
  const title = s ? esc(s.title) : "New session";
  const head = bar(`${s ? kidUp(s) : ""}<h1 data-k="project:${esc(p.id)}" data-fx="rise"><button type="button" class="crumb" data-act="new" aria-label="New session in ${esc(p.name)}">${esc(p.name)}</button><span class="crumb-sep">/</span><span data-k="session:${s ? s.id : "new"}" data-fx="rise">${s ? kidCrumb(s) : ""}${title}</span></h1>`, right);
  if (!s) {
    const g = greeting();
    return `${head}<div class="landing" data-k="landing"><div class="empty">${windMark()}<h2 data-k="g:${esc(g)}" data-fx="rise">${esc(g)}</h2><p class="sub">Working in <button type="button" class="proj-link" data-act="project-menu" aria-controls="projects" aria-expanded="${!!$(".project-menu")}" aria-label="Switch project: ${esc(p.name)}">${esc(p.name)}</button></p></div>${composer(null)}</div>`;
  }
  const footer = s.archived
    ? `<div class="archive-banner">${icon("archive")}Archived session<button class="btn" data-act="restore">Restore</button></div>`
    : composer(s);
  return `${head}${findBar(s)}<div class="scroll fade" id="scroll" data-k="scroll:${s.id}" data-fx="swap"><div class="column">${parentLink(s)}${conversation(s)}</div></div>${footer}`;
}

// The new-session greeting. It holds for a 30-minute slot of local time, so it stays the same across
// renders and reloads without storing anything, and now and then it nods to the time of day.
const GREETINGS = {
  any: [
    "What’s up?", "Ready when you are.", "What are we making?", "What’s next?", "Where should we start?",
    "What are we working on?", "What can I help with?", "What’s on your mind?", "What are we building?",
    "Let’s get to it.", "What needs doing?", "What’s the plan?", "Got something in mind?", "What should we tackle?",
    "Let’s make something.", "What are we fixing today?", "Point me at it.", "What’s the task?", "Let’s dig in.",
    "What’s first?", "Hey there.", "Good to see you.", "Back at it?", "Fresh start.", "Something to build?",
    "Tell me what you need.", "What shall we make?", "What’s brewing?", "Let’s begin.", "Anything in mind?",
  ],
  morning: ["Good morning.", "Morning. What’s first?", "Morning. What are we making?", "Morning. Ready when you are.", "Morning. What’s the plan?"],
  afternoon: ["Good afternoon.", "Afternoon. What’s next?", "How’s your afternoon?", "Afternoon. Let’s dig in."],
  evening: ["Good evening.", "Evening. What’s up?", "Evening. What are we making?", "One more thing tonight?"],
  night: ["Up late?", "Burning the midnight oil?", "Late one. What’s up?", "Quiet hours. What’s next?", "Still going?"],
};
const SLOT = 30 * MIN;
// Render scripts can pin the clock with wl.state.greetAt (a timestamp).
const greetNow = () => new Date(state.greetAt ?? Date.now());
const greetSlot = (d = greetNow()) => Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / SLOT);
const dayPart = (h) => (h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : h >= 17 && h < 22 ? "evening" : "night");
function slotHash(n) {
  let x = (n ^ 0x5bd1e995) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d); x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return (x ^ (x >>> 15)) >>> 0;
}
function greetingFor(slot) {
  const h = slotHash(slot);
  // The slot already includes the local UTC offset.
  const part = dayPart(new Date(slot * SLOT).getUTCHours());
  const list = h % 4 === 0 ? GREETINGS[part] : GREETINGS.any; // about one slot in four uses the time of day
  let i = (h >>> 2) % list.length;
  // Keep the top-of-hour picks fixed. The half-hour pick avoids both
  // neighbours so resolving one repeat can't create another.
  if (slot % 2 !== 0) {
    const before = greetingFor(slot - 1), after = greetingFor(slot + 1);
    while (list[i] === before || list[i] === after) i = (i + 1) % list.length;
  }
  return list[i];
}
function greeting(d = greetNow()) {
  return greetingFor(greetSlot(d));
}

function conversation(s) {
  const turns = state.turns[s.id] || [];
  if (s.error) return `<p class="list-empty" role="alert">${esc(s.error)} <button class="btn" data-act="reload">Retry</button></p>`;
  if (!turns.length) return `<p class="list-empty" role="status">${histories.has(s.id)?"No messages yet.":"Loading messages…"}</p>` + kidLine(s,-1);
  const lastIdx = turns.length - 1;
  const scroll = document.getElementById("scroll");
  const existingTurns = scroll?.getAttribute("data-k") === `scroll:${s.id}`
    ? new Map([...scroll.querySelectorAll("article.turn[data-turn]")].map((el) => [Number(el.dataset.turn), el]))
    : null;
  const rows = turns.map((t, i) => {
    const day = new Date(t.at);
    const divider = i && day.toDateString() !== new Date(turns[i - 1].at).toDateString()
      ? `<div class="day" data-k="day-${i}">${FMT_DAY.format(day)}</div>` : "";
    return divider + turnHtml(s, t, i, i === lastIdx, existingTurns?.get(i)) + summaryRow(t, i);
  });
  if (histories.get(s.id)?.more) rows.unshift('<button class="btn quiet earlier" data-act="older">Load earlier messages</button>');
  if (s.compacting) rows.push(`<div class="day" role="status">${icon("loader", "spin")}Compacting context…</div>`);
  if (s.compactInterrupted) rows.push(`<div class="day">Compaction interrupted. Open Context to try again.</div>`);
  return rows.join("");
}

const tokenCount = new Intl.NumberFormat();
function replyUsage(usage) {
  if (!usage) return "";
  const counts = [
    ["in", usage.inputTokens], ["out", usage.outputTokens], ["reasoning", usage.reasoningTokens],
    ["cache read", usage.cacheReadTokens], ["cache write", usage.cacheWriteTokens], ["context", usage.contextTokens],
  ].filter(([, value]) => Number.isFinite(value));
  if (!counts.length) return "";
  return `<div class="reply-usage" data-k="usage">${counts.map(([label, value]) =>
    `<span>${tokenCount.format(value)} ${label}</span>`).join("")}</div>`;
}

function turnSignature(s, t, i, isLast, usage, interrupted) {
  if (t.live || t.queued) return null;
  const key = s.id + ":" + encodeURIComponent(t.messageId);
  const workMode = !state.settings.hideWork ? "inline" : state.openTraces.get(key) ? "open" : "closed";
  let openSteps = "";
  if (workMode !== "closed" && t.steps) {
    for (let j = 0; j < t.steps.length; j++) {
      if (state.openSteps.has(key + ":" + j)) openSteps += j + ",";
      const group = state.openGroups.get(key + ":group:" + j);
      if (group !== undefined) openSteps += "g" + j + group + ",";
    }
  }
  const ref = t.model || s.model;
  const retryable = (t.stopped || t.failed) && !s.archived && canChange(s) && isLast ? 1 : 0;
  return JSON.stringify([
    s.id, i, t.at, isLast, interrupted, !!t.interruption, t.blocks.length, t.steps?.length || 0,
    workMode, openSteps, !!s.archived, retryable, canChange(s), ref[0], ref[1], state.settings.timeFormat,
    usage, kidSig(s, i), t.lastMessageId, !!t.failed, !!t.stopped,
    (t.files || []).map((f) => WindlineAttach._blobs.has(f.blobId) ? 1 : 0),
    (t.replyFiles || []).map((f) => WindlineAttach._blobs.has(f.blobId) ? 1 : 0),
  ]);
}

function turnHtml(s, t, i, isLast = false, existing = null) {
  const ref = t.model || s.model;
  const lbl = modelLabel(ref);
  const streaming = t.live;
  const done = !t.live && !t.queued;
  const usage = done && state.settings.showTokenUsage && t.usage ? t.usage : null;
  const interrupted = !!(t.stopped && state.turns[s.id]?.[i + 1]?.interruption);
  const compact = interrupted && !t.blocks.length && !t.replyFiles?.length && !t.failed;
  const signature = turnSignature(s, t, i, isLast, usage ? JSON.stringify(usage) : "", interrupted);
  const sigAttr = signature === null ? "" : ` data-sig="${esc(signature)}"`;
  const head = `<article class="turn${t.interruption ? " job-turn" : ""}${compact ? " interrupted" : ""}" data-turn="${i}" data-k="t:${esc(t.messageId)}" data-fx="rise"${sigAttr}`;
  if (signature !== null && existing?.getAttribute("data-k") === `t:${t.messageId}` && existing.getAttribute("data-sig") === signature)
    return `${head}></article>`;
  return `${head}>
    ${t.interruption ? interruptionRow(t) : `
    ${WindlineAttach.messageHtml(t.files, s.id, i)}${t.prompt ? `<div class="prompt prose">${cachedMarkdown(t, t.prompt) || esc(t.prompt)}</div>` : ""}
    <div class="prompt-meta"><time>${clock(t.at)}</time>
      ${t.prompt ? `<button class="ibtn sm" data-act="copy" data-prompt data-turn="${i}" aria-label="Copy message" title="Copy">${icon("copy")}</button>` : ""}
      ${s.archived ? "" : `<button class="ibtn sm" data-act="edit-prompt" data-turn="${i}" aria-label="Edit and resend" title="Edit and resend">${icon("pencil")}</button>`}
    </div>`}
    <div class="reply">
      ${t.queued ? '<span class="status">Queued</span>' : t.live && !t.steps.length && !t.blocks.length ? '<span class="status running" role="status">'+windMark(true)+'<span class="shim">Working</span></span>' : ""}
      ${trace(s, t)}
      ${kidLine(s, i)}
      ${t.blocks.length ? `<div class="prose" data-k="prose" data-fx="rise" ${streaming ? 'aria-busy="true"' : ""}>${blocks(t)}</div>` : ""}
      ${WindlineAttach.replyHtml(t.replyFiles, s.id, i)}
      ${t.failed ? `<p class="notice" data-k="failed" data-fx="rise">${icon("circle-alert")}${esc(t.failed)}</p>` : ""}
      ${t.stopped && !t.interruption && !interrupted ? `<p class="notice" data-k="stopped" data-fx="rise" style="color:var(--muted)">${icon("square")}Stopped</p>` : ""}
      ${!t.interruption && (t.stopped || t.failed) && !s.archived && canChange(s) && isLast ? `<button class="btn retry" data-act="retry" data-turn="${i}">Try again</button>` : ""}
      ${done ? `<div class="reply-meta" data-k="meta" data-fx="rise">
        <span class="model-name">${markFor(ref, "sm")}<span class="nm">${esc(lbl.name)}</span>${lbl.via ? `<span class="sep">·</span><span class="via">${esc(lbl.via)}</span>` : ""}</span>
        <time>${clock(t.endAt || t.at)}</time>
        ${t.interruption && t.stopped && !interrupted ? '<span class="job-stopped" data-k="stopped">Stopped</span>' : ""}
        ${t.blocks.some(b => b.p) ? `<button class="ibtn sm" data-act="copy" data-turn="${i}" aria-label="Copy reply" title="Copy">${icon("copy")}</button>` : ""}
        ${!s.archived && !isLast && canChange(s) ? `<button class="ibtn sm" data-act="rewind" data-turn="${i}" aria-label="Rewind to here" title="Rewind to here">${icon("history")}</button>` : ""}
        <button class="ibtn sm" data-act="fork" ${canChange(s) ? "" : "disabled"} data-turn="${i}" data-id="${s.id}" aria-label="Fork from here" title="Fork from here">${icon("git-fork")}</button>
      </div>${replyUsage(usage)}` : ""}
    </div>
  </article>`;
}

const parsedMarkdown = new WeakMap();
const streamedMarkdown = new WeakMap();
function cachedMarkdown(owner, source) {
  const cached = parsedMarkdown.get(owner);
  if (cached?.source === source) return cached.html;
  const html = Transcript.markdownStable(source);
  parsedMarkdown.set(owner, { source, html });
  return html;
}
function streamParts(owner, source) {
  const normalized = source.replace(/\r\n?/g, "\n");
  const cached = streamedMarkdown.get(owner);
  if (cached?.source === normalized) return cached;
  const parts = Transcript.markdownStream(source, cached);
  streamedMarkdown.set(owner, parts);
  return parts;
}
function blocks(t) {
  return t.blocks.map((b, i) => {
    if (t.live && i === t.blocks.length - 1) {
      const parts = streamParts(b, b.p);
      return `<div class="md-stream-shell" data-k="md-stream" data-stable-end="${parts.stableEnd}" data-tail-empty="${parts.tailHtml ? "0" : "1"}"><div class="md-stream-stable">${parts.stableHtml}</div><div class="md-stream-tail">${parts.tailHtml}</div></div>`;
    }
    return cachedMarkdown(b, b.p);
  }).join("");
}
function replyText(t) { return t.blocks.map(b=>b.p).filter(Boolean).join("\n\n"); }

function interruptionRow({ interruption, messageId, at }) {
  const { title, content, level, source } = interruption;
  const tone = level === "success" || level === "error" ? level : "neutral";
  const glyph = source?.kind === "automation" ? "clock"
    : tone === "success" ? "circle-check" : tone === "neutral" ? "terminal" : "circle-alert";
  const idRow = (name, id) => `<div class="job-info">${name} ID <code>${esc(id)}</code>
    <button class="ibtn sm" data-act="copy" data-text="${esc(id)}" aria-label="Copy ${name.toLowerCase()} ID" title="Copy ${name.toLowerCase()} ID">${icon("copy")}</button>
  </div>`;
  // The keyed, immutable disclosure keeps its native open state during streaming.
  return `<details class="job-event" data-k="job:${esc(messageId)}" data-sig="${esc(messageId)}:${state.settings.timeFormat}" data-tone="${tone}">
    <summary>
      ${icon(glyph, "outcome")}<span class="job-label">${esc(title)}</span>
      ${source?.exitCode !== undefined ? `<span class="job-exit">exit ${esc(source.exitCode)}</span>` : ""}
      ${icon("chevron-right", "chev")}<span class="job-rule"></span><time>${clock(at)}</time>
    </summary>
    <div class="job-output">${esc(content)}</div>
    ${source?.kind === "subagent" ? idRow("Session", source.sessionId) + idRow("Run", source.runId)
      : source?.kind === "job" ? idRow("Job", source.jobId) : ""}
  </details>`;
}

function trace(s, t) {
  if (!t.steps?.length) return "";
  const key = s.id + ":" + encodeURIComponent(t.messageId);
  if (!state.settings.hideWork) return `<ol class="inline-work" data-k="inline-work">${workHtml(t, key)}</ol>`;
  const live = t.live;
  const traceKey = live ? key + ":live" : key;
  const open = state.openTraces.get(traceKey) ?? !!live;
  const tools = t.steps.filter(st => st.tool).length;
  const count = tools ? plural(tools, "tool call", "tool calls")
    : plural(t.steps.filter(st => st.kind !== "commentary").length, "step", "steps");
  const run = state.runs[s.id];
  const elapsed = live ? fmtElapsed(run ? Date.now() - run.start + (run.offset || 0) : 0) : null;
  const sum = live
    ? `${windMark(true)}<span class="shim">Working</span><span class="dim tabular" data-elapsed="${s.id}">${elapsed}</span>`
    : `<span>${t.took ? `Worked for ${esc(t.took)}` : "Worked"}</span>`;
  return `<div class="trace" data-k="trace" data-fx="rise" ${live ? "data-live" : ""}>
    <button class="trace-sum" data-k="sum" data-act="trace" data-key="${traceKey}" aria-expanded="${open}">
      ${icon("chevron-right", "chev")}${sum}<span class="dim">· ${count}</span>
    </button>
    ${open ? `<ol class="steps" data-k="steps" data-fx="fold">${workHtml(t, key)}</ol>` : ""}
  </div>`;
}

function workHtml(t, key) {
  const steps = t.steps;
  const thinking = j => t.live && j === steps.length - 1 && steps[j].kind === "think" && !t.blocks.length;
  const renderStep = j => step(steps[j], key + ":" + j, steps[j].running || thinking(j), j);
  return Transcript.workRows(steps).map(({ start, end, label, running, failed }) => {
    if (steps[start].kind === "commentary") {
      return `<li class="work-text prose" data-k="text:${start}" data-fx="rise">${cachedMarkdown(steps[start], steps[start].label)}</li>`;
    }
    if (!label) return renderStep(start);
    const groupKey = key + ":group:" + start;
    const open = state.openGroups.get(groupKey) ?? state.openSteps.has(key + ":" + start);
    let body = "";
    if (open) {
      for (let j = start; j < end; j++) body += renderStep(j);
    }
    return `<li class="step activity" data-k="group:${start}" ${running || thinking(end - 1) ? "data-live" : ""} ${failed ? 'data-exit="bad"' : ""}>
      <button class="activity-sum" data-act="group" data-key="${groupKey}" aria-expanded="${open}">
        ${label}${failed ? '<span class="tag bad">Failed</span>' : ""}${icon("chevron-right", "chev")}
      </button>
      ${open ? `<ol class="activity-body" data-k="body" data-fx="fold">${body}</ol>` : ""}
    </li>`;
  }).join("");
}

function step(st, key, isLive, j) {
  const open = state.openSteps.has(key);
  const tag = st.child ? "" : st.diff ? `<span class="tag">${esc(st.diff)}</span>` : st.exit !== undefined && !isLive ? `<span class="tag ${st.exit ? "bad" : ""}" data-k="exit" data-fx="pop">exit ${esc(st.exit)}</span>` : st.detail ? `<span class="tag">${esc(st.detail)}</span>` : "";
  const label = st.child ? kidStep(st) : st.file
    ? `<button class="lbl" data-open-file="${esc(st.file)}">${esc(st.label)}</button>`
    : st.output !== undefined && st.output !== ""
      ? `<button class="lbl" data-act="step" data-key="${key}" aria-expanded="${open}">${esc(st.label)}</button>`
      : `<span class="lbl">${esc(st.label)}</span>`;
  return `<li class="step" data-k="${j}" data-fx="rise" data-kind="${esc(st.kind)}" ${st.failed || st.exit ? 'data-exit="bad"' : ""} ${isLive ? "data-live" : ""}>
    <div class="step-line">${label}${st.file && st.output ? `<button class="btn quiet sm" data-act="step" data-key="${key}" aria-expanded="${open}">${open?"Hide output":"Output"}</button>` : ""}${tag}</div>
    ${open && st.output ? `<pre data-k="out" data-fx="fold">${esc(st.output)}</pre>` : ""}
  </li>`;
}

function fmtElapsed(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- composer ----------

// Each session (and the new-session page) keeps its own draft text and its own attachments.
const draftKey = () => (state.route?.view === "session" ? state.route.id : "__new");
function modelBlocker(ref) {
  const selected = model(ref);
  if (selected) return selected.runBlockedReason;
  return HARNESSES.some(h => h.models.some(isPickerVisibleModel))
    ? "Select an available model to send a message."
    : "No models available. Check the provider login and Agent’s model permissions.";
}

function syncSend() {
  const send = $(".send:not(.stop)");
  if (!send) return;
  const key = draftKey();
  const input = $("#input");
  send.disabled = !!modelBlocker(session(state.route?.id)?.model || state.newModel) || sending.has(key) || approvalChanges.has(key) || !!session(state.route?.id)?.compacting || WindlineAttach.busy(key) || (!(input && input.value.trim()) && !WindlineAttach.has(key));
}
function attachMenu(t) {
  const touch = matchMedia("(pointer: coarse)").matches;
  openMenu(t, `<button class="mi" role="menuitem" data-pick="image">${icon("image")}<span class="grow">${touch ? "Photos" : "Images"}</span></button>`
    + `<button class="mi" role="menuitem" data-pick="file">${icon("file")}<span class="grow">Files</span></button>`,
    { above: true, label: "Attach", cls: "choice-menu att-menu" });
  onMenu((it) => {
    const kind = it.dataset.pick;
    const key = draftKey();
    closeMenu();
    // The picker opens inside the click, so mobile browsers treat it as a user gesture.
    WindlineAttach.picker(kind, (files) => { if (draftKey() === key) { WindlineAttach.add(key, files, "picker"); if (!touch) state.focusInput = true; } else WindlineAttach.add(key, files, "picker"); });
  });
}
// Removing a chip from the keyboard keeps focus in the row (the next chip, else the one before, else the text);
// a tap or click leaves focus alone so a phone keyboard doesn't jump up.
function removeAttachment(id, keepOn) {
  const key = draftKey();
  const items = WindlineAttach.list(key);
  const at = items.findIndex((x) => x.id === id);
  if (at < 0) return;
  const next = items[at + 1] || items[at - 1];
  if (keepOn) state.restoreFocus = next ? `[data-act="${keepOn === "x" ? "att-remove" : "att-open"}"][data-id="${next.id}"]` : "#input";
  WindlineAttach.remove(key, id);
}
document.addEventListener("keydown", (e) => {
  const chip = e.target.closest?.(".att-open, .att-x");
  if (!chip) return;
  const all = $$(".att-open");
  const at = all.indexOf(chip.closest(".att").querySelector(".att-open"));
  if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); removeAttachment(chip.dataset.id, chip.classList.contains("att-x") ? "x" : "open"); }
  else if (e.key === "ArrowLeft" && at > 0) { e.preventDefault(); all[at - 1].focus(); }
  else if (e.key === "ArrowRight") { e.preventDefault(); (all[at + 1] || $("#input"))?.focus(); }
  else if (e.key === "Escape") { e.preventDefault(); $("#input")?.focus(); }
});

function composer(s) {
  const ref = s ? s.model : state.newModel;
  const lbl = modelLabel(ref);
  const chosen = model(ref);
  const chipEffort = chosen?.efforts.includes(s ? s.effort : state.newEffort) ? (s ? s.effort : state.newEffort) : "";
  const chipFast = !!chosen?.fast && !!(s ? s.fast : state.fast);
  const ask = s?.interactions?.[0];
  const busy = !!s?.activeRunId || !!s?.compacting;
  const dkey = s ? s.id : "__new";
  const draft = state.drafts[dkey] || "";
  const blocker = modelBlocker(ref);
  const canSend = !blocker && (!!draft.trim() || WindlineAttach.has(dkey));
  const askHtml = interactionHtml(ask) + queueHtml(s);
  return `<div class="composer-wrap" data-k="composer">
    ${s ? `<button type="button" class="jump" data-act="jump" aria-label="Jump to latest" title="Jump to latest">${icon("arrow-down")}</button>` : ""}
    <div class="composer ${ask ? "asking" : ""}" id="composer">
    <form id="message-form" autocomplete="off">
      ${blocker ? `<div class="model-notice" role="status" data-k="model-notice" data-fx="fold">
        ${icon("circle-alert")}<details id="model-blocker"><summary>${model(ref) ? esc(harness(ref[0]).name) + " needs setup" : "Choose a model"} ${icon("chevron-down")}</summary>
          <p>${esc(blocker)}</p></details>
        <button type="button" class="btn quiet" data-act="check-model">Check again</button>
      </div>` : ""}
      ${askHtml}
      ${WindlineAttach.composerHtml(dkey)}
      <div class="drop-veil" aria-hidden="true"><span>${icon("paperclip")}Drop to attach</span></div>
      <label class="sr" for="input">${s ? "Reply" : "Describe a task"}</label>
      <textarea id="input" ${blocker ? 'aria-describedby="model-blocker"' : ""} rows="1" placeholder="${ask ? "Queue a reply" : s ? "Reply" : "Describe a task"}">${esc(draft)}</textarea>
      <div class="tools">
        <button type="button" class="ibtn attach" data-act="attach" aria-haspopup="menu" aria-expanded="false" aria-label="Attach files" title="Attach files">${icon("paperclip")}</button>
        <button type="button" class="pick model" ${s?.compacting || busy ? "disabled" : ""} data-act="model" aria-haspopup="dialog" aria-controls="model-options" aria-expanded="false" title="${esc(lbl.via ? lbl.name + " · " + lbl.via : "Model")}">
          <span class="sr">Model:</span><span class="pick-id" data-k="m:${esc(ref.join("/"))}" data-fx="rise">${markFor(ref)}<span class="lbl">${esc(lbl.name)}</span></span>${chipEffort ? `<span class="eff">${esc(effortName(chipEffort))}</span>` : ""}${chipFast ? bolt() : ""}${icon("chevron-down", "chev")}
        </button>
        ${approvalControl(s, dkey, busy)}
        <span class="grow"></span>
        ${s ? contextButton(s) : ""}
        ${busy ? `<button type="button" class="ibtn send stop" data-k="stop" data-fx="pop" data-act="stop" aria-label="Stop" title="Stop">${icon("square")}</button>` : ""}
        <button type="submit" class="ibtn send" data-k="send" data-fx="pop" aria-label="${busy ? "Queue message":"Send"}" title="${busy ? "Queue message":"Send"}" ${canSend && !sending.has(dkey) && !approvalChanges.has(dkey) && !s?.compacting && !WindlineAttach.busy(dkey) ? "" : "disabled"}>${icon("arrow-up")}</button>
      </div>
    </form>
    </div>
  </div>`;
}

function contextButton(s) {
  const ctx = state.context[s.id];
  const ctxLabel = ctx != null ? ctx + "% used" : s.usage?.contextTokens != null
    ? s.usage.contextTokens.toLocaleString() + " tokens used" : "usage not reported";
  return `<button type="button" class="ibtn ctx-btn" data-k="context:${s.id}" data-act="context" aria-haspopup="dialog" aria-expanded="false" title="Context">${ring(ctx || 0)}<span class="sr">Context: ${esc(ctxLabel)}</span></button>`;
}

function updateContextUsage(s) {
  if (!s || state.route?.id !== s.id) return;
  const button = $("#composer .ctx-btn");
  if (button) Motion.patchNode(button, contextButton(s), {
    animate: false,
    skipAttr: (el, name) => el === button && name === "aria-expanded",
  });
}

function approvalControl(s, dkey, busy) {
  const owner = !s || s.ownerUserId === WindlineAuth.userId;
  const mode = s && !owner
    ? (s.approvalMode === "restricted" ? "restricted" : "manual")
    : s?.approvalMode || newApprovalMode();
  const choice = approvalMode(mode);
  const blocked = busy || sending.has(dkey) || (s && (!owner || approvalChanges.has(s.id) || s.interactions?.length));
  const title = !owner ? `Shared session runs use ${choice.name} approvals` : busy || s?.interactions?.length ? "Approval mode can change when the session is idle" : "Approval behavior";
  return `<button type="button" class="pick approval-pick" data-act="approval" data-approval="${choice.id}" ${blocked ? "disabled" : ""}
    aria-haspopup="menu" aria-expanded="false" aria-label="Approval behavior: ${esc(choice.name)}" title="${esc(title)}">
    ${icon(choice.icon)}<span class="approval-label">${esc(choice.name)}</span>${icon("chevron-down", "chev")}
  </button>`;
}

async function changeApprovalMode(s, mode) {
  if (!s) {
    state.approvalOverride = { project: state.project, mode };
    render();
    return;
  }
  if (s.ownerUserId !== WindlineAuth.userId || s.activeRunId || s.compacting || s.interactions?.length || approvalChanges.has(s.id)) return;
  if (s.approvalMode === mode) return;
  approvalChanges.add(s.id);
  render();
  try {
    const result = await api("updateSession", { sessionId: s.id, approvalMode: mode });
    if (result.approvalMode !== mode) throw new Error("Agent did not confirm the approval mode.");
    s.approvalMode = result.approvalMode;
  } catch (error) {
    report(error);
  } finally {
    approvalChanges.delete(s.id);
    render();
  }
}

function approvalPicker(t) {
  const s = session(state.route?.id);
  const owner = !s || s.ownerUserId === WindlineAuth.userId;
  if (s && !owner) return;
  const current = s?.approvalMode || newApprovalMode();
  const rows = APPROVAL_MODES.map((item) => `<button class="mi approval-option" role="menuitemradio" aria-checked="${item.id === current}" data-mode="${item.id}">
    ${icon(item.icon)}<span class="grow approval-text"><span class="approval-name">${esc(item.name)}</span><span class="approval-hint">${esc(item.hint)}</span></span>${icon("check", "ck")}
  </button>`).join("");
  openMenu(t, rows, { cls: "choice-menu approval-menu", label: "Approval behavior", above: true });
  onMenu((item, event) => {
    event.stopPropagation();
    const mode = item.dataset.mode;
    if (!mode) return;
    closeMenu();
    void changeApprovalMode(s, mode);
  });
}

// ---------- after render: wiring ----------

// The morph keeps nodes across renders, so each listener is attached once per node.
function afterRender(r) {
  const scroll = $("#scroll");
  if (scroll) {
    const fresh = !scroll._wired;
    if (fresh) {
      scroll._wired = true;
      scroll.addEventListener("scroll", () => {
        trackPin(scroll);
        scheduleJumpState(scroll);
      }, { passive: true });
    }
    if (r.view === "session") {
      // A new session view opens at the latest turn; after that, new content keeps you at the bottom only if you were there.
      if (fresh) scroll.scrollTop = histories.get(r.id)?.scrollTop ?? scroll.scrollHeight;
      else if (state.toBottom) {
        scroll._atBottom = true;
        scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced() ? "auto" : "smooth" });
      }
      else if (state.settings.autoScroll && state.atBottom && !state.keepScroll) scroll.scrollTop = scroll.scrollHeight;
    }
    if (r.view === "session") revealResult();
    jumpState(scroll);
  }
  state.toBottom = false;
  state.keepScroll = false;
  if (r.view !== "settings") state.lastChat = r.id ? "#/s/"+r.id : "#/new";
  const input = $("#input");
  if (input) {
    if (!input._wired) {
      input._wired = true;
      input.addEventListener("input", () => {
        state.drafts[draftKey()] = input.value;
        syncSend();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (state.settings.enterSends || e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
        // Backspace at the very start steps back onto the last attachment; a second Backspace removes it.
        else if (e.key === "Backspace" && input.selectionStart === 0 && input.selectionEnd === 0 && WindlineAttach.has(draftKey())) {
          const chips = $$(".att-open");
          if (chips.length) { e.preventDefault(); chips[chips.length - 1].focus(); }
        }
      });
      // Pasted files attach; any text that came along still pastes as text.
      input.addEventListener("paste", (e) => {
        const files = [...(e.clipboardData?.files || [])];
        if (!files.length) return;
        const text = e.clipboardData.getData("text/plain");
        if (!text) e.preventDefault();
        WindlineAttach.add(draftKey(), files, "paste");
      });
    }
    if (state.focusInput) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); state.focusInput = false; }
  }
  const main = $(".main");
  if (main && !main._dropWired) {
    main._dropWired = true;
    WindlineAttach.dropZone(main, () => !!$("#composer"), ({ files, folders }) => {
      if (folders.length) toast(folders.length === 1 ? `${folders[0]} is a folder. Attach the files inside it, or a zip.` : "Folders can't be attached. Attach their files, or a zip.");
      if (files.length) { WindlineAttach.add(draftKey(), files, "drop"); state.focusInput = !phone(); }
    });
  }
  const fades = $$(".fade");
  for (let i = 0; i < fades.length; i++) fade(fades[i]);
  flushFades();
  const segs = $$(".seg");
  for (let i = 0; i < segs.length; i++) Motion.indicator(segs[i], $("[aria-pressed=true]", segs[i]), $(".seg-thumb", segs[i]));
  if (scroll) WindlineViewer.markLinks(state.viewer.open ? state.viewer.active : null, scroll);
  if (state.restoreFocus) { const el = $(state.restoreFocus); if (el) el.focus(); state.restoreFocus = null; }
}

// Following the latest turn ends only when you scroll up yourself. Growing content and smooth
// programmatic scrolls never unpin, so a reply that streams in during the send animation stays in view.
function trackPin(scroll) {
  const top = scroll.scrollTop;
  if (scroll.scrollHeight - top - scroll.clientHeight <= 48) scroll._atBottom = true;
  else if (top < (scroll._lastTop ?? top) - 1) scroll._atBottom = false;
  scroll._lastTop = top;
}

// "Jump to latest" shows once you've scrolled well away from the newest turn (rAF-coalesced on scroll).
function jumpState(scroll) {
  const btn = $(".jump");
  if (!btn) return;
  const remaining = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
  if (remaining <= 48) scroll._atBottom = true;
  const shown = remaining > Math.max(200, scroll.clientHeight * 0.35);
  if (btn._shown !== shown) {
    btn._shown = shown;
    btn.classList.toggle("is-shown", shown);
  }
  scroll._showJump = (value) => {
    if (btn._shown !== value) {
      btn._shown = value;
      btn.classList.toggle("is-shown", value);
    }
  };
}
function scheduleJumpState(scroll) {
  if (scroll._jRaf) return;
  scroll._jRaf = requestAnimationFrame(() => { scroll._jRaf = 0; jumpState(scroll); });
}

// ---------- actions ----------

document.addEventListener("click", (e) => {
  if (!e.target.isConnected) return;
  const t = e.target.closest("[data-act], [data-seg]");
  if (menuEl && !menuEl.contains(e.target)) {
    const toggleOff = t === menuTrigger;
    closeMenu(toggleOff);
    if (toggleOff) return;
  }
  if (!e.target.closest(".project-slot, [data-act=project-menu], .menu, .dialog, .scrim, .menu-scrim")) closeProjects();
  const link = e.target.closest("[data-open-file], [data-open-url]");
  if (link) {
    const { openFile: path, openUrl, line } = link.dataset;
    if (openUrl && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    e.preventDefault();
    if (!link.closest(".viewer")) state.viewer.trigger = link;
    openFile(openUrl ?? path, Number(line), !!openUrl);
    return;
  }
  if (!t) return;
  if (t.dataset.seg) {
    const theming = t.dataset.seg === "theme";
    state.settings[t.dataset.seg] = t.dataset.val; saveSettings(); state.keepScroll = true;
    theming ? Motion.crossfade(render) : render(); return;
  }
  const a = t.dataset.act;
  const sid = state.route.view === "session" ? state.route.id : null;
  switch (a) {
    case "collapse": setNav("rail"); break;
    case "expand": setNav("open"); break;
    case "palette": palette(t); break;
    case "add-project": firstProjectEditor(); break;
    case "more-sessions": {
      const old = (sidebarLimits.get(state.project) || 120);
      sidebarLimits.set(state.project,old+120);
      renderSideOnly();
      $$(".list .srow > a")[old]?.focus();
      break;
    }
    case "history": palette(t, {history: true}); break;
    case "results": palette(t, state.find.filters); break;
    case "previous": stepResult(-1); break;
    case "next": stepResult(1); break;
    case "end-find": closeFind(); break;
    case "restore": archiveSession(session(sid)); break;
    case "retry": retryTurn(sid, +t.dataset.turn); break;
    case "summary": {
      const turn = state.turns[sid][+t.dataset.turn];
      turn.showSummary = !turn.showSummary;
      state.keepScroll = !state.atBottom;
      render();
      if (turn.showSummary) t.closest(".checkpoint")?.scrollIntoView({block:"nearest", behavior:reduced() ? "auto" : "smooth"});
      break;
    }
    case "parent": openForkSource(session(sid).parent).catch(report); break;
    case "check-model": {
      t.disabled = true;
      t.textContent = "Checking…";
      refreshWorkspace().catch(report).finally(() => {
        t.disabled = false;
        t.textContent = "Check again";
        if (!modelBlocker(session(sid)?.model || state.newModel)) $("#input")?.focus();
      });
      break;
    }
    case "reload": loadSession(sid).catch(report); break;
    case "older": olderMessages(sid,t); break;
    case "rewind": rewind(sid,+t.dataset.turn,t); break;
    case "cancel-queue": cancelQueued(sid,t.dataset.input); break;
    case "drawer": setNav("open"); break;
    case "drawer-close": setNav("rail"); break;
    case "new": state.drawer = false; state.focusInput = true; go("#/new"); break;
    case "project-menu": projectMenu(); break;
    case "row-menu": sessionMenu(t, t.dataset.id); break;
    case "session-menu": sessionMenu(t, t.dataset.id); break;
    case "account": openMenu(t, `<div class="mh">${esc(WindlineAuth.userId)}</div><button class="mi" role="menuitem" data-act="sign-out">${icon("log-out")}<span class="grow">Sign out</span></button>`, { above: true }); break;
    case "model": modelPicker(t); break;
    case "approval": approvalPicker(t); break;
    case "context": contextPop(t); break;
    case "compact": compact(sid); break;
    case "attach": attachMenu(t); break;
    case "att-open": { if (t.getAttribute("aria-disabled") === "true") break; const key = draftKey(); const items = WindlineAttach.list(key).filter((x) => x.state === "ready"); const at = items.findIndex((x) => x.id === t.dataset.id); if (at >= 0) WindlineAttach.openPeek({ files: items, index: at, trigger: t, key }); break; }
    case "att-remove": removeAttachment(t.dataset.id, e.detail === 0 ? "x" : null); break;
    case "att-peek":
    case "att-save": {
      const turn = state.turns[t.dataset.sid]?.[+t.dataset.turn];
      const files = t.hasAttribute("data-reply") ? turn?.replyFiles : turn?.files;
      const index = +t.dataset.i;
      if (!files?.[index]) break;
      if (t.dataset.act === "att-save") void WindlineAttach.download(files[index], t);
      else WindlineAttach.openPeek({ files: WindlineAttach.displayOrder(files), index, trigger: t });
      break;
    }
    case "files": {
      if (state.viewer.open && !state.viewer.active) closePreview();
      else showPreview(null);
      break;
    }
    case "vtab": showPreview(state.viewer.tabs[t.dataset.index] ?? null); break;
    case "vclose": {
      const pane = state.viewer;
      const [removed] = pane.tabs.splice(Number(t.dataset.index), 1);
      if (removed === pane.active && !pane.tabs.length && !pane.list) closePreview();
      else showPreview(removed === pane.active ? pane.tabs.at(-1) ?? null : pane.active);
      break;
    }
    case "vhide": closePreview(); break;
    case "vopen": WindlineViewer.openWindow(state.viewer.active); break;
    case "vmode": state.viewer.active.mode = t.dataset.mode; showPreview(state.viewer.active); break;
    case "trace":
    case "group":
    case "step": {
      const key = t.dataset.key;
      const open = t.getAttribute("aria-expanded") !== "true";
      if (a === "step") {
        // An open singleton can become a group when the next call arrives.
        const group = t.closest(".activity")?.querySelector(".activity-sum");
        if (group) state.openGroups.set(group.dataset.key, true);
        if (open) state.openSteps.add(key);
        else state.openSteps.delete(key);
      } else (a === "trace" ? state.openTraces : state.openGroups).set(key, open);
      state.keepScroll = true;
      state.restoreFocus = `[data-key="${key}"]`;
      render();
      break;
    }
    case "copy": {
      const turn = state.turns[sid]?.[+t.dataset.turn];
      const code = t.closest(".code-block")?.querySelector("pre > code");
      // Prism may normalize whitespace such as non-breaking spaces.
      const source = code?.querySelector("wl-render")?.source ?? code?.textContent;
      const value = source ?? t.dataset.text ?? (t.hasAttribute("data-prompt") ? turn.prompt : replyText(turn));
      if (!navigator.clipboard) toast("Clipboard access is unavailable.");
      else navigator.clipboard.writeText(value).then(()=>copied(t),()=>toast("Couldn’t copy text"));
      break;
    }
    case "jump": {
      const sc = $("#scroll");
      if (!sc) break;
      sc._atBottom = true;
      sc.scrollTo({ top: sc.scrollHeight, behavior: reduced() ? "auto" : "smooth" });
      break;
    }
    case "edit-prompt": editTurn(sid,+t.dataset.turn).catch(report); break;
    case "fork": fork(t.dataset.id, +t.dataset.turn); break;
    case "stop": stop(sid,t); break;
    case "theme-select": {
      state.settings.themePack = t.dataset.id;
      saveSettings();
      state.keepScroll = true;
      Motion.crossfade(render);
      break;
    }
    case "theme-export": {
      const th = window.WindlineThemes?.byId(t.dataset.id);
      if (!th) break;
      const json = window.WindlineThemes.exportTheme(th);
      if (!navigator.clipboard) toast("Clipboard access is unavailable.");
      else navigator.clipboard.writeText(json).then(() => toast(`Copied ${th.name} JSON`), () => toast("Couldn’t copy theme"));
      break;
    }
    case "theme-delete": {
      const id = t.dataset.id;
      const list = (window.WindlineThemes?.custom() || []).filter((x) => x.id !== id);
      window.WindlineThemes?.saveCustom(list);
      if (state.settings.themePack === id) { state.settings.themePack = "mono"; saveSettings(); }
      state.keepScroll = true;
      render();
      toast("Custom theme removed");
      break;
    }
    case "theme-fav": {
      window.WindlineThemes?.toggleFavorite(t.dataset.id);
      state.keepScroll = true;
      render();
      break;
    }
    case "theme-edit":
    case "theme-create": {
      const existing = act === "theme-edit" ? window.WindlineThemes?.byId(t.dataset.id) : null;
      const isEditCustom = !!existing?.custom;
      const initName = isEditCustom ? existing.name : existing ? `${existing.name} Copy` : "";
      const initScheme = existing?.scheme || "dark";
      const initBg = existing?.colors?.bg?.startsWith("#") ? existing.colors.bg : "#171717";
      const initText = existing?.colors?.text?.startsWith("#") ? existing.colors.text : "#ececec";
      const initAccent = existing?.colors?.accent?.startsWith("#") ? existing.colors.accent : "#7aa2f7";
      const initEffect = existing?.effect || "";
      const initCss = existing?.css || "";
      const effectOpts = [
        `<option value="" ${!initEffect ? "selected" : ""}>None</option>`,
        ...Object.entries(window.WindlineThemeEffects?.EFFECTS || { fluid: { label: "Fluid" } }).map(
          ([k, v]) => `<option value="${esc(k)}" ${initEffect === k ? "selected" : ""}>${esc(v.label || k)}</option>`,
        ),
      ].join("");
      const d = dialog(`<h2 id="dlg-h">${isEditCustom ? "Edit theme" : existing ? "Duplicate & edit theme" : "New custom theme"}</h2>
        <form class="workspace-form">
          <label>Name<input type="text" name="name" required maxlength="40" value="${esc(initName)}" placeholder="My Theme"></label>
          <div class="theme-color-row">
            <label>Scheme<select name="scheme"><option value="dark" ${initScheme === "dark" ? "selected" : ""}>Dark</option><option value="light" ${initScheme === "light" ? "selected" : ""}>Light</option></select></label>
            <label>Effect<select name="effect">${effectOpts}</select></label>
          </div>
          <div class="theme-color-row">
            <label>Background<input type="color" name="bg" value="${esc(initBg)}"></label>
            <label>Text<input type="color" name="text" value="${esc(initText)}"></label>
            <label>Accent<input type="color" name="accent" value="${esc(initAccent)}"></label>
          </div>
          <label>Custom CSS (optional)<textarea name="css" rows="4" placeholder=":root { ... }">${esc(initCss)}</textarea></label>
          <p class="field-note" role="alert"></p>
          <div class="acts"><button class="btn" type="button" data-cancel>Cancel</button><button class="btn solid" type="submit">${isEditCustom ? "Save" : "Create"}</button></div>
        </form>`, t);
      $("[data-cancel]", d).onclick = closeDialog;
      $("form", d).onsubmit = (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        const name = String(fd.get("name") || "").trim();
        const scheme = fd.get("scheme") === "light" ? "light" : "dark";
        const effect = String(fd.get("effect") || "") || undefined;
        const colors = window.WindlineThemes.deriveColors({ bg: String(fd.get("bg")), text: String(fd.get("text")), accent: String(fd.get("accent")) }, scheme);
        const css = String(fd.get("css") || "").trim() || undefined;
        const id = isEditCustom ? existing.id : window.WindlineThemes.freshId(name);
        const saved = window.WindlineThemes.validateTheme({ id, name, scheme, colors, css, effect });
        if (!saved) { $(".field-note", d).textContent = "Check theme name or CSS length."; return; }
        const list = window.WindlineThemes.custom();
        const next = isEditCustom ? list.map((x) => (x.id === id ? saved : x)) : [...list, saved];
        window.WindlineThemes.saveCustom(next);
        state.settings.themePack = saved.id;
        saveSettings();
        closeDialog();
        state.keepScroll = true;
        Motion.crossfade(render);
      };
      break;
    }
    case "theme-import": {
      const d = dialog(`<h2 id="dlg-h">Import theme JSON</h2>
        <form class="workspace-form">
          <label>Theme JSON<textarea name="json" rows="8" required placeholder='{"name":"...","scheme":"dark","colors":{...}}'></textarea></label>
          <p class="field-note" role="alert"></p>
          <div class="acts"><button class="btn" type="button" data-cancel>Cancel</button><button class="btn solid" type="submit">Import</button></div>
        </form>`, t);
      $("[data-cancel]", d).onclick = closeDialog;
      $("form", d).onsubmit = (ev) => {
        ev.preventDefault();
        const raw = String(new FormData(ev.currentTarget).get("json") || "");
        const imported = window.WindlineThemes.importTheme(raw);
        if (!imported) { $(".field-note", d).textContent = "Invalid theme JSON."; return; }
        window.WindlineThemes.saveCustom([...window.WindlineThemes.custom(), imported]);
        state.settings.themePack = imported.id;
        saveSettings();
        closeDialog();
        state.keepScroll = true;
        Motion.crossfade(render);
      };
      break;
    }
    case "approval-details": {
      const expand = t.getAttribute("aria-expanded") !== "true";
      t.setAttribute("aria-expanded", String(expand));
      const body = t.closest(".approval-request").querySelector(".ask");
      body.scrollTop = expand ? body.scrollHeight : 0;
      break;
    }
    case "ask": answer(sid, t.dataset.answer, t.dataset.interaction); break;
    case "settings-switch": settingsSwitch(t); break;
    case "toast": closeMenu(); toast(t.dataset.msg); break;
    case "sign-out": closeMenu(); clearWorkspace(); Settings.close().finally(() => WindlineAuth.signOut()); break;
  }
});

document.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.dataset.key === "desktopNotifications") {
    if (t.checked) {
      t.disabled = true;
      t.checked = await ChatNotifications.enableDesktop();
      t.disabled = false;
    } else ChatNotifications.close();
  }
  if (t.dataset.key === "notificationSounds" && t.checked && !ChatNotifications.unlockSound()) {
    t.checked = false;
    toast("Notification sounds are unavailable here.");
  }
  if (t.dataset.key) {
    state.settings[t.dataset.key] = t.type === "checkbox" ? t.checked : t.type === "number" || t.type === "range" ? +t.value : t.value;
    if (t.dataset.key === "hideWork") state.openTraces.clear();
  } else return;
  saveSettings();
  state.keepScroll = true;
  if (t.id) state.restoreFocus = "#"+CSS.escape(t.id);
  render();
});
document.addEventListener("input", (e) => {
  if (e.target.type === "range") { const pct = e.target.parentElement.querySelector(".pct"); if (pct) pct.textContent = e.target.value + "%"; }
});

document.addEventListener("submit", (e) => { if (e.target.id === "message-form") { e.preventDefault(); submit(); } });

document.addEventListener("keydown", (e) => {
  if (state.route?.view === "signin") return;
  if (WindlineAttach.isPeeking()) return;
  if ($(".dialog:not(.is-leaving)") && e.key !== "Escape") return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") { e.preventDefault(); setNav(state.nav === "open" ? "rail" : "open"); return; }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === "KeyO") {
    e.preventDefault();
    closePalette(); closeMenu();
    state.drawer = false; state.focusInput = true; go("#/new");
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if ($(".palette:not(.is-leaving)")) closePalette(); else palette(document.activeElement); return; }
  if (e.key === "Escape") {
    if ($(".palette:not(.is-leaving)")) { closePalette(); return; }
    if (menuEl) { closeMenu(true); return; }
    if ($(".dialog:not(.is-leaving)")) { closeDialog(); return; }
    const projectBack = $(".project-editor:not([hidden]) .project-head button");
    if (projectBack) { projectBack.click(); return; }
    if ($(".project-menu")) { closeProjects(true); return; }
    if (state.drawer) { setNav("rail"); return; }
    if (state.find) { closeFind(); return; }
    if (state.viewer.open && state.route.view === "session" && !e.target.closest("textarea")) closePreview();
  }
});

window.addEventListener("hashchange", () => {
  closeDialog(); closePalette(); state.drawer = false; render();
});
mqDark.addEventListener("change", () => Motion.crossfade(render));
mqPhone.addEventListener("change", () => render());
mqReduce.addEventListener("change", () => render());

function setNav(v) {
  closeMenu();
  if (v === "rail") closeProjects();
  if (phone()) {
    state.drawer = v === "open";
    state.restoreFocus = state.drawer ? ".side-full a, .side-full button" : "[data-act=drawer]";
    render();
    return;
  }
  state.nav = v; store.set("nav", v); state.keepScroll = true;
  state.restoreFocus = v === "rail" ? "[data-act=expand]" : "[data-act=collapse]";
  render();
}
function saveSettings() {
  applyReadingSettings(state.settings);
  store.set("settings", state.settings);
}

// ---------- menus ----------

let menuEl = null, menuTrigger = null;

function openMenu(trigger, html, opts = {}) {
  closeMenu();
  menuTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  const m = document.createElement("div");
  m.className = "menu " + (opts.cls || "");
  m.setAttribute("role", opts.role || "menu");
  if (opts.label) m.setAttribute("aria-label", opts.label);
  m.innerHTML = html;
  if (opts.width) m.style.width = opts.width + "px";
  document.body.append(m);
  menuEl = m;
  if (opts.centered) {
    const scrim = document.createElement("div");
    scrim.className = "scrim menu-scrim";
    m.before(scrim);
    if (opts.role === "dialog") m.setAttribute("aria-modal", "true");
    m.classList.add("centered");
    m.tabIndex = -1;
  } else place(m, trigger, opts);
  if (m.scrollHeight > m.clientHeight + 1) m.classList.add("fade");
  $$(".fade", m).concat(m.classList.contains("fade") ? [m] : []).forEach(fade);
  flushFades();
  const first = opts.focus ? $(opts.focus, m) : $(".mi[aria-checked=true], .mi[aria-selected=true], .mi", m);
  if (opts.role === "dialog" && opts.centered && matchMedia("(pointer: coarse)").matches) m.focus({ preventScroll: true });
  else first?.focus();
  m.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && opts.centered && opts.role === "dialog") {
      const targets = $$("button:not(:disabled), input:not(:disabled)", m).filter(el => el.offsetParent);
      if (targets.length && (document.activeElement === m || document.activeElement === (e.shiftKey ? targets[0] : targets.at(-1)))) {
        e.preventDefault();
        (e.shiftKey ? targets.at(-1) : targets[0]).focus();
      }
      return;
    }
    if (e.key === "Tab" && !opts.allowTab) { e.preventDefault(); closeMenu(true); }
    else moveMenuFocus(e, m);
  });
  return m;
}
function moveMenuFocus(e, m) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const items = $$(".mi:not([hidden]):not(:disabled)", m).filter((x) => x.offsetParent);
  if (e.target.matches("input") && ["Home", "End"].includes(e.key)) return;
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
  else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
}
function place(m, trigger, opts) {
  const r = trigger.getBoundingClientRect();
  // Keep the trigger reachable even when neither side fits the full menu.
  const gap = 6, edge = 8;
  const roomAbove = r.top - gap - edge;
  const roomBelow = innerHeight - r.bottom - gap - edge;
  const height = Math.min(m.offsetHeight, opts.maxHeight ?? Infinity);
  const above = opts.above ? roomAbove >= height || roomAbove >= roomBelow
    : roomBelow < height && roomAbove > roomBelow;
  const limit = Math.min(above ? roomAbove : roomBelow, opts.maxHeight ?? Infinity);
  if (m.offsetHeight > limit) {
    m.style.maxHeight = Math.floor(limit) + "px";
    if (!m.classList.contains("mp")) m.style.overflowY = "auto";
  }
  const mw = m.offsetWidth;
  let left = opts.align === "end" ? r.right - mw : opts.align === "center" ? r.left + r.width / 2 - mw / 2 : r.left;
  left = Math.max(edge, Math.min(left, innerWidth - mw - edge));
  m.style.left = left + "px";
  m.style.top = (above ? r.top - m.offsetHeight - gap : r.bottom + gap) + "px";
  // Menus grow out of their trigger: the origin sits over the trigger's centre, on the side it opens from.
  const ox = Math.max(12, Math.min(mw - 12, r.left + r.width / 2 - left));
  m.style.transformOrigin = `${Math.round(ox)}px ${above ? "100%" : "0%"}`;
  m.classList.toggle("above", above);
}
function closeMenu(refocus) {
  if (!menuEl) return;
  // Picking an item hands focus back to the trigger instead of dropping it, as the menu stops taking input at once.
  const held = menuEl.contains(document.activeElement);
  if (menuEl.previousElementSibling?.classList.contains("menu-scrim")) Motion.leave(menuEl.previousElementSibling);
  if (menuEl.classList.contains("choice-menu")) {
    menuTrigger?.removeAttribute("aria-controls");
    menuEl.removeAttribute("id");
  }
  Motion.leave(menuEl);
  menuEl = null;
  if (menuTrigger) {
    if (menuTrigger instanceof HTMLSelectElement) menuTrigger.removeAttribute("aria-expanded");
    else menuTrigger.setAttribute("aria-expanded", "false");
    if ((refocus || held) && menuTrigger.isConnected) menuTrigger.focus();
  }
  menuTrigger = null;
}
function onMenu(handler) {
  menuEl.addEventListener("click", (e) => {
    const it = e.target.closest(".mi, [data-pick]");
    if (it) handler(it, e);
  });
}

// Measure the content, animate its frame. The content stays at its natural
// height so asynchronous folder results can retarget an in-flight transition.
function watchProjectHeight(slot) {
  if (slot.projectObserver) return;
  const content = $(".project-content", slot);
  let height = content.offsetHeight;
  let animation;
  slot.projectObserver = new ResizeObserver(() => {
    if (!slot.isConnected) return slot.projectObserver.disconnect();
    const next = content.offsetHeight;
    if (!next || next === height) return;
    const from = animation?.playState === "running" ? slot.getBoundingClientRect().height : height;
    height = next;
    animation?.cancel();
    if (reduced()) return;
    animation = slot.animate([{ height: from + "px" }, { height: next + "px" }], {
      duration: 250, easing: "cubic-bezier(.22, 1, .36, 1)",
    });
  });
  slot.projectObserver.observe(content);
}

function closeProjects(refocus = false) {
  const panel = $(".project-menu");
  if (!panel) return;
  panel.remove();
  $$('[data-act="project-menu"]').forEach(b => b.setAttribute("aria-expanded", "false"));
  if (refocus && panel.dataset.openedDrawer && phone()) setNav("rail");
  else if (refocus) $(".project-btn")?.focus({ preventScroll: true });
}

function projectMenu(add = false) {
  // The empty landing already hosts the editor, so the sidebar and palette reuse it instead of opening a second one.
  if (!PROJECTS.length && $(".first-project-slot")) {
    closePalette(); closeMenu();
    if (phone() && state.drawer) setNav("rail");
    firstProjectEditor();
    return;
  }
  if ($(".project-menu")) {
    closeProjects();
    if (!add) return;
  }
  const openedDrawer = phone() && !state.drawer;
  if (openedDrawer || (!phone() && state.nav !== "open")) setNav("open");
  const slot = $(".project-slot");
  if (!slot) return;
  watchProjectHeight(slot);
  const searchTerms = PROJECTS.map(p => (p.name + " " + p.path).toLowerCase());
  const rows = PROJECTS.map(p => `<div class="project-option">
    <button class="mi" aria-pressed="${p.id === state.project}" data-p="${esc(p.id)}">
      ${projectMark(p)}<span class="grow">${esc(p.name)}</span>${p.id === state.project ? icon("check") : ""}</button>
    <button class="ibtn sm" data-project-settings="${esc(p.id)}" aria-label="Settings for ${esc(p.name)}" title="Project settings">${icon("settings")}</button>
    <button class="ibtn sm" data-edit="${esc(p.id)}" aria-label="Edit ${esc(p.name)}" title="Edit project">${icon("pencil")}</button>
    </div>`);
  const pop = document.createElement("section");
  pop.className = "project-menu";
  if (openedDrawer) pop.dataset.openedDrawer = "true";
  pop.setAttribute("aria-label", "Switch project");
  pop.innerHTML = `<div class="project-picker">
    <div class="project-head"><label class="mp-search">${icon("search")}<input aria-label="Find a project" placeholder="Find a project" autocomplete="off"></label>
      <button class="ibtn" data-close-projects aria-label="Close projects">${icon("x")}</button></div>
    <div class="project-results fade">${rows.join("")}</div>
    <div class="mp-empty" role="status" hidden>No matching projects</div>
    <div class="project-actions"><button class="mi" data-add-project>${icon("plus")}Add project</button></div>
    </div><div class="project-editor" hidden></div>`;
  $("#projects", slot).replaceChildren(pop);
  $$('[data-act="project-menu"]').forEach(b => b.setAttribute("aria-expanded", "true"));
  const picker = $(".project-picker", pop);
  const search = $("input", picker);
  const list = $(".project-results", picker);
  fade(list);
  const editor = $(".project-editor", pop);
  const coarse = matchMedia("(pointer: coarse)").matches;
  $("[data-close-projects]", pop).onclick = () => closeProjects(true);
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    searchTerms.forEach((term, index) => { list.children[index].hidden = !term.includes(q); });
    queueFade(list);
    $(".mp-empty", picker).hidden = !!$(".project-option:not([hidden])", list);
  };
  search.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) $(".project-option:not([hidden]) .mi", list)?.click();
  };
  function edit(trigger, p) {
    picker.hidden = true;
    editor.hidden = false;
    projectForm(editor, p, () => {
      if (!PROJECTS.length) return closeProjects(true);
      editor.hidden = true;
      editor.replaceChildren();
      picker.hidden = false;
      Motion.enter(picker, "back");
      trigger.focus({ preventScroll: true });
    });
    Motion.enter(editor, "fwd");
    $(coarse ? ".project-head button" : "[data-browse-folder]", editor).focus({ preventScroll: true });
  }
  picker.addEventListener("keydown", e => moveMenuFocus(e, picker));
  pop.addEventListener("click", e => {
    const it = e.target.closest("[data-p], [data-project-settings], [data-edit], [data-add-project]");
    if (!it) return;
    if (it.dataset.projectSettings) {
      closeProjects();
      go(settingsHref(settingsPageId("windline-agent"), it.dataset.projectSettings));
    } else if (it.dataset.p !== undefined) {
      closeProjects();
      switchProject(it.dataset.p);
    } else edit(it, it.dataset.edit ? project(it.dataset.edit) : null);
  });
  if (add || !PROJECTS.length) edit($("[data-add-project]", picker), null);
  else {
    Motion.enter(picker);
    (coarse ? $("[data-close-projects]", picker) : search).focus({ preventScroll: true });
  }
}

function sessionMenu(t, id) {
  const s = session(id);
  const others = PROJECTS.filter((p) => p.id !== s.project);
  const allowed = canChange(s);
  const item = (action, glyph, text, locked = false) => `<button class="mi ${action === "delete" ? "danger" : ""}" role="menuitem" data-a="${action}" ${locked ? "disabled" : ""}>${icon(glyph)}<span class="grow">${text}</span></button>`;
  const html = [
    s.archived ? "" : item("pin", s.pinned ? "pin-off" : "pin", s.pinned ? "Unpin" : "Pin"),
    item("rename", "pencil", "Rename"),
    !s.archived && state.sessions.some(p => canParent(s, p)) ? item("parent", "corner-down-right", s.parentSessionId ? "Change parent" : "Set parent", !allowed) : "",
    s.parentSessionId ? item("detach", "corner-left-up", "Remove parent", !allowed) : "",
    item("find", "search", "Find in session"),
    s.hasOverride ? item("inherit","settings","Use default model",!allowed) : "",
    item("fork", "git-fork", "Fork", !allowed),
    item("archive", "archive", s.archived ? "Restore" : "Archive", !allowed),
    allowed && others.length ? `<hr><div class="mh">Move to project</div>${others.map((p) => `<button class="mi" role="menuitem" data-a="move" data-p="${p.id}">${projectMark(p, "folder-input")}<span class="grow">${esc(p.name)}</span></button>`).join("")}` : "",
    "<hr>", item("delete", "trash-2", "Delete", !allowed),
    allowed ? "" : '<div class="mh">Finish the current request first.</div>',
  ].join("");
  openMenu(t, html, { align: "end", label: "Session actions" });
  onMenu((it, event) => {
    closeMenu();
    const a = it.dataset.a;
    if (a === "parent") { event.stopPropagation(); parentMenu(t, s); }
    if (a === "detach") setSessionParent(s, null);
    if (a === "archive") archiveSession(s);
    if (a === "find") {
      if (state.route.id !== s.id) {
        window.addEventListener("hashchange", () => palette($("[data-act=session-menu]"), {history: true, scope:"current"}), {once:true});
        go("#/s/" + s.id);
      } else palette(t, {history: true, scope:"current"});
    }
    if (a === "pin") changeSession(s,{pinned:!s.pinned},s.pinned?"Unpinned":"Pinned");
    if (a === "inherit") {
      api("setSessionModel",{sessionId:s.id,model:null}).then(()=>loadSession(s.id)).catch(report);
    }
    if (a === "rename") renameDialog(s, t);
    if (a === "fork") fork(s.id);
    if (a === "move") changeSession(s,{projectId:it.dataset.p},`Moved to ${project(it.dataset.p).name}`);
    if (a === "delete") deleteDialog(s, t);
  });
}

// ---------- scroll fades ----------

// Single shared ResizeObserver + rAF-batched read/write queue; unobserves disconnected nodes to prevent leaks.
const fadeQueue = new Set();
let fadeRaf = 0;
function flushFades() {
  if (!fadeQueue.size) return;
  const targets = [];
  for (const el of fadeQueue) {
    if (!el.isConnected) { fadeRO.unobserve(el); el._fadeWired = false; continue; }
    targets.push([el, el.scrollTop > 1, el.scrollTop + el.clientHeight < el.scrollHeight - 1]);
  }
  fadeQueue.clear();
  for (let i = 0; i < targets.length; i++) {
    const [el, top, bottom] = targets[i];
    if (el._ft !== top) { el._ft = top; el.style.setProperty("--fade-top", top ? "var(--fade)" : "0px"); }
    if (el._fb !== bottom) { el._fb = bottom; el.style.setProperty("--fade-bottom", bottom ? "var(--fade)" : "0px"); }
  }
}
function queueFade(el) {
  fadeQueue.add(el);
  if (!fadeRaf) fadeRaf = requestAnimationFrame(() => { fadeRaf = 0; flushFades(); });
}
const fadeRO = new ResizeObserver((entries) => {
  for (let i = 0; i < entries.length; i++) queueFade(entries[i].target);
});
function fade(el) {
  if (!el._fadeWired) {
    el._fadeWired = true;
    el.addEventListener("scroll", () => queueFade(el), { passive: true });
    fadeRO.observe(el);
  }
  fadeQueue.add(el);
}

// ---------- command palette ----------

let paletteTrigger = null;
function palette(trigger, opts = {}) {
  closeMenu();
  closePalette();
  paletteTrigger = trigger;
  const r = state.route;
  const actions = [
    { label: "New session", hint: project(state.project).name, icon: "square-pen", ...(phone() ? {} : { kbd: NEW_KEY }), run: () => { state.drawer = false; state.focusInput = true; go("#/new"); } },
    ...(r.id ? [{label: "Find in session", icon: "search", run: () => palette(trigger, {history:true, scope:"current"})}] : []),
    { label: "Session history", icon: "history", run: () => palette(trigger, {history: true}) },
    { label: "Add project", icon: "plus", run: () => projectMenu(true) },
    { label: "Settings", icon: "settings", run: () => go("#/settings") },
    ...(phone() ? [] : [{ label: state.nav === "open" ? "Collapse sidebar" : "Expand sidebar", icon: "panel-left", kbd: (isMac ? "⌘" : "Ctrl ") + "B", run: () => setNav(state.nav === "open" ? "rail" : "open") }]),
    ...(r.view === "session" && (FILES[r.id] || []).length ? [{ label: "Show files", icon: "files", run: () => showPreview(null) }] : []),
    ...PROJECTS.filter((p) => p.id !== state.project).map((p) => ({ label: `Switch to ${p.name}`, project: p, run: () => switchProject(p.id) })),
    { label: theme() === "dark" ? "Use light theme" : "Use dark theme", icon: theme() === "dark" ? "sun" : "moon", run: () => { state.settings.theme = theme() === "dark" ? "Light" : "Dark"; saveSettings(); Motion.crossfade(render); } },
  ];
  historyPalette(actions, opts);
}
function closePalette() {
  Motion.leave($(".palette:not(.is-leaving)")); Motion.leave($("[data-palette-scrim]:not(.is-leaving)"));
  if (paletteTrigger && document.contains(paletteTrigger)) paletteTrigger.focus();
  paletteTrigger = null;
}

// ---------- dialogs, toast ----------

let dialogTrigger = null;
function dialog(html, trigger) {
  closeDialog();
  dialogTrigger = trigger;
  if (trigger?.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "true");
  const scrim = document.createElement("div");
  scrim.className = "scrim"; scrim.dataset.dialogScrim = "";
  const d = document.createElement("div");
  d.className = "dialog"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-labelledby", "dlg-h");
  d.innerHTML = html;
  document.body.append(scrim, d);
  scrim.addEventListener("click", closeDialog);
  d.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = $$("button, input, textarea, select", d).filter(el => !el.disabled && !el.closest("[inert]") && el.offsetParent);
    if (e.shiftKey && (document.activeElement === f[0] || !f.includes(document.activeElement))) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  const initial = $("[data-initial-focus]", d) || $("input, textarea", d) || $(".btn:not(.solid)", d);
  initial.focus({ preventScroll: true });
  return d;
}
function closeDialog() {
  Motion.leave($(".dialog:not(.is-leaving)")); Motion.leave($("[data-dialog-scrim]:not(.is-leaving)"));
  if (dialogTrigger?.hasAttribute("aria-expanded")) dialogTrigger.setAttribute("aria-expanded", "false");
  if (dialogTrigger && document.contains(dialogTrigger)) dialogTrigger.focus();
  dialogTrigger = null;
}
function renameDialog(s, trigger) {
  const d = dialog(`<h2 id="dlg-h">Rename session</h2><label class="sr" for="rn">Name</label><input id="rn" value="${esc(s.title)}"><div class="acts"><button class="btn" data-x="cancel">Cancel</button><button class="btn solid" data-x="ok">Save name</button></div>`, trigger);
  const input = $("#rn", d); input.select();
  const save = () => { const v = input.value.trim(); if (v) { closeDialog(); changeSession(s,{title:v}); } };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); save(); }
  });
  d.addEventListener("click", (e) => { const x = e.target.closest("[data-x]")?.dataset.x; if (x === "cancel") closeDialog(); if (x === "ok") save(); });
}
function deleteDialog(s, trigger) {
  const d = dialog(`<h2 id="dlg-h">Delete this session?</h2><p>“${esc(s.title)}” and its history will be removed. Files in the project stay as they are.</p><div class="acts"><button class="btn" data-x="cancel">Cancel</button><button class="btn solid danger" data-x="ok">Delete session</button></div>`, trigger);
  d.addEventListener("click", async (e) => {
    const x = e.target.closest("[data-x]")?.dataset.x;
    if (x === "cancel") closeDialog();
    if (x === "ok") {
      const button = e.target.closest("[data-x]");
      button.disabled = true;
      try { await api("deleteSession",{sessionId:s.id}); }
      catch(error) { button.disabled=false; report(error); return; }
      // Focus moves to the neighbouring row as this one closes up (or to the composer if this session was open).
      const rows = $$(".list .srow:not(.fx-leaving)").map((el) => el.dataset.k);
      const at = rows.indexOf("s:" + s.id);
      const next = at < 0 ? null : (rows[at + 1] || rows[at - 1] || "").slice(2);
      state.sessions = state.sessions.filter((v) => v.id !== s.id);
      forget(s.id);
      dialogTrigger = null; closeDialog(); toast("Session deleted");
      if (state.route.id === s.id) { state.focusInput = true; go("#/new"); }
      else { if (next) state.restoreFocus = `.srow > a[href="#/s/${next}"]`; state.keepScroll = true; render(); }
    }
  });
}
// Toasts stack at the bottom. A new one rises in and the others glide up to make room; each leaves
// on its own after a moment (hovering holds it), and at most three are shown.
const toasts = Object.assign(document.createElement("div"), { className: "toasts" });
toasts.setAttribute("role", "status");
toasts.setAttribute("aria-live", "polite");
function restack(change) {
  const kids = $$(".toast:not(.is-leaving)", toasts);
  const from = kids.map((k) => k.getBoundingClientRect());
  change();
  kids.forEach((k, i) => Motion.glide(k, from[i]));
}
function dismiss(t) {
  if (t.classList.contains("is-leaving")) return;
  clearTimeout(t._timer);
  Motion.leave(t, () => restack(() => {}));
}
function toast(msg) {
  if (!toasts.isConnected) document.body.append(toasts);
  const live = $$(".toast:not(.is-leaving)", toasts);
  const last = live[live.length - 1];
  const arm = (t) => { clearTimeout(t._timer); t._timer = setTimeout(() => dismiss(t), 2400); };
  if (last && last.textContent === msg) { arm(last); Motion.pop(last); return; }
  if (live.length >= 3) dismiss(live[0]);
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  restack(() => toasts.append(t));
  t.addEventListener("pointerenter", () => clearTimeout(t._timer));
  t.addEventListener("pointerleave", () => arm(t));
  arm(t);
}

// Copy confirms in place: the icon pops to a tick for a moment. Screen readers hear "Copied".
const announcer = Object.assign(document.createElement("div"), { className: "sr" });
announcer.setAttribute("aria-live", "polite");
function announce(msg) {
  if (!announcer.isConnected) document.body.append(announcer);
  announcer.textContent = "";
  setTimeout(() => (announcer.textContent = msg), 30);
}
function copied(btn) {
  clearTimeout(btn._copied);
  btn.classList.add("is-frozen", "is-done");
  btn.innerHTML = icon("check", "fx-pop");
  announce("Copied");
  btn._copied = setTimeout(() => {
    btn.classList.remove("is-done");
    btn.innerHTML = icon("copy", "fx-pop");
    btn._copied = setTimeout(() => btn.classList.remove("is-frozen"), 300);
  }, 1400);
}


// Coalesce high-frequency streaming deltas to one rAF paint of ONLY the active turn's `.prose` subtree.
let streamRaf = 0;
let pendingStream = null;
function scheduleStreamTurn(s, turnIndex) {
  const r = state.route;
  if (r.view !== "session" || r.id !== s.id) return;
  pendingStream = { s, turnIndex };
  if (streamRaf) return;
  streamRaf = requestAnimationFrame(() => {
    streamRaf = 0;
    const job = pendingStream;
    pendingStream = null;
    if (!job || state.route.view !== "session" || state.route.id !== job.s.id) return;
    const turn = (state.turns[job.s.id] || [])[job.turnIndex];
    if (!turn) return;
    const prose = $(`#scroll article[data-turn="${job.turnIndex}"] .reply > .prose`);
    if (!prose) { rerenderSession(job.s); return; }
    const streamRoot = $(":scope > .md-stream-shell", prose);
    const block = turn.blocks.at(-1);
    if (!streamRoot || block?.p === undefined) { rerenderSession(job.s); return; }
    const parts = streamParts(block, block.p);
    const oldStableEnd = Number(streamRoot.dataset.stableEnd) || 0;
    const stableAppend = parts.stableEnd < oldStableEnd ? null
      : parts.stableEnd > oldStableEnd ? Transcript.markdownStable(parts.source.slice(oldStableEnd, parts.stableEnd)) : "";
    const sc = $("#scroll");
    const stick = sc ? (sc._atBottom ?? (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 48)) : false;
    StreamFx.patchStream(streamRoot, {
      stableEnd: parts.stableEnd,
      stableHtml: parts.stableHtml,
      stableAppend,
      tailHtml: parts.tailHtml,
    });
    window.WindlineThemeEffects?.pulseThemeEffect();
    if (state.viewer.open) WindlineViewer.markLinks(state.viewer.active, prose);
    if (sc && stick && state.settings.autoScroll) {
      sc._atBottom = true;
      sc._showJump?.(false);
      if (!sc._scrollLatestRaf) sc._scrollLatestRaf = requestAnimationFrame(() => {
        sc._scrollLatestRaf = 0;
        if (sc.isConnected && sc._atBottom) sc.scrollTop = 1e9;
      });
    } else if (sc) {
      scheduleJumpState(sc);
      if (stick && !state.settings.autoScroll) queueFade(sc);
    }
  });
}

function rerenderSession(s) {
  const r = state.route;
  if (r.view !== "session" || r.id !== s.id) { renderSideOnly(); return; }
  const input = $("#input");
  if (input) state.drafts[s.id] = input.value;
  render({ flip: false });
}
// Scoped sidebar-only patch for background session activity: never re-renders the active chat or file viewer.
function renderSideOnly() {
  const r = state.route;
  if (!r || r.view === "settings" || r.view === "signin") return;
  const sideFull = $(".side-full");
  if (!sideFull) { state.keepScroll = true; render(); return; }
  Motion.patchRegion(sideFull, sideSessions(r), {
    animate: true,
    flip: true,
    skipAttr: (el, name) => (el === menuTrigger && (name === "aria-expanded" || name === "aria-controls"))
      || (el.id === "model-blocker" && name === "open"),
  });
  const railEl = $(".rail");
  if (railEl) {
    const tmp = document.createElement("template");
    tmp.innerHTML = rail(r);
    const nextRail = tmp.content.firstElementChild;
    if (nextRail) Motion.patchRegion(railEl, nextRail.innerHTML, { animate: true, flip: false });
  }
  const listEl = $(".side-full .list.fade");
  if (listEl) { fade(listEl); flushFades(); }
}


// Tick the elapsed time of live runs without re-rendering.
setInterval(() => {
  $$("[data-elapsed]").forEach((el) => {
    const run = state.runs[el.dataset.elapsed];
    const base = run ? Date.now() - run.start : (state.liveBase = (state.liveBase || Date.now()), Date.now() - state.liveBase);
    el.textContent = fmtElapsed(base);
  });
}, 1000);

// An idle new-session page rolls over to the next greeting when its slot ends (also after sleep or a
// hidden tab). The morph swaps only the heading, so the draft, focus and any open menu stay put.
let greetingTimer;
function greetTick() {
  clearTimeout(greetingTimer);
  if (document.hidden) return;
  const now = new Date();
  const elapsed = (now.getMinutes() % 30) * MIN + now.getSeconds() * 1000 + now.getMilliseconds();
  greetingTimer = setTimeout(greetTick, SLOT - elapsed);
  const heading = $(".landing h2");
  if (heading && heading.textContent !== greeting()) render();
}
window.addEventListener("pageshow", greetTick);
document.addEventListener("visibilitychange", greetTick);

// Attachments render through the same morph as everything else. A blob stays alive while any draft or message refers to it.
WindlineAttach.init({
  change() { state.keepScroll = true; if (state.route?.view !== "signin") render(); },
  announce,
  toast,
  referenced() {
    const ids = new Set();
    for (const id in state.turns) for (const t of state.turns[id] || []) {
      for (const f of t.files || []) ids.add(f.blobId);
      for (const f of t.replyFiles || []) ids.add(f.blobId);
    }
    return ids;
  },
});

// Hooks for the render scripts and live transport.
window.wl = { state, render, renderSideOnly, scheduleStreamTurn, updateContext: updateContextUsage, go, openFile, setNav, toast, greeting };

// The first frame lands in place: nothing transitions in from the stylesheet's defaults.
applyTheme();
boot().catch(error=>{
  app.innerHTML = '<div class="landing"><div class="empty"><h2>Couldn’t open Windline</h2><p></p><button class="btn">Try again</button></div></div>';
  if (WindlineAuth.signedIn) $(".empty",app).insertAdjacentHTML("beforeend",'<button class="btn quiet" data-act="sign-out">Sign out</button>');
  $("p",app).textContent = error.message;
  $("button",app).onclick = ()=>location.reload();
});
requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove("is-booting")));
