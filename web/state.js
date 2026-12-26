const HARNESSES = [],
  PROJECTS = [],
  FILES = Object.create(null);
const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR;
const HARNESS_MAP = new Map(),
  MODEL_MAP = new Map();
const sessionsById = new Map(),
  childrenById = new Map();
const histories = new Map(),
  requests = new Map();
const emptyModel = ["", ""];
const titleCase = (value) => (value ? value[0].toUpperCase() + value.slice(1) : "");
const providerName = (name) => name.replace(/^windline-/, "");
// The lab behind a model, from valet-ui's rules. First hit wins: open-weight labs come first so
// distills like "DeepSeek R1 Distill Llama" or "Qwen3 Coder" keep their own mark.
const LOGO_RULES = [
  [/\bswe\b|devin|cognition/i, "devin"],
  [/\bcomposer\b|\bcursor\b/i, "cursor"],
  [/deepseek/i, "deepseek"],
  [/hunyuan|tencent|\bhy\d/i, "hunyuan"],
  [/minimax/i, "minimax"],
  [/mimo|xiaomi/i, "xiaomi"],
  [/nemotron|nvidia/i, "nvidia"],
  [/\bbeam\b|reflection/i, "reflection"],
  [/\bflint\b|recursive/i, "flint"],
  [/qwen|qwq|tongyi|alibaba|dashscope/i, "qwen"],
  [/kimi|moonshot/i, "moonshot"],
  [/glm|zhipu|\bz[.-]?ai\b/i, "zai"],
  [/mistral|mixtral|codestral|devstral|magistral|ministral|pixtral|voxtral/i, "mistral"],
  [/claude|anthropic|\b(opus|sonnet|haiku)\b/i, "claude"],
  [/gpt|openai|codex|davinci|(^|[^a-z0-9])o[1-9](-|\b)/i, "openai"],
  [/grok|\bx-?ai\b/i, "grok"],
  [/gemini|gemma|google|vertex/i, "gemini"],
  [/llama|\bmuse\b|\bmeta\b/i, "meta"],
  [/big pickle/i, "opencode"],
];
const matchLogo = (text) => LOGO_RULES.find(([pattern]) => pattern.test(text))?.[1];
/** A model's own mark from its id and label, falling back to the plugin icon at render time. */
const logoFor = (info) =>
  (info.logo && modelLogoIds.has(info.logo) ? info.logo : "") || matchLogo(`${info.id} ${info.label}`) || "";
const refOf = (ref) => (ref ? [ref.provider, ref.model] : emptyModel);
function isPickerVisibleModel(info) {
  if (info?.metadata?.hidden === true) return false;
  const visibility = info?.metadata?.visibility;
  return visibility === undefined || visibility === "list";
}

function catalog(models) {
  HARNESSES.length = 0;
  HARNESS_MAP.clear();
  MODEL_MAP.clear();
  for (const info of models) {
    const id = info.provider;
    if (!HARNESS_MAP.has(id)) {
      const brand = pluginBrands.get(id);
      const item = { id, name: brand?.displayName || titleCase(providerName(id)), logo: brand?.logo || "", models: [] };
      HARNESS_MAP.set(id, item);
      HARNESSES.push(item);
      MODEL_MAP.set(id, new Map());
    }
    const h = harness(id);
    const metadataKeys = [info.metadata?.familyLabel, info.metadata?.familyUid, info.metadata?.familySlug,
      ...(Array.isArray(info.metadata?.aliases) ? info.metadata.aliases : [])]
      .filter(value => typeof value === "string");
    const m = {
      ...info,
      name: info.label,
      logo: logoFor(info),
      fast: info.supportsFast,
      efforts: (info.efforts || []).map(titleCase),
      ctx: info.contextWindow ? tokens(info.contextWindow) : "",
      _search: [info.id, info.label, id, h.name, ...metadataKeys].join(" ").toLowerCase(),
    };
    h.models.push(m);
    MODEL_MAP.get(id).set(m.id, m);
  }
}

function modelDefaults() {
  const p = project(state.project);
  return p.defaultModel || p.configDefaultModel || HARNESSES.flatMap(h => h.models)
    .find(m => m.agentDefault && isPickerVisibleModel(m))?.agentDefault;
}

function defaultModel() {
  const ref = modelDefaults();
  if (ref) return refOf(ref);
  const visible = HARNESSES.flatMap(h => h.models.filter(isPickerVisibleModel));
  const first = visible.find(m => m.metadata?.default && !m.runBlockedReason)
    || visible.find(m => !m.runBlockedReason) || visible.find(m => m.metadata?.default) || visible[0];
  return first ? [first.provider, first.id] : emptyModel;
}

function updateSession(raw) {
  const s = session(raw.id) || { id: raw.id };
  const workspace = project(raw.projectId).path;
  if (state.route?.id === raw.id && (s.project !== raw.projectId || s.workspace !== workspace)) {
    state.viewer = WindlineViewer.create();
  }
  s.workspace = workspace;
  const ref = raw.effectiveModel || raw.model || project(raw.projectId).defaultModel;
  Object.assign(s, {
    project: raw.projectId,
    title: raw.title || "Untitled session",
    at: Date.parse(raw.updatedAt),
    parentSessionId: raw.parentSessionId,
    parentRunId: raw.parentRunId,
    parent: raw.forkedFrom && { id: raw.forkedFrom.sessionId, messageId: raw.forkedFrom.upToMessageId },
    pinned: raw.metadata?.uiPinned === true,
    archived: raw.status === "archived",
    ownerUserId: raw.ownerUserId,
    approvalMode: raw.approvalMode || "manual",
    hasOverride: !!raw.model,
    model: refOf(ref),
    effort: titleCase(ref?.effort),
    fast: !!ref?.fast,
    activeRunId: raw.activeRunId,
    compacting: raw.compacting,
    lastStatus: raw.lastStatus,
    status: raw.needs ? "needs" : raw.activeRunId ? "running" : raw.lastStatus === "failed" ? "failed" : undefined,
  });
  sessionsById.set(s.id, s);
  return s;
}

let workspaceGeneration = 0;
async function refreshWorkspace({ progressive = false } = {}) {
  const generation = ++workspaceGeneration;
  let cursor, defaultApprovalMode,
    first = true;
  const found = [];
  const fetchPage = async () => {
    const page = await api("workspace", { cursor });
    if (generation !== workspaceGeneration) return;
    if (first) {
      const brands = await preparePluginBrands(page.plugins);
      if (generation !== workspaceGeneration) return;
      installPluginBrands(brands);
      const before = modelDefaults();
      state.canBrowseProjects = page.canBrowseProjects;
      defaultApprovalMode = approvalMode(page.defaultApprovalMode).id;
      PROJECTS.splice(0, PROJECTS.length, ...page.projects.map((p) => ({ ...p, path: p.workspaceDir })));
      if (!project(state.project).id) state.project = PROJECTS[0]?.id || "";
      catalog(page.models);
      if (JSON.stringify(before) !== JSON.stringify(modelDefaults()) && !state.modelChosen) delete state.modelProject;
      if (!model(state.newModel)) state.newModel = defaultModel();
      first = false;
    }
    found.push(...page.sessions);
    cursor = page.nextCursor;
  };
  await fetchPage();
  if (generation !== workspaceGeneration) return;
  const complete = async () => {
    while (cursor && generation === workspaceGeneration) await fetchPage();
    if (generation === workspaceGeneration) applyWorkspace(found, defaultApprovalMode);
  };
  if (progressive && cursor && !location.hash.startsWith("#/s/")) {
    applyWorkspace(found, defaultApprovalMode);
    void complete().catch(report);
  } else await complete();
}

function applyWorkspace(found, defaultApprovalMode) {
  state.defaultApprovalMode = defaultApprovalMode;
  state.sessions = found.map(updateSession);
  const seen = new Set(state.sessions.map((s) => s.id));
  for (const id of sessionsById.keys()) if (!seen.has(id)) forget(id);
  childrenById.clear();
  for (const s of state.sessions) {
    if (!s.parentSessionId) continue;
    if (!childrenById.has(s.parentSessionId)) childrenById.set(s.parentSessionId, []);
    childrenById.get(s.parentSessionId).push(s);
  }
  if (state.route?.id && session(state.route.id)) rebuild(state.route.id);
  else if (state.route?.id && location.hash === "#/s/" + state.route.id) {
    history.replaceState(null,"","#/new");
  }
  if (state.ready) render({ flip: false });
}

function forget(id) {
  sessionsById.delete(id);
  histories.delete(id);
  requests.delete(id);
  delete state.turns[id];
  delete FILES[id];
  delete state.drafts[id];
  delete state.context[id];
  WindlineAttach.drop(id);
}

function setUsage(s, usage) {
  s.usage = usage;
  const capacity = wsContextSize(s);
  state.context[s.id] =
    usage?.contextTokens != null && capacity ? Math.round((usage.contextTokens / capacity) * 100) : null;
}

function rebuild(id) {
  const h = histories.get(id);
  if (!h) return;
  const { turns, files } = Transcript.map(h.messages, h.runs, h.live);
  const open = new Set(state.turns[id]?.filter((t) => t.showSummary).map((t) => t.messageId));
  const models = new Map(h.runs.map((r) => [r.runId, r.model]));
  const messages = new Map();
  for (const m of h.messages) {
    if (!messages.has(m.runId)) messages.set(m.runId, []);
    messages.get(m.runId).push(m.id);
  }
  for (const t of turns) {
    if (models.get(t.runId)) t.model = refOf(models.get(t.runId));
    t.messageIds ??= messages.get(t.runId) || [t.messageId];
    t.showSummary = open.has(t.messageId);
  }
  for (const c of kidsOf(id, true)) {
    const index = c.parentRunId ? turns.findIndex((t) => t.runId === c.parentRunId) : -1;
    c.spawnTurn = index < 0 ? undefined : index;
    if (index >= 0) turns[index].steps.push({ kind: "agent", label: "Started child session", child: c.id });
  }
  if (state.route?.id === id && !files.length && state.viewer.list) {
    const pane = state.viewer;
    pane.list = false;
    pane.active ??= pane.tabs.at(-1);
    if (!pane.active) pane.open = false;
  }
  FILES[id] = files;
  state.turns[id] = turns;
}

function mergePage(h, page, older) {
  // A refresh replaces the current tail, including messages removed by rewind.
  const boundary = page.messages[0]?.seq ?? 0;
  h.messages = older
    ? page.messages.concat(h.messages)
    : h.messages.filter((m) => m.seq < boundary).concat(page.messages);
  const runs = new Map([...h.runs, ...page.runs].map((r) => [r.runId, r]));
  h.runs = [...runs.values()];
  if (older || h.messages.length === page.messages.length) h.more = page.more;
  if (older && !page.messages.length) h.more = false;
  if (!h.live || h.live.runId !== page.live?.runId || h.live.seq < page.live.seq) h.live = page.live;
}

async function loadSession(id, { through, all, older = false } = {}) {
  if (!session(id)) return;
  if (!older && !through && !all && requests.has(id)) {
    requests.get(id).again = true;
    return;
  }
  const key = { again: false };
  requests.set(id, key);
  try {
    const h = histories.get(id) || { messages: [], runs: [], more: false, live: null };
    let page;
    do {
      const beforeSeq = older ? h.messages[0]?.seq : undefined;
      page = await api("history", { sessionId: id, beforeSeq });
      if (requests.get(id) !== key || !session(id)) return;
      mergePage(h, page, older);
      older = true;
    } while (
      h.more &&
      (all ||
        (through && !h.messages.some((m) => m.id === through)) ||
        !h.messages.some((m) => m.role === "user" && m.kind === "user"))
    );
    const current = page.state;
    const s = updateSession({
      ...current.session,
      ...current,
      lastStatus: current.lastRun?.status,
      needs: current.interactions?.length,
    });
    s.interactions = current.interactions || [];
    s.queued = current.queuedInputs;
    if (s.activeRunId) {
      const run = h.runs.find((r) => r.runId === s.activeRunId);
      state.runs[id] = { start: Date.parse(run?.startedAt || run?.createdAt) || Date.now() };
    } else delete state.runs[id];
    setUsage(s, current.lastUsage);
    histories.delete(id);
    histories.set(id, h);
    for (const old of histories.keys()) {
      if (histories.size <= 12) break;
      if (old === state.route?.id) continue;
      histories.delete(old);
      delete state.turns[old];
      delete FILES[old];
    }
    rebuild(id);
    delete s.error;
    if (state.route?.id === id) {
      render({ flip: false });
      if (state.returnChild) {
        const row = document.querySelector('.kid-card a[href="#/s/' + state.returnChild + '"]');
        row?.focus();
        row?.scrollIntoView({ block: "center" });
        delete state.returnChild;
      }
    } else renderSideOnly();
    WindlineAttach.gc();
  } finally {
    if (requests.get(id) === key) {
      requests.delete(id);
      if (key.again && state.route?.id === id) handleEvent({ type: "session", sessionId: id });
    }
  }
}

async function olderMessages(id, button) {
  const scroll = $("#scroll"),
    height = scroll.scrollHeight,
    top = scroll.scrollTop;
  button.disabled = true;
  state.keepScroll = true;
  try {
    await loadSession(id, { older: true });
    scroll.scrollTop = top + scroll.scrollHeight - height;
  } catch (error) {
    report(error);
  } finally {
    button.disabled = false;
  }
}

function sessionError(id, error) {
  const s = session(id);
  if (!s) return;
  s.error = "Couldn’t load this session.";
  if (state.route?.id === id) render();
  report(error);
}

let syncTimer;
const invalidated = new Set();
function synchronize() {
  handleEvent({ type: "sync" });
}
function handleEvent(event) {
  const id = event.sessionId;
  if (event.type === "ping") return;
  if (event.type === "sync") Settings.changed();
  if (id && event.notice) ChatNotifications.show(id, event.notice);
  if (event.type === "config") {
    Settings.changed(event.plugin);
    handleEvent({ type: "workspace" });
    return;
  }
  if (event.type === "delta") {
    if (state.route?.id !== id) return;
    const h = histories.get(id);
    if (h && session(id)?.activeRunId === event.runId) {
      const live = (h.live ??= { runId: event.runId, deltas: [], seq: 0 });
      if (event.seq <= live.seq) return;
      if (live.runId === event.runId && event.seq - live.seq <= event.deltas.length) {
        const added = event.deltas.slice(live.seq - event.seq);
        live.deltas.push(...added);
        live.seq = event.seq;
        for (const delta of added) if (delta.type === "usage") setUsage(session(id), delta.usage);
        const turns = state.turns[id] || [];
        const index = turns.findIndex((t) => t.runId === event.runId);
        if (index >= 0 && added.every((d) => d.type === "text_delta")) {
          const turn = turns[index];
          const tail = turn.blocks.at(-1);
          const chunk = added.map((d) => d.text).join("");
          if (tail?.p !== undefined) tail.p += chunk;
          else turn.blocks.push({ p: chunk });
          scheduleStreamTurn(session(id), index);
        } else if (index >= 0 && added.every((d) => d.type === "usage")) {
          const turn = turns[index];
          for (const delta of added) turn.usage = { ...delta.usage };
          window.wl?.updateContext(session(id));
        } else if (index >= 0 && added.every((d) => d.type === "reasoning_delta" || d.type === "usage")) {
          const turn = turns[index];
          const prior = h.live.deltas.slice(0, h.live.deltas.length - added.length).reverse()
            .find((delta) => delta.type !== "usage");
          // A text delta may still be pending as commentary in Transcript.map(). Keep that path
          // on the full reducer; reasoning-only tails can update their existing turn in place.
          if (prior?.type !== "text_delta") {
            const reasoning = added.filter((delta) => delta.type === "reasoning_delta").map((delta) => delta.text).join("");
            if (reasoning) {
              const last = turn.steps.at(-1);
              if ((prior?.type === "reasoning_delta" || !prior) && last?.kind === "think") last.output = (last.output || "") + reasoning;
              else turn.steps.push({ kind: "think", label: "Reasoning", output: reasoning });
            }
            for (const delta of added) if (delta.type === "usage") turn.usage = { ...delta.usage };
            const article = document.querySelector('#scroll article[data-turn="' + index + '"]');
            const work = article?.querySelector(".trace, .inline-work");
            if (work) Motion.patchNode(work, trace(session(id), turn), { animate: false, flip: false });
            else if (article) Motion.patchNode(article, turnHtml(session(id), turn, index), { animate: false, flip: false });
            else render({ flip: false });
            window.wl?.updateContext(session(id));
          } else {
            rebuild(id);
            render({ flip: false });
          }
        } else {
          rebuild(id);
          render({ flip: false });
        }
        return;
      }
    }
  }
  invalidated.add(event.type === "workspace" ? "*" : id || "*");
  if (syncTimer) return;
  syncTimer = setTimeout(async () => {
    syncTimer = null;
    const ids = [...invalidated];
    invalidated.clear();
    const active = state.route?.id;
    try {
      const background = ids.filter((id) => id !== active);
      if (background.some((id) => !session(id)) || background.length > 20) await refreshWorkspace();
      else if (background.length) {
        const changed = await api("statuses", { sessionIds: background });
        for (const raw of changed) if (session(raw.id)) updateSession(raw);
        if (active && changed.some((raw) => raw.parentSessionId === active)) render({ flip: false });
        else renderSideOnly();
      }
      if (active && (ids.includes(active) || ids.includes("*"))) await loadSession(active);
    } catch (error) {
      report(error);
    }
  }, 120);
}
