// ---------- icons and styles (kept here so style.css and icons.js stay untouched) ----------

(() => {
  const paths = {
    "bot": '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/>',
    "corner-down-right": '<path d="m15 10 5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
    "corner-left-up": '<path d="M14 9 9 4 4 9"/><path d="M20 20h-7a4 4 0 0 1-4-4V4"/>',
    "circle-check": '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  };
  const sprite = document.getElementById("wl-icons");
  if (sprite) for (const n in paths) if (!document.getElementById("i-" + n)) sprite.insertAdjacentHTML("beforeend", `<symbol id="i-${n}" viewBox="0 0 24 24">${paths[n]}</symbol>`);

  const css = `
/* Sidebar: a parent carries a chevron in its leading slot; children sit indented under it. */
.kid-node { contain: layout style; }
.kid-tog {
  position: absolute; z-index: 1; left: 4px; top: 50%; width: 22px; height: 22px; margin-top: -11px;
  display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--r-small); background: none; color: var(--faint);
  transition: color var(--dur-micro) ease, background-color var(--dur-micro) ease;
}
.kid-tog:hover { color: var(--text); background: var(--selected); }
.kid-tog .chev { width: 14px; height: 14px; transition: transform var(--dur-move) var(--ease-out); }
.kid-tog[aria-expanded="true"] .chev { transform: rotate(90deg); }
.kids { margin-left: 18px; overflow: hidden; }
.kids .kids .kids .kids { margin-left: 0; }
.srow .kid-mark { position: absolute; left: 9px; top: 50%; width: 13px; height: 13px; margin-top: -6.5px; color: var(--faint); }
@media (hover: none) { .kid-tog { width: 28px; height: 28px; margin-top: -14px; left: 1px; } }
/* Parent conversation: a card listing the children a turn started. */
.kid-card { margin: 0 0 16px; padding: 12px 6px 6px; border: 1px solid var(--line); border-radius: var(--r-surface); background: var(--raised); scroll-margin-top: 40px; }
.kid-card-h { margin: 0; padding: 0 12px 6px; font-size: 13px; font-weight: 550; color: var(--text); }
.kid-card ul { margin: 0; padding: 0; list-style: none; }
.kid-item {
  position: relative; display: flex; align-items: center; gap: 12px; min-height: 34px; padding: 0 12px 0 26px;
  border-radius: var(--r-control); color: var(--text); font-size: 13.5px; text-decoration: none;
  transition: background-color var(--dur-micro) ease, transform var(--dur-micro) var(--ease-out);
}
.kid-item::before { content: ""; position: absolute; left: 13px; top: 50%; width: 4px; height: 4px; margin-top: -2px; border-radius: 50%; background: var(--line-strong); }
.kid-item:hover, .kid-item:focus-visible { background: var(--hover); }
.kid-item:active { transform: scale(.985); }
.kid-item[data-unread] .kt { font-weight: 600; }
.kid-item .kt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kid-item .km { flex: none; font-size: 12px; color: var(--faint); }
.kid-item .ks { flex: none; display: inline-flex; align-items: center; gap: 5px; min-width: 62px; justify-content: flex-end; font-size: 12.5px; color: var(--faint); }
.kid-item .ks .icon { width: 13px; height: 13px; }
.kid-item[data-state="running"] .ks { color: var(--muted); }
.kid-item[data-state="needs"] .ks { color: var(--text); font-weight: 600; }
.kid-item[data-state="failed"] .ks { color: var(--danger); }
.kid-item[data-state="archived"] .kt { color: var(--muted); }
@media (max-width: 720px) { .kid-item .km { display: none; } .kid-item { min-height: 40px; } }
.step-line a.lbl { color: inherit; text-decoration: none; font-size: 13px; }
.step-line a.lbl:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--line-strong); }
.step-line a.lbl b { font-weight: 500; color: var(--text); }
/* Child conversation: the header path links back up; phones get a back button instead. */
.bar .kid-crumb { display: inline-block; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; color: var(--faint); text-decoration: none; border-radius: 6px; transition: color var(--dur-micro) ease; }
.bar .kid-crumb:hover { color: var(--text); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.bar .kid-crumb:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
.bar .kid-missing { font-style: italic; }
.bar .kid-up { display: none; flex: none; color: var(--muted); }
@media (max-width: 720px) { .bar .kid-crumb, .bar .kid-more, .bar .kid-missing { display: none; } .bar .kid-up { display: inline-grid; margin-left: -2px; } }
:root[data-motion="reduce"] :is(.kid-tog .chev, .kid-item) { transition: none; }
:root[data-motion="reduce"] .kid-item:active { transform: none; }
@media (prefers-reduced-motion: reduce) { .kid-tog .chev { transition: none; } }
`;
  const style = document.createElement("style");
  style.id = "wl-children-css";
  style.textContent = css;
  document.head.append(style);
})();

// ---------- relationships ----------

const kidParent = (s) => (s?.parentSessionId ? session(s.parentSessionId) : undefined);
// Children in the order they were started. Archived children are left out unless asked for.
function kidsOf(id, withArchived = false) {
  return (childrenById.get(id) || []).filter((c) => (withArchived || !c.archived)).sort((a, b) => a.at - b.at);
}
// Only the immediate visible parent determines nesting. An orphan can still
// have children of its own. Leave malformed cycles at the top level.
function kidNested(s) {
  const seen = new Set([s.id]);
  for (let p = kidParent(s); p && !p.archived && p.project === s.project; p = kidParent(p)) {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
  }
  return seen.size > 1;
}
function sidebarChildren(id) {
  return kidsOf(id).filter(kidNested);
}
function kidDescends(s, ancestorId) {
  const seen = new Set();
  for (let p = kidParent(s); p && !seen.has(p.id); p = kidParent(p)) { if (p.id === ancestorId) return true; seen.add(p.id); }
  return false;
}
// The most pressing state among the active descendants, for a collapsed parent.
function kidRollup(id, seen = new Set()) {
  const out = { running: 0, needs: 0, failed: 0, total: 0 };
  if (seen.has(id)) return out;
  seen.add(id);
  for (const c of sidebarChildren(id)) {
    out.total++;
    if (c.status === "running" || c.compacting) out.running++;
    if (c.status === "needs") out.needs++;
    if (c.status === "failed") out.failed++;
    const deep = kidRollup(c.id, seen);
    out.running += deep.running; out.needs += deep.needs; out.failed += deep.failed;
  }
  return out;
}

// ---------- sidebar ----------

const kidOpen = Object.create(null);
// Open while you are in the subtree, unless you closed it; a toggle is remembered for this tab.
function kidExpanded(s, r) {
  if (s.id in kidOpen) return kidOpen[s.id];
  const cur = r.view === "session" ? session(r.id) : null;
  return !!cur && (cur.id === s.id || kidDescends(cur, s.id));
}
function kidAgg(id) {
  const roll = kidRollup(id);
  return roll.needs ? `<span class="status needs">${icon("hand")}${roll.needs > 1 ? roll.needs + " need you" : "Needs you"}</span>`
    : roll.running ? `<span class="status running">${icon("loader", "spin")}<span class="shim">${roll.running} running</span></span>`
    : roll.failed ? `<span class="status failed">${icon("circle-alert")}${roll.failed} failed</span>` : "";
}
// A session row plus, when it has children, a chevron in its leading slot and the children
// indented under it (recursively). A closed parent that is idle itself shows its children's state.
function kidRow(s, r) {
  const kids = sidebarChildren(s.id);
  let row = srow(s, r);
  if (!kids.length) return row;
  const open = kidExpanded(s, r);
  const label = plural(kids.length, "child session", "child sessions");
  const verb = open ? "Hide" : "Show";
  const tog = `<button class="kid-tog" data-kid-toggle="${s.id}" aria-expanded="${open}" aria-controls="kids-${s.id}" aria-label="${verb} ${label} of ${esc(s.title)}" title="${verb} ${label}">${icon("chevron-right", "chev")}</button>`;
  row = row.replace('class="srow"', 'class="srow has-kids"').replace(`<a href="#/s/${s.id}">`, () => tog + `<a href="#/s/${s.id}">`);
  if (!open && !s.status && !s.compacting) { const agg = kidAgg(s.id); if (agg) row = row.replace('<span class="when"', agg + '<span class="when"'); }
  return `<div class="kid-node" data-k="kn:${s.id}" data-fx="row">${row}${open
    ? `<div class="kids" id="kids-${s.id}" role="group" aria-label="Child sessions of ${esc(s.title)}" data-k="kg" data-fx="fold">${kids.map((c) => kidRow(c, r)).join("")}</div>` : ""}</div>`;
}
// A child listed on its own (its parent is archived, elsewhere or gone) carries a small mark.
function kidMark(s) {
  if (!s.parentSessionId || kidNested(s)) return "";
  const p = kidParent(s);
  return `<svg class="icon kid-mark" role="img" aria-label="Child session"><title>${p ? "Child of " + esc(p.title) : "Child session; the parent is no longer available"}</title><use href="#i-corner-down-right"/></svg>`;
}

// ---------- the parent conversation ----------

const KID_STATE = { running: "Running", needs: "Needs you", failed: "Failed" };
function kidState(c) {
  if (!c) return "gone";
  if (c.archived) return "archived";
  if (c.compacting) return "running";
  const last = (state.turns[c.id] || []).at(-1);
  if (!c.status && (last?.stopped || c.lastStatus === "cancelled")) return "stopped";
  return c.status || "done";
}
function kidStatusHtml(c) {
  const st = kidState(c);
  if (st === "running") return `<span class="status running">${icon("loader", "spin")}<span class="shim">Running</span></span>`;
  if (st === "needs") return `<span class="status needs">${icon("hand")}Needs you</span>`;
  if (st === "failed") return `<span class="status failed">${icon("circle-alert")}Failed</span>`;
  if (st === "stopped") return `<span class="status running">${icon("square")}Stopped</span>`;
  if (st === "archived") return `<span class="status running">${icon("archive")}Archived</span>`;
  return "";
}
// Resolve the persisted parent run against the loaded turns. Children linked without a run
// (parentSessionId only) are listed after the last turn.
function kidsOfTurn(s, i) {
  const last = (state.turns[s.id] || []).length - 1;
  return kidsOf(s.id, true).filter((c) => (c.spawnTurn ?? last) === i || (i === last && c.spawnTurn > last));
}
function kidSig(s, i) {
  return kidsOfTurn(s, i).map((c) => c.id + ":" + kidState(c) + ":" + (c.unread ? 1 : 0) + ":" + c.title).join(",");
}
const KID_WORD = { running: "Running", needs: "Needs you", failed: "Failed", stopped: "Stopped", archived: "Archived", done: "Finished" };
function kidLine(s, i) {
  const kids = kidsOfTurn(s, i);
  if (!kids.length) return "";
  const item = (c) => {
    const st = kidState(c);
    const lead = st === "running" ? icon("loader", "spin") : st === "needs" ? icon("hand") : st === "failed" ? icon("circle-alert") : "";
    const word = st === "running" ? `<span class="shim">Running</span>` : KID_WORD[st];
    return `<li data-k="kc:${c.id}"><a class="kid-item" href="#/s/${c.id}" data-state="${st}" ${c.unread ? "data-unread" : ""}>
      <span class="kt">${esc(c.title)}</span><span class="km">${esc(modelLabel(c.model).name)}</span><span class="ks">${lead}${word}</span></a></li>`;
  };
  const n = plural(kids.length, "child session", "child sessions");
  const head = kids.every((c) => c.spawnTurn === i) ? "Started " + n : kids.some((c) => c.spawnTurn === i) ? n : "Child sessions";
  return `<section class="kid-card" data-k="kids" data-fx="rise" aria-label="${head}">
    <h3 class="kid-card-h">${head}</h3><ul>${kids.map(item).join("")}</ul></section>`;
}
// A "Started child session" step in the trace links to the child, with its live state.
function kidStep(st) {
  const c = session(st.child);
  if (!c) return `<span class="lbl">${esc(st.label)}</span><span class="tag">no longer available</span>`;
  const tag = { running: "running", needs: "needs you", failed: "failed", stopped: "stopped", archived: "archived" }[kidState(c)] || "done";
  return `<a class="lbl" href="#/s/${c.id}">${esc(st.label)} <b>${esc(c.title)}</b></a><span class="tag ${tag === "failed" ? "bad" : ""}">${tag}</span>`;
}

// ---------- the child conversation ----------

// The header reads project / ancestors / this session, like a path. Ancestors are links; with
// more than two, the middle ones fold into "…" (its tooltip names them).
function kidAncestors(s) {
  const out = [], seen = new Set([s.id]);
  for (let p = kidParent(s); p && !seen.has(p.id); p = kidParent(p)) { out.unshift(p); seen.add(p.id); }
  return out;
}
function kidCrumb(s) {
  if (!s.parentSessionId) return "";
  const sep = `<span class="crumb-sep">/</span>`;
  const list = kidAncestors(s);
  if (!list.length) return `<span class="crumb kid-missing" title="The parent session is no longer available">Unavailable session</span>${sep}`;
  const link = (p) => `<a class="crumb kid-crumb" href="#/s/${p.id}" ${p.id === s.parentSessionId ? `data-kid-up="${s.id}"` : ""} title="${esc(p.title)}${p.archived ? " (archived)" : ""}">${esc(p.title)}</a>${sep}`;
  if (list.length <= 2) return list.map(link).join("");
  const mid = list.slice(1, -1).map((p) => p.title).join(" / ");
  return link(list[0]) + `<span class="crumb kid-more" title="${esc(mid)}">…</span>${sep}` + link(list.at(-1));
}
// Phones hide the path, so a child gets a back-to-parent button there instead.
function kidUp(s) {
  const p = kidParent(s);
  return p ? `<a class="ibtn kid-up" href="#/s/${p.id}" data-kid-up="${s.id}" title="Back to ${esc(p.title)} (Alt+↑)" aria-label="Back to parent session: ${esc(p.title)}" aria-keyshortcuts="Alt+ArrowUp">${icon("corner-left-up")}</a>` : "";
}
// Palette hint for a child row.
function kidHint(s) {
  if (!s.parentSessionId) return "";
  const p = kidParent(s);
  return p ? "Child of " + p.title : "Child session";
}

// ---------- behaviour ----------

// Going back lands on the turn that started the child.
function kidGoUp(id) {
  const c = session(id), p = kidParent(c);
  if (!p) return false;
  state.returnChild = id;
  state.restoreFocus = `.kid-card a[href="#/s/${c.id}"]`;
  return true;
}
document.addEventListener("click", (e) => {
  const up = e.target.closest("[data-kid-up]");
  if (up && !e.metaKey && !e.ctrlKey && !e.shiftKey) { kidGoUp(up.dataset.kidUp); return; }
  const t = e.target.closest("[data-kid-toggle]");
  if (!t) return;
  const s = session(t.dataset.kidToggle);
  if (!s) return;
  kidOpen[s.id] = t.getAttribute("aria-expanded") !== "true";
  state.restoreFocus = `[data-kid-toggle="${s.id}"]`;
  state.keepScroll = true;
  renderSideOnly();
  afterKidToggle();
}, true);
function afterKidToggle() {
  if (state.restoreFocus) { const el = $(state.restoreFocus); if (el) el.focus(); state.restoreFocus = null; }
}
// Alt+↑ returns from a child to its parent. In the sidebar, ←/→ on a disclosure closes/opens it.
document.addEventListener("keydown", (e) => {
  if ($(".dialog:not(.is-leaving), .palette:not(.is-leaving)")) return;
  const t = e.target.closest?.("[data-kid-toggle]");
  if (t && (e.key === "ArrowRight" || e.key === "ArrowLeft") && (t.getAttribute("aria-expanded") === "true") !== (e.key === "ArrowRight")) { e.preventDefault(); t.click(); return; }
  if (state.route?.view === "session" && e.altKey && e.key === "ArrowUp" && !e.metaKey && !e.ctrlKey && !e.target.closest?.("textarea, input")) {
    const c = session(state.route.id);
    if (c && kidGoUp(c.id)) { e.preventDefault(); go("#/s/" + c.parentSessionId); }
  }
});

// Change only the session hierarchy. A fork's source message stays intact.
function canParent(child, parent) {
  return parent && !parent.archived && parent.project === child.project &&
    parent.id !== child.id && parent.id !== child.parentSessionId && !kidDescends(parent, child.id);
}

function setSessionParent(child, parent) {
  if (!canChange(child) || (parent ? !canParent(child, parent) : !child.parentSessionId)) return;
  if (parent) kidOpen[parent.id] = true;
  changeSession(child, { parentSessionId: parent?.id ?? null });
}

function parentMenu(trigger, child) {
  const rows = state.sessions.filter(s => canParent(child, s))
    .map(s => `<button class="mi" role="menuitem" data-parent="${esc(s.id)}">${icon("corner-down-right")}<span class="grow">${esc(s.title)}</span></button>`);
  const pop = openMenu(trigger, `<label class="mp-search">${icon("search")}<input placeholder="Find a parent" aria-label="Find a parent"></label>
    ${rows.join("")}<div class="mp-empty" hidden>No matching sessions</div>`,
    { label: "Set parent", width: 280, maxHeight: 340, focus: "input" });
  const search = $("input", pop);
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    for (const row of $$(".mi", pop)) row.hidden = !row.textContent.toLowerCase().includes(q);
    $(".mp-empty", pop).hidden = !!$(".mi:not([hidden])", pop);
  };
  search.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) $(".mi:not([hidden])", pop)?.click();
  };
  onMenu(row => {
    const parent = session(row.dataset.parent);
    closeMenu(true);
    if (parent) setSessionParent(child, parent);
  });
}

// Accept only a drag that started on a session in this tab, never an external URL.
let sessionDrag, dropTarget;
function clearSessionDrag() {
  sessionDrag = null;
  dropTarget?.removeAttribute("data-drop");
  dropTarget = null;
  app.removeAttribute("data-detaching");
}
document.addEventListener("dragstart", e => {
  const row = e.target.closest(".list .srow");
  if (!row) return;
  const child = session(row.dataset.session);
  if (!canChange(child)) return e.preventDefault();
  sessionDrag = child;
  e.dataTransfer.clearData();
  e.dataTransfer.setData("application/x-windline-session", child.id);
  e.dataTransfer.effectAllowed = "move";
  if (child.parentSessionId) app.setAttribute("data-detaching", "");
});
document.addEventListener("dragover", e => {
  if (!sessionDrag) return;
  let target = e.target.closest(".list .srow, .detach-session");
  if (target?.dataset.session && !canParent(sessionDrag, session(target.dataset.session))) target = null;
  if (target !== dropTarget) {
    dropTarget?.removeAttribute("data-drop");
    dropTarget = target;
    target?.setAttribute("data-drop", "");
  }
  if (!target) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
});
document.addEventListener("drop", e => {
  if (!sessionDrag) return;
  e.preventDefault();
  const child = sessionDrag;
  const target = dropTarget;
  clearSessionDrag();
  if (!target?.contains(e.target)) return;
  if (target.matches(".detach-session")) setSessionParent(child, null);
  else {
    const parent = session(target.dataset.session);
    if (parent) setSessionParent(child, parent);
  }
});
document.addEventListener("dragend", clearSessionDrag);
