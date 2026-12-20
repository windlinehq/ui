function preferredEffort(m) {
  return m?.efforts.includes("High") ? "High" : m?.efforts.at(-1) || "";
}
function modelRef(ref, effort, fast) {
  const m = model(ref);
  if (!m) return undefined;
  return {
    provider: ref[0],
    model: ref[1],
    ...(m.efforts.length
      ? { effort: (m.efforts.includes(effort) ? effort : preferredEffort(m)).toLowerCase() }
      : {}),
    ...(m.fast ? { fast: !!fast } : {}),
  };
}

async function chooseModel(s, ref, effort, fast) {
  if (!s) {
    state.modelChosen = true;
    state.newModel = ref;
    state.newEffort = effort;
    state.fast = fast;
    return;
  }
  try {
    const result = await api("setSessionModel", { sessionId: s.id, model: modelRef(ref, effort, fast) });
    s.hasOverride = !!result.model;
    s.model = refOf(result.model);
    s.effort = titleCase(result.model?.effort);
    s.fast = !!result.model?.fast;
    setUsage(s, s.usage);
    render();
  } catch (error) {
    report(error);
  }
}

async function changeSession(s, patch, message) {
  try {
    await api("updateSession", { sessionId: s.id, patch });
    if (message) toast(message);
    await refreshWorkspace();
  } catch (error) {
    report(error);
  }
}

const sending = new Set();
async function submit() {
  const key = draftKey();
  const input = $("#input");
  const s = session(state.route.id);
  if (!input || sending.has(key) || approvalChanges.has(key) || s?.archived || s?.compacting || WindlineAttach.busy(key)) return;
  const draft = input.value;
  const files = WindlineAttach.list(key).slice();
  if (!files.length && !draft.trim()) return;
  const ref = s ? s.model : state.newModel;
  const selected = model(ref);
  if (!selected || selected.runBlockedReason) {
    $(".model-notice button")?.focus();
    return;
  }
  if (selected.supportsImages === false && files.some((f) => f.mimeType.startsWith("image/"))) {
    toast("Choose a model that supports images.");
    return;
  }
  const focus = document.activeElement === input;
  const projectId = state.project;
  // Keep the mode shown at submit time even if settings change during an upload.
  const draftApprovalMode = newApprovalMode();
  const chosen = modelRef(ref, state.newEffort, state.fast);
  sending.add(key);
  syncSend();
  let created;
  try {
    const parts = await WindlineAttach.toParts(draft.trim(), files);
    if (!s) {
      const title =
        draft.trim().replace(/\s+/g, " ").slice(0, 90) ||
        files[0].name + (files.length > 1 ? " and " + (files.length - 1) + " more" : "");
      created = await api("createSession", { projectId, title, model: chosen, approvalMode: draftApprovalMode });
      state.sessions.unshift(updateSession(created));
      if (state.approvalOverride?.project === projectId) delete state.approvalOverride;
    }
    const sessionId = s?.id || created.id;
    const result = await api("sendMessage", {
      sessionId,
      parts,
      ...(s?.activeRunId ? { delivery: "queue" } : {}),
    });
    if (state.drafts[key] === draft) delete state.drafts[key];
    if (WindlineAttach.list(key).every((f) => files.includes(f))) WindlineAttach.clear(key);
    else for (const f of files) WindlineAttach.remove(key, f.id);
    if (result.queued) toast("Message queued");
    if (draftKey() === key && state.project === projectId) {
      state.toBottom = state.settings.autoScroll;
      state.focusInput = focus;
      state.find = null;
      if (created) go("#/s/" + sessionId);
      else render();
    }
    if (!created) await loadSession(sessionId);
  } catch (error) {
    if (created) {
      state.drafts[created.id] = draft;
      if (state.drafts[key] === draft) delete state.drafts[key];
      WindlineAttach.move(key, created.id);
      if (draftKey() === key) go("#/s/" + created.id);
    }
    report(error);
  } finally {
    sending.delete(key);
    syncSend();
  }
}

async function editTurn(id, index) {
  const turn = state.turns[id][index];
  if (state.drafts[id]?.trim() || WindlineAttach.has(id)) {
    toast("Send or clear your draft first.");
    return false;
  }
  state.drafts[id] = turn.prompt;
  const missing = turn.files?.length ? await WindlineAttach.restore(id, turn.files) : 0;
  state.focusInput = state.route.id === id;
  state.keepScroll = true;
  render();
  return !missing;
}
async function retryTurn(id, index) {
  try {
    if ((await editTurn(id, index)) && state.route.id === id) await submit();
  } catch (error) {
    report(error);
  }
}

async function openForkSource(parent) {
  await loadSession(parent.id, { through: parent.messageId });
  const turn = state.turns[parent.id]?.findIndex(
    (t) => t.lastMessageId === parent.messageId || t.messageIds.includes(parent.messageId),
  );
  if (turn >= 0) state.seek = { turn, where: "prompt" };
  go("#/s/" + parent.id);
}

function rewind(id, index, trigger) {
  const messageId = state.turns[id][index].lastMessageId;
  const d = dialog(
    `<h2 id="dlg-h">Rewind to this reply?</h2><p>Later messages will leave the active conversation. Workspace files won’t change.</p>
    <div class="acts"><button class="btn" data-cancel>Cancel</button><button class="btn solid danger" data-ok>Rewind</button></div>`,
    trigger,
  );
  $("[data-cancel]", d).onclick = closeDialog;
  $("[data-ok]", d).onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      await api("rewindSession", { sessionId: id, messageId });
      closeDialog();
      histories.delete(id);
      await loadSession(id);
    } catch (error) {
      report(error);
      $("[data-ok]", d).disabled = false;
    }
  };
}

function stop(sessionId, trigger) {
  const s = session(sessionId);
  if (!s?.queued?.length || !s.activeRunId) return interrupt(sessionId);
  const runId = s.activeRunId;
  const d = dialog(
    `<h2 id="dlg-h">Stop this reply?</h2>
    <p>You can continue with the next queued message or stop the session and clear its queue.</p>
    <div class="acts"><button class="btn" data-cancel>Cancel</button>
    <button class="btn danger" data-all>Stop all</button><button class="btn solid" data-next>Skip to next</button></div>`,
    trigger,
  );
  $("[data-cancel]", d).onclick = closeDialog;
  $("[data-all]", d).onclick = () => {
    closeDialog();
    interrupt(sessionId);
  };
  $("[data-next]", d).onclick = async () => {
    closeDialog();
    try {
      const result = await api("cancelRun", { sessionId, runId });
      if (!result.cancelled) toast("This reply already ended.");
      await loadSession(sessionId);
    } catch (error) {
      report(error);
    }
  };
}

async function interrupt(sessionId) {
  try {
    const stopped = await api("interruptSession", { sessionId });
    const n = stopped.cancelledSubagentIds.length;
    if (n) toast("Stopped " + plural(n, "child session", "child sessions"));
    await loadSession(sessionId);
  } catch (error) {
    report(error);
  }
}
async function cancelQueued(sessionId, inputId) {
  try {
    const removed = await api("cancelQueuedInput", { sessionId, inputId });
    if (!removed) toast("That message is no longer queued.");
    await loadSession(sessionId);
  } catch (error) {
    report(error);
  }
}

function queueHtml(s) {
  return (s?.queued || [])
    .map((q) => {
      const t = state.turns[s.id]?.find((t) => t.runId === q.runId);
      return `<div class="queued" data-k="q:${esc(q.inputId)}" data-fx="fold">
      <span>Queued</span><span class="grow">${esc(t?.prompt || t?.files?.[0]?.name || clock(Date.parse(q.queuedAt)))}</span>
      <button type="button" class="ibtn" data-act="cancel-queue" data-input="${esc(q.inputId)}" aria-label="Cancel queued message">${icon("x")}</button></div>`;
    })
    .join("");
}

// Agent redacts sensitive fields before writing the arguments to the prompt.
// Hooks can edit it independently of metadata. Only reformat an exact match.
function toolApprovalHtml({ prompt, metadata, operationRef }) {
  const { toolProvider, toolName, nativeTool } = metadata || {};
  if (operationRef?.kind !== "tool_call" || nativeTool) return;
  if (typeof toolProvider !== "string" || !toolProvider || typeof toolName !== "string" || !toolName) return;
  const name = `${toolProvider}/${toolName}`;
  const prefix = `Allow ${name}?\n`;
  if (!prompt.startsWith(prefix)) return;
  const raw = prompt.slice(prefix.length);
  let json;
  try {
    const input = JSON.parse(raw);
    if (JSON.stringify(input) !== raw) return;
    json = JSON.stringify(input, null, 2);
  } catch {
    return;
  }
  return {
    content: `<div class="ask-h tool-approval-title" id="ask-h">
        ${icon("shield-check")}<span>Allow agent to call <strong><bdi>${esc(name)}</bdi>?</strong></span>
      </div>
      <div class="tool-data-label" id="tool-data-label">Tool Data:</div>
      <pre class="tool-data" dir="ltr" tabindex="0" aria-labelledby="tool-data-label"><code>${esc(json)}</code></pre>`,
    disclosure: "",
  };
}

// Only shorten known provider text. Never substitute a command that isn't in the request.
function approvalHtml(ask) {
  const tool = toolApprovalHtml(ask);
  if (tool) return tool;
  const { prompt, metadata = {}, caller } = ask;
  const plugin = String(caller || "").replace(/^plugin:/, "") || String(metadata.provider || "");
  const id = providerName(plugin);
  const provider = pluginBrands.get(plugin)?.displayName || titleCase(id);
  let title = "Allow this action?", body = prompt, command = "", cwd = "", details = "";
  if (id === "codex") {
    const kinds = {
      command: ["command execution", metadata.actionKind === "writeStdin" ? "Send input to command?" : "Run command?"],
      network: ["network access", "Allow network access?"],
      fileChange: ["file change", "Allow file changes?"],
      permissions: ["additional permissions", "Grant permissions for this turn?"],
    };
    const kind = kinds[metadata.nativeTool];
    const header = kind && `Codex requests approval for ${kind[0]}.\n`;
    if (header && body.startsWith(header)) {
      title = kind[1];
      body = body.slice(header.length);
      const scope = "\nApproval applies to this request only, and any additional permission grant is limited to this turn.";
      if (body.endsWith(scope)) {
        body = body.slice(0, -scope.length);
        details = scope.trim();
      }
      const display = value => typeof value === "string" ? value : JSON.stringify(value);
      const policy = "\nProposed execution policy amendment: " + display(metadata.proposedExecpolicyAmendment);
      if (metadata.proposedExecpolicyAmendment && body.endsWith(policy)) {
        body = body.slice(0, -policy.length);
        details = (policy + "\n" + details).trim();
      }
      if (metadata.nativeTool === "command" && metadata.command && metadata.cwd) {
        const action = "Action kind: " + metadata.actionKind + "\n";
        const prefix = (body.startsWith(action) ? action : "") +
          `Command: ${display(metadata.command)}\nWorking directory: ${metadata.cwd}`;
        if (body === prefix || body.startsWith(prefix + "\n")) {
          command = display(metadata.command);
          cwd = metadata.cwd;
          body = body.slice(prefix.length).replace(/^\n/, "").replace(/^Codex reason: /, "");
        }
      }
    }
  } else {
    const parts = prompt.match(/^([^\n]{1,120}\?)\n([\s\S]+)$/);
    if (parts) {
      title = parts[1];
      body = parts[2];
      if (body.startsWith("Command: ")) {
        command = body.slice("Command: ".length);
        body = "";
      }
    }
  }
  const content = `<div class="ask-h" id="ask-h">${icon(command ? "terminal" : "shield-check")}<span>${esc(title)}</span>
      ${provider ? `<small>${esc(provider)}</small>` : ""}</div>
    ${command ? `<pre dir="ltr"><code>${esc(command)}</code>${cwd ? `<span class="approval-cwd">${icon("folder")}<span>${esc(cwd)}</span></span>` : ""}</pre>` : ""}
    ${body ? `<div class="approval-body">${esc(body)}</div>` : ""}
    ${details ? `<p id="approval-details">${esc(details)}</p>` : ""}`;
  const disclosure = details ? `<button type="button" data-act="approval-details" aria-controls="approval-details" aria-expanded="false">${icon("chevron-right")}Details</button>` : "";
  return { content, disclosure };
}

let expiryTimer;
function interactionHtml(ask) {
  clearTimeout(expiryTimer);
  if (!ask) return "";
  const delay = Date.parse(ask.expiresAt) - Date.now();
  if (delay <= 0) return '<p class="notice">This request expired.</p>';
  expiryTimer = setTimeout(() => handleEvent({ type: "session", sessionId: ask.sessionId }), delay + 10);
  const button = (value, label, solid = false) =>
    `<button type="button" class="btn ${solid ? "solid" : ""}" data-act="ask" data-answer="${esc(value)}" data-interaction="${esc(ask.interactionId)}">${esc(label)}</button>`;
  const approval = ask.kind === "approval" && approvalHtml(ask);
  return `<div class="ask-wrap${approval ? " approval-request" : ""}" data-k="ask:${esc(ask.interactionId)}" data-fx="fold"><div class="ask" role="group" aria-labelledby="ask-h">
    ${approval ? approval.content : `<div class="ask-h" id="ask-h">${icon("hand")}${esc(ask.prompt)}</div>`}
    ${(ask.options || []).map((o, i) => `<div class="ask-option">${button("option-" + i, o.label)}${o.description ? `<p>${esc(o.description)}</p>` : ""}</div>`).join("")}
    ${approval ? "" : `<input class="answer" aria-label="Your answer" placeholder="Your answer" autocomplete="off">`}
    </div><div class="ask-actions">${approval ? approval.disclosure + button("deny", "Deny") + button("once", "Allow once", true) : button("text", "Answer", true)}</div></div>`;
}

async function answer(id, how, interactionId) {
  const ask = session(id)?.interactions?.find((a) => a.interactionId === interactionId);
  if (!ask || ask.busy) return;
  const response = { sessionId: id, runId: ask.runId, operationRef: ask.operationRef, interactionId };
  if (how === "text") {
    response.text = $(".ask .answer").value;
    if (!response.text.trim()) return $(".ask .answer").focus();
  } else if (how.startsWith("option-")) response.selectedOptionId = ask.options[Number(how.slice(7))].id;
  else response.approved = how === "once";
  ask.busy = true;
  try {
    const result = await api("respondToInteraction", response);
    if (!result.accepted)
      toast(
        {
          expired: "This request expired.",
          duplicate: "Already answered.",
          unauthorized: "You can’t answer this request.",
        }[result.reason] || "This request is no longer available.",
      );
    state.focusInput = state.route.id === id;
    await loadSession(id);
  } catch (error) {
    report(error);
  } finally {
    ask.busy = false;
  }
}
document.addEventListener("keydown", (e) => {
  if (e.target.matches?.(".ask .answer") && e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    $('[data-answer="text"]')?.click();
  }
});

let preserveDrafts = true;
function clearWorkspace() {
  ChatNotifications.close();
  preserveDrafts = false;
  delete state.approvalOverride;
  state.defaultApprovalMode = "manual";
  try {
    sessionStorage.removeItem("wl:workspace:" + WindlineAuth.userId);
  } catch {}
}
async function boot() {
  await WindlineAuth.init();
  if (WindlineAuth.signedIn) {
    const key = "wl:workspace:" + WindlineAuth.userId;
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(key));
    } catch {}
    state.project = saved?.project || "";
    state.drafts = saved?.drafts || {};
    window.addEventListener("pagehide", () => {
      if (!preserveDrafts) return;
      try {
        sessionStorage.setItem(key, JSON.stringify({ project: state.project, drafts: state.drafts }));
      } catch {}
    });
    if (location.hash.startsWith("#/signin")) history.replaceState(null, "", "#/new");
    await Promise.all([refreshWorkspace({ progressive: true }), Settings.init()]);
    connect();
  }
  state.ready = true;
  render();
}

// Read workspace content only after an explicit open. A tab owns its result,
// including when another tab becomes active before the request completes.
function showPreview(tab) {
  const pane = state.viewer;
  pane.open = true;
  pane.active = tab;
  if (!tab) pane.list = true;
  state.keepScroll = true;
  render();
  $(".v-tab[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  $(".v-body .hl")?.scrollIntoView({ block: "center", inline: "nearest" });
}

function closePreview() {
  const trigger = state.viewer.trigger;
  state.viewer = WindlineViewer.create();
  state.keepScroll = true;
  render();
  (trigger?.isConnected ? trigger : $(".files-btn"))?.focus({ preventScroll: true });
}

async function openFile(path, line, web = false) {
  const id = state.route?.id;
  if (!id) return;
  const pane = state.viewer;
  const tab = WindlineViewer.openTab(pane, path, web, line);
  if (!tab) return;
  if (web || tab.loading || tab.text != null || tab.image) return showPreview(tab);
  tab.loading = true;
  delete tab.error;
  showPreview(tab);
  const language = tab.kind === "file" && WindlineHighlight.load(path).catch(() => {});
  try {
    const file = FILES[id]?.find(f => f.path === path);
    const source = file?.source ?? file?.html;
    const data = source != null ? { text: source } : await api("file", { sessionId: id, path });
    if (pane !== state.viewer || !pane.tabs.includes(tab)) return;
    if (data.image) {
      const img = new Image();
      img.src = data.image;
      await img.decode();
      tab.image = data.image;
      tab.size = img.naturalWidth + " × " + img.naturalHeight + " · " + path.split(".").at(-1).toUpperCase();
    } else tab.text = data.text;
  } catch (error) {
    tab.error = error.message;
  }
  tab.version = (tab.version || 0) + 1;
  await language;
  tab.loading = false;
  if (pane === state.viewer && pane.open && pane.active === tab) showPreview(tab);
}

document.addEventListener("keydown", (e) => {
  const tab = e.target.closest?.(".v-tab");
  if (!tab) return;
  const all = $$(".v-tab");
  const offset = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (offset) {
    e.preventDefault();
    const next = all[(all.indexOf(tab) + offset + all.length) % all.length];
    next.click();
    next.focus();
  } else if (e.key === "Delete") {
    tab.querySelector(".x")?.click();
    $('.v-tab[aria-selected="true"]')?.focus();
  }
});
