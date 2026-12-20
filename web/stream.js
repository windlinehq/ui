// Streamed replies. Motion morphs the prose in place, and this module softens what each frame adds:
//   - newly appended characters fade up out of a slight blur. When a burst arrives, its pieces are
//     spread across the usual gap between frames, so the text sweeps in instead of landing as a block
//   - new blocks (paragraphs, list items, code, tables, rules) rise into place
// Fresh text is wrapped in short-lived <wl-tail> elements. They are unwrapped before every morph, so
// the morph only ever sees settled text, and re-wrapped afterwards with their animation clocks intact.
// Rich text (<wl-render>, which owns its own DOM) is never wrapped; it rises as a block.
const StreamFx = (() => {
  const TAIL = "WL-TAIL";
  const FADE = 380;      // per-piece fade
  const MAX_SPREAD = 160; // a burst is revealed over at most this long
  const MAX_PIECES = 6;
  const MAX_CHUNK = 4000; // larger jumps (a reload, a catch-up) appear without the sweep
  const BLOCKS = new Set(["P", "LI", "PRE", "BLOCKQUOTE", "TABLE", "TR", "HR", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "DL", "DT", "DD", "DETAILS", "IMG", "WL-RENDER"]);
  const BLOCK_CLASS = /(?:^|\s)(?:code-block|md-table|md-alert|md-details)(?:\s|$)/;

  const now = () => document.timeline.currentTime ?? performance.now();
  const reduced = () => Motion.reduced();

  // Character offsets count text outside rich text and controls. Counting uses native textContent,
  // and only the tail, where streaming happens, is walked node by node.
  const SKIP = "wl-render, button, svg";
  function length(root) {
    let n = root.textContent.length;
    for (const el of root.querySelectorAll(SKIP)) if (!el.parentElement.closest(SKIP)) n -= el.textContent.length;
    return n;
  }
  const accept = (n) => n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT
    : n.tagName === "WL-RENDER" || n.tagName === "BUTTON" || n.tagName === "svg" ? NodeFilter.FILTER_REJECT
    : NodeFilter.FILTER_SKIP;
  // Text nodes that reach past `from`, last first, as [node, offset].
  function tail(root, total, from) {
    const out = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: accept });
    let end = total;
    let n = walk.lastChild();
    while (n && n.nodeType !== 3) n = walk.lastChild() || walk.previousNode();
    for (; n && end > from; n = walk.previousNode()) {
      if (n.nodeType !== 3) continue;
      end -= n.length;
      out.push([n, end]);
    }
    return out;
  }

  function unwrap(root) {
    const tails = root.getElementsByTagName("wl-tail");
    if (!tails.length) return;
    const parents = new Set();
    for (const el of [...tails]) {
      const p = el.parentNode;
      if (!p) continue;
      while (el.firstChild) p.insertBefore(el.firstChild, el);
      el.remove();
      parents.add(p);
    }
    for (const p of parents) p.normalize();
  }

  // Wraps [start, end) of the counted text in <wl-tail> pieces and starts (or resumes) their fades.
  function wrap(list, piece) {
    const { start, end, born, delay } = piece;
    for (let i = 0; i < list.length; i++) {
      let [node, at] = list[i];
      if (at >= end) continue;
      if (at + node.length <= start) break;
      const a = Math.max(start, at) - at;
      const b = Math.min(end, at + node.length) - at;
      if (b <= a) continue;
      if (b < node.length) node.splitText(b);
      if (a > 0) node = node.splitText(a);
      if (!/\S/.test(node.data)) continue;
      const el = document.createElement("wl-tail");
      node.parentNode.insertBefore(el, node);
      el.appendChild(node);
      const anim = el.animate(reduced()
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }],
      { duration: FADE, delay, easing: "cubic-bezier(.22, 1, .36, 1)", fill: "backwards" });
      anim.startTime = born;
    }
  }

  function enterBlocks(records, root, list, oldLen) {
    const added = new Set();
    for (const r of records) for (const n of r.addedNodes) {
      if (n.nodeType !== 1 || !n.isConnected || n.tagName === TAIL) continue;
      if (!BLOCKS.has(n.tagName) && !BLOCK_CLASS.test(n.getAttribute("class") || "")) continue;
      const host = n.parentElement?.closest("wl-render");
      if (host && root.contains(host)) continue;
      added.add(n);
    }
    if (!added.size) return;
    const offset = new Map(list);
    for (const el of added) {
      // Only the outermost new block moves, and only if its text is new. A paragraph that became a
      // list item as more text arrived keeps still.
      let up = el.parentElement, nested = false;
      while (up && up !== root) { if (added.has(up)) { nested = true; break; } up = up.parentElement; }
      if (nested) continue;
      const first = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      if (first && !(offset.get(first) >= oldLen)) continue;
      el.animate(reduced()
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
      { duration: 300, easing: "cubic-bezier(.22, 1, .36, 1)", fill: "backwards" });
    }
  }

  const state = new WeakMap();
  function stateOf(root) {
    let s = state.get(root);
    if (!s) state.set(root, (s = { pieces: [], last: 0, gap: 60, timer: 0 }));
    return s;
  }

  function settle(root) {
    const s = stateOf(root);
    clearTimeout(s.timer);
    s.timer = 0;
    s.pieces = [];
    unwrap(root);
  }

  function finish(root, s, before, records) {
    const total = length(root);
    const t = now();
    if (s.last) s.gap = s.gap * 0.7 + Math.min(250, t - s.last) * 0.3;
    s.last = t;

    if (total < before) s.pieces = [];
    s.pieces = s.pieces.filter((p) => p.born + p.delay + FADE > t && p.end <= total);

    const added = total - before;
    if (added > 0 && added <= MAX_CHUNK && document.visibilityState === "visible") {
      const spread = reduced() ? 0 : Math.min(MAX_SPREAD, s.gap);
      const count = Math.max(1, Math.min(MAX_PIECES, Math.ceil(added / 8)));
      for (let i = 0; i < count; i++) {
        const start = before + Math.round((added * i) / count);
        const end = before + Math.round((added * (i + 1)) / count);
        if (end > start) s.pieces.push({ start, end, born: t, delay: (spread * i) / count });
      }
    }
    const from = Math.min(before, ...s.pieces.map((p) => p.start));
    const nodes = tail(root, total, from);
    if (added > 0 && added <= MAX_CHUNK) enterBlocks(records, root, nodes, before);
    for (let i = s.pieces.length - 1; i >= 0; i--) wrap(nodes, s.pieces[i]);

    clearTimeout(s.timer);
    if (s.pieces.length) {
      const until = Math.max(...s.pieces.map((p) => p.born + p.delay + FADE)) - t;
      s.timer = setTimeout(() => { if (root.isConnected) settle(root); }, until + 40);
    } else s.timer = 0;
  }

  // Morphs `root` to `html`, animating what the frame added. Use instead of Motion.patchRegion for
  // prose that is streaming in.
  function patch(root, html) {
    const s = stateOf(root);
    unwrap(root);
    const before = length(root);
    const watch = new MutationObserver(() => {});
    watch.observe(root, { childList: true, subtree: true });
    Motion.patchRegion(root, html, { animate: false, flip: false });
    const records = watch.takeRecords();
    watch.disconnect();
    finish(root, s, before, records);
  }

  function patchStream(root, { stableEnd, stableHtml, stableAppend, tailHtml }) {
    const stable = root?.querySelector(":scope > .md-stream-stable");
    const tailRoot = root?.querySelector(":scope > .md-stream-tail");
    if (!root || !stable || !tailRoot) return;
    const s = stateOf(root);
    unwrap(root);
    const before = length(root);
    const watch = new MutationObserver(() => {});
    watch.observe(root, { childList: true, subtree: true });

    const oldEnd = Number(root.dataset.stableEnd) || 0;
    if (stableEnd < oldEnd) Motion.patchRegion(stable, stableHtml, { animate: false, flip: false });
    else if (stableAppend) {
      const template = document.createElement("template");
      template.innerHTML = stableAppend;
      stable.append(template.content);
    }
    Motion.patchRegion(tailRoot, tailHtml, { animate: false, flip: false });
    root.dataset.stableEnd = String(stableEnd);
    root.dataset.tailEmpty = tailHtml ? "0" : "1";

    const records = watch.takeRecords();
    watch.disconnect();
    finish(root, s, before, records);
  }

  return { patch, patchStream, settle };
})();
