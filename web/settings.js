/* Classic script loaded before app.js. Plugin forms use Core's config API. */
var DEFAULT_SETTINGS = {
  theme: "System",
  themePack: "mono",
  timeFormat: "12-hour",
  sidebarLayout: "One-line",
  enterSends: true,
  autoScroll: true,
  notificationSounds: false,
  desktopNotifications: false,
  chatFontSize: "14px",
  codeFontSize: "12px",
  conversationWidth: "Standard",
  hideWork: true,
  showTokenUsage: false,
  reduceMotion: false,
};

var SETTINGS_NAV = [];
var NAV_MAP = new Map();

const chatSizes = ["12px", "13px", "14px", "15px", "16px", "18px", "20px"];
const codeSizes = ["10px", "11px", ...chatSizes];
const conversationWidths = { Compact: "600px", Standard: "736px", Wide: "960px", Full: "100vw" };

function applyReadingSettings(settings) {
  const style = document.documentElement.style;
  style.setProperty("--chat-size", chatSizes.includes(settings.chatFontSize) ? settings.chatFontSize : DEFAULT_SETTINGS.chatFontSize);
  style.setProperty("--code-size", codeSizes.includes(settings.codeFontSize) ? settings.codeFontSize : DEFAULT_SETTINGS.codeFontSize);
  style.setProperty("--column", Object.hasOwn(conversationWidths, settings.conversationWidth)
    ? conversationWidths[settings.conversationWidth] : conversationWidths.Standard);
}

const settingsLocalPages = {
  chat: {
    name: "Chat",
    sections: [
      { title: "Conversation", rows: [
        { key: "hideWork", type: "toggle", label: "Collapse the agent's work", help: "Group progress updates, thinking, and tool calls under Working. Turn off to show them inline." },
        { key: "showTokenUsage", type: "toggle", label: "Show token usage", help: "Show token counts below the model name on each reply." },
        { key: "autoScroll", type: "toggle", label: "Auto-scroll", help: "Follow new replies while you’re at the bottom of the chat." },
        { key: "timeFormat", type: "select", label: "Time format", options: ["12-hour", "24-hour"] },
        { key: "enterSends", type: "toggle", label: "Send with Enter", help: "Shift+Enter starts a new line." },
      ] },
      { title: "Notifications", rows: [
        { key: "notificationSounds", type: "toggle", label: "Notification sounds", help: "Play a sound when a reply finishes or the agent needs your input." },
        { key: "desktopNotifications", type: "toggle", label: "Desktop notifications", help: "Show an alert when you’re away from the chat. Message text stays private." },
      ] },
      { title: "Sidebar", rows: [
        { key: "sidebarLayout", type: "segmented", label: "Session rows", help: "Show each session's time or status beside the title or on a second line.", options: ["One-line", "Two-line"] },
      ] },
    ],
  },
  appearance: {
    name: "Appearance",
    sections: [{ title: "Display", rows: [
      { key: "theme", type: "segmented", label: "Theme", options: ["System", "Light", "Dark"] },
      { key: "reduceMotion", type: "toggle", label: "Reduce motion", help: "Also follows your system setting." },
    ] }, { title: "Reading", rows: [
      { key: "chatFontSize", type: "select", label: "Chat font size", options: chatSizes },
      { key: "codeFontSize", type: "select", label: "Code font size", options: codeSizes },
      { key: "conversationWidth", type: "select", label: "Conversation width", options: Object.keys(conversationWidths) },
    ] }],
  },
};

// Each editor and its in-flight requests stay bound to the scope that opened it.
const settingsScopes = new Map();
function settingsScope(projectId = "") {
  if (!settingsScopes.has(projectId)) settingsScopes.set(projectId, {
    projectId, records: new Map(), sequence: 0, loading: false, error: "",
  });
  return settingsScopes.get(projectId);
}
let currentSettings = settingsScope();
let settingsRecords = currentSettings.records;
let settingsInitialized = false;
let settingsInitPromise;
let settingsListenersInstalled = false;

const SETTINGS_REFRESH_MS = 15_000;

function settingsEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}
function settingsHumanize(value) {
  return String(value).replace(/^windline[-_.]?/i, "").replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || String(value);
}
function settingsPageName(record) {
  const { provider, description } = record;
  const name = pluginBrands.get(provider)?.displayName;
  if (name) return name;
  // Core falls back to the plugin ID when the schema has no title.
  const title = (record.title || description?.title)?.trim();
  return title && title !== provider ? title : settingsHumanize(provider);
}
function settingsPageId(plugin) {
  const slug = String(plugin).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "plugin";
  let hash = 2166136261;
  for (let i = 0; i < plugin.length; i++) hash = Math.imul(hash ^ plugin.charCodeAt(i), 16777619);
  return `provider-${slug}-${(hash >>> 0).toString(36)}`;
}
function settingsGroupFor(plugin) {
  const name = String(plugin).toLowerCase();
  if (/agent|model|claude|codex|cursor|devin|grok|opencode|inference/.test(name)) return "Models";
  if (/tool|exec|browser|search/.test(name)) return "Tools";
  return "General";
}
function settingsHref(page, projectId = currentSettings.projectId) {
  return "#/settings" + (page ? "/" + page : "") + (projectId ? "?project=" + encodeURIComponent(projectId) : "");
}
function settingsScopePicker() {
  if (typeof PROJECTS === "undefined" || (!PROJECTS.length && !currentSettings.projectId)) return "";
  const id = currentSettings.projectId, selected = PROJECTS.find(p => p.id === id);
  const label = id ? selected?.name || "Unavailable project" : "All projects";
  return `<div class="settings-scope"><span>Applying settings for</span>
    <button type="button" class="btn" data-settings-scope aria-haspopup="menu" aria-expanded="false" aria-label="Applying settings for ${settingsEscape(label)}">
      ${selected ? projectMark(selected) : ""}<span>${settingsEscape(label)}</span>${icon("chevron-down", "chev")}
    </button></div>`;
}
function settingsOpenScope(button) {
  if (menuTrigger === button) return closeMenu(true);
  const choice = (id, name, mark, path) => `<button type="button" class="mi" role="menuitemradio" aria-checked="${id === currentSettings.projectId}" data-scope-id="${settingsEscape(id)}">
    ${mark}<span class="grow">${settingsEscape(name)}${path ? `<small>${settingsEscape(path)}</small>` : ""}</span>${icon("check", "ck")}</button>`;
  const html = choice("", "All projects", icon("globe")) + "<hr>" +
    PROJECTS.map(p => choice(p.id, p.name, projectMark(p), p.path)).join("");
  openMenu(button, html, { label: "Apply settings to", cls: "settings-scope-menu", centered: phone(),
    width: Math.min(innerWidth - 28, 300), maxHeight: 350, focus: '.mi[aria-checked="true"]' });
  onMenu(item => {
    const id = item.dataset.scopeId;
    closeMenu(true);
    if (id !== currentSettings.projectId) go(settingsHref(state.route.page, id));
  });
}
function settingsActivePage(route) {
  return navItem(route.page) || (currentSettings.projectId
    ? navItem(settingsPageId("windline-agent")) || NAV_MAP.values().next().value
    : navItem("chat"));
}
function rebuildSettingsNav() {
  const groups = [
    { group: "General", items: currentSettings.projectId ? [] : [{ id: "chat", name: "Chat" }, { id: "appearance", name: "Appearance" }] },
    { group: "Models", items: [] }, { group: "Tools", items: [] },
  ];
  const byGroup = new Map(groups.map((group) => [group.group, group]));
  for (const record of settingsRecords.values()) byGroup.get(settingsGroupFor(record.provider)).items.push({
    id: record.pageId, name: settingsPageName(record), provider: record.provider,
  });
  SETTINGS_NAV = groups.filter((group) => group.items.length);
  NAV_MAP = new Map();
  for (const group of SETTINGS_NAV) for (const item of group.items) NAV_MAP.set(item.id, item);
}
function navItem(id) { return NAV_MAP.get(id); }
function sideSettings(r) {
  const back = state.lastChat || "#/new";
  return `${sideTop(`<a class="row-btn" href="${settingsEscape(back)}" style="width:auto;text-decoration:none;margin-left:-8px;font-weight:550;font-size:14px">${icon("arrow-left")}Settings</a><span style="flex:1"></span>`)}
    <nav class="list set-nav fade" data-k="set-nav" aria-label="Settings pages">${navGroups(settingsActivePage(r)?.id)}</nav>`;
}
function navGroups(current) {
  function link(item) {
    const logo = item.provider && pluginBrands.get(item.provider)?.logo;
    const glyph = item.id === "chat" ? "message-square" : item.id === "appearance" ? "sun" : "settings";
    return `<a href="${settingsEscape(settingsHref(item.id))}" ${current === item.id ? 'aria-current="page"' : ""}>${logo ? logoSpan(logo) : icon(glyph)}<span>${settingsEscape(item.name)}</span>${icon("chevron-right", "nav-next")}</a>`;
  }
  return SETTINGS_NAV.map(group => `<h2 class="group-h">${settingsEscape(group.group)}</h2>${group.items.map(link).join("")}`).join("");
}
function mainSettings(r) {
  const picker = settingsScopePicker();
  const scopeMessage = currentSettings.error
    ? `<p class="settings-message settings-error" role="alert">${settingsEscape(currentSettings.error)}</p><button class="btn" data-settings-retry-scope>Try again</button>`
    : currentSettings.loading ? '<p class="settings-message" role="status">Loading settings…</p>'
    : !settingsRecords.size && currentSettings.projectId ? '<p class="settings-message" role="status">No project settings are available for this account.</p>' : "";
  if (!r.page) return `${bar(`<h1 data-k="h:settings" data-fx="rise">Settings</h1>`)}<div class="scroll fade" data-k="scroll:settings" data-fx="swap"><nav class="page set-nav" aria-label="All settings">${picker}${scopeMessage}${navGroups(null)}</nav></div>`;
  const item = settingsActivePage(r);
  if (!item) return `${bar("<h1>Settings</h1>")}<div class="scroll"><div class="page">${picker}${scopeMessage}</div></div>`;
  const crumb = state.nav === "rail" && !phone()
    ? `<button class="pick" data-act="settings-switch" aria-haspopup="menu" aria-expanded="false" style="font-size:14px;font-weight:550;margin-left:-8px">${settingsEscape(item.name)}${icon("chevron-down", "chev")}</button>`
    : settingsEscape(item.name);
  const back = phone() ? `<a class="ibtn" href="${settingsEscape(settingsHref())}" aria-label="All settings" style="margin-left:-4px">${icon("arrow-left")}</a>` : "";
  const head = phone() ? `<header class="bar">${back}<h1>${settingsEscape(item.name)}</h1></header>`
    : bar(`<h1><a class="crumb" href="${settingsEscape(settingsHref())}" style="text-decoration:none">Settings</a><span class="crumb-sep">/</span>${crumb}</h1>`);
  const record = item.provider && settingsRecords.get(item.provider);
  const scrollAttrs = record ? 'class="scroll fade settings-scroll" tabindex="-1"' : 'class="scroll fade"';
  return `${head}<div ${scrollAttrs} id="scroll" data-k="scroll:settings:${settingsEscape(currentSettings.projectId)}:${settingsEscape(item.id)}" data-fx="swap"><div class="page">${record ? picker : ""}${scopeMessage && currentSettings.error ? scopeMessage : ""}${settingsPage(item)}</div></div>${settingsSaveBar(record)}`;
}
function settingsSaveBar(record) {
  const dirty = record ? Object.keys(record.draft).length : 0;
  if (!dirty) return "";
  const provider = settingsEscape(record.provider);
  const savingDisabled = record.busy || record.stale || !record.description?.writable;
  return `<div class="settings-save-bar" data-k="save-bar:${provider}" data-fx="rise"><div class="settings-save-status" role="status"><span>${dirty} unsaved ${dirty === 1 ? "change" : "changes"}</span></div>
    <button type="button" class="btn quiet" data-settings-op="discard" data-settings-provider="${provider}" ${record.busy ? "disabled" : ""}>Discard</button>
    <button type="button" class="btn solid" data-settings-op="save" data-settings-provider="${provider}" ${savingDisabled ? "disabled" : ""}>Save changes</button></div>`;
}
function settingsPage(item) {
  const local = settingsLocalPages[item.id];
  if (local) {
    const extra = item.id === "appearance" && window.WindlineThemes ? window.WindlineThemes.renderGallery(state.settings.themePack || "mono", typeof theme === "function" ? theme() : "dark") : "";
    return local.sections.map((data, index) => section(data, index)).join("") + extra;
  }
  const record = item.provider && settingsRecords.get(item.provider);
  const header = `<div class="page-h"><h2>${settingsEscape(item.name)}</h2><span class="plugin">${settingsEscape(item.provider || "")}</span><span class="grow"></span></div>`;
  if (!record) return header + `<p class="settings-message" role="status">Configuration is unavailable.</p>`;
  if (!record.description) return header + `<p class="settings-message" role="status">${settingsEscape(record.error || "Loading configuration…")}</p>` + (record.error ? settingsRetry(record) : "");
  const d = record.description;
  const error = record.error ? `<p class="settings-message settings-error" role="alert">${settingsEscape(record.error)}</p>` : "";
  const stale = record.stale ? `<div class="settings-stale" role="status"><span>Configuration changed since it was loaded. Reload to review the latest values.</span>${settingsRetry(record, "Reload latest")}</div>` : "";
  const readonly = !d.writable ? `<p class="settings-message" role="status">You can view this configuration, but you do not have permission to save changes.</p>` : "";
  const body = settingsConfigBody(record);
  const empty = body ? "" : `<p class="settings-message">This plugin has no editable configuration, actions, or status to show.</p>`;
  return header + error + stale + settingsRestartNotice(d) + readonly + body + empty;
}
function section(sectionData, index = 0) {
  const rows = (sectionData.rows || []).map(setRow).join("");
  const titleId = sectionData.title ? `settings-section-${index}` : "";
  const title = sectionData.title ? `<h2 id="${titleId}">${settingsEscape(sectionData.title)}</h2>` : "";
  return `<section class="sect" data-k="sec:${index}" data-fx="fold" ${titleId ? `aria-labelledby="${titleId}"` : ""}>${title}<div class="settings-panel">${rows}</div></section>`;
}
function setRow(row) {
  const current = state.settings[row.key], id = `local-setting-${row.key}`;
  const help = row.help ? `<div class="help" id="${id}-help">${settingsEscape(row.help)}</div>` : "";
  const text = `<div class="txt"><label for="${id}">${settingsEscape(row.label)}</label>${help}</div>`;
  const described = row.help ? `aria-describedby="${id}-help"` : "";
  if (row.type === "toggle") return `<div class="srow-set">${text}<label class="switch"><input id="${id}" type="checkbox" data-key="${settingsEscape(row.key)}" ${current ? "checked" : ""} ${described}><span></span></label></div>`;
  if (row.type === "select") return `<div class="srow-set">${text}<select id="${id}" data-key="${settingsEscape(row.key)}" ${described}>${row.options.map((option) => `<option value="${settingsEscape(option)}" ${current === option ? "selected" : ""}>${settingsEscape(option)}</option>`).join("")}</select></div>`;
  if (row.type === "segmented") return `<div class="srow-set wrap-sm"><div class="txt"><span class="lab" id="${id}">${settingsEscape(row.label)}</span></div><div class="seg" role="group" aria-labelledby="${id}"><span class="seg-thumb" aria-hidden="true"></span>${row.options.map((option) => `<button type="button" data-seg="${settingsEscape(row.key)}" data-val="${settingsEscape(option)}" aria-pressed="${current === option}">${settingsEscape(option)}</button>`).join("")}</div></div>`;
  return "";
}
function settingsConfigBody(record) {
  const d = record.description;
  const properties = settingsIsRecord(d.schema?.properties) ? d.schema.properties : {};
  const groups = new Map();
  const add = (group, html) => { if (!groups.has(group)) groups.set(group, []); groups.get(group).push(html); };
  for (const [key, schema] of Object.entries(properties)) {
    if (schema?.["x-windline"]?.editable !== true) continue;
    add(schema["x-windline"].group || "Configuration", settingsRenderConfigField(record, key, schema));
  }
  for (const display of d.displays || []) add(display.group || "Status", renderConfigDisplay(display));
  for (const action of d.actions || []) add(action.group || "Actions", renderConfigAction(action, record));
  return [...groups].map(([group, rows]) => {
    const id = `provider-group-${settingsHash(`${record.provider}/${group}`)}`;
    return `<section class="sect settings-group" data-k="provider-group:${settingsEscape(id)}" data-fx="fold"><h3 id="${id}">${settingsEscape(group)}</h3><div class="settings-panel">${rows.join("")}</div></section>`;
  }).join("");
}
function settingsRenderConfigField(record, key, schema) {
  const meta = schema["x-windline"] || {}, title = schema.title || settingsHumanize(key);
  const id = `settings-${settingsHash(`${record.provider}/${key}`)}`;
  const dirty = Object.hasOwn(record.draft, key), raw = dirty ? record.draft[key] : record.description.values?.[key];
  const value = raw ?? settingsFallback(record, key);
  const scoped = !!record.projectId, overridden = raw != null;
  const disabled = record.busy || record.stale || !record.description.writable;
  const options = settingsFieldOptions(record.description, meta, schema);
  const picker = !schema.writeOnly && ["model", "models", "tools", "multiselect"].includes(meta.control);
  const required = Array.isArray(record.description.schema?.required) && record.description.schema.required.includes(key);
  const pinned = scoped && key === "defaultModel" && record.provider === "windline-agent" &&
    PROJECTS.find(p => p.id === record.projectId)?.defaultModel;
  const help = (schema.description ? `<div class="help" id="${id}-help">${settingsEscape(schema.description)}</div>` : "") +
    (pinned ? '<div class="help">The model selected in Edit project takes precedence.</div>' : "");
  const context = { mode: "config", provider: record.provider, key, options, disabled, required };
  const control = schema.writeOnly === true
    ? `<span class="settings-disabled">Sensitive values are managed by the plugin.</span>`
    : picker ? settingsPickerField(meta.control, value, context, id)
    : settingsRenderSchemaValue(schema, value, context, [], id);
  const dirtyLabel = dirty ? `<span>${raw === null ? "Reset on save" : "Unsaved"}</span>` : "";
  const timing = scoped ? (overridden ? "Project override" : "Inherited from all projects")
    : meta.live === true ? "Applies when saved" : "Takes effect after restart";
  const reset = (scoped ? overridden : dirty || Object.hasOwn(record.description.values || {}, key))
    ? `<button type="button" class="btn quiet sm" data-settings-reset="${settingsEscape(key)}" data-settings-provider="${settingsEscape(record.provider)}" ${disabled ? "disabled" : ""}>${scoped ? "Use inherited value" : "Use default"}</button>` : "";
  const info = `<div class="settings-input-meta${scoped ? " scoped" : ""}"><span>${timing}</span>${dirtyLabel}${picker || scoped ? reset : ""}</div>`;
  const type = Array.isArray(schema.type) ? schema.type.find((entry) => entry !== "null") : schema.type;
  const complex = !picker && (type === "object" || type === "array" || ["multiline", "json"].includes(meta.control));
  const label = complex
    ? `<div class="settings-input-label" id="${id}-label">${settingsEscape(title)}${required ? '<span aria-hidden="true">*</span>' : ""}</div>`
    : `<label class="settings-input-label" id="${id}-label" for="${id}">${settingsEscape(title)}${required ? '<span aria-hidden="true">*</span>' : ""}</label>`;
  return `<div class="srow-set settings-input${complex ? " stack" : ""}${picker ? " settings-picker-field" : ""}" data-setting-id="${settingsEscape(key)}"><div class="txt">${label}${help}${info}</div><div class="settings-control-line">${control}${picker || scoped ? "" : reset}</div></div>`;
}
// Plain word identifiers such as "queue" or "on_failure" read as "Queue" and "On failure".
// Anything with digits, dots or capitals (model IDs, paths) stays exactly as written.
function settingsEnumLabel(value) {
  if (typeof value !== "string" || !/^[a-z]+(?:[_-][a-z]+)*$/.test(value)) return String(value);
  const words = value.replace(/[_-]/g, " ");
  return words[0].toUpperCase() + words.slice(1);
}
function settingsFieldOptions(description, meta, schema) {
  if (meta.options && Array.isArray(description.options?.[meta.options])) return description.options[meta.options];
  if (["multiselect", "models", "tools"].includes(meta.control) && Array.isArray(schema.items?.enum))
    return schema.items.enum.map(value => ({ value, label: String(value) }));
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => ({ value, label: settingsEnumLabel(value) }));
  if (Object.hasOwn(schema, "const")) return [{ value: schema.const, label: String(schema.const), disabled: true }];
  return [];
}
function settingsRenderSchemaValue(schema, value, context, path, id) {
  const meta = context.mode === "config" ? schema["x-windline"] || {} : {};
  const control = meta.control;
  const type = Array.isArray(schema.type) ? schema.type.find((entry) => entry !== "null") : schema.type;
  let options = context.options || [];
  if (!options.length && Array.isArray(schema.enum)) options = schema.enum.map((option) => ({ value: option, label: settingsEnumLabel(option) }));
  if (!options.length && Object.hasOwn(schema, "const")) options = [{ value: schema.const, label: String(schema.const), disabled: true }];
  if (!options.length && type === "array" && Array.isArray(schema.items?.enum))
    options = schema.items.enum.map((value) => ({ value, label: String(value) }));
  const attrs = settingsSchemaAttrs(context, path), disabled = context.disabled ? "disabled" : "", required = context.required ? "required" : "";
  if (context.mode === "action" && schema.writeOnly === true)
    return `<input id="${id}" type="password" autocomplete="new-password" data-action-sensitive="true" ${attrs} ${disabled} ${required}>`;
  if (control === "json") return settingsJsonControl(id, value, attrs, disabled, required);
  if (control === "select" || (control !== "multiselect" && (options.length || Array.isArray(schema.enum) || Object.hasOwn(schema, "const"))))
    return settingsSelectControl(id, options, value, attrs, disabled, required, false);
  if (control === "multiselect") return settingsSelectControl(id, options, value, attrs, disabled, required, true);
  if (type === "boolean") return `<label class="switch settings-switch"><input id="${id}" type="checkbox" ${value === true ? "checked" : ""} ${attrs} ${disabled}><span></span></label>`;
  if (type === "object" && settingsIsRecord(schema.properties) && Object.keys(schema.properties).length && (schema.additionalProperties === undefined || schema.additionalProperties === false) && !schema.patternProperties) {
    const requiredFields = new Set(Array.isArray(schema.required) ? schema.required : []), objectValue = settingsIsRecord(value) ? value : Object.create(null);
    return `<div id="${id}" class="settings-object" role="group" aria-label="${settingsEscape(schema.title || "Object")}">${Object.entries(schema.properties).map(([key, child]) => {
      const childId = `${id}-${settingsHash(key)}`, childValue = Object.hasOwn(objectValue, key) ? objectValue[key] : child.default;
      const childControl = settingsRenderSchemaValue(child, childValue, { ...context, options: [] }, [...path, key], childId);
      const childType = Array.isArray(child.type) ? child.type.find((entry) => entry !== "null") : child.type;
      const childLabel = childType === "object" || childType === "array"
        ? `<div class="settings-field-label" id="${childId}-label">${settingsEscape(child.title || settingsHumanize(key))}${requiredFields.has(key) ? '<span aria-hidden="true">*</span>' : ""}</div>`
        : `<label id="${childId}-label" for="${childId}">${settingsEscape(child.title || settingsHumanize(key))}${requiredFields.has(key) ? '<span aria-hidden="true">*</span>' : ""}</label>`;
      return `<div class="settings-field">${childLabel}${child.description ? `<div class="help">${settingsEscape(child.description)}</div>` : ""}<div class="settings-control-line">${childControl}</div></div>`;
    }).join("")}</div>`;
  }
  if (type === "array" && schema.items && control !== "json") {
    if (Array.isArray(schema.items.enum) && options.length) return settingsSelectControl(id, options, value, attrs, disabled, required, true);
    const values = Array.isArray(value) ? value : [];
    return `<div id="${id}" class="settings-list" role="group" aria-label="${settingsEscape(schema.title || "List")}">${values.map((entry, index) => {
      const entryId = `${id}-${index}`;
      const remove = `<button type="button" class="btn quiet sm" data-settings-list-remove="${settingsEscape(context.key)}" data-settings-provider="${settingsEscape(context.provider)}" data-settings-index="${index}" data-settings-path="${settingsPath(path)}" aria-label="Remove item ${index + 1}" ${disabled || (schema.minItems !== undefined && values.length <= schema.minItems) ? "disabled" : ""}>Remove</button>`;
      return `<div class="settings-list-item"><div class="settings-control-line">${settingsRenderSchemaValue(schema.items, entry, { ...context, options: [] }, [...path, index], entryId)}${remove}</div></div>`;
    }).join("")}<button type="button" class="btn quiet sm" data-settings-list-add="${settingsEscape(context.key)}" data-settings-provider="${settingsEscape(context.provider)}" data-settings-path="${settingsPath(path)}" ${disabled || (schema.maxItems !== undefined && values.length >= schema.maxItems) ? "disabled" : ""}>Add item</button></div>`;
  }
  if (control === "multiline") return `<textarea id="${id}" ${attrs} ${disabled} ${required} ${settingsLengthAttrs(schema)}>${settingsEscape(value ?? "")}</textarea>`;
  if (control === "path") return `<input id="${id}" type="text" autocomplete="off" spellcheck="false" value="${settingsEscape(value ?? "")}" ${attrs} ${disabled} ${required} ${settingsLengthAttrs(schema)}>`;
  if (control === "duration" || type === "number" || type === "integer") {
    const unit = meta.unit || schema.unit;
    return `<span class="settings-number-wrap"><input id="${id}" type="number" value="${value === undefined ? "" : settingsEscape(value)}" ${attrs} ${disabled} ${required} ${schema.minimum !== undefined ? `min="${schema.minimum}"` : ""} ${schema.maximum !== undefined ? `max="${schema.maximum}"` : ""} ${schema.multipleOf !== undefined ? `step="${schema.multipleOf}"` : ""}>${unit ? `<span class="unit">${settingsEscape(unit)}</span>` : ""}</span>`;
  }
  if (type === "string") {
    if (["date", "time", "date-time"].includes(schema.format)) {
      const inputType = schema.format === "date-time" ? "datetime-local" : schema.format;
      return `<input id="${id}" type="${inputType}" value="${settingsEscape(value ?? "")}" ${attrs} ${disabled} ${required}>`;
    }
    if (control === "multiline") return `<textarea id="${id}" ${attrs} ${disabled} ${required} ${settingsLengthAttrs(schema)}>${settingsEscape(value ?? "")}</textarea>`;
    return `<input id="${id}" type="text" value="${settingsEscape(schema.writeOnly ? "" : value ?? "")}" ${attrs} ${disabled} ${required} ${settingsLengthAttrs(schema)}>`;
  }
  return settingsJsonControl(id, value, attrs, disabled, required);
}
function settingsSchemaAttrs(context, path) {
  return context.mode === "action"
    ? `data-action-input="${settingsEscape(context.actionId)}" data-action-provider="${settingsEscape(context.provider)}" data-action-path="${settingsPath(path)}"`
    : `data-settings-input="${settingsEscape(context.key)}" data-settings-provider="${settingsEscape(context.provider)}" data-settings-path="${settingsPath(path)}"`;
}
function settingsPath(path) { return settingsEscape(encodeURIComponent(JSON.stringify(path))); }
function settingsJsonControl(id, value, attrs, disabled, required) {
  const json = value === undefined ? "" : JSON.stringify(value, null, 2);
  return `<textarea id="${id}" class="settings-code-input" data-settings-json="true" ${attrs} ${disabled} ${required} spellcheck="false">${settingsEscape(json)}</textarea>`;
}
function settingsSelectControl(id, options, value, attrs, disabled, required, multiple) {
  const selected = multiple && Array.isArray(value) ? value : [value];
  const unavailable = selected
    .filter(item => item !== undefined && !options.some(option => settingsSameValue(item, option.value)))
    .map(item => ({
      value: item,
      label: `Unavailable · ${typeof item === "string" ? item : JSON.stringify(item)}`,
      disabled: !multiple,
    }));
  const choices = [...unavailable, ...options].map((option) => {
    const encoded = JSON.stringify(option.value), isSelected = selected.some((item) => settingsSameValue(item, option.value));
    return `<option value="${settingsEscape(encoded)}" ${isSelected ? "selected" : ""} ${option.disabled ? "disabled" : ""} ${option.description ? `title="${settingsEscape(option.description)}"` : ""}>${settingsEscape(option.label ?? String(option.value))}</option>`;
  }).join("");
  const placeholder = !multiple && value === undefined ? `<option value="" disabled selected>${options.length ? "Choose…" : "No choices available"}</option>` : "";
  return `<select id="${id}" ${multiple ? "multiple size=3" : ""} ${attrs} ${disabled} ${required}>${placeholder}${choices}</select>`;
}
function settingsSameValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && settingsSameValue(left[key], right[key]));
}
function settingsLengthAttrs(schema) { return `${schema.minLength !== undefined ? `minlength="${schema.minLength}"` : ""} ${schema.maxLength !== undefined ? `maxlength="${schema.maxLength}"` : ""}`; }
function renderConfigDisplay(item) {
  let value = `<span class="settings-tone tone-${settingsEscape(item.tone || "neutral")}">${settingsEscape(item.text)}</span>`;
  if (item.href) {
    let safe = false;
    try { safe = ["https:", "http:", "mailto:"].includes(new URL(item.href, location.href).protocol); } catch {}
    value = safe ? `<a href="${settingsEscape(item.href)}" target="_blank" rel="noopener noreferrer">${settingsEscape(item.text || item.href)}</a>` : `${settingsEscape(item.text)} <span class="settings-disabled">${settingsEscape(item.href)}</span>`;
  }
  return `<div class="srow-set settings-display"><span class="lab">${settingsEscape(item.title || "Status")}</span><span class="settings-display-value">${value}</span></div>`;
}
function renderConfigAction(action, record) {
  const dirty = Object.keys(record.draft).length > 0;
  const disabled = action.disabled || record.busy || record.stale || dirty;
  return `<div class="srow-set settings-action"><div class="txt"><span class="lab">${settingsEscape(action.title)}</span>${action.description ? `<div class="help">${settingsEscape(action.description)}</div>` : ""}</div><button id="settings-action-${settingsHash(`${record.provider}/${action.id}`)}" type="button" class="btn" data-settings-action="${settingsEscape(action.id)}" data-settings-provider="${settingsEscape(record.provider)}" ${disabled ? "disabled" : ""}>${settingsEscape(action.title)}</button>${dirty ? `<p class="settings-disabled">Save or discard your changes before running this action.</p>` : ""}</div>`;
}
function settingsRestartNotice(description) {
  const keys = Array.isArray(description.restartPending) ? description.restartPending : [];
  if (!keys.length) return "";
  const properties = description.schema?.properties || {};
  const labels = keys.map((key) => properties[key]?.title || settingsHumanize(key));
  return `<p class="settings-message settings-restart" role="status">Restart required for ${settingsEscape(labels.join(", "))}.</p>`;
}
function settingsIsRecord(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }
function settingsHash(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}
function settingsCloneValue(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function settingsInitialValue(schema) {
  if (Object.hasOwn(schema || {}, "default")) return settingsCloneValue(schema.default);
  const type = Array.isArray(schema?.type) ? schema.type.find((entry) => entry !== "null") : schema?.type;
  if (type === "object") return Object.create(null);
  if (type === "array") return [];
  if (type === "boolean") return false;
  if (type === "number" || type === "integer") return schema.minimum ?? 0;
  return "";
}
function settingsReadPath(root, path) {
  let value = root;
  for (const part of path) value = value != null && Object.hasOwn(value, part) ? value[part] : undefined;
  return value;
}
function settingsPut(object, key, value) {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}
function settingsWritePath(root, path, nextValue) {
  if (!path.length) return settingsCloneValue(nextValue);
  const result = settingsIsRecord(root) || Array.isArray(root) ? settingsCloneValue(root) : (typeof path[0] === "number" ? [] : Object.create(null));
  let current = result;
  for (let i = 0; i < path.length - 1; i++) {
    const part = path[i];
    if (!Object.hasOwn(current, part) || (!settingsIsRecord(current[part]) && !Array.isArray(current[part])))
      settingsPut(current, part, typeof path[i + 1] === "number" ? [] : Object.create(null));
    current = current[part];
  }
  settingsPut(current, path.at(-1), settingsCloneValue(nextValue));
  return result;
}
function settingsDeletePath(root, path) {
  const result = settingsCloneValue(root), current = settingsReadPath(result, path.slice(0, -1));
  if (!current || !path.length) return result;
  const last = path.at(-1);
  if (Array.isArray(current) && Number.isInteger(last)) current.splice(last, 1); else delete current[last];
  return result;
}
function settingsFallback(record, key) {
  const d = record.description;
  return Object.hasOwn(d.inherited || {}, key) ? d.inherited[key] : d.schema.properties[key].default;
}
function settingsDraftValue(record, key) {
  if (record.projectId) {
    const raw = Object.hasOwn(record.draft, key) ? record.draft[key] : record.description.values?.[key];
    const value = raw ?? settingsFallback(record, key);
    return value === undefined ? settingsInitialValue(record.description.schema.properties[key]) : settingsCloneValue(value);
  }
  if (Object.hasOwn(record.draft, key)) return record.draft[key] === null ? settingsInitialValue(record.description.schema.properties[key]) : record.draft[key];
  if (Object.hasOwn(record.description.values || {}, key)) return settingsCloneValue(record.description.values[key]);
  return settingsInitialValue(record.description.schema.properties[key]);
}
function settingsSetDraft(record, key, value) {
  if (record.stale || record.busy || !record.description?.writable) return;
  const saved = Object.hasOwn(record.description.values || {}, key);
  if (saved ? settingsSameValue(record.description.values[key], value) : record.projectId && value === null) delete record.draft[key];
  else settingsPut(record.draft, key, settingsCloneValue(value));
  record.error = "";
  record.describeSequence++;
  clearTimeout(record.describeTimer);
  const sequence = record.describeSequence, draft = settingsCloneValue(record.draft);
  record.describeTimer = setTimeout(() => void settingsDescribeDraft(record, sequence, draft), 120);
  rebuildSettingsNav(); settingsRender();
}
async function settingsDescribeDraft(record, sequence, draft) {
  if (sequence !== record.describeSequence) return;
  try {
    const result = await settingsApi("describe", record, { draft });
    if (sequence !== record.describeSequence || !settingsSameValue(draft, record.draft)) return;
    // Previewing choices must never rebase a pending write on another editor's save.
    if (result.revision !== record.description.revision || result.projectRevision !== record.description.projectRevision) record.stale = true;
    else settingsAccept(record, result);
  } catch (error) {
    if (sequence !== record.describeSequence) return;
    record.error = error instanceof Error ? error.message : "Dynamic choices could not be refreshed.";
  }
  rebuildSettingsNav(); settingsRender();
}
function settingsReadControl(control) {
  if (control.type === "checkbox") return control.checked;
  if (control.type === "select-multiple") return [...control.selectedOptions].flatMap((option) => { try { return [JSON.parse(option.value)]; } catch { return []; } });
  if (control.tagName === "SELECT") {
    if (control.value === "") return undefined;
    try { return JSON.parse(control.value); } catch { return control.value; }
  }
  if (control.type === "number") return control.value === "" ? undefined : control.valueAsNumber;
  if (control.dataset.settingsJson === "true") {
    try { return control.value === "" ? undefined : JSON.parse(control.value); }
    catch { throw new Error("Enter valid JSON before saving."); }
  }
  return control.value;
}
function settingsHandleInputChange(event) {
  const control = event.target?.closest?.("[data-settings-input]");
  if (!control) return;
  event.stopPropagation();
  const record = settingsRecords.get(control.dataset.settingsProvider), key = control.dataset.settingsInput;
  if (!record?.description?.schema?.properties?.[key]) return;
  let path;
  try { path = JSON.parse(decodeURIComponent(control.dataset.settingsPath || "%5B%5D")); } catch { return; }
  let value;
  try { value = settingsReadControl(control); }
  catch (error) { record.error = error.message; settingsRender(); return; }
  const current = settingsDraftValue(record, key);
  settingsSetDraft(record, key, path.length ? value === undefined ? settingsDeletePath(current, path) : settingsWritePath(current, path, value) : value === undefined ? null : value);
}
function settingsSwitch(button) {
  const html = SETTINGS_NAV.map((group) => `<div class="mh">${settingsEscape(group.group)}</div>${group.items.map((item) => `<button class="mi" role="menuitemradio" aria-checked="${state.route.page === item.id}" data-page="${settingsEscape(item.id)}"><span class="grow">${settingsEscape(item.name)}</span>${icon("check", "ck")}</button>`).join("")}`).join("");
  openMenu(button, html, { label: "Settings pages", maxHeight: innerHeight * 0.7 });
  onMenu((item) => { closeMenu(); go(settingsHref(item.dataset.page)); });
}
function settingsApi(method, record, extra = {}) {
  const { provider, projectId } = record;
  return api("config", { method, ...(provider ? { plugin: provider } : {}), ...(projectId ? { projectId } : {}), ...extra });
}
function settingsRetry(record, label = "Reload configuration") {
  return `<button type="button" class="btn" data-settings-refresh data-settings-provider="${settingsEscape(record.provider)}">${settingsEscape(label)}</button>`;
}
function settingsRender() { if (state.route?.view === "settings") render(); }
function settingsRecord(provider, projectId = "") {
  return { provider, projectId, pageId: settingsPageId(provider), description: null, draft: Object.create(null), error: "", busy: false, stale: false, refreshing: null, lastRefresh: 0, describeSequence: 0, describeTimer: null };
}
function settingsAccept(record, description, clearDraft = false) {
  if (!description || description.plugin !== record.provider || !Number.isSafeInteger(description.revision) ||
      (description.projectId || "") !== record.projectId ||
      (record.projectId && description.projectRevision !== null && !Number.isSafeInteger(description.projectRevision))) {
    throw new Error("The server did not return settings for the selected scope.");
  }
  record.description = description;
  if (clearDraft) record.draft = Object.create(null);
  record.stale = false; record.error = ""; record.lastRefresh = Date.now();
  rebuildSettingsNav(); return true;
}
function settingsRefresh(record, redraw = true, discard = false) {
  if (!record) return Promise.resolve();
  if (record.refreshing) return record.refreshing;
  if (Object.keys(record.draft).length && !discard) return Promise.resolve(false);
  record.refreshing = (async () => {
    record.busy = true;
    if (redraw) settingsRender();
    try {
      const description = await settingsApi("describe", record);
      settingsAccept(record, description, true); return true;
    } catch (error) {
      record.error = error instanceof Error ? error.message : "Configuration could not be loaded.";
      record.stale = true; return false;
    } finally {
      record.busy = false; record.refreshing = null;
      if (redraw) settingsRender();
    }
  })();
  return record.refreshing;
}
async function settingsChanged(plugin) {
  const scope = currentSettings;
  if (!plugin || !scope.records.has(plugin)) await settingsReloadProviders(scope);
  if (scope !== currentSettings) return;
  const active = state.route?.view === "settings" && settingsActivePage(state.route)?.provider;
  const record = scope.records.get(plugin || active);
  if (record) return settingsChangedRecord(record);
  settingsRender();
}
function settingsChangedRecord(record) {
  if (!record || record.busy) return Promise.resolve();
  if (!Object.keys(record.draft).length) return settingsRefresh(record, false, true).then(() => settingsRender());
  clearTimeout(record.describeTimer);
  return settingsDescribeDraft(record, ++record.describeSequence, settingsCloneValue(record.draft));
}
async function settingsReloadProviders(scope = currentSettings) {
  const sequence = ++scope.sequence;
  scope.loading = true;
  scope.error = "";
  try {
    const entries = await settingsApi("list", scope, { includeTitles: true });
    if (sequence !== scope.sequence) return;
    const titles = new Map();
    for (const entry of entries) {
      const plugin = typeof entry === "string" ? entry : entry?.plugin;
      if (typeof plugin === "string" && plugin) titles.set(plugin, entry.title);
    }
    for (const [plugin, record] of scope.records) if (!titles.has(plugin)) {
      clearTimeout(record.describeTimer);
      scope.records.delete(plugin);
    }
    for (const plugin of [...titles.keys()].sort()) {
      const record = scope.records.get(plugin) || settingsRecord(plugin, scope.projectId);
      record.title = titles.get(plugin);
      scope.records.set(plugin, record);
    }
  } catch (error) {
    if (sequence === scope.sequence) scope.error = error instanceof Error ? error.message : "Configuration providers could not be listed.";
  } finally {
    if (sequence === scope.sequence) scope.loading = false;
    if (scope === currentSettings) rebuildSettingsNav();
  }
}
function settingsSync(route) {
  if (route?.view === "settings" && currentSettings.projectId !== (route.projectId || "")) {
    const scope = settingsScope(route.projectId || "");
    currentSettings = scope;
    settingsRecords = scope.records;
    for (const record of settingsRecords.values()) record.lastRefresh = 0;
    void settingsReloadProviders(scope).then(() => {
      if (currentSettings === scope) settingsRender();
    });
  }
  rebuildSettingsNav();
  if (!settingsInitialized || !route || route.view !== "settings") return;
  const item = route.page ? settingsActivePage(route) : null, active = item?.provider && settingsRecords.get(item.provider);
  if (active && !active.busy && !active.refreshing && !active.stale && !Object.keys(active.draft).length &&
      (!active.description || Date.now() - active.lastRefresh > SETTINGS_REFRESH_MS)) void settingsRefresh(active, false).then(settingsRender);
}
async function settingsInit() {
  if (settingsInitialized) return;
  if (settingsInitPromise) return settingsInitPromise;
  settingsInitPromise = (async () => {
    settingsInstallListeners();
    await settingsReloadProviders();
    settingsInitialized = true; rebuildSettingsNav();
  })().finally(() => { settingsInitPromise = null; });
  return settingsInitPromise;
}
async function settingsClose() {
  for (const scope of settingsScopes.values()) {
    scope.sequence++;
    for (const record of scope.records.values()) clearTimeout(record.describeTimer);
  }
  settingsScopes.clear();
  currentSettings = settingsScope();
  settingsRecords = currentSettings.records;
  settingsInitialized = false;
  rebuildSettingsNav();
}
function settingsPending() {
  for (const scope of settingsScopes.values()) {
    for (const record of scope.records.values()) if (record.busy || Object.keys(record.draft).length) return true;
  }
  return false;
}
function settingsReset(record, key) {
  if (!record.description?.writable || record.stale || record.busy) return;
  if (record.projectId) return settingsSetDraft(record, key, null);
  if (Object.hasOwn(record.draft, key) || Object.hasOwn(record.description.values || {}, key)) settingsPut(record.draft, key, null);
  else delete record.draft[key];
  record.error = ""; record.describeSequence++; clearTimeout(record.describeTimer);
  const sequence = record.describeSequence, draft = settingsCloneValue(record.draft);
  record.describeTimer = setTimeout(() => void settingsDescribeDraft(record, sequence, draft), 120);
  settingsRender();
}
function settingsPathValue(button) {
  try { return JSON.parse(decodeURIComponent(button.dataset.settingsPath || "%5B%5D")); } catch { return null; }
}
function settingsHandleClick(event) {
  const button = event.target?.closest?.("button");
  if (!button) return;
  if (button.hasAttribute("data-settings-scope")) { event.stopPropagation(); settingsOpenScope(button); return; }
  if (button.hasAttribute("data-settings-retry-scope")) { void settingsChanged(); return; }
  const record = settingsRecords.get(button.dataset.settingsProvider);
  if (!record) return;
  if (button.dataset.settingsPicker !== undefined) {
    event.preventDefault(); event.stopPropagation();
    settingsOpenPicker(record, button.dataset.settingsPicker, button); return;
  }
  if (button.dataset.settingsFast !== undefined) {
    event.preventDefault(); event.stopPropagation();
    const key = button.dataset.settingsFast, ref = settingsDraftValue(record, key);
    if (settingsIsModelRef(ref)) settingsSetDraft(record, key, { ...ref, fast: !ref.fast });
    return;
  }
  if (button.hasAttribute("data-settings-refresh")) {
    event.preventDefault();
    if (Object.keys(record.draft).length && !window.confirm("Discard unsaved changes and reload the latest configuration?")) return;
    void settingsRefresh(record, true, true); return;
  }
  if (button.dataset.settingsReset !== undefined) { event.preventDefault(); event.stopPropagation(); settingsReset(record, button.dataset.settingsReset); return; }
  if (button.dataset.settingsOp) {
    event.preventDefault(); event.stopPropagation();
    if (button.dataset.settingsOp === "save") void settingsSave(record); else settingsDiscard(record);
    return;
  }
  if (button.dataset.settingsListAdd !== undefined || button.dataset.settingsListRemove !== undefined) {
    event.preventDefault(); event.stopPropagation();
    const key = button.dataset.settingsListAdd ?? button.dataset.settingsListRemove, path = settingsPathValue(button);
    if (!Array.isArray(path)) return;
    const root = settingsDraftValue(record, key), list = settingsReadPath(root, path);
    if (!Array.isArray(list)) return;
    const schema = settingsSchemaAt(record.description.schema.properties[key], path);
    if (button.dataset.settingsListAdd !== undefined) {
      if (schema?.type !== "array" || (schema.maxItems !== undefined && list.length >= schema.maxItems)) return;
      settingsSetDraft(record, key, settingsWritePath(root, path, [...list, settingsInitialValue(schema.items)]));
    } else {
      const index = Number(button.dataset.settingsIndex);
      if (!Number.isInteger(index) || index < 0 || index >= list.length || schema?.type !== "array" || (schema.minItems !== undefined && list.length <= schema.minItems)) return;
      const next = [...list]; next.splice(index, 1); settingsSetDraft(record, key, settingsWritePath(root, path, next));
    }
    return;
  }
  if (button.dataset.settingsAction) { event.preventDefault(); event.stopPropagation(); settingsOpenAction(record, button.dataset.settingsAction, button); }
}
function settingsSchemaAt(schema, path) {
  let current = schema;
  for (const part of path) {
    const type = Array.isArray(current?.type) ? current.type.find((entry) => entry !== "null") : current?.type;
    if (type === "object") current = current.properties?.[part]; else if (type === "array") current = current.items; else return null;
    if (!current) return null;
  }
  return current;
}
function settingsSave(record) {
  if (!record?.description || !Object.keys(record.draft).length || record.busy || record.stale || !record.description.writable) return;
  clearTimeout(record.describeTimer); record.describeSequence++; record.busy = true; record.error = "";
  const patch = settingsCloneValue(record.draft), revision = record.description.revision;
  settingsRender();
  const target = record.projectId ? { projectRevision: record.description.projectRevision } : {};
  return settingsApi("patch", record, { revision, patch, ...target }).then((description) => {
    settingsAccept(record, description, true);
    if (record.projectId) {
      // A project revision covers all plugin overrides in the same layer.
      for (const other of settingsScopes.get(record.projectId)?.records.values() || []) {
        if (other === record) continue;
        other.lastRefresh = 0;
        if (other.description && other.description.projectRevision === target.projectRevision)
          other.description = { ...other.description, projectRevision: description.projectRevision };
      }
      if (record.provider === "windline-agent") void refreshWorkspace().catch(report);
    }
  }).catch((error) => {
    record.stale = settingsNeedsReload(error);
    record.error = error instanceof Error ? error.message : "Changes could not be saved.";
    if (record.stale) record.error += " Reload to review the latest configuration.";
  }).finally(() => { record.busy = false; settingsRender(); });
}
function settingsDiscard(record) {
  if (!record) return;
  clearTimeout(record.describeTimer); record.describeSequence++; record.draft = Object.create(null); record.error = "";
  return settingsRefresh(record, true, true);
}
function settingsFindAction(record, id) { return (record.description?.actions || []).find((action) => action.id === id); }
function settingsActionMarkup(action, record) {
  const properties = settingsIsRecord(action.input?.properties) ? action.input.properties : {};
  const required = new Set(Array.isArray(action.input?.required) ? action.input.required : []);
  const fields = Object.entries(properties).map(([key, schema]) => {
    const id = `action-${settingsHash(`${record.provider}/${action.id}/${key}`)}`;
    const value = schema.writeOnly ? undefined : schema.default;
    const control = settingsRenderSchemaValue(schema, value, { mode: "action", actionId: action.id, provider: record.provider, disabled: false, required: required.has(key) }, [key], id);
    const type = Array.isArray(schema.type) ? schema.type.find((entry) => entry !== "null") : schema.type;
    const label = type === "object" || type === "array"
      ? `<div class="settings-field-label">${settingsEscape(schema.title || settingsHumanize(key))}${required.has(key) ? '<span aria-hidden="true">*</span>' : ""}</div>`
      : `<label for="${id}">${settingsEscape(schema.title || settingsHumanize(key))}${required.has(key) ? '<span aria-hidden="true">*</span>' : ""}</label>`;
    return `<div class="settings-field">${label}${schema.description ? `<div class="help">${settingsEscape(schema.description)}</div>` : ""}<div class="settings-control-line">${control}</div></div>`;
  }).join("");
  const confirm = action.confirmation ? `<p class="settings-confirmation">${settingsEscape(action.confirmation)}</p>` : "";
  return `<h2 id="dlg-h">${settingsEscape(action.title)}</h2>${action.description ? `<p>${settingsEscape(action.description)}</p>` : ""}${confirm}<form data-config-action-form><div class="settings-action-fields">${fields}</div><div class="acts"><button type="button" class="btn" data-config-action-cancel>Cancel</button><button type="submit" class="btn solid">${settingsEscape(action.title)}</button></div></form>`;
}
function settingsOpenAction(record, actionId, trigger) {
  const action = settingsFindAction(record, actionId);
  if (!action || action.disabled || record.stale || record.busy || Object.keys(record.draft).length) return;
  if (typeof dialog !== "function" || typeof document === "undefined") {
    if (Object.keys(action.input?.properties || {}).length) { record.error = "This action needs a form that is unavailable here."; settingsRender(); return; }
    if (!action.confirmation || window.confirm(`${action.title}\n\n${action.confirmation}`)) void settingsRunAction(record, action, {}, !!action.confirmation);
    return;
  }
  const revision = record.description.revision, definition = JSON.stringify(action), element = dialog(settingsActionMarkup(action, record), trigger);
  const form = element.querySelector("[data-config-action-form]");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    if (record.stale || record.description?.revision !== revision || JSON.stringify(settingsFindAction(record, actionId)) !== definition) {
      closeDialog(); record.stale = true; record.error = "Action details changed. Reload before running it."; settingsRender(); return;
    }
    let input;
    try { input = settingsReadActionInput(form, action); }
    catch (error) { record.error = error.message; return; }
    for (const sensitive of form.querySelectorAll('[data-action-sensitive]')) sensitive.value = "";
    closeDialog();
    void settingsRunAction(record, action, input, !!action.confirmation, revision);
    input = null;
  });
  element.addEventListener("click", (event) => { if (event.target.closest?.("[data-config-action-cancel]")) { event.preventDefault(); closeDialog(); } });
  element.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); closeDialog(); } });
}
function settingsReadActionInput(form, action) {
  const result = Object.create(null);
  for (const control of form.querySelectorAll("[data-action-input]")) {
    const path = settingsPathValue({ dataset: { settingsPath: control.dataset.actionPath } });
    if (!Array.isArray(path) || !path.length) continue;
    let value;
    if (control.dataset.actionSensitive === "true") {
      value = control.value || undefined;
      const schema = settingsSchemaAt(action.input, path);
      const type = Array.isArray(schema?.type) ? schema.type.find((entry) => entry !== "null") : schema?.type;
      if (value !== undefined && ["object", "array"].includes(type)) { try { value = JSON.parse(value); } catch { throw new Error(`${settingsHumanize(path[0])} must contain valid JSON.`); } }
    } else value = settingsReadControl(control);
    if (value !== undefined) settingsPut(result, path[0], settingsWritePath(result[path[0]], path.slice(1), value));
  }
  for (const key of action.input?.required || []) if (!Object.hasOwn(result, key)) throw new Error(`${settingsHumanize(key)} is required.`);
  return result;
}
async function settingsRunAction(record, action, input, confirmed, revision = record.description?.revision) {
  if (!Number.isSafeInteger(revision) || record.busy || record.stale) return;
  record.busy = true; record.error = ""; settingsRender();
  const payload = input;
  try {
    const response = settingsApi("action", record, { revision, id: action.id, input: payload, ...(confirmed ? { confirmed: true } : {}) });
    input = null;
    settingsAccept(record, await response, true);
  } catch (error) {
    record.error = `${error instanceof Error ? error.message : "The action outcome is unknown."} Reload to check the latest configuration.`;
    record.stale = settingsNeedsReload(error);
  } finally { input = null; record.busy = false; settingsRender(); }
}
function settingsNeedsReload(error) {
  return !(error && (error.status === 400 || error.status === 403)) || error.status === 409;
}
function settingsInstallListeners() {
  if (settingsListenersInstalled || typeof document === "undefined") return;
  settingsListenersInstalled = true;
  document.addEventListener("change", settingsHandleInputChange, true);
  document.addEventListener("click", settingsHandleClick, true);
}
var Settings = { pending: settingsPending, init: settingsInit, sync: settingsSync, changed: settingsChanged, close: settingsClose, sideSettings, mainSettings, settingsSwitch };
