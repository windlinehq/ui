// Production auth@1 sign-in UI. Provider descriptions and forms are plain data
// returned by the local UI server; challenge IDs and raw login tokens stay there.
const WindlineAuth = (() => {
  const LAST_KEY = "wl:signin-last";
  const auth = {
    signedIn: false,
    userId: "",
    phase: "idle",
    error: "",
    errorN: 0,
    invalid: null,
    notice: "",
    returnTo: "#/new",
    revealed: new Set(),
  };

  let providers = [];
  let attempt = null;
  let at = { provider: "", query: "" };
  let generation = 0;
  let pollTimer = 0;
  let focusNext = null;
  let initialized = false;
  let initPromise = null;
  let providerChannel = null;
  let providerGeneration = 0;

  const ICON = (name, cls = "") => `<svg class="icon${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const wl = () => window.wl;
  const narrow = () => matchMedia("(max-width: 720px)").matches;
  const params = () => new URLSearchParams(at.query);
  const qs = () => at.query ? `?${at.query}` : "";
  const lastUsed = () => { try { return localStorage.getItem(LAST_KEY) || ""; } catch { return ""; } };
  const paint = () => wl()?.render();
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function esc(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }

  async function request(path, body) {
    const response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data: data && typeof data === "object" ? data : {} };
  }

  async function init() {
    if (initPromise) return initPromise;
    // Older clients added a random reload marker to otherwise shareable links.
    const url = new URL(location.href);
    if (url.searchParams.has("_wl_auth")) {
      url.searchParams.delete("_wl_auth");
      history.replaceState(history.state, "", url);
    }
    initPromise = (async () => {
      auth.signedIn = false;
      auth.userId = "";
      try {
        const { response, data } = await request("/api/auth/session");
        if (response.ok && data.authenticated === true && typeof data.userId === "string") {
          auth.signedIn = true;
          auth.userId = data.userId;
        }
      } catch { /* an offline session is handled by the ordinary signed-out route */ }
      if (!auth.signedIn) {
        try {
          const { response, data } = await request("/api/auth/providers");
          if (response.ok) installPluginBrands(await preparePluginBrands(data.plugins));
          if (response.ok && Array.isArray(data.providers)) providers = data.providers.filter((entry) =>
            entry && typeof entry.name === "string" && typeof entry.label === "string" && typeof entry.flow === "string");
        } catch { providers = []; }
        watchProviders();
      }
      initialized = true;
      return auth.userId;
    })();
    return initPromise;
  }

  function names() { return providers.map((provider) => provider.name); }
  function provider(name) { return providers.find((entry) => entry.name === name) || null; }

  function stopProviderWatch() {
    providerChannel?.close();
    providerChannel = null;
  }

  async function refreshProviders() {
    const mine = ++providerGeneration;
    try {
      const { response, data } = await request("/api/auth/providers");
      if (!response.ok || mine !== providerGeneration) return;
      const next = Array.isArray(data.providers) ? data.providers.filter((entry) =>
        entry && typeof entry.name === "string" && typeof entry.label === "string" && typeof entry.flow === "string") : [];
      const brands = Array.isArray(data.plugins) ? await preparePluginBrands(data.plugins) : null;
      if (mine !== providerGeneration) return;
      if (brands) installPluginBrands(brands);
      const changed = JSON.stringify(providers) !== JSON.stringify(next);
      providers = next;
      if (!changed || !initialized || auth.signedIn) return;
      const redirect = sync(at.provider, at.query);
      if (redirect) wl()?.go(redirect);
      else paint();
    } catch { /* Keep the current choices until the provider endpoint is available. */ }
  }

  function watchProviders() {
    if (providerChannel) return;
    providerChannel = new EventSource("/api/auth/events");
    providerChannel.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (event.type === "ready" || event.type === "providers") void refreshProviders();
      } catch { /* Ignore malformed event data and let EventSource reconnect if needed. */ }
    };
  }

  window.addEventListener("pagehide", stopProviderWatch, { once: true });

  function sync(providerName, query) {
    const previous = at;
    at = { provider: providerName || "", query: query || "" };
    const changed = previous.provider !== at.provider || previous.query !== at.query;
    if (changed) {
      auth.phase = "idle";
      auth.error = "";
      auth.invalid = null;
      auth.notice = "";
      auth.revealed.clear();
      generation++;
      clearTimeout(pollTimer);
      if (previous.provider && !at.provider) attempt = null;
    }
    if (at.provider && !names().includes(at.provider)) return `#/signin${qs()}`;
    if (!at.provider && names().length === 1) return `#/signin/${encodeURIComponent(names()[0])}${qs()}`;
    if (at.provider && (changed || ((!attempt || attempt.provider !== at.provider) && auth.phase !== "loading"))) begin(at.provider,params().get("resume"));
    if (!at.provider) attempt = null;
    return null;
  }

  async function begin(name,resume) {
    const mine = ++generation;
    clearTimeout(pollTimer);
    attempt = null;
    auth.error = "";
    auth.invalid = null;
    auth.phase = "loading";
    paint();
    try {
      const { response, data } = resume
        ? await request("/api/auth/resume",{provider:name, attemptId:resume})
        : await request("/api/auth/begin", { provider: name, returnTo: auth.returnTo });
      if (mine !== generation || at.provider !== name) return;
      if (!response.ok || typeof data.attemptId !== "string") throw new Error("unavailable");
      attempt = { ...data, provider: name, info: provider(name), unavailable: !["credentials", "redirect", "device_code"].includes(data.flow) };
      if (data.flow === "credentials" && (!data.form || !Array.isArray(data.form.fields) || !data.form.fields.length)) attempt.unavailable = true;
      auth.phase = data.flow === "device_code" ? "polling" : "idle";
      const cameBackWithError = params().has("error");
      if (cameBackWithError) setError(`${attempt.info?.label || "Sign-in"} didn't finish signing you in. Try again.`);
      paint();
      if (data.flow === "device_code" && !attempt.unavailable) poll(mine);
    } catch {
      if (mine !== generation) return;
      attempt = { provider: name, info: provider(name), unavailable: true };
      auth.phase = "idle";
      paint();
    }
  }

  function heading(title, sub) {
    return `<h1 id="signin-title" tabindex="-1">${esc(title)}</h1>${sub ? `<p class="auth-sub">${esc(sub)}</p>` : ""}`;
  }
  function notice() { return auth.notice ? `<p class="auth-notice" role="status">${esc(auth.notice)}</p>` : ""; }
  function alertBox() { return auth.error ? `<div class="auth-alert" id="signin-error" role="alert" data-k="err:${auth.errorN}"><div class="auth-alert-in">${ICON("circle-alert")}<span>${esc(auth.error)}</span></div></div>` : ""; }
  function busyLabel(value) { return `<span class="auth-btn-in">${ICON("loader", "spin")}${esc(value)}</span>`; }
  function idleLabel(value) { return `<span class="auth-btn-in">${value}</span>`; }

  function hintFor(item) {
    if (item.flow === "unavailable") return "Not responding";
    if (item.flow === "redirect") return "Single sign-on";
    if (item.flow === "device_code") return "Confirm on another device";
    const labels = (item.form?.fields || []).filter((field) => field.type !== "select").map((field) => String(field.label).toLowerCase());
    if (!labels.length) return "Sign in with this method";
    return labels.length === 1 ? labels[0].charAt(0).toUpperCase() + labels[0].slice(1)
      : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  }

  function providerIcon(item) {
    const logo = pluginBrands.get(item.name)?.logo;
    if (item.flow === "unavailable") return ICON("triangle-alert");
    if (logo) return logoSpan(logo);
    return ICON(item.flow === "redirect" ? "external-link" : item.flow === "device_code" ? "monitor" : "user-round");
  }

  function chooser() {
    if (!initialized || auth.phase === "loading") return `${heading("Sign in to Windline", "")}${stateCard("loading")}`;
    if (!providers.length) return `${heading("Sign in to Windline", "")}${stateCard("none")}`;
    const last = lastUsed();
    const rows = providers.map((item) => `<li><a class="auth-pick" href="#/signin/${encodeURIComponent(item.name)}${qs()}" data-provider="${esc(item.name)}">
      <span class="auth-pick-icon" aria-hidden="true">${providerIcon(item)}</span>
      <span class="auth-pick-text"><span class="auth-pick-name">${esc(item.label)}</span><span class="auth-pick-hint">${esc(hintFor(item))}</span></span>
      ${item.name === last ? '<span class="auth-tag">Last used</span>' : ""}${ICON("chevron-right", "auth-pick-go")}
    </a></li>`).join("");
    return `${heading("Sign in to Windline", "Choose how your account signs in.")}${notice()}<ul class="auth-picks" role="list" aria-label="Sign-in methods">${rows}</ul><p class="auth-note">Need an account? Ask your server admin.</p>`;
  }

  function control(field, index, attemptId) {
    const id = `sf-${attemptId.slice(0, 12)}-${index}`;
    const descriptionId = field.description ? `${id}-d` : "";
    const label = `<label for="${id}">${esc(field.label)}${field.required ? "" : ' <span class="opt">Optional</span>'}</label>`;
    const description = field.description ? `<p class="field-desc" id="${descriptionId}">${esc(field.description)}</p>` : "";
    const common = `id="${id}" name="${esc(field.id)}" data-i="${index}" ${field.required ? "required" : ""} ${descriptionId ? `data-desc="${descriptionId}"` : ""}`;
    let input;
    if (field.type === "select") {
      const options = field.options.map((option) => `<option value="${esc(option.value)}">${esc(option.label)}</option>`).join("");
      input = `<div class="sel"><select ${common}><option value="" ${field.required ? "disabled" : ""} selected>${field.required ? "Choose…" : "None"}</option>${options}</select>${ICON("chevron-down")}</div>`;
    } else if (field.type === "secret") {
      const autocomplete = field.autocomplete || "off";
      const oneTime = autocomplete === "one-time-code";
      input = `<div class="pw"><input ${common} type="password" autocomplete="${esc(autocomplete)}" ${oneTime ? 'inputmode="numeric" class="otc"' : ""} enterkeyhint="go"><button type="button" class="ibtn sm pw-toggle" data-auth="reveal" data-for="${id}" aria-controls="${id}" aria-pressed="false" aria-label="Show ${esc(String(field.label).toLowerCase())}" title="Show">${ICON("eye", "on-hide")}${ICON("eye-off", "on-show")}</button></div>`;
    } else {
      const autocomplete = field.autocomplete ? `autocomplete="${esc(field.autocomplete)}"` : "";
      const plain = field.type === "email" || field.autocomplete === "username" || field.autocomplete === "email";
      input = `<input ${common} type="${field.type === "email" ? "email" : "text"}" ${autocomplete} ${plain ? 'autocapitalize="none" autocorrect="off" spellcheck="false"' : ""} ${field.type === "email" ? 'inputmode="email"' : ""} enterkeyhint="next">`;
    }
    return `<div class="field">${label}${description}${input}</div>`;
  }

  function credentialsPanel(current) {
    const form = current.form;
    const busy = auth.phase === "submitting";
    const fieldsKey = form.fields.map((field) => `${field.id}:${field.type}`).join("|");
    const continuing = current.continuation === true;
    return `<form class="auth-form" id="signin-form" data-k="signin-form" method="post" autocomplete="on" novalidate aria-labelledby="signin-title" ${busy ? 'aria-busy="true"' : ""}>
      ${continuing ? "" : notice()}<div class="auth-fields" data-k="fields:${current.attemptId}" data-sig="${esc(fieldsKey)}">${form.fields.map((field, index) => control(field, index, current.attemptId)).join("")}</div>
      ${alertBox()}<button class="btn solid auth-submit" type="submit" data-k="submit" ${busy ? 'aria-disabled="true"' : ""}>${busy ? busyLabel(continuing ? "Checking…" : "Signing in…") : idleLabel(esc(form.submitLabel || "Sign in"))}</button>
      ${continuing ? '<button type="button" class="btn quiet auth-restart" data-auth="restart">Start over</button>' : ""}
    </form>`;
  }

  function redirectPanel(current) {
    const busy = auth.phase === "redirecting";
    let host = "";
    try { host = new URL(current.authorizeUrl).host; } catch { /* malformed URLs are rejected by the server */ }
    return `<div class="auth-form" data-k="sso:${esc(current.provider)}">${notice()}${alertBox()}
      <button type="button" class="btn solid auth-submit auth-sso" data-auth="sso" ${busy ? 'aria-disabled="true" aria-busy="true"' : ""}>${busy ? busyLabel(`Redirecting to ${current.providerInfo.label}…`) : idleLabel(`Continue with ${esc(current.providerInfo.label)}${ICON("external-link")}`)}</button>
      ${host ? `<p class="auth-host">Opens <code>${esc(host)}</code></p>` : ""}</div>`;
  }

  function devicePanel(current) {
    const uri = current.verificationUri.replace(/^https?:\/\//, "");
    return `<div class="auth-form" data-k="device:${esc(current.attemptId)}">${notice()}${alertBox()}
      <ol class="auth-device"><li><span class="n" aria-hidden="true">1</span><span>On a phone or computer, go to <code>${esc(uri)}</code></span><button type="button" class="ibtn sm" data-auth="copy" data-text="${esc(current.verificationUri)}" aria-label="Copy address" title="Copy">${ICON("copy")}</button></li>
      <li><span class="n" aria-hidden="true">2</span><span>Enter this code</span></li></ol>
      <div class="auth-code"><code aria-label="Code ${esc(current.userCode.split("").join(" "))}">${esc(current.userCode)}</code><button type="button" class="btn quiet" data-auth="copy" data-text="${esc(current.userCode)}">${ICON("copy")}Copy code</button></div>
      <p class="auth-wait" role="status">${ICON("loader", "spin")}<span>Waiting for you to confirm</span></p></div>`;
  }

  function stateCard(kind, current) {
    const loading = kind === "loading" || auth.phase === "checking";
    const none = kind === "none";
    const down = kind === "down";
    const label = current?.providerInfo?.label || current?.info?.label || provider(at.provider)?.label || "This provider";
    const title = loading ? "Loading sign-in methods" : none ? "No sign-in method is set up" : `${label} isn't available`;
    const body = none ? "This Windline server has no sign-in provider turned on. Ask the server admin to set one up."
      : down ? `Windline can't sign you in with ${label} right now. Try again in a moment${providers.length > 1 ? ", or pick another sign-in method" : ""}.` : "";
    return `<div class="auth-state" data-k="state:${kind}" role="status" aria-live="polite"><span class="auth-state-icon" aria-hidden="true">${ICON(loading ? "loader" : none ? "circle-alert" : "triangle-alert", loading ? "spin" : "")}</span>
      <h2>${esc(title)}</h2>${body ? `<p>${esc(body)}</p>` : ""}${down ? `<button type="button" class="btn auth-retry" data-auth="retry" ${loading ? 'aria-disabled="true" aria-busy="true"' : ""}>${loading ? busyLabel("Checking…") : idleLabel("Try again")}</button>` : ""}</div>`;
  }

  function providerPage(current) {
    const item = provider(at.provider);
    const label = current?.providerInfo?.label || item?.label || current?.info?.label || at.provider;
    if (!current && auth.phase === "loading") return `${heading("Sign in to Windline", "")}${stateCard("loading")}`;
    if (!current || current.unavailable) return `${heading("Sign in to Windline", "")}${stateCard("down", current)}`;
    const flow = current.flow;
    if (flow === "credentials" && current.continuation) {
      return `${heading(current.form.title || "One more step", current.form.description || `Using ${label}`)}${credentialsPanel(current)}`;
    }
    const sub = current.form?.description || (flow === "redirect" ? `You'll sign in on ${label}'s page, then come back here.`
      : flow === "device_code" ? `Confirm this ${label} sign-in from another device.` : `Use your ${label} credentials for this server.`);
    const body = flow === "credentials" ? credentialsPanel(current) : flow === "redirect" ? redirectPanel({ ...current, providerInfo: { label } })
      : flow === "device_code" ? devicePanel(current) : stateCard("down", current);
    return `${heading(current.form?.title || "Sign in to Windline", sub)}${body}`;
  }

  function view() {
    const current = at.provider ? attempt : null;
    const multiple = providers.length > 1;
    const stepKey = current ? `${current.provider}:${current.continuation ? "continue" : current.attemptId || "loading"}` : "choose";
    return `<main class="auth" data-k="auth" data-fx="swap" aria-labelledby="signin-title">
      <div class="auth-top" data-k="top">${current && multiple ? `<a class="btn quiet auth-back" href="#/signin${qs()}">${ICON("arrow-left")}Sign-in methods</a>` : ""}</div>
      <div class="auth-col"><img class="mark auth-mark" src="assets/windline-mark.svg" width="36" alt="Windline"><div class="auth-step" data-k="step:${esc(stepKey)}" data-fx="swap">${current ? providerPage(current) : chooser()}</div></div>
    </main>`;
  }

  const fieldEls = () => [...document.querySelectorAll("#signin-form [data-i]")];

  function syncFields() {
    const busy = auth.phase === "submitting";
    const bad = auth.invalid || new Set();
    for (const el of fieldEls()) {
      if (el.tagName === "SELECT") el.disabled = busy; else el.readOnly = busy;
      const wrong = !!auth.error && (bad.size ? bad.has(+el.dataset.i) : false);
      wrong ? el.setAttribute("aria-invalid", "true") : el.removeAttribute("aria-invalid");
      const ids = [el.dataset.desc, wrong ? "signin-error" : ""].filter(Boolean).join(" ");
      ids ? el.setAttribute("aria-describedby", ids) : el.removeAttribute("aria-describedby");
    }
    for (const toggle of document.querySelectorAll(".pw-toggle")) {
      const input = document.getElementById(toggle.dataset.for);
      if (!input) continue;
      const on = auth.revealed.has(toggle.dataset.for);
      if (input.type !== (on ? "text" : "password")) input.type = on ? "text" : "password";
      const label = input.closest(".field")?.querySelector("label")?.firstChild?.textContent?.trim().toLowerCase() || "password";
      toggle.setAttribute("aria-pressed", String(on));
      toggle.setAttribute("aria-label", `${on ? "Hide" : "Show"} ${label}`);
      toggle.title = on ? "Hide" : "Show";
      toggle.disabled = busy;
    }
  }

  function after(arrived) {
    syncFields();
    if (focusNext) { document.querySelector(focusNext)?.focus(); focusNext = null; return; }
    if (!arrived) return;
    let target;
    const current = at.provider ? attempt : null;
    if (!current) {
      const options = names();
      if (!options.length) target = "#signin-title";
      else if (narrow()) target = "#signin-title";
      else target = `.auth-pick[data-provider="${CSS.escape(options.includes(lastUsed()) ? lastUsed() : options[0])}"]`;
    } else if (current.unavailable) target = ".auth-retry";
    else if (current.flow === "redirect") target = ".auth-sso";
    else if (current.flow === "device_code" || narrow()) target = "#signin-title";
    else target = "#signin-form [data-i]";
    document.querySelector(target)?.focus({ preventScroll: true });
  }

  function setError(message, invalid = null) {
    auth.error = message;
    auth.errorN++;
    auth.invalid = invalid;
  }

  function reloadTo(hash) {
    // Reboot with the server-issued HttpOnly cookie, even for a hash-only change.
    history.replaceState(null, "", hash.startsWith("#/") ? hash : "#/new");
    location.reload();
  }

  async function submit() {
    const current = attempt;
    if (!current?.form || auth.phase === "submitting") return;
    const elements = fieldEls();
    const payload = Object.create(null);
    const missing = [];
    current.form.fields.forEach((field, index) => {
      const value = elements[index]?.value ?? "";
      if (field.required && value === "") missing.push(index);
      if (value !== "" || field.required) payload[field.id] = value;
    });
    if (missing.length) {
      const first = current.form.fields[missing[0]];
      setError(missing.length === 1 ? `${first.type === "select" ? "Choose" : "Enter"} your ${first.label.toLowerCase()}.` : "Fill in the required fields.", new Set(missing));
      focusNext = `#signin-form [data-i="${missing[0]}"]`;
      paint();
      return;
    }
    const mine = generation;
    auth.phase = "submitting";
    auth.error = "";
    auth.invalid = null;
    auth.revealed.clear();
    paint();
    try {
      const { response, data } = await request("/api/auth/complete", { attemptId: current.attemptId, payload });
      if (mine !== generation || attempt !== current) return;
      auth.phase = "idle";
      if (data.status === "authenticated") {
        auth.userId = data.userId || "";
        auth.signedIn = true;
        stopProviderWatch();
        try { localStorage.setItem(LAST_KEY, current.provider); } catch { /* optional chooser hint */ }
        reloadTo(data.returnTo || auth.returnTo || "#/new");
        return;
      }
      if (data.status === "continue") {
        for (const field of elements) field.value = "";
        Object.assign(current, data);
        current.continuation = true;
        auth.revealed.clear();
        focusNext = narrow() ? "#signin-title" : "#signin-form [data-i]";
        paint();
        return;
      }
      if (data.status === "failed" && !data.restartRequired) {
        current.form = data.form || current.form;
        current.expiresAt = data.expiresAt || current.expiresAt;
        current.flow = data.flow || current.flow;
        current.continuation = !!data.continuation;
        for (const field of elements) if (field.type === "password") field.value = "";
        setError("Those details didn't work. Check them and try again.");
        focusNext = `#signin-form [type="password"]`;
        paint();
        return;
      }
      if (response.status === 410 || data.restartRequired) {
        begin(current.provider);
        setError("That sign-in step expired. Try again.");
        return;
      }
      if (!response.ok) {
        setError(data.error === "Check the required fields and try again." ? data.error : "Sign-in couldn't be completed. Try again.");
        paint();
        return;
      }
    } catch {
      if (mine !== generation) return;
      auth.phase = "idle";
      setError("Windline couldn't reach the sign-in service. Try again.");
      paint();
    }
  }

  async function poll(mine) {
    clearTimeout(pollTimer);
    if (mine !== generation || !attempt || attempt.flow !== "device_code") return;
    try {
      const { response, data } = await request("/api/auth/device/poll", { attemptId: attempt.attemptId });
      if (mine !== generation) return;
      if (data.status === "authenticated") {
        auth.userId = data.userId || "";
        auth.signedIn = true;
        stopProviderWatch();
        reloadTo(data.returnTo || auth.returnTo || "#/new");
        return;
      }
      if (data.status === "continue") {
        Object.assign(attempt, data);
        auth.phase = "idle";
        focusNext = narrow() ? "#signin-title" : "#signin-form [data-i]";
        paint();
        return;
      }
      if (response.status === 410) {
        const name = attempt.provider;
        setError("That sign-in step expired. Start again.");
        await begin(name);
        return;
      }
    } catch { /* retry while the provider challenge remains live */ }
    pollTimer = setTimeout(() => poll(mine), 2_300);
  }

  async function sso() {
    if (!attempt?.authorizeUrl || auth.phase === "redirecting") return;
    auth.phase = "redirecting";
    auth.error = "";
    paint();
    await pause(80);
    try { location.assign(attempt.authorizeUrl); }
    catch {
      auth.phase = "idle";
      setError("Windline couldn't open the sign-in page. Try again.");
      paint();
    }
  }

  async function retry() {
    if (!at.provider || auth.phase === "checking") return;
    const name = at.provider;
    auth.phase = "checking";
    paint();
    await begin(name);
  }

  async function signOut() {
    generation++;
    clearTimeout(pollTimer);
    attempt = null;
    try {
      const { response } = await request("/api/auth/logout", {});
      if (!response.ok) throw new Error();
    } catch {
      wl()?.toast("Couldn’t sign out. Check the connection and try again.");
      return;
    }
    auth.signedIn = false;
    auth.userId = "";
    reloadTo("#/signin");
  }

  document.addEventListener("submit", (event) => {
    if (event.target?.id !== "signin-form") return;
    event.preventDefault();
    submit();
  }, true);

  document.addEventListener("click", (event) => {
    const target = event.target.closest?.("[data-auth]");
    if (!target || target.getAttribute("aria-disabled") === "true") return;
    const action = target.dataset.auth;
    if (action === "reveal") {
      const input = document.getElementById(target.dataset.for);
      const selection = input && document.activeElement === input ? [input.selectionStart, input.selectionEnd] : null;
      auth.revealed.has(target.dataset.for) ? auth.revealed.delete(target.dataset.for) : auth.revealed.add(target.dataset.for);
      syncFields();
      if (input && selection) input.setSelectionRange(selection[0], selection[1]);
    } else if (action === "restart") {
      begin(attempt.provider);
    } else if (action === "copy") {
      if (!navigator.clipboard) wl()?.toast("Clipboard access is unavailable. Copy the code manually.");
      else navigator.clipboard.writeText(target.dataset.text).then(() => wl()?.toast("Copied")).catch(() => wl()?.toast("Couldn’t copy the code"));
    } else if (action === "sso") {
      sso();
    } else if (action === "retry") {
      retry();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || wl()?.state.route?.view !== "signin") return;
    if (!at.provider || providers.length < 2 || auth.phase === "submitting" || auth.phase === "redirecting") return;
    event.preventDefault();
    location.hash = `#/signin${qs()}`;
  });

  const clearMark = (event) => {
    if (auth.error && event.target.closest?.("#signin-form")) event.target.removeAttribute("aria-invalid");
  };
  document.addEventListener("input", clearMark);
  document.addEventListener("change", clearMark);

  return {
    get signedIn() { return auth.signedIn; },
    get userId() { return auth.userId; },
    state: auth,
    init,
    sync,
    view,
    after,
    signOut,
    gate(hash) { if (typeof hash === "string" && hash.startsWith("#/") && !hash.startsWith("#/signin")) auth.returnTo = hash; },
  };
})();
window.WindlineAuth = WindlineAuth;
