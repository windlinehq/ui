// Windline motion. A render morphs the live DOM instead of replacing it, so nodes keep their focus,
// scroll position and CSS transitions, and only what actually changed enters, leaves or moves.
//
// Markup opts in with four attributes:
//   data-k     a key that matches a node to its old self across renders (unique among siblings)
//   data-sig   optional memoization signature; matching nodes skip subtree diffing in O(1)
//   data-fx    how a keyed node arrives in, and leaves, a parent that stayed:
//                rise   fades up into place                  pop    scales in (status, badges, send/stop)
//                swap   rises, or slides in the way the route went (fwd from the right, back from the left)
//                fold   opens to its height, and closes up as it leaves
//                row    fold plus a short slide from the left (session rows)
//                tab    opens to its width, and closes up as it leaves
//                stagger  its keyed children rise one after another (a project switch)
//   data-flip  a list whose keyed children glide to their new places when the order changes
// Classes starting with fx- or is- belong to script and survive a morph.
// Reduced motion (the OS or the app setting, both set :root[data-motion=reduce]) keeps fades but
// drops travel, scale, blur and size changes.
const Motion = (() => {
  const root = document.documentElement;
  const reduced = () => root.dataset.motion === "reduce";

  let tokens = null;
  const ms = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? (String(v).trim().endsWith("ms") ? n : n * 1000) : d; };
  const T = () => {
    if (tokens) return tokens;
    const cs = getComputedStyle(root);
    const v = (n) => cs.getPropertyValue(n).trim();
    tokens = {
      in: ms(v("--dur-in"), 220), out: ms(v("--dur-out"), 140), move: ms(v("--dur-move"), 260),
      ease: v("--ease-out") || "cubic-bezier(.22, 1, .36, 1)", easeIn: v("--ease-in") || "cubic-bezier(.55, 0, .75, .2)",
    };
    return tokens;
  };

  const key = (n) => (n.nodeType === 1 ? n.getAttribute("data-k") : null);
  const isLeaving = (n) => n.nodeType === 1 && n.classList.contains("fx-leaving");
  const OWNED = /^(fx|is)-/;
  const HAS_OWNED = /(?:^|\s)(?:fx|is)-/;
  const FX_CLASSES = ["fx-in", "fx-pop", "fx-fwd", "fx-back", "fx-row"];

  // ---------- morph ----------

  function syncAttrs(a, b, ctx) {
    const skip = ctx.skipAttr;
    const aAttrs = a.attributes;
    for (let i = aAttrs.length - 1; i >= 0; i--) {
      const name = aAttrs[i].name;
      if (name === "class" || name === "style" || b.hasAttribute(name) || (skip && skip(a, name))) continue;
      a.removeAttribute(name);
    }
    const bAttrs = b.attributes;
    for (let i = 0; i < bAttrs.length; i++) {
      const attr = bAttrs[i];
      const name = attr.name;
      if (name === "class" || name === "style" || (skip && skip(a, name))) continue;
      if (a.getAttribute(name) !== attr.value) a.setAttribute(name, attr.value);
    }
    const aCls = a.getAttribute("class") || "";
    const bCls = b.getAttribute("class") || "";
    if (!HAS_OWNED.test(aCls)) {
      if (aCls !== bCls) bCls ? a.setAttribute("class", bCls) : a.removeAttribute("class");
    } else {
      const owned = [];
      for (const c of a.classList) if (OWNED.test(c)) owned.push(c);
      const wantParts = bCls ? bCls.trim().split(/\s+/) : [];
      for (let i = 0; i < owned.length; i++) if (!wantParts.includes(owned[i])) wantParts.push(owned[i]);
      const want = wantParts.join(" ");
      if (aCls !== want) want ? a.setAttribute("class", want) : a.removeAttribute("class");
    }
    // Only markup-owned inline styles are synced; script-set ones (scroll fades, indicators) stay.
    const st = b.getAttribute("style");
    if (st !== null && a.getAttribute("style") !== st) a.setAttribute("style", st);
  }

  function syncForm(a, b) {
    const tag = a.tagName;
    if (tag === "INPUT") {
      if (a.type === "checkbox" || a.type === "radio") { const c = b.hasAttribute("checked"); if (a.checked !== c) a.checked = c; }
      else if (a !== document.activeElement) { const v = b.getAttribute("value") ?? ""; if (a.value !== v) a.value = v; }
    } else if (tag === "TEXTAREA") { const v = b.textContent; if (a.value !== v) a.value = v; }
    else if (tag === "OPTION") { const s = b.hasAttribute("selected"); if (a.selected !== s) a.selected = s; }
  }

  // Streamed text only grows, so the new tail is appended and a selection inside it survives.
  function patchText(a, b) {
    const was = a.data, now = b.data;
    if (was === now) return;
    if (now.startsWith(was)) a.appendData(now.slice(was.length)); else a.data = now;
  }

  const same = (a, b) => a.nodeType === b.nodeType && (a.nodeType !== 1 || a.tagName === b.tagName);

  function morphNode(a, b, ctx) {
    if (a.nodeType !== 1) { patchText(a, b); return; }
    // O(1) subtree skip when caller stamps an immutable data-sig signature.
    const sig = b.getAttribute("data-sig");
    if (sig !== null && a.getAttribute("data-sig") === sig && !a.classList.contains("fx-leaving")) return;
    syncAttrs(a, b, ctx);
    syncForm(a, b);
    if (a.tagName === "TEXTAREA" || a.classList.contains("is-frozen")) return;
    morphChildren(a, b, ctx);
  }

  function morphChildren(a, b, ctx) {
    const aKids = a.childNodes;
    const oldLen = aKids.length;
    const olds = new Array(oldLen);
    let byKey = null;
    const loose = [];
    for (let i = 0; i < oldLen; i++) {
      const n = aKids[i];
      olds[i] = n;
      const k = key(n);
      if (k !== null) {
        if (byKey === null) byKey = new Map();
        byKey.set(k, n);
      } else if (!isLeaving(n)) loose.push(n);
    }
    const bKids = b.childNodes;
    const bLen = bKids.length;
    const bSnap = new Array(bLen);
    for (let i = 0; i < bLen; i++) bSnap[i] = bKids[i];

    const used = new Set();
    const plan = new Array(bLen);
    let li = 0;
    for (let i = 0; i < bLen; i++) {
      const nb = bSnap[i];
      const k = key(nb);
      let match = null;
      if (k !== null) {
        const o = byKey !== null ? byKey.get(k) : undefined;
        if (o && !used.has(o) && same(o, nb)) match = o;
      } else {
        while (li < loose.length) { const o = loose[li++]; if (same(o, nb)) { match = o; break; } }
      }
      if (match) {
        used.add(match);
        if (isLeaving(match)) revive(match, ctx);
        morphNode(match, nb, ctx);
        plan[i] = [match, false];
      } else plan[i] = [nb, true];
    }
    for (let i = 0; i < oldLen; i++) {
      const o = olds[i];
      if (!used.has(o) && !isLeaving(o)) exit(o, ctx);
    }
    const activeEl = document.activeElement;
    let cur = a.firstChild;
    for (let i = 0; i < bLen; i++) {
      const [node, fresh] = plan[i];
      while (cur && cur !== node && isLeaving(cur)) cur = cur.nextSibling;
      if (cur === node) { cur = cur.nextSibling; continue; }
      // Moving a node drops focus inside it; put focus back where it was.
      const held = !fresh && node.nodeType === 1 && activeEl && node.contains(activeEl) ? activeEl : null;
      a.insertBefore(node, cur);
      if (held && document.activeElement !== held) held.focus({ preventScroll: true });
      if (fresh && ctx.animate && node.nodeType === 1 && node.hasAttribute("data-fx")) ctx.entered.push(node);
    }
  }

  // ---------- enter / exit ----------

  function play(el, ...cls) {
    cls = cls.filter(Boolean);
    if (FX_CLASSES.some((c) => el.classList.contains(c))) { el.classList.remove(...FX_CLASSES); void el.offsetWidth; }
    el.classList.add(...cls);
    const end = (e) => {
      if (e.target !== el) return;
      el.classList.remove(...cls);
      el.style.animationDelay = "";
      el.removeEventListener("animationend", end);
      el.removeEventListener("animationcancel", end);
    };
    el.addEventListener("animationend", end);
    el.addEventListener("animationcancel", end);
  }

  const sides = (axis) => (axis === "x" ? ["width", "marginLeft", "marginRight"] : ["height", "marginTop", "marginBottom"]);

  // Opens a node to its natural size, from zero or from wherever an interrupted exit left it.
  function fold(el, axis, from) {
    if (reduced()) { el.animate([{ opacity: from ? from.opacity : 0 }, { opacity: 1 }], { duration: T().in, easing: "ease" }); return; }
    const [size, m1, m2] = sides(axis);
    const to = el.getBoundingClientRect()[size];
    const cs = getComputedStyle(el);
    const m1v = cs[m1], m2v = cs[m2];
    el.style.overflow = "hidden";
    const a = el.animate([
      { [size]: (from ? from.size : 0) + "px", [m1]: from ? m1v : "0px", [m2]: from ? m2v : "0px", opacity: from ? from.opacity : 0 },
      { [size]: to + "px", [m1]: m1v, [m2]: m2v, opacity: 1 },
    ], { duration: T().move, easing: T().ease });
    el._fx = a;
    el._to = { [size]: to };
    const done = () => { if (el._fx === a) { el._fx = null; el._to = null; el.style.overflow = ""; } };
    a.onfinish = done; a.oncancel = done;
  }

  // Fades a node while the space it held closes up, then removes it. A later render can revive it.
  function collapse(el, axis = "y", then) {
    const [size, m1, m2] = sides(axis);
    const from = el.getBoundingClientRect()[size];
    const cs = getComputedStyle(el);
    const op = cs.opacity, m1v = cs[m1], m2v = cs[m2];
    el._fx?.cancel();
    el.classList.add("fx-leaving");
    el.setAttribute("aria-hidden", "true");
    el.inert = true;
    el.style.overflow = "hidden";
    el._axis = axis;
    const a = el.animate([
      { [size]: from + "px", [m1]: m1v, [m2]: m2v, opacity: op },
      { opacity: 0, offset: 0.6 },
      { [size]: "0px", [m1]: "0px", [m2]: "0px", opacity: 0 },
    ], { duration: T().out + 60, easing: "cubic-bezier(.4, 0, .2, 1)" });
    el._fx = a;
    a.onfinish = () => { if (el._fx === a) { el.remove(); then && then(); } };
  }

  function revive(el, ctx) {
    const [size] = sides(el._axis || "y");
    const from = { size: el.getBoundingClientRect()[size], opacity: +getComputedStyle(el).opacity };
    el._fx?.cancel();
    el._fx = null;
    el.classList.remove("fx-leaving");
    el.removeAttribute("aria-hidden");
    el.inert = false;
    el.style.overflow = "";
    el._from = from;
    if (ctx.animate) ctx.entered.push(el);
  }

  function exit(o, ctx) {
    const fx = o.nodeType === 1 && key(o) !== null ? o.getAttribute("data-fx") : null;
    if (!ctx.animate || reduced() || !o.isConnected || !(fx === "fold" || fx === "row" || fx === "tab")) { o.remove(); return; }
    collapse(o, fx === "tab" ? "x" : "y");
  }

  function enterFx(el, ctx) {
    const fx = el.getAttribute("data-fx");
    const from = el._from;
    delete el._from;
    if (fx === "fold" || fx === "row") fold(el, "y", from);
    else if (fx === "tab") fold(el, "x", from);
    if (from) return;
    if (fx === "row") play(el, "fx-in", "fx-row");
    else if (fx === "rise") play(el, "fx-in");
    else if (fx === "pop") play(el, "fx-pop");
    else if (fx === "swap") play(el, "fx-in", ctx.way === "fwd" ? "fx-fwd" : ctx.way === "back" ? "fx-back" : "");
    else if (fx === "stagger") {
      let idx = 0;
      for (const c of el.children) {
        if (idx >= 14) break;
        if (key(c) !== null && c.hasAttribute("data-fx")) {
          c.style.animationDelay = idx * 16 + "ms";
          play(c, "fx-in");
          idx++;
        }
      }
    }
  }

  // ---------- moves ----------

  // FLIP: `el` has just moved; it starts from `from` (its old viewport box) and eases into place.
  // Measuring the old box with its glide still running makes an interrupted glide continue smoothly.
  function glide(el, from) {
    if (!el || !from || !el.isConnected) return;
    el._glide?.cancel();
    if (reduced()) return;
    const r = el.getBoundingClientRect();
    const dx = from.left - r.left, dy = from.top - r.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el._glide = el.animate([{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: "none" }], { duration: T().move, easing: T().ease, composite: "add" });
  }

  // Compositor-only FLIP slide for pane resizes (sidebar collapse / viewer toggle) — avoids per-frame grid relayout.
  function slidePane(el, fromLeft) {
    if (!el || fromLeft == null || !el.isConnected || reduced()) return;
    el._paneSlide?.cancel();
    const dx = fromLeft - el.getBoundingClientRect().left;
    if (Math.abs(dx) < 1) return;
    el._paneSlide = el.animate([{ transform: `translate3d(${dx}px, 0, 0)` }, { transform: "none" }], { duration: T().move, easing: T().ease });
  }

  function snapshot(rootEl) {
    const lists = rootEl.querySelectorAll("[data-flip]");
    if (!lists.length) return [];
    const out = [];
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i];
      const view = list.getBoundingClientRect();
      const order = [];
      const rects = new Map();
      const kids = list.children;
      for (let j = 0; j < kids.length; j++) {
        const c = kids[j];
        const k = key(c);
        if (k === null || isLeaving(c)) continue;
        order.push(k);
        const r = c.getBoundingClientRect();
        if (r.bottom > view.top && r.top < view.bottom) rects.set(k, r);
      }
      out.push([list, order.join("\n"), rects]);
    }
    return out;
  }

  function settle(flips) {
    for (let i = 0; i < flips.length; i++) {
      const [list, order, rects] = flips[i];
      if (!list.isConnected) continue;
      const kids = [];
      const keys = [];
      for (const c of list.children) {
        const k = key(c);
        if (k !== null && !isLeaving(c)) { kids.push(c); keys.push(k); }
      }
      if (keys.join("\n") === order) continue;
      for (let j = 0; j < kids.length; j++) {
        const k = keys[j];
        if (rects.has(k)) glide(kids[j], rects.get(k));
      }
    }
  }

  // ---------- public ----------

  const sharedTpl = document.createElement("template");

  function patch(rootEl, html, opts = {}) {
    sharedTpl.innerHTML = html;
    const animate = opts.animate !== false && rootEl.childNodes.length > 0;
    const ctx = { animate, way: opts.way || "rise", skipAttr: opts.skipAttr, entered: [] };
    const flips = animate && opts.flip !== false ? snapshot(rootEl) : [];
    morphChildren(rootEl, sharedTpl.content, ctx);
    sharedTpl.innerHTML = "";
    for (let i = 0; i < ctx.entered.length; i++) enterFx(ctx.entered[i], ctx);
    if (flips.length) settle(flips);
  }

  // Scoped patch for a single subtree (e.g., streaming prose or sidebar) without touching the rest of the app.
  function patchRegion(el, html, opts = {}) {
    if (!el) return;
    patch(el, html, { flip: false, ...opts });
  }

  // Replays the swap-in on content changed in place.
  function enter(el, way = "rise") {
    if (!el) return;
    play(el, "fx-in", way === "fwd" ? "fx-fwd" : way === "back" ? "fx-back" : "");
  }
  function pop(el) { if (el) play(el, "fx-pop"); }

  // A copy of `el` fades out where it stood, for content that leaves while its layout changes.
  function ghost(el) {
    if (!el || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const g = el.cloneNode(true);
    g.removeAttribute("id");
    g.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    Object.assign(g.style, { position: "fixed", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", margin: "0", pointerEvents: "none", zIndex: "5" });
    g.setAttribute("aria-hidden", "true");
    g.inert = true;
    document.body.append(g);
    const to = reduced() ? { opacity: 0 } : { opacity: 0, transform: "translate3d(0, -8px, 0) scale(.985)" };
    const a = g.animate([{ opacity: 1 }, to], { duration: T().out + 40, easing: T().easeIn, fill: "forwards" });
    a.onfinish = () => g.remove();
  }

  // Plays the `.is-leaving` exit from style.css, then removes the node. It stops taking input at once.
  function leave(el, then) {
    if (!el || el.classList.contains("is-leaving")) return;
    // A quick second press can interrupt entry. Start the exit at the visible
    // opacity and scale so the menu never flashes fully open first.
    if (el.getAnimations().some((a) => a.animationName && a.playState === "running")) {
      const { opacity, transform } = getComputedStyle(el);
      el.style.opacity = opacity;
      el.style.transform = transform;
    }
    el.classList.add("is-leaving");
    el.setAttribute("aria-hidden", "true");
    el.inert = true;
    el.removeAttribute("id");
    el.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    let ran = false;
    const fin = () => { if (ran) return; ran = true; el.remove(); then && then(); };
    el.addEventListener("animationend", (e) => { if (e.target === el && e.animationName.startsWith("fx-out")) fin(); });
    setTimeout(fin, T().out + 120);
  }

  // A sliding indicator (segmented thumb, tab underline) placed under the active item; it glides by CSS transition.
  // Caches last coordinates to avoid redundant style writes and layout thrash on unchanged renders.
  function indicator(box, active, ind, settle = true) {
    if (!box || !ind) return;
    if (!active) {
      if (ind._pos !== "hidden") { ind._pos = "hidden"; ind.style.opacity = "0"; }
      return;
    }
    const x = active.offsetLeft, y = active.offsetTop;
    const w = active._to?.width ?? active.offsetWidth;
    const h = active._to?.height ?? active.offsetHeight;
    const pos = `${x},${y},${w},${h}`;
    if (ind._pos === pos && ind._placed) return;
    const first = !ind._placed;
    if (first) ind.style.transition = "none";
    ind.style.opacity = "";
    ind.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    ind.style.width = w + "px";
    ind.style.height = h + "px";
    ind._pos = pos;
    if (first) { void ind.offsetWidth; ind.style.transition = ""; ind._placed = true; }
    const folds = [...box.children].map((c) => c._fx).filter(Boolean);
    if (settle && folds.length) Promise.all(folds.map((a) => a.finished.catch(() => {}))).then(() => { if (active.isConnected) { ind._pos = null; indicator(box, active, ind, false); } });
  }

  // Theme changes crossfade the whole page where the browser can.
  function crossfade(fn) {
    if (!document.startViewTransition || reduced()) { fn(); return; }
    document.startViewTransition(fn);
  }

  return { patch, patchRegion, enter, pop, glide, slidePane, ghost, leave, collapse, indicator, crossfade, reduced };
})();
