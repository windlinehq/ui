function effortName(effort) {
  return effort === "Xhigh" ? "Extra high" : effort;
}

function modelFastButton(pressed, attrs = "") {
  return `<button type="button" class="ibtn mp-fast" aria-label="Fast mode" title="Fast mode · May increase usage" aria-pressed="${!!pressed}" ${attrs}>${bolt()}</button>`;
}

// Both pickers use provider/model pairs scoped to the signed-in account.
function modelFavorites() {
  const name = "modelFavorites:" + WindlineAuth.userId;
  const saved = store.get(name, []);
  const favorites = new Set(Array.isArray(saved) ? saved : []);
  return {
    has: key => favorites.has(key),
    toggle(key) {
      if (!favorites.delete(key)) favorites.add(key);
      store.set(name, [...favorites]);
      return favorites.has(key);
    },
  };
}

// Which lab made a model, for colouring its controls: its own mark (state.js), else the harness's.
// Thinking Machines has no mark yet, so its colour is matched by name.
function modelBrand(m) {
  if (!m) return "";
  if (/inkling|thinking.?machines/i.test(`${m.id} ${m.name}`)) return "inkling";
  return m.logo || harness(m.provider)?.logo || "";
}

// A small menu on the model chip: effort and Fast for the current model. Its name
// opens the whole catalogue in the same menu, which grows to hold it.
function modelPicker(trigger) {
  const sessionState = state.route.view === "session" ? session(state.route.id) : null;
  const current = () => sessionState ? sessionState.model : state.newModel;
  const effort = () => sessionState ? sessionState.effort : state.newEffort;
  const fast = () => sessionState ? sessionState.fast : state.fast;
  const models = HARNESSES.flatMap(h => h.models.filter(isPickerVisibleModel)
    .sort((a, b) => Number(!!b.metadata?.default) - Number(!!a.metadata?.default)
      || (a.metadata?.pickerOrder ?? 0) - (b.metadata?.pickerOrder ?? 0)));
  if (!models.length) { toast("No models available. Check your provider settings."); synchronize(); return; }

  const favorites = modelFavorites();
  const key = m => JSON.stringify([m.provider, m.id]);
  const isCurrent = m => m.provider === current()[0] && m.id === current()[1];
  const starred = m => favorites.has(key(m));

  const more = models.length > 1;
  // Favourites lead the list; the order is fixed while the menu is open.
  const listed = [...models].sort((a, b) => Number(starred(b)) - Number(starred(a)));

  const row = m => {
    const { name: provider } = harness(m.provider);
    return `<div class="mp-row" data-key="${esc(key(m))}">
      <button class="mi" aria-pressed="${isCurrent(m)}" title="${esc(m.name + " · " + provider)}">
        ${markFor([m.provider, m.id])}<span class="grow">${esc(m.name)}</span>
        ${m.runBlockedReason ? `<span class="mp-note" title="${esc(m.runBlockedReason)}">Setup needed</span>` : m.ctx ? `<span class="mp-note">${esc(m.ctx)}</span>` : ""}
        ${icon("check", "ck")}
      </button>
      <button class="ibtn mp-star" aria-label="Favorite ${esc(m.name)}" aria-pressed="${starred(m)}">${icon("star")}</button>
    </div>`;
  };
  // Fast, the effort name over the current model, reset; then the effort slider.
  function mainHtml() {
    const m = model(current());
    const known = !!m && models.some(isCurrent);
    const efforts = known ? m.efforts : [];
    const hasFast = known && !!m.fast;
    const name = known ? `${markFor(current())}<span class="grow">${esc(m.name)}</span>` : "<span>Choose a model</span>";
    return `<div class="mp-tune-h">
        ${hasFast ? modelFastButton(fast()) : "<span></span>"}
        <div class="mp-head">
          ${efforts.length ? '<span class="mp-effort" aria-live="polite"></span>' : ""}
          <button class="mp-model" ${more ? `aria-label="Change model${known ? ": " + esc(m.name) : ""}"` : "disabled"}>${name}${more ? icon("chevron-right") : ""}</button>
        </div>
        ${efforts.length > 1 ? `<button class="ibtn mp-reset" aria-label="Reset effort" title="Reset effort">${icon("rotate-ccw")}</button>` : "<span></span>"}
      </div>
      ${efforts.length > 1 ? `<div class="mp-slider" style="--steps:${efforts.length - 1}">
        <span class="mp-dots" aria-hidden="true">${efforts.map(() => "<i></i>").join("")}</span>
        <span class="mp-knob" aria-hidden="true"></span>
        <input type="range" min="0" max="${efforts.length - 1}" step="1" aria-label="Effort">
      </div>` : ""}`;
  }
  const html = `<div class="mp-page mp-main mp-tuning" data-brand="${modelBrand(model(current()))}">${mainHtml()}</div>
  ${more ? `<div class="mp-page mp-all" hidden>
    <div class="mp-top">
      <button class="ibtn mp-back" aria-label="Back">${icon("chevron-left")}</button>
      <label class="mp-search">${icon("search")}<input id="mp-q" aria-label="Search models" placeholder="Search models" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="mp-m fade" role="group" aria-label="Models">${listed.map(row).join("")}<div class="mp-empty" role="status" hidden>No matching models</div></div>
  </div>` : ""}`;

  const pop = openMenu(trigger, html, { cls: "mp", role: "dialog", label: "Model", above: true, allowTab: true, focus: ".mp-none" });
  pop.id = "model-options";
  const main = $(".mp-main", pop);
  const all = $(".mp-all", pop);
  const tune = main;
  const search = $("#mp-q", pop);
  const list = $(".mp-m", pop);
  const rows = () => $$(".mp-row", pop);
  const modelOf = el => models.find(m => key(m) === el.closest(".mp-row").dataset.key);

  // Open from the chip's edge so a taller page grows away from the composer.
  function anchor() {
    const r = trigger.getBoundingClientRect();
    const above = pop.classList.contains("above");
    const room = (above ? r.top : innerHeight - r.bottom) - 14;
    pop.style.maxHeight = Math.floor(room) + "px";
    if (above) { pop.style.top = "auto"; pop.style.bottom = Math.round(innerHeight - r.top + 6) + "px"; }
  }
  anchor();

  function drawTune() {
    main.dataset.brand = modelBrand(model(current()));
    main.innerHTML = mainHtml();
    syncTune();
  }

  function syncTune(preview) {
    const m = model(current());
    $(".mp-fast", tune)?.setAttribute("aria-pressed", String(fast()));
    if (!m?.efforts.length) return;
    const index = preview ?? m.efforts.indexOf(effort());
    $(".mp-effort", tune).textContent = index < 0 ? "Effort" : effortName(m.efforts[index]);
    const slider = $(".mp-slider", tune);
    if (!slider) return;
    const input = $("input", slider);
    input.value = String(Math.max(index, 0));
    input.setAttribute("aria-valuetext", index < 0 ? "Not set" : effortName(m.efforts[index]));
    slider.style.setProperty("--at", String(Math.max(index, 0)));
    slider.classList.toggle("unset", index < 0);
    $$(".mp-dots i", slider).forEach((dot, i) => dot.classList.toggle("on", i < index));
    const reset = $(".mp-reset", tune);
    if (reset) reset.style.visibility = effort() === preferredEffort(m) ? "hidden" : "";
  }

  async function pick(ref, nextEffort, nextFast, finish = false) {
    if (pop.hasAttribute("aria-busy") || sessionState?.activeRunId || sessionState?.compacting) return;
    const before = current();
    pop.setAttribute("aria-busy", "true");
    state.keepScroll = true;
    await chooseModel(sessionState, ref, nextEffort, nextFast);
    if (!sessionState) render();
    pop.removeAttribute("aria-busy");
    if (pop !== menuEl) return;
    if (finish) return closeMenu(true);
    if (before[0] !== current()[0] || before[1] !== current()[1]) {
      rows().forEach(r => $(".mi", r).setAttribute("aria-pressed", String(isCurrent(modelOf(r)))));
      resize(drawTune);
    } else syncTune();
  }

  function select(button, finish) {
    const m = modelOf(button);
    if (!m) return;
    if (isCurrent(m)) return finish ? closeMenu(true) : all && !all.hidden && page(false);
    void pick([m.provider, m.id], m.efforts.includes(effort()) ? effort() : preferredEffort(m), !!m.fast && fast(), finish);
    if (!finish && all && !all.hidden) page(false);
  }

  // Grow or shrink the menu to its new content instead of jumping.
  function resize(change, incoming) {
    const from = pop.offsetHeight;
    pop._resize?.cancel();
    change();
    anchor();
    const to = pop.offsetHeight;
    if (reduced() || from === to) return;
    pop._resize = pop.animate([{ height: from + "px" }, { height: to + "px" }],
      { duration: 220, easing: "cubic-bezier(.22,1,.36,1)" });
    incoming?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 40, easing: "ease-out", fill: "backwards" });
  }

  function page(showAll, query = "") {
    if (!all) return;
    resize(() => {
      main.hidden = showAll;
      all.hidden = !showAll;
      if (showAll) { search.value = query; filter(); }
    }, showAll ? all : main);
    if (showAll) {
      const coarse = matchMedia("(pointer: coarse)").matches;
      (coarse && !query ? $('.mi[aria-pressed="true"]', list) || list : search).focus({ preventScroll: true });
      const active = $('.mi[aria-pressed="true"]', list);
      if (!query && active) active.scrollIntoView({ block: "nearest" });
      fade(list);
      flushFades();
    } else (pop.querySelector(".mp-model:enabled") || main).focus({ preventScroll: true });
  }

  function filter() {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    for (const r of $$(".mp-row", list)) r.hidden = !words.every(word => modelOf(r)._search.includes(word));
    $(".mp-empty", list).hidden = !!$(".mp-row:not([hidden])", list);
    list.scrollTop = 0;
    queueFade(list);
  }

  search?.addEventListener("input", filter);
  pop.addEventListener("input", event => {
    if (event.target.type === "range") syncTune(Number(event.target.value));
  });
  pop.addEventListener("change", event => {
    if (event.target.type !== "range") return;
    void pick(current(), model(current()).efforts[Number(event.target.value)], fast());
  });
  pop.addEventListener("click", event => {
    const b = event.target.closest("button");
    if (!b) return;
    event.stopPropagation();
    if (b.matches(".mp-model")) page(true);
    else if (b.matches(".mp-back")) page(false);
    else if (b.matches(".mp-star")) {
      const m = modelOf(b);
      b.setAttribute("aria-pressed", String(favorites.toggle(key(m))));
    } else if (b.matches(".mi")) select(b, event.detail === 0);
    else if (b.matches(".mp-fast")) void pick(current(), effort(), !fast());
    else if (b.matches(".mp-reset")) void pick(current(), preferredEffort(model(current())), fast());
  });
  pop.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const onAll = all && !all.hidden;
    if (onAll && event.key === "Escape") { event.stopPropagation(); page(false); return; }
    if (event.target === search && event.key === "Enter") {
      event.preventDefault();
      const first = $(".mp-row:not([hidden]) .mi", list);
      if (first) select(first, true);
      return;
    }
    // Typing on the first page starts a search of every model.
    if (all && !onAll && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      page(true, event.key);
    }
  });
  pop.addEventListener("focusout", e => {
    // The chip's own click toggles the menu closed; closing here as well would reopen it.
    if (menuEl === pop && e.relatedTarget && e.relatedTarget !== trigger && !pop.contains(e.relatedTarget)) closeMenu();
  });
  syncTune();
  // A model with nothing to tune opens straight to the list.
  if (more && !$(".mp-slider, .mp-fast", main)) page(true);
  else ($(".mp-slider input", main) || $(".mp-model:enabled", main) || pop).focus({ preventScroll: true });
  anchor();
}
