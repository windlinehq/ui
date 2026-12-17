/* Classic script loaded before app.js. Provider settings remain provider-owned. */
var DEFAULT_SETTINGS = {
  theme: "System",
  timeFormat: "12-hour",
  enterSends: true,
  hideWork: true,
  reduceMotion: false,
};

var SETTINGS_NAV = [];
var NAV_MAP = new Map();

const settingsLocalPages = {
  chat: {
    name: "Chat",
    sections: [{ title: "Conversation", rows: [
      { key: "hideWork", type: "toggle", label: "Collapse the agent's work", help: "Show each reply's steps as one line until you open it." },
      { key: "timeFormat", type: "select", label: "Time format", options: ["12-hour", "24-hour"] },
      { key: "enterSends", type: "toggle", label: "Send with Enter", help: "Shift+Enter starts a new line." },
    ] }],
  },
  appearance: {
    name: "Appearance",
    sections: [{ title: "Display", rows: [
      { key: "theme", type: "segmented", label: "Theme", options: ["System", "Light", "Dark"] },
      { key: "reduceMotion", type: "toggle", label: "Reduce motion", help: "Also follows your system setting." },
    ] }],
  },
};

const settingsRecords = new Map();
let settingsInitialized = false;
let settingsInitPromise;
let settingsListenersInstalled = false;
let settingsInitError = "";
const SETTINGS_REFRESH_MS = 15_000;

function settingsEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function settingsHumanize(value) {
  return String(value).replace(/^windline[-_.]?/i, "").replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || String(value);
}

function settingsPageId(provider) {
  const slug = String(provider).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "plugin";
  let hash = 2166136261;
  for (let i = 0; i < provider.length; i++) hash = Math.imul(hash ^ provider.charCodeAt(i), 16777619);
  return `provider-${slug}-${(hash >>> 0).toString(36)}`;
}

function settingsGroupFor(provider) {
  const name = String(provider).toLowerCase();
  if (/model|claude|codex|cursor|devin|grok|opencode|inference/.test(name)) return "Models";
  if (/tool|exec|browser|search/.test(name)) return "Tools";
  return "General";
}

function rebuildSettingsNav() {
  const groups = [
    { group: "General", items: [
      { id: "chat", name: "Chat" },
      { id: "appearance", name: "Appearance" },
    ] },
    { group: "Models", items: [] },
    { group: "Tools", items: [] },
  ];
  const byGroup = new Map(groups.map((group) => [group.group, group]));
  for (const record of settingsRecords.values()) {
    const item = {
      id: record.pageId,
      name: record.snapshot?.title || settingsHumanize(record.provider),
      plugin: record.provider,
      provider: record.provider,
    };
    byGroup.get(settingsGroupFor(record.provider)).items.push(item);
  }
  SETTINGS_NAV = groups.filter((group) => group.items.length > 0);
  NAV_MAP = new Map();
  for (const group of SETTINGS_NAV) for (const item of group.items) NAV_MAP.set(item.id, item);
}

function navItem(id) {
  return NAV_MAP.get(id);
}

function sideSettings(r) {
  const back = state.lastChat || "#/new";
  return `${sideTop(`<a class="row-btn" href="${settingsEscape(back)}" style="width:auto;text-decoration:none;margin-left:-8px;font-weight:550;font-size:14px">${icon("arrow-left")}Settings</a><span style="flex:1"></span>`)}
    <nav class="list set-nav fade" data-k="set-nav" aria-label="Settings pages">${navGroups(r.page)}</nav>`;
}

function navGroups(current) {
  function link(item) {
    const logo = item.provider && harness(item.provider)?.logo;
    const glyph = item.id === "chat" ? "message-square" : item.id === "appearance" ? "sun" : "settings";
    return `<a href="#/settings/${settingsEscape(item.id)}" ${current === item.id ? 'aria-current="page"' : ""}>
      ${logo ? logoSpan(logo) : icon(glyph)}<span>${settingsEscape(item.name)}</span>${icon("chevron-right", "nav-next")}</a>`;
  }
  return SETTINGS_NAV.map(group => `<h2 class="group-h">${settingsEscape(group.group)}</h2>${group.items.map(link).join("")}`).join("");
}

function mainSettings(r) {
  if (!r.page) return `${bar(`<h1 data-k="h:settings" data-fx="rise">Settings</h1>`)}<div class="scroll fade" data-k="scroll:settings" data-fx="swap"><nav class="page set-nav" aria-label="All settings">${navGroups(null)}</nav></div>`;
  const item = navItem(r.page) || navItem("chat");
  const crumbButton = state.nav === "rail" && !phone()
    ? `<button class="pick" data-act="settings-switch" aria-haspopup="menu" aria-expanded="false" style="font-size:14px;font-weight:550;margin-left:-8px">${settingsEscape(item.name)}${icon("chevron-down", "chev")}</button>`
    : settingsEscape(item.name);
  const back = phone() ? `<a class="ibtn" href="#/settings" aria-label="All settings" style="margin-left:-4px">${icon("arrow-left")}</a>` : "";
  const head = phone()
    ? `<header class="bar">${back}<h1>${settingsEscape(item.name)}</h1></header>`
    : bar(`<h1><a class="crumb" href="#/settings" style="text-decoration:none">Settings</a><span class="crumb-sep">/</span>${crumbButton}</h1>`);
  return `${head}<div class="scroll fade" id="scroll" data-k="scroll:settings:${settingsEscape(item.id)}" data-fx="swap"><div class="page">${settingsPage(item)}</div></div>`;
}

function settingsPage(item) {
  const local = settingsLocalPages[item.id];
  if (local) {
    return (settingsInitError ? `<p class="settings-message settings-error" role="alert">${settingsEscape(settingsInitError)}</p>` : "") + local.sections.map((sectionData, index) => section(sectionData, index)).join("");
  }
  const record = item.provider ? settingsRecords.get(item.provider) : null;
  const header = `<div class="page-h"><h2>${settingsEscape(item.name)}</h2><span class="plugin">${settingsEscape(item.provider || "")}</span><span class="grow"></span></div>`;
  if (!record) return header + `<p class="settings-message" role="status">Settings provider is unavailable.</p>`;
  if (!record.snapshot) {
    return header + `<p class="settings-message" role="status">${settingsEscape(record.error || "Loading settings…")}</p>` + (record.error ? settingsRetry(record) : "");
  }
  const snapshot = record.snapshot;
  const dirty = Array.isArray(snapshot.dirty) ? snapshot.dirty.length : 0;
  const issues = Array.isArray(snapshot.issues) ? snapshot.issues : [];
  const summary = record.error ? `<p class="settings-message settings-error" role="alert">${settingsEscape(record.error)}</p>` + settingsRetry(record) : "";
  const stateLine = dirty || snapshot.restartPending
    ? `<div class="settings-state" role="status">${dirty ? `<span>${dirty} unsaved ${dirty === 1 ? "change" : "changes"}</span>` : ""}${snapshot.restartPending ? `<span>Restart required</span>` : ""}${snapshot.conflicts?.length ? `<span class="settings-conflict">${snapshot.conflicts.length} conflict${snapshot.conflicts.length === 1 ? "" : "s"}</span>` : ""}
        ${dirty ? `<span class="grow"></span><button type="button" class="btn quiet" data-settings-op="discard" data-settings-provider="${settingsEscape(record.provider)}">Discard</button><button type="button" class="btn" data-settings-op="save" data-settings-provider="${settingsEscape(record.provider)}" ${record.busy ? "disabled" : ""}>Save changes</button>` : ""}</div>`
    : "";
  const unassociatedIssues = issues.filter((issue) => !settingsIssueIsMapped(record, issue));
  const issueList = unassociatedIssues.length ? `<div class="settings-issues" role="alert">${unassociatedIssues.map((issue) => `<p>${settingsEscape(issue.message)}</p>`).join("")}</div>` : "";
  const body = modelRows(snapshot.items || [], record, issues);
  const empty = body ? "" : `<p class="settings-message">This provider has no settings to show.</p>`;
  return header + summary + stateLine + issueList + body + (record.busy ? `<p class="settings-message" role="status">Saving…</p>` : "") + empty;
}

function section(sectionData, index = 0) {
  const rows = (sectionData.rows || []).map(setRow).join("");
  const titleId = sectionData.title ? `settings-section-${index}` : "";
  const title = sectionData.title ? `<h2 id="${titleId}">${settingsEscape(sectionData.title)}</h2>` : "";
  return `<section class="sect" data-k="sec:${index}" data-fx="fold" ${titleId ? `aria-labelledby="${titleId}"` : ""}>${title}${rows}</section>`;
}

function setRow(row) {
  const current = state.settings[row.key];
  const id = `local-setting-${row.key}`;
  const description = row.help ? `<div class="help" id="${id}-help">${settingsEscape(row.help)}</div>` : "";
  const label = `<label for="${id}">${settingsEscape(row.label)}</label>`;
  const text = `<div class="txt">${label}${description}</div>`;
  const describedBy = row.help ? `aria-describedby="${id}-help"` : "";
  if (row.type === "toggle") {
    return `<div class="srow-set">${text}<label class="switch"><input id="${id}" type="checkbox" data-key="${settingsEscape(row.key)}" ${current ? "checked" : ""} ${describedBy}><span></span></label></div>`;
  }
  if (row.type === "select") {
    return `<div class="srow-set">${text}<select id="${id}" data-key="${settingsEscape(row.key)}" ${describedBy}>${row.options.map((option) => `<option value="${settingsEscape(option)}" ${current === option ? "selected" : ""}>${settingsEscape(option)}</option>`).join("")}</select></div>`;
  }
  if (row.type === "segmented") {
    return `<div class="srow-set wrap-sm"><div class="txt"><span class="lab" id="${id}">${settingsEscape(row.label)}</span></div><div class="seg" role="group" aria-labelledby="${id}"><span class="seg-thumb" aria-hidden="true"></span>${row.options.map((option) => `<button type="button" data-seg="${settingsEscape(row.key)}" data-val="${settingsEscape(option)}" aria-pressed="${current === option}">${settingsEscape(option)}</button>`).join("")}</div></div>`;
  }
  return "";
}

function modelRows(items, record, issues) {
  return (items || []).map((item) => renderSettingsItem(item, record, issues)).join("");
}

function renderSettingsItem(item, record, issues) {
  if (!item || typeof item !== "object") return "";
  if (item.kind === "group") {
    return `<section class="sect settings-group" data-k="provider-group:${settingsEscape(item.id)}" data-fx="fold"><h3>${settingsEscape(item.label)}</h3>${item.description ? `<p class="settings-description">${settingsEscape(item.description)}</p>` : ""}${modelRows(item.items, record, issues)}</section>`;
  }
  if (item.kind === "display") return renderSettingsDisplay(item);
  if (item.kind === "action") return renderSettingsAction(item, record);
  if (item.kind === "input") return renderSettingsInput(item, record, issues);
  return "";
}

function renderSettingsDisplay(item) {
  const label = item.label ? `<span class="lab">${settingsEscape(item.label)}</span>` : "";
  const description = item.description ? `<p class="help">${settingsEscape(item.description)}</p>` : "";
  if (item.type === "link") {
    let safe = false;
    try { safe = ["https:", "http:", "mailto:"].includes(new URL(item.href, location.href).protocol); } catch {}
    const text = settingsEscape(item.href);
    const destination = settingsEscape(item.label || item.href);
    return `<div class="srow-set settings-display">${label}<span class="settings-display-value">${safe ? `<a href="${text}" target="_blank" rel="noopener noreferrer">${destination}</a>` : text}</span>${description}</div>`;
  }
  let value = "";
  if (item.type === "text") value = `<span class="settings-display-value">${settingsEscape(item.text)}</span>`;
  else if (item.type === "code") value = `<code class="settings-code">${settingsEscape(item.text)}</code>`;
  else if (item.type === "status" || item.type === "notice") value = `<span class="settings-tone tone-${settingsEscape(item.tone)}">${settingsEscape(item.text)}</span>`;
  else if (item.type === "progress") {
    const max = Number.isFinite(item.max) && item.max > 0 ? item.max : 1;
    const amount = Number.isFinite(item.value) ? Math.max(0, Math.min(item.value, max)) : 0;
    value = `<span class="settings-display-value">${settingsEscape(amount)}${item.unit ? ` ${settingsEscape(item.unit)}` : ""} / ${settingsEscape(max)}${item.unit ? ` ${settingsEscape(item.unit)}` : ""}<progress max="${max}" value="${amount}" aria-label="${settingsEscape(item.label)}"></progress></span>`;
  } else if (item.type === "stat") {
    value = `<span class="settings-display-value">${settingsEscape(item.value)}${item.unit ? ` ${settingsEscape(item.unit)}` : ""}</span>`;
  } else if (item.type === "keyValue") {
    value = `<dl class="settings-kv">${(item.entries || []).map((entry) => `<div><dt>${settingsEscape(entry.label)}</dt><dd>${settingsEscape(entry.value)}</dd></div>`).join("")}</dl>`;
  }
  return `<div class="srow-set settings-display">${label}<div class="settings-display-value">${value}${description}</div></div>`;
}

function renderSettingsAction(item, record) {
  const disabled = !!item.disabled || record.busy;
  return `<div class="srow-set settings-action"><div class="txt"><span class="lab">${settingsEscape(item.label)}</span>${item.description ? `<div class="help">${settingsEscape(item.description)}</div>` : ""}</div><button id="settings-action-${settingsHash(`${record.provider}/${item.id}`)}" type="button" class="btn ${item.tone === "danger" ? "danger" : ""}" data-settings-action="${settingsEscape(item.id)}" data-settings-provider="${settingsEscape(record.provider)}" ${disabled ? "disabled" : ""} ${item.disabledReason ? `title="${settingsEscape(item.disabledReason)}"` : ""}>${settingsEscape(item.label)}</button>${item.disabled && item.disabledReason ? `<p class="settings-disabled">${settingsEscape(item.disabledReason)}</p>` : ""}</div>`;
}

function renderSettingsInput(item, record, issues) {
  const id = `settings-${settingsHash(`${record.provider}/${item.id}`)}`;
  const inputIssues = (issues || []).filter((entry) => entry.inputId === item.id);
  const issue = settingsIssueAt(inputIssues, []);
  const dirty = record.snapshot?.dirty?.includes(item.id);
  const conflicted = record.snapshot?.conflicts?.includes(item.id);
  const disabled = !!item.disabled || record.busy;
  const descId = `${id}-description`;
  const issueId = issue ? `${id}-issue` : "";
  const described = [item.description ? descId : "", issueId].filter(Boolean).join(" ");
  const attrs = `data-settings-input="${settingsEscape(item.id)}" data-settings-provider="${settingsEscape(record.provider)}" data-settings-path="[]"`;
  const container = item.type === "object" || item.type === "list";
  const label = container
    ? `<div class="settings-input-label" id="${id}-label">${settingsEscape(item.label)}${item.required ? `<span aria-hidden="true">*</span>` : ""}</div>`
    : `<label class="settings-input-label" id="${id}-label" for="${id}">${settingsEscape(item.label)}${item.required ? `<span aria-hidden="true">*</span>` : ""}</label>`;
  const help = item.description ? `<div class="help" id="${descId}">${settingsEscape(item.description)}</div>` : "";
  const sub = item.disabledReason ? `<div class="settings-disabled">${settingsEscape(item.disabledReason)}</div>` : "";
  const metadata = `<div class="settings-input-meta">${item.mode === "live" ? `<span>Applies now</span>` : `<span>Save to apply</span>`}${item.advanced ? `<span>Advanced</span>` : ""}${item.requiresRestart ? `<span>Restart required</span>` : ""}${dirty ? `<span>Unsaved</span>` : ""}${conflicted ? `<span class="settings-conflict">Changed elsewhere</span>` : ""}</div>${item.details ? `<details class="settings-details"><summary>Details</summary><p>${settingsEscape(item.details)}</p></details>` : ""}`;

  if (item.type === "secret") {
    const clear = item.isSet && !item.required
      ? `<button type="button" class="btn quiet sm" data-settings-clear="${settingsEscape(item.id)}" data-settings-provider="${settingsEscape(record.provider)}" ${disabled ? "disabled" : ""}>${item.pending === "clear" ? "Clear on save" : "Clear"}</button>`
      : "";
    const pending = item.pending === "replace" ? "Replacement pending" : item.pending === "clear" ? "Removal pending" : item.isSet ? "Secret is set" : "No secret set";
    return `<div class="srow-set stack settings-input" data-setting-id="${settingsEscape(item.id)}">${label}${help}<div class="settings-control-line"><input id="${id}" type="password" autocomplete="new-password" placeholder="${item.isSet ? "Enter a replacement" : "Enter a secret"}" ${attrs} data-settings-secret="true" ${disabled ? "disabled" : ""} ${described ? `aria-describedby="${settingsEscape(described)}"` : ""} ${issue ? 'aria-invalid="true"' : ""}><span class="settings-secret-state">${pending}</span>${clear}</div>${sub}${issue ? `<p class="settings-issue" id="${issueId}">${settingsEscape(issue.message)}</p>` : ""}${metadata}</div>`;
  }

  const current = Object.hasOwn(item, "value") ? item.value : item.default;
  const control = renderValueSpec(item, current, record, item, [], id, described, disabled, inputIssues);
  const clear = !item.required && Object.hasOwn(item, "value")
    ? `<button type="button" class="btn quiet sm" data-settings-clear="${settingsEscape(item.id)}" data-settings-provider="${settingsEscape(record.provider)}" ${disabled ? "disabled" : ""}>Clear value</button>`
    : "";
  const issueText = issue ? settingsIssueMarkup(issue, issueId) : "";
  return `<div class="srow-set stack settings-input" data-setting-id="${settingsEscape(item.id)}">${label}${help}<div class="settings-control-line">${control}${clear}</div>${sub}${issueText}${metadata}</div>`;
}

function settingsIssueAt(issues, path) {
  const pointer = path.length ? `/${path.map((part) => String(part).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}` : "";
  return (issues || []).find((issue) => (issue.path || "") === pointer);
}

function settingsIssueIsMapped(record, issue) {
  const input = settingsFindInput(record, issue.inputId);
  if (!input) return false;
  if (!issue.path) return true;
  if (typeof issue.path !== "string" || !issue.path.startsWith("/")) return false;
  const segments = issue.path.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let spec = input;
  for (const segment of segments) {
    if (spec.type === "object") {
      spec = (spec.fields || []).find((field) => field.id === segment);
      if (!spec) return false;
    } else if (spec.type === "list" && /^(0|[1-9]\d*)$/.test(segment)) {
      spec = spec.items;
    } else return false;
  }
  return true;
}

function settingsIssueMarkup(issue, id) {
  return issue ? `<p class="settings-issue"${id ? ` id="${id}"` : ""}>${settingsEscape(issue.message)}${issue.path ? ` <span>${settingsEscape(issue.path)}</span>` : ""}</p>` : "";
}

function renderValueSpec(spec, value, record, input, path, id, described, disabled, issues = []) {
  const issue = settingsIssueAt(issues, path);
  const pointer = settingsEscape(encodeURIComponent(JSON.stringify(path)));
  const attrs = `data-settings-input="${settingsEscape(input.id)}" data-settings-provider="${settingsEscape(record.provider)}" data-settings-path="${pointer}"`;
  const shared = `${disabled ? "disabled" : ""} ${described ? `aria-describedby="${settingsEscape(described)}"` : ""} ${issue ? 'aria-invalid="true"' : ""}`;
  const type = spec.type;
  if (type === "object") {
    const objectValue = settingsIsRecord(value) ? value : {};
    return `<div id="${id}" class="settings-object" role="group" aria-label="${settingsEscape(spec.label || input.label)}" ${issue ? 'aria-invalid="true"' : ""} ${described ? `aria-describedby="${settingsEscape(described)}"` : ""}>${(spec.fields || []).map((field) => {
      const fieldPath = [...path, field.id];
      const fieldValue = Object.hasOwn(objectValue, field.id) ? objectValue[field.id] : field.default;
      const fieldId = `${id}-${settingsHash(JSON.stringify(fieldPath))}`;
      const fieldHelp = field.description ? `<div class="help" id="${fieldId}-help">${settingsEscape(field.description)}</div>` : "";
      const fieldIssue = settingsIssueAt(issues, fieldPath);
      const fieldIssueId = fieldIssue ? `${fieldId}-issue` : "";
      const fieldContainer = field.type === "object" || field.type === "list";
      const fieldLabel = fieldContainer
        ? `<div class="settings-field-label" id="${fieldId}-label">${settingsEscape(field.label)}${field.required ? `<span aria-hidden="true">*</span>` : ""}</div>`
        : `<label id="${fieldId}-label" for="${fieldId}">${settingsEscape(field.label)}${field.required ? `<span aria-hidden="true">*</span>` : ""}</label>`;
      const clearField = !field.required && Object.hasOwn(objectValue, field.id)
        ? `<button type="button" class="btn quiet sm" data-settings-field-clear="${settingsEscape(input.id)}" data-settings-provider="${settingsEscape(record.provider)}" data-settings-path="${settingsEscape(encodeURIComponent(JSON.stringify(fieldPath)))}" ${disabled ? "disabled" : ""}>Clear</button>`
        : "";
      const fieldDescriptions = [field.description ? `${fieldId}-help` : "", fieldIssueId].filter(Boolean).join(" ");
      return `<div class="settings-field">${fieldLabel}${fieldHelp}<div class="settings-control-line">${renderValueSpec(field, fieldValue, record, input, fieldPath, fieldId, fieldDescriptions, disabled, issues)}${clearField}</div>${settingsIssueMarkup(fieldIssue, fieldIssueId)}</div>`;
    }).join("")}</div>`;
  }
  if (type === "list") {
    const values = Array.isArray(value) ? value : [];
    const addId = settingsListAddId(record, input.id, path);
    return `<div id="${id}" class="settings-list" role="group" aria-label="${settingsEscape(spec.label || input.label)}" ${issue ? 'aria-invalid="true"' : ""} ${described ? `aria-describedby="${settingsEscape(described)}"` : ""}>${values.map((entry, index) => {
      const entryPath = [...path, index];
      const entryId = `${id}-${index}`;
      const entryIssue = settingsIssueAt(issues, entryPath);
      const entryIssueId = entryIssue ? `${entryId}-issue` : "";
      const cannotRemove = spec.minItems !== undefined && values.length <= spec.minItems;
      const remove = `<button id="${settingsListRemoveId(record, input.id, path, index)}" type="button" class="btn quiet sm" data-settings-list-remove="${settingsEscape(input.id)}" data-settings-provider="${settingsEscape(record.provider)}" data-settings-index="${index}" data-settings-path="${settingsEscape(encodeURIComponent(JSON.stringify(path)))}" aria-label="Remove item ${index + 1}" ${disabled || cannotRemove ? "disabled" : ""}>Remove</button>`;
      return `<div class="settings-list-item"><div class="settings-control-line">${renderValueSpec(spec.items, entry, record, input, entryPath, entryId, entryIssueId, disabled, issues)}${remove}</div>${settingsIssueMarkup(entryIssue, entryIssueId)}</div>`;
    }).join("")}<button id="${addId}" type="button" class="btn quiet sm" data-settings-list-add="${settingsEscape(input.id)}" data-settings-provider="${settingsEscape(record.provider)}" data-settings-path="${settingsEscape(encodeURIComponent(JSON.stringify(path)))}" ${disabled || (spec.maxItems !== undefined && values.length >= spec.maxItems) ? "disabled" : ""}>Add item</button></div>`;
  }
  if (type === "boolean") {
    return `<label class="switch settings-switch"><input id="${id}" type="checkbox" ${value === true ? "checked" : ""} ${attrs} ${shared}><span></span></label>`;
  }
  if (type === "select" || type === "multiselect") {
    const selected = type === "multiselect" && Array.isArray(value) ? value : [value];
    const placeholder = type === "select" && !(spec.options || []).some(option => selected.includes(option.value))
      ? `<option value="" disabled selected>${!spec.options?.length ? "No choices available" : spec.required ? "Choose…" : "Default"}</option>` : "";
    return `<select id="${id}" ${type === "multiselect" ? "multiple size=3" : ""} ${attrs} ${shared}>${placeholder}${(spec.options || []).map((option) => `<option value="${settingsEscape(option.value)}" ${selected.includes(option.value) ? "selected" : ""} ${option.disabled ? "disabled" : ""} ${option.disabledReason ? `title="${settingsEscape(option.disabledReason)}"` : ""} ${option.description ? `aria-description="${settingsEscape(option.description)}"` : ""}>${settingsEscape(option.label)}</option>`).join("")}</select>`;
  }
  if (type === "multiline") {
    return `<textarea id="${id}" ${attrs} ${shared} ${spec.minLength !== undefined ? `minlength="${spec.minLength}"` : ""} ${spec.maxLength !== undefined ? `maxlength="${spec.maxLength}"` : ""}>${settingsEscape(value ?? "")}</textarea>`;
  }
  if (type === "text" || type === "path") {
    return `<input id="${id}" type="text" value="${settingsEscape(value ?? "")}" ${attrs} ${shared} ${spec.minLength !== undefined ? `minlength="${spec.minLength}"` : ""} ${spec.maxLength !== undefined ? `maxlength="${spec.maxLength}"` : ""} ${type === "path" ? 'autocomplete="off" spellcheck="false"' : ""}>`;
  }
  if (type === "number" || type === "duration") {
    const unit = type === "duration" ? "ms" : spec.unit;
    return `<span class="settings-number-wrap"><input id="${id}" type="number" value="${value === undefined ? "" : settingsEscape(value)}" ${attrs} ${shared} ${type === "duration" ? `min="${spec.minMs ?? 0}" ${spec.maxMs !== undefined ? `max="${spec.maxMs}"` : ""}` : `${spec.min !== undefined ? `min="${spec.min}"` : ""} ${spec.max !== undefined ? `max="${spec.max}"` : ""} ${spec.step !== undefined ? `step="${spec.step}"` : ""}`}>${unit ? `<span class="unit">${settingsEscape(unit)}</span>` : ""}</span>`;
  }
  if (type === "date" || type === "time" || type === "datetime") {
    return `<input id="${id}" type="${type === "datetime" ? "datetime-local" : type}" value="${settingsEscape(value ?? "")}" ${attrs} ${shared}>`;
  }
  return `<span class="settings-disabled">Unsupported setting type: ${settingsEscape(type)}</span>`;
}

function settingsIsRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function settingsHash(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

function settingsListAddId(record, inputId, path) {
  return `settings-list-add-${settingsHash(`${record.provider}/${inputId}/${JSON.stringify(path)}`)}`;
}

function settingsListRemoveId(record, inputId, path, index) {
  return `settings-list-remove-${settingsHash(`${record.provider}/${inputId}/${JSON.stringify(path)}/${index}`)}`;
}

function settingsControlId(record, input, path) {
  let id = `settings-${settingsHash(`${record.provider}/${input.id}`)}`;
  let spec = input;
  const prefix = [];
  for (const part of path) {
    prefix.push(part);
    if (spec.type === "object") {
      id += `-${settingsHash(JSON.stringify(prefix))}`;
      spec = (spec.fields || []).find((field) => field.id === part) || spec;
    } else if (spec.type === "list") {
      id += `-${part}`;
      spec = spec.items;
    }
  }
  return id;
}

function settingsInputFocusTarget(record, input) {
  const rootValue = Object.hasOwn(input, "value") ? input.value : input.default;
  const find = (spec, value, path) => {
    if (spec.type === "object") {
      for (const field of spec.fields || []) {
        if (field.disabled) continue;
        return find(field, settingsIsRecord(value) ? value[field.id] : undefined, [...path, field.id]);
      }
      return null;
    }
    if (spec.type === "list") {
      if (Array.isArray(value) && value.length) return find(spec.items, value[0], [...path, 0]);
      return `#${settingsListAddId(record, input.id, path)}`;
    }
    return `#${settingsControlId(record, input, path)}`;
  };
  return find(input, rootValue, []);
}

function settingsFirstFocusTarget(record) {
  let target = null;
  const visit = (items) => {
    for (const item of items || []) {
      if (item.kind === "input" && !item.disabled) {
        target = settingsInputFocusTarget(record, item);
        if (target) return;
      } else if (item.kind === "action" && !item.disabled) {
        target = `#settings-action-${settingsHash(`${record.provider}/${item.id}`)}`;
        return;
      } else if (item.kind === "group") {
        visit(item.items);
        if (target) return;
      }
    }
  };
  visit(record.snapshot?.items);
  return target;
}

function settingsSwitch(button) {
  const html = SETTINGS_NAV.map((group) => `<div class="mh">${settingsEscape(group.group)}</div>${group.items.map((item) => `<button class="mi" role="menuitemradio" aria-checked="${state.route.page === item.id}" data-page="${settingsEscape(item.id)}"><span class="grow">${settingsEscape(item.name)}</span>${icon("check", "ck")}</button>`).join("")}`).join("");
  openMenu(button, html, { label: "Settings pages", maxHeight: innerHeight * 0.7 });
  onMenu((item) => { closeMenu(); go(`#/settings/${item.dataset.page}`); });
}

function settingsApi(provider, method, input) {
  return api("settings", { provider, method, input });
}

function settingsRetry(record) {
  return `<button type="button" class="btn" data-settings-refresh data-settings-provider="${settingsEscape(record.provider)}">Reload settings</button>`;
}

function settingsReceive(record, result) {
  if (result?.snapshot) settingsAccept(record, result.snapshot);
  if (result?.code === "SESSION_GONE" || result?.code === "DENIED") {
    record.snapshot = null;
  }
}

function settingsError(result) {
  return result && typeof result.message === "string" ? result.message : "Settings could not be loaded.";
}

function settingsAccept(record, snapshot) {
  if (!snapshot || typeof snapshot.sessionId !== "string" || !Number.isSafeInteger(snapshot.sequence)) return false;
  if (record.snapshot && snapshot.sessionId !== record.snapshot.sessionId) return false;
  if (record.snapshot && snapshot.sequence <= record.snapshot.sequence) return false;
  record.snapshot = snapshot;
  record.error = "";
  rebuildSettingsNav();
  return true;
}

function settingsRender() {
  if (state.route?.view === "settings") render();
}

function settingsOpen(record) {
  return settingsQueue(record, async () => {
    const result = await settingsApi(record.provider, "open", {});
    if (result?.ok && settingsAccept(record, result.snapshot)) {
      record.lastRefresh = Date.now();
      record.error = "";
      return true;
    }
    record.error = settingsError(result);
    return false;
  }).catch((error) => {
    record.error = error instanceof Error ? error.message : "Settings provider could not be reached.";
    return false;
  });
}

function settingsQueue(record, operation) {
  const queued = (record.queue || Promise.resolve()).then(operation, operation);
  record.queue = queued.catch(() => {});
  return queued;
}

function settingsRefresh(record, redraw = true) {
  if (!record) return Promise.resolve();
  if (record.refreshing) {
    record.refreshAgain = true;
    return record.refreshing;
  }
  record.refreshing = (async () => {
    do {
      record.refreshAgain = false;
      if (!record.snapshot) await settingsOpen(record);
      else {
        await settingsQueue(record, async () => {
          const result = await settingsApi(record.provider, "refresh", { sessionId: record.snapshot.sessionId });
          settingsReceive(record, result);
          if (!result?.ok) record.error = settingsError(result);
          else record.error = "";
          record.lastRefresh = Date.now();
        }).catch((error) => {
          record.error = error instanceof Error ? error.message : "Settings could not be refreshed.";
        });
      }
    } while (record.refreshAgain);
  })().finally(() => {
    record.refreshing = null;
    record.lastRefresh = Date.now();
    if (redraw) settingsRender();
  });
  return record.refreshing;
}

function settingsChanged(providerName) {
  const reload = !providerName || !settingsRecords.has(providerName)
    ? settingsReloadProviders().catch((error) => {
      settingsInitError = error instanceof Error ? error.message : "Settings providers could not be refreshed.";
    })
    : Promise.resolve();
  return reload.then(() => {
    const records = providerName ? [settingsRecords.get(providerName)].filter(Boolean) : [...settingsRecords.values()];
    return Promise.all(records.filter(record=>record.snapshot).map((record) => settingsRefresh(record, false)));
  }).then(() => {
    rebuildSettingsNav();
    settingsRender();
  });
}

async function settingsReloadProviders() {
  const listed = await settingsApi(undefined, "providers", {});
  const names = new Set((Array.isArray(listed) ? listed : Array.isArray(listed?.providers) ? listed.providers : [])
    .filter((name) => typeof name === "string" && name.length > 0));
  settingsInitError = "";
  for (const [provider, record] of [...settingsRecords]) {
    if (names.has(provider)) continue;
    if (record.snapshot?.sessionId) {
      await settingsQueue(record, async () => {
        try { await settingsApi(provider, "close", { sessionId: record.snapshot.sessionId }); } catch { /* Provider may already be unloaded. */ }
      });
    }
    settingsRecords.delete(provider);
  }
  for (const provider of [...names].sort()) {
    if (settingsRecords.has(provider)) continue;
    const record = { provider, pageId: settingsPageId(provider), snapshot: null, error: "", queue: Promise.resolve(), busy: false, refreshing: null, refreshAgain: false, lastRefresh: 0 };
    settingsRecords.set(provider, record);
  }
  rebuildSettingsNav();
}

function settingsSync(route) {
  rebuildSettingsNav();
  if (!settingsInitialized || !route || route.view !== "settings") return;
  const item = route.page ? navItem(route.page) : null;
  const records = item?.provider ? [settingsRecords.get(item.provider)] : [];
  for (const record of records) {
    if (record && !record.refreshing && Date.now() - record.lastRefresh > SETTINGS_REFRESH_MS) void settingsRefresh(record);
  }
}

async function settingsInit() {
  if (settingsInitialized) return;
  if (settingsInitPromise) return settingsInitPromise;
  settingsInitPromise = (async () => {
    settingsInstallListeners();
    settingsInitError = "";
    try {
      await settingsReloadProviders();
    } catch (error) {
      settingsRecords.clear();
      settingsInitError = error instanceof Error ? error.message : "Settings providers could not be listed.";
    }
    settingsInitialized = true;
    rebuildSettingsNav();
  })().finally(() => { settingsInitPromise = null; });
  return settingsInitPromise;
}

async function settingsClose() {
  const records = [...settingsRecords.values()];
  await Promise.all(records.map(async (record) => {
    const sessionId = record.snapshot?.sessionId;
    if (!sessionId) return;
    try { await settingsApi(record.provider, "close", { sessionId }); } catch { /* Closing is best effort during sign-out. */ }
  }));
  settingsRecords.clear();
  settingsInitialized = false;
  settingsInitError = "";
  rebuildSettingsNav();
}

function settingsFindInput(record, id) {
  let found;
  const visit = (items) => {
    for (const item of items || []) {
      if (item.kind === "input" && item.id === id) { found = item; return; }
      if (item.kind === "group") visit(item.items);
      if (found) return;
    }
  };
  visit(record.snapshot?.items);
  return found;
}

function settingsInitialValue(spec) {
  if (spec.type === "boolean") return false;
  if (spec.type === "number" || spec.type === "duration") return spec.min ?? spec.minMs ?? 0;
  if (spec.type === "select") return (spec.options || []).find((option) => !option.disabled)?.value ?? "";
  if (spec.type === "multiselect" || spec.type === "list") return [];
  if (spec.type === "object") {
    const result = Object.create(null);
    for (const field of spec.fields || []) if (field.required) result[field.id] = field.default ?? settingsInitialValue(field);
    return result;
  }
  return "";
}

function settingsCloneValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function settingsReadPath(root, path) {
  let value = root;
  for (const part of path) value = value != null && Object.hasOwn(value,part) ? value[part] : undefined;
  return value;
}

function settingsPut(object, key, value) {
  Object.defineProperty(object,key,{value,writable:true,enumerable:true,configurable:true});
}

function settingsWritePath(root, path, nextValue) {
  if (path.length === 0) return settingsCloneValue(nextValue);
  let result = settingsIsRecord(root) || Array.isArray(root) ? settingsCloneValue(root) : (typeof path[0] === "number" ? [] : {});
  let current = result;
  for (let index = 0; index < path.length - 1; index++) {
    const part = path[index];
    if (!Object.hasOwn(current,part) || (!settingsIsRecord(current[part]) && !Array.isArray(current[part]))) {
      settingsPut(current,part,typeof path[index + 1] === "number" ? [] : {});
    }
    current = current[part];
  }
  settingsPut(current,path.at(-1),settingsCloneValue(nextValue));
  return result;
}

function settingsDeletePath(root, path) {
  const result = settingsCloneValue(root);
  const current = settingsReadPath(result,path.slice(0,-1));
  if (!current || path.length === 0) return result;
  const last = path[path.length - 1];
  if (Array.isArray(current) && Number.isInteger(last)) current.splice(last, 1);
  else delete current[last];
  return result;
}

function settingsChange(record, inputId, edit) {
  return settingsQueue(record, async () => {
    const current = settingsFindInput(record, inputId);
    const snapshot = record.snapshot;
    if (!current || !snapshot) return;
    let op = "set";
    let value;
    if (edit.kind === "clear") op = "clear";
    else {
      const base = Object.hasOwn(current, "value") ? current.value : current.default;
      const initial = base === undefined ? settingsInitialValue(current) : base;
      if (edit.kind === "set") value = edit.value;
      else if (edit.kind === "set-path") value = settingsWritePath(initial, edit.path, edit.value);
      else if (edit.kind === "clear-path") value = settingsDeletePath(initial, edit.path);
      else if (edit.kind === "list-add") {
        const next = settingsCloneValue(initial ?? []);
        const list = settingsReadPath(next, edit.path) || [];
        const listSpec = settingsSpecAt(current, edit.path);
        if (listSpec?.type !== "list" || (listSpec.maxItems !== undefined && list.length >= listSpec.maxItems)) return;
        list.push(settingsInitialValue(listSpec.items));
        value = settingsWritePath(next, edit.path, list);
      } else if (edit.kind === "list-remove") {
        const next = settingsCloneValue(initial ?? []);
        const list = settingsReadPath(next, edit.path) || [];
        const listSpec = settingsSpecAt(current, edit.path);
        if (listSpec?.type !== "list" || (listSpec.minItems !== undefined && list.length <= listSpec.minItems)) return;
        if (edit.index >= 0 && edit.index < list.length) list.splice(edit.index, 1);
        value = settingsWritePath(next, edit.path, list);
      }
    }
    record.busy = true;
    record.error = "";
    try {
      const result = await settingsApi(record.provider, "change", {
        sessionId: snapshot.sessionId,
        revision: snapshot.revision,
        inputId,
        mode: current.mode,
        op,
        ...(op === "set" ? { value } : {}),
      });
      settingsReceive(record, result);
      if (!result?.ok) record.error = settingsError(result);
      else record.error = "";
      record.lastRefresh = Date.now();
    } catch (error) {
      record.error = `${error instanceof Error ? error.message : "The change could not be confirmed."} Refresh settings before retrying.`;
      record.needsRefresh = true;
    } finally {
      record.busy = false;
      settingsRender();
    }
  }).then(async () => {
    if (record.needsRefresh) {
      record.needsRefresh = false;
      await settingsRefresh(record, false);
    }
  }).catch((error) => {
    record.busy = false;
    record.error = error instanceof Error ? error.message : "Settings could not be changed.";
    settingsRender();
  });
}

function settingsReadControlValue(control) {
  if (control.type === "checkbox") return control.checked;
  if (control.type === "select-multiple") return [...control.selectedOptions].map((option) => option.value);
  if (control.type === "number") return control.value === "" ? undefined : control.valueAsNumber;
  return control.value;
}

function settingsHandleInputChange(event) {
  const control = event.target?.closest?.("[data-settings-input]");
  if (!control) return;
  event.stopPropagation();
  const record = settingsRecords.get(control.dataset.settingsProvider);
  if (!record) return;
  const input = settingsFindInput(record, control.dataset.settingsInput);
  if (!input) return;
  const value = settingsReadControlValue(control);
  if (control.dataset.settingsSecret === "true") {
    // Clear the password field before yielding; secret bytes are submitted once and never retained.
    control.value = "";
    if (typeof value === "string" && value.length) void settingsChange(record, input.id, { kind: "set", value });
    return;
  }
  let path = [];
  try { path = JSON.parse(decodeURIComponent(control.dataset.settingsPath || "%5B%5D")); } catch { return; }
  if (value === undefined) {
    if (path.length) void settingsChange(record,input.id,{kind:"clear-path",path});
    else if (!input.required) void settingsChange(record, input.id, { kind: "clear" });
    return;
  }
  void settingsChange(record, input.id, path.length ? { kind: "set-path", path, value } : { kind: "set", value });
}

function settingsHandleClick(event) {
  const button = event.target?.closest?.("button");
  if (!button) return;
  const provider = button.dataset.settingsProvider;
  const record = settingsRecords.get(provider);
  if (!record) return;
  if (button.hasAttribute("data-settings-refresh")) {
    event.preventDefault();
    button.disabled = true;
    void settingsRefresh(record);
    return;
  }
  if (button.dataset.settingsOp) {
    event.preventDefault(); event.stopPropagation();
    void settingsRunOp(record, button.dataset.settingsOp);
  } else if (button.dataset.settingsAction) {
    event.preventDefault(); event.stopPropagation();
    void settingsRunAction(record, button.dataset.settingsAction, button);
  } else if (button.dataset.settingsClear) {
    event.preventDefault(); event.stopPropagation();
    void settingsChange(record, button.dataset.settingsClear, { kind: "clear" });
  } else if (button.dataset.settingsFieldClear) {
    event.preventDefault(); event.stopPropagation();
    let path = [];
    try { path = JSON.parse(decodeURIComponent(button.dataset.settingsPath || "%5B%5D")); } catch { return; }
    const input = settingsFindInput(record, button.dataset.settingsFieldClear);
    if (input) state.restoreFocus = `#${settingsControlId(record, input, path)}`;
    void settingsChange(record, button.dataset.settingsFieldClear, { kind: "clear-path", path });
  } else if (button.dataset.settingsListAdd) {
    event.preventDefault(); event.stopPropagation();
    const input = settingsFindInput(record, button.dataset.settingsListAdd);
    let path = [];
    try { path = JSON.parse(decodeURIComponent(button.dataset.settingsPath || "%5B%5D")); } catch { return; }
    const spec = settingsSpecAt(input, path);
    if (spec?.type === "list") void settingsChange(record, input.id, { kind: "list-add", path, itemSpec: spec.items });
  } else if (button.dataset.settingsListRemove !== undefined) {
    event.preventDefault(); event.stopPropagation();
    let path = [];
    try { path = JSON.parse(decodeURIComponent(button.dataset.settingsPath || "%5B%5D")); } catch { return; }
    const inputId = button.dataset.settingsListRemove;
    const input = settingsFindInput(record, inputId);
    const values = input ? settingsReadPath(input.value ?? input.default, path) : null;
    const index = Number(button.dataset.settingsIndex);
    if (Array.isArray(values) && input) {
      const next = index < values.length - 1 ? index : index - 1;
      state.restoreFocus = next >= 0
        ? `#${settingsListRemoveId(record, inputId, path, next)}`
        : `#${settingsListAddId(record, inputId, path)}`;
    }
    void settingsChange(record, button.dataset.settingsListRemove, { kind: "list-remove", path, index: Number(button.dataset.settingsIndex) });
  }
}

function settingsSpecAt(input, path) {
  let spec = input;
  for (const part of path) {
    if (spec.type === "object") spec = (spec.fields || []).find((field) => field.id === part);
    else if (spec.type === "list") spec = spec.items;
    else return null;
    if (!spec) return null;
  }
  return spec;
}

async function settingsRunOp(record, op) {
  if (record.operationQueued) return;
  record.operationQueued = true;
  return settingsQueue(record, async () => {
    const snapshot = record.snapshot;
    if (!snapshot || record.busy) return;
    record.busy = true;
    record.error = "";
    settingsRender();
    try {
      const result = await settingsApi(record.provider, op, { sessionId: snapshot.sessionId, revision: snapshot.revision });
      settingsReceive(record, result);
      if (!result?.ok) record.error = settingsError(result);
      else {
        record.error = "";
        if ((op === "save" || op === "discard") && !result.snapshot?.dirty?.length) state.restoreFocus = settingsFirstFocusTarget(record);
      }
      record.lastRefresh = Date.now();
    } catch (error) {
      record.error = `${error instanceof Error ? error.message : "The request could not be confirmed."} Refresh settings before retrying.`;
      record.needsRefresh = true;
    } finally {
      record.busy = false;
      settingsRender();
    }
  }).then(async () => {
    if (record.needsRefresh) {
      record.needsRefresh = false;
      await settingsRefresh(record, false);
    }
  }).finally(() => { record.operationQueued = false; });
}

function settingsAskConfirm(action, trigger) {
  if (typeof dialog !== "function" || typeof document === "undefined") {
    const detail = action.confirmation.description ? `\n\n${action.confirmation.description}` : "";
    return Promise.resolve(window.confirm(`${action.confirmation.title}${detail}`));
  }
  return new Promise((resolve) => {
    let finished = false;
    const finish = (confirmed) => {
      if (finished) return;
      finished = true;
      closeDialog();
      resolve(confirmed);
    };
    const danger = action.tone === "danger" ? " danger" : "";
    const body = `<h2 id="dlg-h">${settingsEscape(action.confirmation.title)}</h2>${action.confirmation.description ? `<p>${settingsEscape(action.confirmation.description)}</p>` : ""}<div class="acts"><button type="button" class="btn" data-settings-confirm="cancel">Cancel</button><button type="button" class="btn solid${danger}" data-settings-confirm="confirm">${settingsEscape(action.label)}</button></div>`;
    const element = dialog(body, trigger);
    element.addEventListener("click", (event) => {
      const choice = event.target.closest?.("[data-settings-confirm]")?.dataset.settingsConfirm;
      if (choice === "cancel") finish(false);
      if (choice === "confirm") finish(true);
    });
    element.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.stopPropagation(); finish(false); }
    });
    document.querySelector("[data-dialog-scrim]")?.addEventListener("click", () => finish(false), { once: true });
  });
}

async function settingsRunAction(record, actionId, trigger) {
  const snapshot = record.snapshot;
  const action = settingsFindAction(snapshot?.items, actionId);
  if (!snapshot || !action || action.disabled || record.busy || record.operationQueued) return;
  record.operationQueued = true;
  let confirmed = false;
  if (action.confirmation) {
    try { confirmed = await settingsAskConfirm(action, trigger); }
    catch (error) {
      record.operationQueued = false;
      record.error = error instanceof Error ? error.message : "The action could not be confirmed.";
      settingsRender();
      return;
    }
    if (!confirmed) { record.operationQueued = false; return; }
  }
  const confirmedDefinition = action.confirmation ? JSON.stringify(action.confirmation) : "";
  return settingsQueue(record, async () => {
    const currentSnapshot = record.snapshot;
    const currentAction = settingsFindAction(currentSnapshot?.items, actionId);
    if (!currentSnapshot || !currentAction || currentAction.disabled || record.busy) return;
    if (JSON.stringify(currentAction.confirmation || {}) !== JSON.stringify(action.confirmation || {})) {
      record.error = "Action details changed. Review the action and confirm it again.";
      settingsRender();
      return;
    }
    record.busy = true;
    record.error = "";
    settingsRender();
    try {
      const result = await settingsApi(record.provider, "action", {
        sessionId: currentSnapshot.sessionId,
        revision: currentSnapshot.revision,
        actionId,
        ...(confirmedDefinition ? { confirmed: true } : {}),
      });
      settingsReceive(record, result);
      if (!result?.ok) record.error = settingsError(result);
      else record.error = "";
      record.lastRefresh = Date.now();
    } catch (error) {
      record.error = `${error instanceof Error ? error.message : "The action outcome is unknown."} Refresh settings before retrying.`;
      record.needsRefresh = true;
    } finally {
      record.busy = false;
      settingsRender();
    }
  }).then(async () => {
    if (record.needsRefresh) {
      record.needsRefresh = false;
      await settingsRefresh(record, false);
    }
  }).finally(() => { record.operationQueued = false; });
}

function settingsFindAction(items, id) {
  for (const item of items || []) {
    if (item.kind === "action" && item.id === id) return item;
    if (item.kind === "group") {
      const nested = settingsFindAction(item.items, id);
      if (nested) return nested;
    }
  }
  return null;
}

function settingsInstallListeners() {
  if (settingsListenersInstalled || typeof document === "undefined") return;
  settingsListenersInstalled = true;
  window.addEventListener?.("pagehide", () => {
    for (const record of settingsRecords.values()) {
      if (!record.snapshot) continue;
      const input = {sessionId:record.snapshot.sessionId};
      void request("settings",{provider:record.provider,method:"close",input},undefined,true).catch(()=>{});
    }
  });
  document.addEventListener("change", settingsHandleInputChange, true);
  document.addEventListener("click", settingsHandleClick, true);
}

var Settings = {
  init: settingsInit,
  sync: settingsSync,
  changed: settingsChanged,
  close: settingsClose,
  sideSettings,
  mainSettings,
  settingsSwitch,
};
