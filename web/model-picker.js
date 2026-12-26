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

// A catalogue's groups: the provider's own family label when it sends one, else its family id.
// Models without either stay under a shared "Other" tab instead of vanishing from the filters.
const MODEL_FAMILY_OTHER = "\u0000other";
function modelFamily(m) {
  const family = m?.metadata?.familyLabel;
  if (typeof family === "string" && family.trim()) return family.trim();
  const id = m?.metadata?.familyUid;
  return typeof id === "string" && id.trim() ? id.trim() : "";
}
function modelFamilyKey(m) {
  return modelFamily(m) || MODEL_FAMILY_OTHER;
}

// "Fusion (Claude Opus 5.6 Medium + SWE-2.1 Medium)" is two models in one name. Split it for
// display and derive the leading model's family ("Claude Opus 5.6") for a second tab row.
function modelCombo(m) {
  const family = modelFamily(m);
  if (!family) return null;
  const prefix = family + " (";
  if (!m.name.startsWith(prefix) || !m.name.endsWith(")")) return null;
  const inner = m.name.slice(prefix.length, -1);
  const separator = inner.indexOf(" + ");
  if (separator < 1) return null;
  return { main: inner.slice(0, separator), sub: "+ " + inner.slice(separator + 3) };
}
function modelSubfamily(m) {
  const combo = modelCombo(m);
  if (!combo) return "";
  let base = combo.main;
  for (let previous = ""; base && base !== previous;) {
    previous = base;
    base = base.replace(/\s+(?:low|medium|high|xhigh|max|fast|thinking)$/i, "");
  }
  return base.trim();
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
  const keys = new Map(models.map(m => [m, JSON.stringify([m.provider, m.id])]));
  const key = m => keys.get(m);
  const isCurrent = m => m.provider === current()[0] && m.id === current()[1];
  const starred = m => favorites.has(key(m));
  const currentModel = models.find(isCurrent) || null;

  const more = models.length > 1;
  // Favourites lead the list; the order is fixed while the menu is open.
  const wasStarred = new Map(models.map(m => [m, starred(m)]));
  const listed = [...models].sort((a, b) => Number(wasStarred.get(b)) - Number(wasStarred.get(a)));
  const byKey = new Map(listed.map(m => [key(m), m]));
  const providers = HARNESSES.filter(h => models.some(m => m.provider === h.id));
  const providerCounts = new Map();
  for (const m of models) providerCounts.set(m.provider, (providerCounts.get(m.provider) || 0) + 1);

  // Large catalogues open on useful tabs instead of thousands of rows. "All" stays one click away.
  const ALL_RENDER_LIMIT = 200, RENDER_CHUNK = 60;
  let providerFilter = "", familyFilter = "", subFilter = "";
  const scoped = () => providerFilter ? models.filter(m => m.provider === providerFilter) : models;
  function countBy(items, pick) {
    const counts = new Map();
    for (const m of items) { const value = pick(m); counts.set(value, (counts.get(value) || 0) + 1); }
    return counts;
  }
  function scopeFamilies() {
    if (!providerFilter && providers.length > 1) return new Map();
    const items = scoped();
    const counts = countBy(items, modelFamilyKey);
    return counts.size > 1 ? counts : new Map();
  }
  function inFamily(m) {
    return !familyFilter || modelFamilyKey(m) === familyFilter;
  }
  function scopeSubfamilies() {
    if (!familyFilter) return new Map();
    const counts = countBy(scoped().filter(inFamily), m => modelSubfamily(m) || MODEL_FAMILY_OTHER);
    return [...counts.keys()].filter(name => name !== MODEL_FAMILY_OTHER).length > 1 ? counts : new Map();
  }
  if (models.length > ALL_RENDER_LIMIT && currentModel) {
    if (providers.length > 1 && providers.some(h => h.id === currentModel.provider)) providerFilter = currentModel.provider;
    const families = scopeFamilies();
    const family = modelFamilyKey(currentModel);
    if ((families.get(family) ?? 0) > 1) familyFilter = family;
    const subfamilies = scopeSubfamilies();
    const subfamily = modelSubfamily(currentModel) || MODEL_FAMILY_OTHER;
    if ((subfamilies.get(subfamily) ?? 0) > 1) subFilter = subfamily;
  }

  const row = m => {
    const { name: provider } = harness(m.provider);
    const combo = modelCombo(m);
    const name = combo
      ? `<span class="grow mp-combo"><span class="mp-name">${esc(combo.main)}</span><small class="mp-sub">${esc(combo.sub)}</small></span>`
      : `<span class="grow">${esc(m.name)}</span>`;
    return `<div class="mp-row" data-key="${esc(key(m))}">
      <button class="mi" aria-pressed="${isCurrent(m)}" title="${esc(m.name + " · " + provider)}">
        ${markFor([m.provider, m.id])}${name}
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
    <div class="mp-tabs-wrap" hidden>
      <div class="mp-tabs" data-tab="provider" role="tablist" aria-label="Providers" hidden></div>
      <div class="mp-tabs" data-tab="family" role="tablist" aria-label="Model families" hidden></div>
      <div class="mp-tabs" data-tab="subfamily" role="tablist" aria-label="Model combinations" hidden></div>
    </div>
    <div class="mp-m fade" role="group" aria-label="Models">
      <div class="mp-rows"></div>
      <div class="mp-empty" role="status" hidden>No matching models</div>
      <button type="button" class="mp-more-btn" hidden></button>
    </div>
  </div>` : ""}`;

  const pop = openMenu(trigger, html, { cls: "mp", role: "dialog", label: "Model", above: true, allowTab: true, focus: ".mp-none" });
  pop.id = "model-options";
  const main = $(".mp-main", pop);
  const all = $(".mp-all", pop);
  const tune = main;
  const search = $("#mp-q", pop);
  const list = $(".mp-m", pop);
  const rowsEl = $(".mp-rows", pop);
  const emptyEl = $(".mp-empty", pop);
  const moreButton = $(".mp-more-btn", pop);
  const tabsWrap = $(".mp-tabs-wrap", pop);
  const tabRows = tabsWrap ? {
    provider: $('[data-tab="provider"]', tabsWrap),
    family: $('[data-tab="family"]', tabsWrap),
    subfamily: $('[data-tab="subfamily"]', tabsWrap),
  } : {};
  const rows = () => $$(".mp-row", pop);
  const modelOf = el => byKey.get(el.closest(".mp-row")?.dataset.key) || null;
  let matches = [], shown = 0;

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

  const queryWords = () => {
    const query = search?.value.trim().toLowerCase() || "";
    return query ? query.split(/\s+/) : [];
  };

  function setTabRow(kind, entries) {
    const row = tabRows[kind];
    if (!row) return;
    row.hidden = !entries.length;
    row.innerHTML = entries.map(entry => `<button type="button" role="tab" class="mp-tab" data-tab="${kind}"
      data-value="${esc(entry.value)}" aria-selected="${entry.active}" tabindex="${entry.active ? "0" : "-1"}" title="${esc(entry.label)}">${esc(entry.label)}<small>${entry.count.toLocaleString()}</small></button>`).join("");
    const active = row.querySelector('.mp-tab[aria-selected="true"]');
    if (!active) return;
    // Keep the selected tab in view when the strip is narrower than its options.
    const tabRect = active.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
    if (tabRect.left < rowRect.left) row.scrollLeft -= rowRect.left - tabRect.left + 8;
    else if (tabRect.right > rowRect.right) row.scrollLeft += tabRect.right - rowRect.right + 8;
  }

  function drawTabs() {
    if (!tabsWrap) return;
    const searching = queryWords().length > 0;
    tabsWrap.hidden = searching;
    if (searching) return;
    setTabRow("provider", providers.length > 1 ? [
      { value: "", label: "All", count: models.length, active: !providerFilter },
      ...providers.map(h => ({ value: h.id, label: h.name, count: providerCounts.get(h.id), active: providerFilter === h.id })),
    ] : []);
    const families = scopeFamilies();
    const familyTotal = [...families.values()].reduce((sum, count) => sum + count, 0);
    const familyTabs = [...families].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    setTabRow("family", families.size > 1 ? [
      { value: "", label: "All", count: familyTotal, active: !familyFilter },
      ...familyTabs.map(([value, count]) => ({
        value, label: value === MODEL_FAMILY_OTHER ? "Other" : value, count, active: familyFilter === value,
      })),
    ] : []);
    const subfamilies = scopeSubfamilies();
    const subTotal = [...subfamilies.values()].reduce((sum, count) => sum + count, 0);
    const subTabs = [...subfamilies].sort((a, b) => a[0].localeCompare(b[0]));
    setTabRow("subfamily", subfamilies.size > 1 ? [
      { value: "", label: "All", count: subTotal, active: !subFilter },
      ...subTabs.map(([value, count]) => ({
        value, label: value === MODEL_FAMILY_OTHER ? "Other" : value, count, active: subFilter === value,
      })),
    ] : []);
  }

  function updateMore() {
    if (!moreButton) return;
    const left = matches.length - shown;
    moreButton.hidden = left <= 0;
    if (left > 0) moreButton.textContent = `Show ${Math.min(RENDER_CHUNK, left)} more · ${left.toLocaleString()} remaining`;
  }
  function drawRows(count) {
    shown = Math.min(count, matches.length);
    rowsEl.innerHTML = matches.slice(0, shown).map(row).join("");
    if (emptyEl) emptyEl.hidden = matches.length > 0;
    updateMore();
  }
  function renderMatches(count) {
    if (!all) return;
    const words = queryWords();
    const searching = words.length > 0;
    matches = listed.filter(m => {
      if (!searching) {
        if (providerFilter && m.provider !== providerFilter) return false;
        if (familyFilter && modelFamilyKey(m) !== familyFilter) return false;
        if (subFilter && (modelSubfamily(m) || MODEL_FAMILY_OTHER) !== subFilter) return false;
      }
      return words.every(word => m._search.includes(word));
    });
    drawTabs();
    drawRows(count ?? (matches.length <= ALL_RENDER_LIMIT ? matches.length : RENDER_CHUNK));
    list.scrollTop = 0;
    queueFade(list);
  }
  function appendMore() {
    if (!all || shown >= matches.length) return;
    const next = matches.slice(shown, shown + RENDER_CHUNK);
    rowsEl.insertAdjacentHTML("beforeend", next.map(row).join(""));
    shown += next.length;
    updateMore();
    queueFade(list);
  }
  list?.addEventListener("scroll", () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 160) appendMore();
  }, { passive: true });
  // ArrowDown from the last rendered row continues into the next batch instead of wrapping.
  list?.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" || event.isComposing) return;
    const target = event.target.closest?.(".mi");
    if (!target) return;
    const items = $$(".mp-rows .mp-row .mi", list);
    if (items.indexOf(target) !== items.length - 1 || shown >= matches.length) return;
    event.preventDefault();
    event.stopPropagation();
    appendMore();
    const next = $$(".mp-rows .mp-row .mi", list)[items.length];
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "nearest" });
  });
  tabsWrap?.addEventListener("keydown", event => {
    const tab = event.target.closest?.(".mp-tab");
    if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const tabs = $$(".mp-tab", tab.parentElement);
    const index = tabs.indexOf(tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next]?.click();
  });

  function page(showAll, query = "") {
    if (!all) return;
    resize(() => {
      main.hidden = showAll;
      all.hidden = !showAll;
      if (showAll) { search.value = query; renderMatches(); }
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

  search?.addEventListener("input", () => renderMatches());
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
    else if (b.matches(".mp-more-btn")) appendMore();
    else if (b.matches(".mp-tab")) {
      if (b.getAttribute("aria-selected") === "true") return;
      const kind = b.dataset.tab, value = b.dataset.value;
      if (kind === "provider") { providerFilter = value; familyFilter = ""; subFilter = ""; }
      else if (kind === "family") { familyFilter = value; subFilter = ""; }
      else if (kind === "subfamily") subFilter = value;
      renderMatches();
      tabRows[kind]?.querySelector('.mp-tab[aria-selected="true"]')?.focus({ preventScroll: true });
      anchor();
    } else if (b.matches(".mp-star")) {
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
