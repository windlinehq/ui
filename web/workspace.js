// Workspace actions for the browser UI. Data changes go through agent@1 via api().

function wsProjects() {
  if (Array.isArray(state.projects)) return state.projects;
  if (typeof PROJECTS !== "undefined" && Array.isArray(PROJECTS)) return PROJECTS;
  return [];
}

function wsProject(id) {
  return wsProjects().find((p) => p.id === id) || { id: "", name: "Add project", path: "" };
}

function wsProjectId(s) {
  return s?.projectId ?? s?.project ?? "";
}

function wsProjectPath(p) {
  return p?.workspaceDir ?? p?.path ?? "";
}

function wsArchived(s) {
  return !!(s?.archived || s?.status === "archived");
}

function wsSessionTime(s) {
  if (typeof s?.at === "number") return s.at;
  const time = Date.parse(s?.updatedAt || s?.createdAt || "");
  return Number.isFinite(time) ? time : 0;
}

function wsTitle(s) {
  return s?.title || "New session";
}

function wsError(error, fallback) {
  if (typeof error === "string" && error.trim()) return error;
  if (error?.message) return error.message;
  if (error?.error) return typeof error.error === "string" ? error.error : error.error.message || fallback;
  return fallback;
}

function wsNormalizePath(path) {
  const trimmed = path.trim();
  if (/^\/$/.test(trimmed) || /^[a-z]:[\\/]$/i.test(trimmed) || /^~\/?$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

function switchProject(id) {
  state.project = id;
  state.drawer = false;
  go("#/new");
}

function projectMark(project, fallback = "folder") {
  const src = iconDataUrl(project?.icon);
  if (!src) return icon(fallback);
  return `<span aria-hidden="true" class="logo project-icon${project.icon.monochrome ? " mono" : ""}" style="--img:url('${src}')"></span>`;
}

function projectIconPicker(form, initial, note) {
  const picker = $(".project-icons", form);
  const upload = $("[data-icon-upload]", picker);
  const file = $("input", picker);
  const presets = new Map([["folder", null]]);
  for (const key of ["star", "terminal", "globe", "git-fork"]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[key]}</svg>`;
    presets.set(key, { mimeType: "image/svg+xml", data: btoa(svg), monochrome: true });
  }
  let selected = initial || null;
  function choose(value) {
    selected = value;
    let custom = true;
    for (const button of $$("[data-preset]", picker)) {
      const active = presets.get(button.dataset.preset)?.data === selected?.data;
      button.setAttribute("aria-pressed", String(active));
      if (active) custom = false;
    }
    upload.setAttribute("aria-pressed", String(custom));
    upload.innerHTML = custom ? projectMark({ icon: selected }, "image") : icon("image");
    note.textContent = "";
  }
  for (const [key, value] of presets) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ibtn";
    button.dataset.preset = key;
    button.title = key === "folder" ? "Default folder" : titleCase(key.replace("-", " "));
    button.setAttribute("aria-label", button.title);
    button.innerHTML = icon(key);
    button.onclick = () => choose(value);
    picker.insertBefore(button, upload);
  }
  choose(selected);
  upload.onclick = () => file.click();
  file.onchange = async () => {
    const source = file.files[0];
    if (!source) return;
    file.value = "";
    if (source.size > 10 * 1024 * 1024) {
      note.textContent = "Choose an image smaller than 10 MB.";
      return;
    }
    const url = URL.createObjectURL(source);
    const submit = $("button.solid", form);
    picker.inert = submit.disabled = true;
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      // Keep the thumbnail small enough for agent@1, even for a photo.
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const scale = 96 / Math.max(image.naturalWidth, image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      canvas.getContext("2d").drawImage(image, (96 - width) / 2, (96 - height) / 2, width, height);
      choose({ mimeType: "image/png", data: canvas.toDataURL().split(",")[1] });
    } catch {
      note.textContent = "Couldn’t read that image. Try a PNG, JPEG, WebP or SVG.";
    } finally {
      URL.revokeObjectURL(url);
      picker.inert = submit.disabled = false;
    }
  };
  return () => (initial?.data === selected?.data ? {} : { icon: selected });
}

function projectForm(d, p, cancel) {
  const projects = wsProjects();
  const models = HARNESSES.flatMap(h=>h.models.filter(isPickerVisibleModel));
  const current = p?.defaultModel;
  const currentIndex = current ? models.findIndex((m) => m.provider === current.provider && m.id === current.model) : -1;
  const options = models.map((m,i)=>`<option value="${i}" ${i === currentIndex ? "selected" : ""}>${esc(m.name)} · ${esc(harness(m.provider).name)}</option>`).join("");
  // With no saved projects there is nothing to go back to, so the control just goes back.
  const backLabel = projects.length ? "Back to projects" : "Back";
  d.innerHTML = `<div class="project-head"><button class="ibtn" aria-label="${backLabel}">${icon("arrow-left")}</button><span></span></div>
    <form class="workspace-form project-form" autocomplete="off">
      <button type="button" class="btn project-browse" data-browse-folder>${icon("folder")}<span></span>${icon("chevron-right")}</button>
      <label>Project name<input name="project" maxlength="64" placeholder="Name this project" value="${esc(p?.name || "")}"></label>
      <fieldset class="project-icons"><legend>Project icon</legend>
        <button type="button" class="ibtn" data-icon-upload aria-label="Upload project icon" title="Upload project icon"></button>
        <input type="file" hidden accept="image/png,image/jpeg,image/webp,image/svg+xml">
      </fieldset>
      ${options ? `<label>Default model<select name="defaultModel"><option value="" ${currentIndex < 0 ? "selected" : ""}>${p ? "Keep current default" : "Use Agent default"}</option>${options}</select></label>` : ""}
      <p class="field-note" role="alert"></p>
      <div class="acts">${p ? `<button type="button" class="btn quiet danger" data-remove>Remove</button>` : ""}
        <button type="button" class="btn" data-cancel>Cancel</button><button class="btn solid">${p ? "Save changes" : "Add project"}</button></div>
    </form>
    <section class="workspace-form project-browser" data-project-browser hidden aria-label="Browse server folders">
      <select data-folder-root aria-label="Workspace root" hidden></select>
      <div class="project-browser-head">
        <button type="button" class="ibtn" data-folder-up aria-label="Parent folder" title="Parent folder">${icon("arrow-up")}</button>
        <strong></strong>
        <button type="button" class="ibtn" data-enter-path aria-label="Enter folder path" title="Enter folder path">${icon("pencil")}</button>
      </div>
      <input name="folder" aria-label="Folder path" autocomplete="off" maxlength="4096" spellcheck="false" placeholder="/path/to/project" hidden>
      <div class="project-browser-list fade" data-folder-list role="group" aria-label="Folders"></div>
      <p class="project-browser-note" data-folder-note role="status" aria-live="polite"></p>
      <button type="button" class="btn solid project-use-folder" data-use-folder>Use this folder</button>
    </section>`;
  const form = $("form", d);
  const back = $(".project-head button", d);
  const heading = $(".project-head span", d);
  const title = p ? "Edit project" : "Add project";
  heading.textContent = title;
  const name = $("[name=project]", d);
  const note = $(".field-note", d);
  const iconPatch = projectIconPicker(form, p?.icon, note);
  const browseButton = $("[data-browse-folder]", d);
  const browser = $("[data-project-browser]", d);
  const folder = $("[name=folder]", browser);
  const rootPicker = $("[data-folder-root]", browser);
  const locationBar = $(".project-browser-head", browser);
  const folderList = $("[data-folder-list]", browser);
  const folderNote = $("[data-folder-note]", browser);
  const useFolder = $("[data-use-folder]", browser);
  const parentButton = $("[data-folder-up]", browser);
  const folderName = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  let selectedPath = wsProjectPath(p);
  let listing;
  let browseRequest = 0;
  let nameEdited = !!p;
  function updateFolderButton() {
    $("span", browseButton).textContent = folderName(selectedPath) || "Choose folder";
    browseButton.setAttribute("aria-label", selectedPath ? "Choose folder, current folder " + folderName(selectedPath) : "Choose folder");
  }
  updateFolderButton();
  name.oninput = () => { nameEdited = !!name.value; };

  async function goToFolder(path) {
    const requestId = ++browseRequest;
    // Folder rows are replaced after navigation. Keep keyboard focus in this view.
    if (folderList.contains(document.activeElement) || document.activeElement === parentButton) {
      back.focus({ preventScroll: true });
    }
    folderNote.textContent = "Loading folders…";
    useFolder.disabled = true;
    parentButton.disabled = true;
    folderList.inert = true;
    try {
      const result = await api("listProjectDirectories", path ? { path } : {});
      if (requestId !== browseRequest || !browser.isConnected) return;
      listing = result;
      folderNote.textContent = result.truncated ? "Showing the first 500 folders." : "";
      rootPicker.hidden = result.roots.length < 2;
      rootPicker.replaceChildren(...result.roots.map(root => new Option(root.name, root.path, false, root.path === result.home)));
      $("strong", locationBar).textContent = folderName(result.path);
      useFolder.disabled = false;
      parentButton.disabled = !result.parent;
      const rows = result.dirs.map(dir => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "project-browser-dir";
        button.setAttribute("aria-label", "Open " + dir.name);
        button.innerHTML = icon("folder") + "<span></span>" + icon("chevron-right", "project-browser-chevron");
        $("span", button).textContent = dir.name;
        button.onclick = () => goToFolder(dir.path);
        return button;
      });
      folderList.replaceChildren(...rows);
      if (!rows.length) folderList.innerHTML = '<div class="project-browser-empty">No visible folders here.</div>';
      folderList.scrollTop = 0;
      fade(folderList);
      flushFades();
    } catch (error) {
      if (requestId !== browseRequest) return;
      folderNote.textContent = wsError(error, "Could not browse this folder.");
      if (listing) {
        parentButton.disabled = !listing.parent;
        rootPicker.value = listing.home;
        useFolder.disabled = false;
      } else if (path) {
        return goToFolder();
      }
    } finally {
      if (requestId === browseRequest) folderList.inert = false;
    }
  }

  function enterPath() {
    ++browseRequest;
    rootPicker.hidden = locationBar.hidden = folderList.hidden = true;
    folder.hidden = false;
    folder.value = listing?.path || selectedPath;
    folderNote.textContent = "";
    useFolder.disabled = false;
    folder.focus({ preventScroll: true });
    folder.select();
  }
  function returnToForm() {
    ++browseRequest;
    browser.hidden = true;
    form.hidden = false;
    heading.textContent = title;
    back.setAttribute("aria-label", backLabel);
    Motion.enter(form, "back");
    browseButton.focus({ preventScroll: true });
  }
  back.onclick = () => browser.hidden ? cancel() : returnToForm();
  browseButton.onclick = () => {
    form.hidden = true;
    browser.hidden = false;
    heading.textContent = "Choose folder";
    back.setAttribute("aria-label", "Back to project");
    Motion.enter(browser, "fwd");
    if (!state.canBrowseProjects) return enterPath();
    listing = null;
    folder.hidden = rootPicker.hidden = true;
    locationBar.hidden = folderList.hidden = false;
    $("strong", locationBar).textContent = folderName(selectedPath);
    folderList.replaceChildren();
    back.focus({ preventScroll: true });
    void goToFolder(selectedPath);
  };
  $("[data-enter-path]", browser).onclick = enterPath;
  rootPicker.onchange = () => goToFolder(rootPicker.value);
  parentButton.onclick = () => { if (listing?.parent) void goToFolder(listing.parent); };
  folder.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); useFolder.click(); }
  };
  useFolder.onclick = () => {
    const path = folder.hidden ? listing?.path : wsNormalizePath(folder.value);
    if (!path || !/^(\/|[a-z]:[\\/])/i.test(path)) {
      folderNote.textContent = "Enter an absolute folder path.";
      folder.focus();
      return;
    }
    selectedPath = path;
    if (!nameEdited) name.value = folderName(path).slice(0, 64);
    updateFolderButton();
    browseButton.removeAttribute("aria-invalid");
    note.textContent = "";
    returnToForm();
  };
  const error = (field, message) => {
    note.textContent = message;
    field.setAttribute("aria-invalid", "true");
    field.focus();
  };
  form.addEventListener("input", () => {
    note.textContent = "";
    $$("input", d).forEach((el) => el.removeAttribute("aria-invalid"));
  });
  $("[data-cancel]", d).onclick = cancel;

  if (p) $("[data-remove]", d).onclick = () => {
    const count = state.sessions.filter((s) => wsProjectId(s) === p.id).length;
    if (count) {
      note.textContent = `Move or delete ${plural(count, "session", "sessions")} first. Archived sessions count too.`;
      return;
    }
    const ask = dialog(`<h2 id="dlg-h">Remove ${esc(p.name)}?</h2><p>The folder and its files will stay on disk.</p>
      <p class="field-note" role="alert"></p>
      <div class="acts"><button class="btn" type="button" data-cancel>Cancel</button><button class="btn solid danger" data-confirm>Remove project</button></div>`, $("[data-remove]", d));
    $("[data-cancel]", ask).onclick = closeDialog;
    $("[data-confirm]", ask).onclick = async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api("deleteProject", { projectId: p.id });
        closeDialog();
        closeProjects();
        await refreshWorkspace();
        if (state.project === p.id) switchProject(wsProjects()[0]?.id || null);
      } catch (error) {
        button.disabled = false;
        $(".field-note", ask).textContent = wsError(error, "Could not remove this project.");
      }
    };
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    const title = name.value.trim();
    const path = selectedPath;
    if (!path) return error(browseButton, "Choose a folder.");
    if (!title) return error(name, "Give the project a name.");
    if (projects.some((x) => x.id !== p?.id && String(x.name).toLocaleLowerCase() === title.toLocaleLowerCase())) {
      return error(name, "A project already uses this name.");
    }
    if (projects.some((x) => x.id !== p?.id && wsProjectPath(x) === path)) {
      return error(browseButton, "This folder already belongs to another project.");
    }
    const submit = $("button.solid", form);
    submit.disabled = true;
    note.textContent = "";
    try {
      let created;
      const value = $("[name=defaultModel]", d)?.value;
      const chosen = value && models[Number(value)];
      // A rename must also preserve any effort and speed defaults set by another client.
      const changed = chosen && (chosen.provider !== current?.provider || chosen.id !== current?.model);
      const selection = changed ? { defaultModel: { provider: chosen.provider, model: chosen.id } } : {};
      if (p) {
        await api("updateProject", { projectId: p.id, patch: { name: title, workspaceDir: path, ...selection, ...iconPatch() } });
      } else {
        created = await api("createProject", { name: title, workspaceDir: path, ...selection, ...iconPatch() });
      }
      closeProjects();
      if (changed) delete state.modelProject;
      state.keepScroll = true;
      await refreshWorkspace();
      if (created?.id) {
        state.focusInput = true;
        switchProject(created.id);
      } else {
        state.keepScroll = true;
      }
    } catch (error) {
      submit.disabled = false;
      note.textContent = wsError(error, "Could not save this project.");
    }
  };
}

function canChange(s) {
  return !!s && s.status !== "running" && s.status !== "needs" && !s.compacting;
}

async function archiveSession(s) {
  if (!canChange(s)) return;
  const archived = wsArchived(s);
  try {
    await api("updateSession", { sessionId: s.id, patch: { status: archived ? "active" : "archived" } });
    if (!archived) {
      state.restoreFocus = state.route.id === s.id ? "[data-act=restore]" : ".side-top [data-act=history]";
      toast("Archived in session history");
    } else {
      state.focusInput = true;
      toast("Session restored");
    }
    state.keepScroll = true;
    await refreshWorkspace();
  } catch (error) {
    toast(wsError(error, archived ? "Could not restore this session." : "Could not archive this session."));
  }
}

async function fork(id, through) {
  const source = state.sessions.find((s) => s.id === id);
  if (!source || !canChange(source)) return;
  let upToMessageId;
  if (typeof through === "string") {
    upToMessageId = through;
  } else if (Number.isInteger(through)) {
    const turn = (state.turns[id] || [])[through];
    if (!turn || turn.live || turn.ask || turn.reveal !== undefined) return;
    upToMessageId = turn.lastMessageId || turn.messageIds?.at(-1) || turn.messageId;
    if (!upToMessageId) return;
  }
  try {
    const created = await api("forkSession", {
      sessionId: id,
      ...(upToMessageId ? { upToMessageId } : {}),
      ...(source.title ? { title: `${source.title} (fork)`.slice(0, 512) } : {}),
    });
    await refreshWorkspace();
    state.focusInput = true;
    if (created?.id) {
      go("#/s/" + created.id);
    }
  } catch (error) {
    toast(wsError(error, "Could not fork this session."));
  }
}

function parentLink(s) {
  const parent = state.sessions.find((item) => item.id === s.parent?.id);
  return parent ? `<button class="origin" data-act="parent">${icon("git-fork")}<span>Forked from ${esc(wsTitle(parent))}</span>${icon("chevron-right")}</button>` : "";
}

function wsPlainReply(turn) {
  if (typeof replyText === "function") return replyText(turn);
  if (typeof turn?.reply === "string") return turn.reply;
  if (typeof turn?.text === "string") return turn.text;
  if (Array.isArray(turn?.blocks)) return turn.blocks.map((block) => block.p || (block.list || []).join("\n")).filter(Boolean).join("\n\n");
  return "";
}

function wsResolveHit(sessionId, hit) {
  const turns = state.turns[sessionId] || [];
  const turnIndex = hit?.messageId
    ? turns.findIndex((turn) => turn.messageId === hit.messageId || turn.lastMessageId === hit.messageId || turn.messageIds?.includes(hit.messageId))
    : -1;
  if (turnIndex < 0 && Number.isInteger(hit?.turn) && hit.turn >= 0 && hit.turn < turns.length) return hit;
  if (turnIndex < 0) return { ...hit, turn: -1, where: "prose" };
  const turn = turns[turnIndex];
  const where = turn.messageId === hit.messageId ? "prompt" : turn.lastMessageId === hit.messageId ? "prose" :
    (turn.prompt || "").toLocaleLowerCase().includes(String(hit.query || "").toLocaleLowerCase()) ? "prompt" : "prose";
  return {
    ...hit,
    turn: turnIndex,
    where,
    text: where === "prompt" ? turn.prompt || "" : wsPlainReply(turn),
  };
}

function highlight(text, query, clip = false) {
  const source = String(text ?? "");
  const q = String(query ?? "");
  const at = q ? source.toLocaleLowerCase().indexOf(q.toLocaleLowerCase()) : -1;
  if (at < 0) return esc(source);
  let start = clip ? Math.max(0, at - 22) : 0;
  if (start > 0) {
    const gap = source.indexOf(" ", start);
    if (gap >= 0 && gap < at) start = gap + 1;
  }
  const end = at + q.length;
  const clippedEnd = clip ? Math.min(source.length, end + 100) : source.length;
  return (start ? "…" : "") + esc(source.slice(start, at)) + "<mark>" + esc(source.slice(at, end)) + "</mark>" + esc(source.slice(end, clippedEnd));
}

async function openResult(s, hits, filters, index = 0) {
  const selected = hits[index] || null;
  state.find = filters.history || filters.query ? { id: s.id, filters, hits, index } : null;
  state.drawer = false;
  if (state.viewer) state.viewer.open = false;
  state.keepScroll = true;
  state.restoreFocus = state.find ? "[data-act=results]" : "#input";
  state.seek = null;
  state.toBottom = !selected;
  go("#/s/" + s.id);
  try {
    if (selected?.messageId) {
      await loadSession(s.id, { through: selected.messageId });
      const resolved = wsResolveHit(s.id, selected);
      if (state.find?.id === s.id) state.find.hits[index] = resolved;
      state.seek = resolved;
      state.keepScroll = true;
      if (state.route.id === s.id && $("#scroll article[data-turn=\"" + resolved.turn + "\"]")) revealResult();
    } else if (filters.history || filters.query) {
      await loadSession(s.id);
    }
  } catch (error) {
    toast(wsError(error, "Could not open this message."));
  }
}

function findBar(s) {
  const find = state.find;
  if (find?.id !== s.id) return "";
  const count = find.hits.length;
  return `<div class="find-bar" data-k="find">
    <button class="btn quiet" data-act="results">${icon("arrow-left")}${find.filters.query ? "Results" : "History"}</button>
    <span class="find-query">${esc(find.filters.query || "")}</span>
    ${count ? `<span role="status">${find.index + 1} of ${count}</span>` : ""}
    ${count > 1 ? `<button class="ibtn sm" data-act="previous" aria-label="Previous message" title="Previous message">${icon("chevron-up")}</button>
      <button class="ibtn sm" data-act="next" aria-label="Next message" title="Next message">${icon("chevron-down")}</button>` : ""}
    <button class="ibtn sm" data-act="end-find" aria-label="Close search" title="Close search">${icon("x")}</button>
  </div>`;
}

async function stepResult(delta) {
  const find = state.find;
  if (!find?.hits.length) return;
  find.index = (find.index + delta + find.hits.length) % find.hits.length;
  const hit = find.hits[find.index];
  state.keepScroll = true;
  try {
    if (hit.messageId) await loadSession(find.id, { through: hit.messageId });
    const resolved = wsResolveHit(find.id, hit);
    find.hits[find.index] = resolved;
    state.seek = resolved;
    state.keepScroll = true;
    if (state.route.id === find.id) revealResult();
    else go("#/s/" + find.id);
  } catch (error) {
    toast(wsError(error, "Could not open this message."));
  }
}

function revealResult() {
  const find = state.find;
  const raw = state.seek || find?.hits[find.index];
  if (!raw) return;
  const hit = wsResolveHit(find?.id || state.route.id, raw);
  const article = hit.turn >= 0 ? $(`#scroll article[data-turn="${hit.turn}"]`) : null;
  const target = article?.querySelector(hit.where === "prompt" ? ".prompt" : ".reply > .prose") || article || null;
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("match");
  $$(".found-message", $("#scroll") || document).forEach((el) => el.classList.remove("found-message"));
  if (!target) return;
  let match;
  const query = find?.filters?.query || "";
  if (query && typeof CSS !== "undefined" && CSS.highlights && window.Highlight) {
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const start = node.data.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
      if (start < 0) continue;
      match = new Range();
      match.setStart(node, start);
      match.setEnd(node, Math.min(node.length, start + query.length));
      CSS.highlights.set("match", new Highlight(match));
      break;
    }
  }
  if (!match) target.classList.add("found-message");
  if (state.seek) {
    const scroller = $("#scroll");
    if (match && scroller) {
      const box = match.getBoundingClientRect();
      scroller.scrollTop += box.top - scroller.getBoundingClientRect().top - (scroller.clientHeight - box.height) / 2;
    } else {
      target.scrollIntoView({ block: target.clientHeight > (scroller?.clientHeight || innerHeight) ? "start" : "center" });
    }
  }
  state.seek = null;
}

function closeFind() {
  state.find = null;
  state.seek = null;
  state.keepScroll = true;
  state.restoreFocus = "[data-act=session-menu]";
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("match");
  $$(".found-message", $("#scroll") || document).forEach((el) => el.classList.remove("found-message"));
  if (typeof render === "function") render();
}

function wsSessionStatus(s) {
  if (typeof statusOf === "function") return statusOf(s);
  if (s.compacting) return `<span class="status running">${icon("loader", "spin")}Compacting</span>`;
  if (s.status === "running") return `<span class="status running">${icon("loader", "spin")}Running</span>`;
  if (s.status === "needs") return `<span class="status needs">${icon("hand")}Needs you</span>`;
  if (s.status === "failed") return `<span class="status failed">${icon("circle-alert")}Failed</span>`;
  return "";
}

function wsSessionHints(s, matches = 0) {
  const name = wsProject(wsProjectId(s)).name;
  const child = typeof kidHint === "function" ? kidHint(s) : "";
  return [wsArchived(s) && "Archived", child, name, typeof rel === "function" && wsSessionTime(s) ? rel(wsSessionTime(s)) : "",
    matches > 1 && plural(matches, "message", "messages")].filter(Boolean).join(" · ");
}

function historyPalette(actions, opts = {}) {
  const history = !!opts.history;
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.dataset.paletteScrim = "";
  const d = document.createElement("div");
  d.className = "palette";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-modal", "true");
  d.setAttribute("aria-label", history ? "Session history" : "Search");
  const scope = opts.scope ?? (history ? state.project : "");
  const current = state.sessions.find((s) => s.id === state.route.id);
  const scopes = [["", "All projects"], ...(current ? [["current", "This session"]] : []), ...wsProjects().map((p) => [p.id, p.name])];
  const filters = [["", "All sessions"], ["active", "Active"], ["pinned", "Pinned"], ["attention", "Needs attention"], ["archived", "Archived"]];
  const select = (label, name, items, value) => `<select name="${name}" aria-label="${label}">${items.map(([id, text]) => `<option value="${esc(id)}" ${id === value ? "selected" : ""}>${esc(text)}</option>`).join("")}</select>`;
  const placeholder = history ? "Search session history" : "Search chats and commands";
  d.innerHTML = `<div class="pal-in">${icon(history ? "history" : "search")}
      <input id="pal-q" role="combobox" aria-label="${placeholder}" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" placeholder="${placeholder}" autocomplete="off" value="${esc(opts.query || "")}">
      <button class="ibtn sm" aria-label="Close" data-close>${icon("x")}</button></div>
    <div class="pal-filters">${select("Search in", "scope", scopes, scope)}${select("Session status", "filter", filters, opts.filter || "")}
      <button class="btn quiet" data-clear>Reset</button></div>
    <div class="pal-list fade" id="pal-list" role="listbox" aria-label="Results"></div>
    <span class="sr" role="status"></span>`;
  document.body.append(scrim, d);
  scrim.onclick = $(`[data-close]`, d).onclick = closePalette;
  const input = $("#pal-q", d);
  const list = $("#pal-list", d);
  const projectSelect = $("[name=scope]", d);
  const filter = $("[name=filter]", d);
  const reset = $("[data-clear]", d);
  let items = [];
  let active = Math.max(0, opts.active || 0);
  let drawId = 0;
  let searchTimer;
  const choose = (index, scroll = true) => {
    if (!items.length) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    active = (index + items.length) % items.length;
    $("[aria-selected=true]", list)?.setAttribute("aria-selected", "false");
    const row = $("#pal-" + active, list);
    if (!row) return;
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  };
  const backFilters = (query, selectedScope, mode) => ({ query, scope: selectedScope, filter: mode, history: history || selectedScope === "current", active });
  const draw = async () => {
    const thisDraw = ++drawId;
    const query = input.value.trim();
    const q = query.toLocaleLowerCase();
    const selectedScope = projectSelect.value;
    const timeline = selectedScope === "current";
    filter.hidden = timeline;
    input.placeholder = timeline ? "Find in this session" : placeholder;
    const mode = timeline ? "" : filter.value;
    const quick = !history && !selectedScope && !mode;
    reset.hidden = !query && !selectedScope && !mode;
    const sessions = [];
    const currentSession = timeline ? current : null;
    list.innerHTML = query ? `<div class="mp-empty" role="presentation">Searching…</div>` : "";
    if (query) $("[role=status]", d).textContent = "Searching";

    try {
      let remote = [];
      if (query) {
        const result = await api("searchMessages", {
          text: query,
          ...(timeline && currentSession ? { sessionId: currentSession.id } : selectedScope ? { projectId: selectedScope } : {}),
          limit: 500,
        });
        remote = Array.isArray(result) ? result : [];
      } else if (timeline && currentSession) {
        await loadSession(currentSession.id, { all: true });
      }
      if (thisDraw !== drawId || !d.isConnected) return;

      if (timeline && currentSession) {
        const hits = query
          ? remote.map((match) => ({ ...match, query, text: match.snippet }))
          : (state.turns[currentSession.id] || []).map((turn, turnIndex) => ({
            turn: turnIndex, where: "prompt", messageId: turn.messageId, text: turn.prompt || "",
          }));
        hits.forEach((hit, index) => {
          const turn = Number.isInteger(hit.turn) ? (state.turns[currentSession.id] || [])[hit.turn] : null;
          const resolved = turn ? hit : wsResolveHit(currentSession.id, hit);
          const promptHit = resolved.where === "prompt";
          let modelName = "Agent";
          if (!promptHit && turn && typeof modelLabel === "function") {
            try { modelName = modelLabel(turn.model || currentSession.model).name; } catch {}
          }
          sessions.push({
            label: query ? (promptHit ? "You" : modelName) : (resolved.text || "Message"),
            icon: "message-square",
            preview: query ? highlight(resolved.text || hit.snippet || "", query, true) : "",
            hint: [resolved.at && typeof rel === "function" ? rel(resolved.at) : "", resolved.seq && `Message ${resolved.seq}`,
              turn?.summary && "Context compacted"].filter(Boolean).join(" · "),
            run: () => openResult(currentSession, hits, backFilters(query, selectedScope, mode), index),
          });
        });
      } else {
        const bySession = new Map();
        for (const match of remote) {
          const found = state.sessions.find((s) => s.id === match.sessionId);
          if (!found) continue;
          if (selectedScope && wsProjectId(found) !== selectedScope) continue;
          const list = bySession.get(found.id) || [];
          list.push({ ...match, query, text: match.snippet });
          bySession.set(found.id, list);
        }
        const sorted = [...state.sessions].sort((a, b) => wsSessionTime(b) - wsSessionTime(a));
        for (const s of sorted) {
          if (selectedScope && wsProjectId(s) !== selectedScope) continue;
          const archived = wsArchived(s);
          if (mode === "archived" ? !archived : (mode || (quick && !query)) && archived) continue;
          if (mode === "pinned" && !s.pinned) continue;
          if (mode === "attention" && !["needs", "failed"].includes(s.status)) continue;
          const matches = bySession.get(s.id) || [];
          const titleMatch = !!query && wsTitle(s).toLocaleLowerCase().includes(q);
          const projectName = wsProject(wsProjectId(s)).name;
          const projectMatch = !!query && projectName.toLocaleLowerCase().includes(q);
          if (query && !matches.length && !titleMatch && !projectMatch) continue;
          if (!query && quick && sessions.length >= 5) break;
          const first = matches[0];
          const preview = first ? `Message · ${highlight(first.snippet || "", query, true)}` : "";
          sessions.push({
            label: wsTitle(s),
            icon: archived ? "archive" : s.pinned ? "pin" : s.parent?.id ? "corner-down-right" : "message-square",
            status: s.status,
            hint: wsSessionHints(s, matches.length) || projectName,
            preview,
            run: () => openResult(s, matches, backFilters(query, selectedScope, mode)),
          });
        }
      }

      const acts = quick ? actions.filter((action) => !q || action.label.toLocaleLowerCase().includes(q)) : [];
      items = [...sessions, ...acts];
      const row = (item, index) => `<div class="pal-item" role="option" id="pal-${index}" data-i="${index}" aria-selected="false">
        ${item.project ? projectMark(item.project) : icon(item.icon)}<span class="grow"><span class="pal-title">${highlight(item.label, q)}</span>
        ${item.preview ? `<span class="pal-preview">${item.preview}</span>` : ""}
        ${item.hint ? `<span class="hint">${esc(item.hint)}</span>` : ""}</span>
        ${item.status ? wsSessionStatus(item.status === "archived" ? { ...item, status: undefined } : item) : ""}${item.kbd ? `<kbd>${esc(item.kbd)}</kbd>` : ""}</div>`;
      const group = (name, rows, offset) => rows.length
        ? `<div class="pal-h" role="presentation">${esc(name)}</div>${rows.map((item, index) => row(item, offset + index)).join("")}` : "";
      const heading = timeline ? (q ? plural(sessions.length, "message", "messages") : "Your prompts")
        : quick && !q ? "Recent sessions" : plural(sessions.length, "session", "sessions");
      list.innerHTML = group(heading, sessions, 0) + group("Commands", acts, sessions.length)
        || `<div class="mp-empty" role="presentation">${q ? "No matches. Try another phrase or reset the filters." : mode === "archived" ? "No archived sessions here." : "No sessions here yet."}</div>`;
      $("[role=status]", d).textContent = plural(items.length, "result", "results");
      list.scrollTop = 0;
      choose(Math.min(active, items.length - 1), active > 0);
      if (typeof fade === "function") fade(list);
      if (typeof flushFades === "function") flushFades();
    } catch (error) {
      if (thisDraw !== drawId || !d.isConnected) return;
      items = [];
      list.innerHTML = `<div class="mp-empty" role="alert">${esc(wsError(error, "Search is unavailable. Try again."))}</div>`;
      $("[role=status]", d).textContent = "Search failed";
    }
  };
  const pick = (index) => {
    const item = items[index];
    if (!item) return;
    active = index;
    closePalette();
    item.run();
  };
  input.oninput = () => {
    active = 0;
    clearTimeout(searchTimer);
    drawId++;
    if (!input.value.trim()) draw();
    else searchTimer = setTimeout(draw, 140);
  };
  projectSelect.onchange = filter.onchange = () => { active = 0; draw(); };
  reset.onclick = () => {
    clearTimeout(searchTimer);
    projectSelect.value = filter.value = input.value = "";
    input.focus();
    active = 0;
    draw();
  };
  input.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      choose(active + (event.key === "ArrowDown" ? 1 : -1));
    }
    if (event.key === "Enter") { event.preventDefault(); pick(active); }
  };
  d.onkeydown = (event) => {
    if (event.key !== "Tab") return;
    const end = reset.hidden ? filter : reset;
    if (event.shiftKey && event.target === input) { event.preventDefault(); end.focus(); }
    if (!event.shiftKey && event.target === end) { event.preventDefault(); input.focus(); }
  };
  list.onpointermove = (event) => {
    const item = event.target.closest(".pal-item");
    if (item && event.pointerType === "mouse") choose(+item.dataset.i, false);
  };
  list.onclick = (event) => {
    const item = event.target.closest(".pal-item");
    if (item) pick(+item.dataset.i);
  };
  draw();
  input.focus();
}

function compactReason(s) {
  if (s.compacting) return "Compacting this session…";
  if (!canChange(s) || wsArchived(s)) return "Finish the current request before compacting.";
  const turns = state.turns[s.id] || [];
  const last = turns.at(-1);
  if (!last) return "Send a message before compacting.";
  if (last.summary) return "No new messages since the last summary.";
  return "";
}

function wsContextSize(s) {
  if (s?.usage?.contextWindow > 0) return s.usage.contextWindow;
  const ref = s?.model;
  if (!ref || typeof model !== "function") return undefined;
  try { return model(ref)?.contextWindow; } catch { return undefined; }
}

function wsTokens(value) {
  if (typeof tokens === "function") return tokens(value);
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}M`;
  return `${Math.round(value / 1_000)}K`;
}

function contextPop(trigger) {
  const s = state.sessions.find((item) => item.id === state.route.id);
  if (!s) return;
  const pct = state.context[s.id];
  const size = wsContextSize(s);
  const reason = compactReason(s);
  const count = s.usage?.contextTokens;
  const usage = count != null
    ? `<b>${pct == null ? "Context used" : pct + "% of context used"}</b><span>${count.toLocaleString()}${size ? " of " + wsTokens(size) : ""} tokens</span>`
    : `<b>Context</b><span>${size ? wsTokens(size) + " token window" : "Usage not reported"}</span>`;
  const html = `<div class="ctx-row">${ring(pct || 0, 28, 3)}<div class="ctx-txt">${usage}</div></div>
    ${reason ? `<p class="ctx-note" tabindex="-1">${esc(reason)}</p>` : ""}
    <button class="btn" data-act="compact" ${reason ? "disabled" : ""}>${icon("fold-vertical")}Compact</button>`;
  openMenu(trigger, html, { cls: "ctx-pop", role: "dialog", label: "Context", align: "end", above: true,
    focus: reason ? ".ctx-note" : "[data-act=compact]" });
}

async function compact(id) {
  const s = state.sessions.find((item) => item.id === id);
  closeMenu();
  if (!s || compactReason(s)) return;
  const d = dialog(`<form class="workspace-form">
    <h2 id="dlg-h">Compact context?</h2>
    <p>The agent will use a summary in place of earlier messages. You can still read and search the full chat.</p>
    <label>What should the agent keep? <span>(optional)</span>
      <textarea rows="3" maxlength="600" placeholder="Decisions, file names, next steps…"></textarea></label>
    <p class="field-note" role="alert"></p>
    <div class="acts"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn solid">${icon("fold-vertical")}Compact</button></div>
    </form>`, $("[data-act=context]"));
  $("[data-cancel]", d).onclick = closeDialog;
  $("form", d).onsubmit = async (event) => {
    event.preventDefault();
    const instructions = $("textarea", d).value.trim();
    const submit = $("button.solid", d);
    submit.disabled = true;
    const blocked = compactReason(s);
    if (blocked) { closeDialog(); toast(blocked); return; }
    closeDialog();
    s.compacting = true;
    state.toBottom = state.settings.autoScroll;
    if (typeof render === "function") render();
    let result;
    try {
      result = await api("compactSession", { sessionId: id, ...(instructions ? { instructions } : {}) });
    } catch (error) {
      delete s.compacting;
      try { await refreshWorkspace(); } catch {}
      toast(wsError(error, "Could not compact this session."));
      return;
    }
    try {
      await loadSession(id);
      await refreshWorkspace();
      const after = result?.tokensAfter;
      if (typeof after === "number" && wsContextSize(s)) {
        setUsage(s, {...s.usage,contextTokens:after});
        if (state.route.id === id && typeof render === "function") render();
      }
      if (state.route.id !== id) toast(`Compacted “${wsTitle(s)}”`);
      else if (typeof announce === "function") announce("Context compacted");
    } catch (error) {
      delete s.compacting;
      try { await refreshWorkspace(); } catch {}
      toast("Compacted this session, but couldn’t refresh its history.");
    }
  };
}

function summaryRow(turn, index) {
  const summary = turn.summary;
  if (!summary) return "";
  const text = typeof summary === "string" ? summary : summary.summary || summary.text || "";
  const before = typeof summary === "object" ? summary.before : undefined;
  const after = typeof summary === "object" ? summary.after : undefined;
  const amount = before != null && after != null ? `<span>${esc(before)}% → ${esc(after)}%</span>` : "";
  return `<div class="checkpoint" data-k="summary-${index}" data-fx="rise">
    <button type="button" data-act="summary" data-turn="${index}" aria-expanded="${!!turn.showSummary}">
      ${icon("fold-vertical")}Context compacted ${amount}${icon(turn.showSummary ? "chevron-up" : "chevron-down")}
    </button>
    ${turn.showSummary ? `<div data-k="details" data-fx="rise" class="recap"><p>${esc(text)}</p>
      ${typeof summary === "object" && summary.note ? `<p><b>Keep in context</b> ${esc(summary.note)}</p>` : ""}</div>` : ""}
  </div>`;
}
