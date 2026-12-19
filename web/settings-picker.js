// Only the current draft's description decides which models can be selected.
function settingsIsModelRef(value) {
  return typeof value?.provider === "string" && typeof value.model === "string";
}

function settingsModelMatches(option, value) {
  if (!settingsIsModelRef(option.value)) return settingsSameValue(option.value, value);
  return option.value.provider === value?.provider && option.value.model === value?.model;
}

function settingsModelCapabilities(option) {
  // Core 0.3.0 drops both fields. Only look up an already permitted model,
  // and keep explicit draft restrictions, including [] and false.
  if (option.efforts !== undefined || option.supportsFast !== undefined) return option;
  const { provider, model: id } = option.value;
  const known = model([provider, id]);
  return { efforts: known?.efforts.map(level => level.toLowerCase()), supportsFast: known?.fast };
}

function settingsPickModel(option, current) {
  if (!settingsIsModelRef(option.value)) return option.value;
  const { efforts, supportsFast } = settingsModelCapabilities(option);
  const next = { ...option.value };
  if (efforts?.includes(current?.effort)) next.effort = current.effort;
  if (supportsFast && typeof current?.fast === "boolean") next.fast = current.fast;
  return next;
}

function settingsProviderName(provider) {
  return provider ? pluginBrands.get(provider)?.displayName || settingsHumanize(provider) : "";
}

function settingsChoiceName(value) {
  if (settingsIsModelRef(value)) return value.provider + "/" + value.model;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function settingsModelTuning(ref, option, context, id) {
  const { efforts, supportsFast } = settingsModelCapabilities(option);
  const levels = efforts ?? (ref.effort ? [ref.effort] : []), disabled = context.disabled ? "disabled" : "";
  let controls = "";
  if (levels.length || ref.effort) {
    // An empty selection removes just the effort, restoring the provider default.
    const choices = levels.map(level => `<option value="${settingsEscape(JSON.stringify(level))}" ${ref.effort === level ? "selected" : ""}>${settingsEscape(effortName(titleCase(level)))}</option>`).join("");
    const missing = ref.effort && !levels.includes(ref.effort)
      ? `<option selected disabled>Unavailable · ${settingsEscape(ref.effort)}</option>` : "";
    controls += `<label for="${id}-effort">Effort</label><select id="${id}-effort" ${settingsSchemaAttrs(context, ["effort"])} ${disabled}>
      <option value="" ${ref.effort ? "" : "selected"}>Default</option>${missing}${choices}</select>`;
  }
  if (supportsFast || ref.fast) {
    if (supportsFast === false) controls += '<span class="help">Fast unavailable</span>';
    controls += modelFastButton(ref.fast, `id="${id}-fast" data-settings-fast="${settingsEscape(context.key)}" data-settings-provider="${settingsEscape(context.provider)}" ${disabled}`);
  }
  if (!controls) return "";
  const brand = modelBrand(model([ref.provider, ref.model]));
  return `<div class="settings-tuning mp-tuning" data-brand="${settingsEscape(brand)}">${controls}</div>`;
}

function settingsPickerField(kind, value, context, id) {
  const { options, key, provider } = context;
  let label, logo = "", tuning = "", disabled = context.disabled;
  if (kind === "model") {
    const selected = options.find(o => settingsModelMatches(o, value));
    const ref = settingsIsModelRef(value) ? value : null;
    const available = options.some(o => !o.disabled);
    if (!available) disabled = true;
    if (value === undefined) label = available ? "Choose model" : "No models available";
    else if (!selected || selected.disabled) label = "Unavailable · " + settingsChoiceName(value);
    else {
      const via = settingsProviderName(ref?.provider || selected.provider);
      label = selected.label + (via ? " · " + via : "");
      if (ref) {
        logo = markFor([ref.provider, ref.model]);
        tuning = settingsModelTuning(ref, selected, context, id);
      }
    }
  } else {
    const values = Array.isArray(value) ? value : [];
    if (!options.length && !values.length) disabled = true;
    if (!values.length) label = options.length ? "None selected" : "No choices available";
    else if (values.length === 1) {
      const selected = options.find(o => settingsSameValue(o.value, values[0]));
      label = selected ? selected.label : "Unavailable · " + settingsChoiceName(values[0]);
      if (selected?.provider) label += " · " + settingsProviderName(selected.provider);
    } else label = values.length + " selected";
  }
  return `<div class="settings-picker">
    <button type="button" id="${id}" data-settings-picker="${settingsEscape(key)}" data-settings-provider="${settingsEscape(provider)}"
      aria-haspopup="dialog" aria-expanded="false" aria-labelledby="${id}-label ${id}-value" title="${settingsEscape(label)}" ${disabled ? "disabled" : ""}>
      ${logo}<span id="${id}-value">${settingsEscape(label)}</span>${icon("chevron-down")}</button>
    ${tuning}
  </div>`;
}

function settingsOpenPicker(record, key, trigger) {
  if (menuTrigger === trigger) return closeMenu(true);
  const schema = record.description.schema.properties[key], meta = schema["x-windline"];
  const kind = meta.control, single = kind === "model";
  const options = settingsFieldOptions(record.description, meta, schema);
  const current = () => {
    const value = settingsDraftValue(record, key);
    return single || Array.isArray(value) ? value : [];
  };
  const initial = current();
  const selected = single ? [] : [...initial];
  const favorites = single && modelFavorites();
  const noun = kind === "tools" ? "tools" : kind === "multiselect" ? "choices" : "models";
  const title = schema.title || settingsHumanize(key);
  const rows = options.map(option => {
    const ref = single && settingsIsModelRef(option.value) ? option.value : null;
    const provider = ref?.provider || option.provider;
    const name = settingsProviderName(provider);
    const pair = ref && [ref.provider, ref.model];
    const favoriteKey = pair && JSON.stringify(pair);
    const checked = single ? settingsModelMatches(option, initial) : selected.some(v => settingsSameValue(v, option.value));
    return { option, provider, name, pair, favoriteKey, checked,
      search: [option.label, provider, name, settingsChoiceName(option.value)].join(" ").toLowerCase() };
  });
  // Keep missing values until explicitly removed, including after a provider disappears.
  for (const value of selected) {
    if (options.some(o => settingsSameValue(o.value, value))) continue;
    const label = settingsChoiceName(value);
    rows.unshift({ option: { label, value }, checked: true, missing: true, search: label.toLowerCase() });
  }
  if (single) rows.sort((a, b) => Number(favorites.has(b.favoriteKey)) - Number(favorites.has(a.favoriteKey)));

  const groups = new Map();
  rows.forEach((row, index) => {
    const { option, pair, favoriteKey, name, provider, checked, missing } = row;
    const group = single ? "" : missing ? null : provider || "";
    if (!groups.has(group)) groups.set(group, []);
    const logo = pair ? markFor(pair) : "";
    const hint = [single && name, option.description].filter(Boolean).join(" · ");
    const star = favoriteKey ? `<button type="button" class="ibtn mp-star" aria-pressed="${favorites.has(favoriteKey)}"
      aria-label="Favorite ${esc(option.label)} · ${esc(name)}">${icon("star")}</button>` : "";
    const state = single ? `aria-pressed="${checked}"` : `role="checkbox" aria-checked="${checked}"`;
    groups.get(group).push(`<div class="mp-row" data-index="${index}">
      <button type="button" class="mi" ${state} ${option.disabled ? "disabled" : ""} title="${esc(settingsChoiceName(option.value))}">
        ${single ? logo : `<span class="settings-check">${icon("check")}</span>`}
        <span class="grow">${esc(option.label)}${hint ? `<small>${esc(hint)}</small>` : ""}</span>${single ? icon("check", "ck") : ""}
      </button>${star}</div>`);
  });
  const body = [...groups].map(([group, items]) => {
    const name = group === null ? "Unavailable" : settingsProviderName(group);
    const logo = pluginBrands.get(group)?.logo;
    return `<div role="group" ${name ? `aria-label="${esc(name)}"` : ""}>
      ${name ? `<div class="mh">${logo ? logoSpan(logo) : ""}${esc(name)}</div>` : ""}${items.join("")}</div>`;
  }).join("");
  const html = `<div class="mp-top">
    <label class="mp-search">${icon("search")}<input aria-label="Search ${noun}" placeholder="Search ${noun}" autocomplete="off" spellcheck="false"></label>
    <button type="button" class="ibtn" aria-label="Close">${icon("x")}</button></div>
    <div class="mp-m fade">${body}<div class="mp-empty" role="status" hidden>No matching ${noun}</div></div>
    ${single ? "" : `<div class="settings-picker-footer"><span role="status">${selected.length} selected</span><button type="button" class="btn sm">Done</button></div>`}`;
  const pop = openMenu(trigger, html, { cls: "mp settings-choices", role: "dialog", label: title, centered: phone(),
    focus: ".mp-search input", width: Math.min(innerWidth - 28, 356), align: "end" });
  // Keep the search field in place when filtering an above-trigger or centered menu.
  pop.style.height = pop.offsetHeight + "px";
  const search = $("input", pop), list = $(".mp-m", pop);
  const items = $$(".mp-row", list);
  search.addEventListener("input", () => {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    for (const item of items) item.hidden = !words.every(word => rows[item.dataset.index].search.includes(word));
    for (const group of $$('[role="group"]', list)) group.hidden = !$(".mp-row:not([hidden])", group);
    $(".mp-empty", list).hidden = items.some(item => !item.hidden);
    list.scrollTop = 0;
    queueFade(list);
  });
  search.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    $('.mp-row:not([hidden]) .mi:enabled', list)?.click();
  });
  pop.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled || menuEl !== pop) return;
    event.stopPropagation();
    const item = button.closest(".mp-row");
    if (!item) return closeMenu(true);
    const row = rows[item.dataset.index], option = row.option;
    if (button.matches(".mp-star")) {
      button.setAttribute("aria-pressed", String(favorites.toggle(row.favoriteKey)));
      return;
    }
    // A draft refresh can replace available choices while this menu is open.
    if (trigger.disabled || !trigger.isConnected || !settingsSameValue(current(), single ? initial : selected) ||
        !settingsSameValue(options, settingsFieldOptions(record.description, meta, schema))) {
      closeMenu(true);
      return toast("Choices changed. Open the picker again.");
    }
    if (single) {
      closeMenu(true);
      if (!row.checked) settingsSetDraft(record, key, settingsPickModel(option, initial));
      return;
    }
    const index = selected.findIndex(value => settingsSameValue(value, option.value));
    if (index < 0) selected.push(option.value);
    else selected.splice(index, 1);
    button.setAttribute("aria-checked", String(index < 0));
    if (row.missing) button.disabled = true;
    $(".settings-picker-footer span", pop).textContent = selected.length + " selected";
    settingsSetDraft(record, key, selected);
  });
}
