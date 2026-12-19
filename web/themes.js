/* Client-side theme catalog, custom themes, CSS injection, and Appearance UI. */
window.WindlineThemes = (() => {
  const CATALOG_ID = "installed-themes";
  const INSTALLED_STYLE_ID = "installed-theme-palettes";
  const CUSTOM_STYLE_ID = "custom-themes";
  const THEME_STYLE_ID = "theme-css";
  const CUSTOM_KEY = "wl:custom-themes";
  const FAV_KEY = "wl:theme-favorites";
  const CSS_MAX = 64000;
  const COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]{3,40}\))$/i;
  const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const FONT_ITEM_RE = /^(?:"[\w .-]+"|'[\w .-]+'|[\w .-]+)$/;
  const COLOR_KEYS = [
    "bg", "panel", "surface", "raised", "border", "strong",
    "text", "muted", "faint", "accent", "on-accent",
    "user", "code", "danger", "warn", "ok", "shadow",
  ];

  let installedList = null;
  let customList = null;
  let favSet = null;

  function favorites() {
    if (favSet !== null) return favSet;
    try {
      const parsed = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
      favSet = new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
    } catch {
      favSet = new Set();
    }
    return favSet;
  }

  function toggleFavorite(id) {
    const favs = favorites();
    if (favs.has(id)) favs.delete(id);
    else favs.add(id);
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify([...favs]));
    } catch {}
    return favs.has(id);
  }

  function safeMode() {
    return new URLSearchParams(location.search).has("safe");
  }

  function hexByte(n) {
    return Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  }

  function rgb(c) {
    const h = c.length === 4 ? c.replace(/[0-9a-f]/gi, "$&$&").slice(1) : c.slice(1, 7);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }

  function mix(a, b, t) {
    const [x, y] = [rgb(a), rgb(b)];
    return "#" + [0, 1, 2].map((i) => hexByte(x[i] * (1 - t) + y[i] * t)).join("");
  }

  function luminance(c) {
    const [r, g, b] = rgb(c).map((v) => v / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function deriveColors(base, scheme) {
    const { bg, text, accent } = base;
    const dark = scheme === "dark";
    const toward = (t) => mix(bg, text, t);
    return {
      bg,
      panel: toward(dark ? 0.04 : 0.03),
      surface: dark ? toward(0.06) : "#ffffff",
      raised: toward(dark ? 0.1 : 0.07),
      border: toward(dark ? 0.14 : 0.12),
      strong: toward(dark ? 0.26 : 0.25),
      text,
      muted: mix(text, bg, 0.35),
      faint: mix(text, bg, 0.6),
      accent,
      "on-accent": luminance(accent) > 0.45 ? "#0a0a0b" : "#ffffff",
      user: mix(bg, accent, dark ? 0.2 : 0.14),
      code: dark ? mix(bg, "#000000", 0.35) : toward(0.04),
      danger: dark ? "#f87171" : "#dc2626",
      warn: dark ? "#fbbf24" : "#b45309",
      ok: dark ? "#4ade80" : "#16a34a",
      shadow: dark ? "rgba(0, 0, 0, 0.5)" : "rgba(15, 15, 20, 0.08)",
    };
  }

  function cleanFontStack(raw) {
    if (typeof raw !== "string") return null;
    const items = raw.split(",").map((i) => i.trim());
    if (items.length > 12 || !items.every((i) => i.length > 0 && FONT_ITEM_RE.test(i))) return null;
    return items.join(", ");
  }

  function validateColors(raw) {
    if (typeof raw !== "object" || raw === null) return null;
    const colors = {};
    for (const k of COLOR_KEYS) {
      const v = raw[k];
      if (typeof v !== "string" || !COLOR_RE.test(v)) return null;
      colors[k] = v;
    }
    return colors;
  }

  function validateTheme(raw) {
    if (typeof raw !== "object" || raw === null) return null;
    if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) return null;
    if (typeof raw.name !== "string" || raw.name.trim() === "") return null;
    let modes;
    if (raw.modes !== undefined) {
      if (typeof raw.modes !== "object" || raw.modes === null) return null;
      const light = validateColors(raw.modes.light);
      const dark = validateColors(raw.modes.dark);
      if (!light || !dark) return null;
      modes = { light, dark };
    }
    const scheme = raw.scheme === "light" || raw.scheme === "dark" ? raw.scheme : modes ? "dark" : null;
    if (!scheme) return null;
    const colors = raw.colors !== undefined ? validateColors(raw.colors) : modes ? modes[scheme] : null;
    if (!colors) return null;
    const theme = { id: raw.id, name: raw.name.trim().slice(0, 40), scheme, colors, ...(modes ? { modes } : {}) };
    if (raw.css !== undefined) {
      if (typeof raw.css !== "string" || raw.css.length > CSS_MAX) return null;
      if (raw.css.trim() !== "") theme.css = raw.css;
    }
    if (raw.effect !== undefined) {
      if (!window.WindlineThemeEffects?.isEffect(raw.effect)) return null;
      theme.effect = raw.effect;
    }
    if (raw.fonts !== undefined) {
      const f = raw.fonts;
      const sans = cleanFontStack(f?.sans);
      const mono = cleanFontStack(f?.mono);
      if (sans === null || mono === null) return null;
      theme.fonts = { sans, mono };
      if (f?.heading !== undefined) {
        const heading = cleanFontStack(f.heading);
        if (heading === null) return null;
        theme.fonts.heading = heading;
      }
    }
    return theme;
  }

  function themeBlock(c, scheme, fonts) {
    const dark = scheme === "dark";
    const parts = [
      `color-scheme: ${scheme};`,
      ...Object.entries(c).map(([k, v]) => `--${k}: ${v};`),
      `--pane: ${c.panel};`,
      `--sunken: ${c.code};`,
      `--line: ${c.border};`,
      `--line-strong: ${c.strong};`,
      `--solid: ${c.accent};`,
      `--on-solid: ${c["on-accent"]};`,
      `--hover: color-mix(in srgb, ${c.text} ${dark ? "6%" : "5%"}, transparent);`,
      `--selected: color-mix(in srgb, ${c.text} ${dark ? "10%" : "8%"}, transparent);`,
      `--added: color-mix(in srgb, ${c.text} 6%, transparent);`,
      `--removed: color-mix(in srgb, ${c.text} 3%, transparent);`,
      `--shadow: 0 10px 30px -10px ${c.shadow}, 0 0 0 1px ${c.border};`,
      `--scrim: ${dark ? "rgb(0 0 0 / .55)" : "rgb(0 0 0 / .28)"};`,
    ];
    if (fonts) {
      parts.push(`--font: ${fonts.sans}, sans-serif;`);
      parts.push(`--mono: ${fonts.mono}, monospace;`);
      if (fonts.heading) parts.push(`--font-head: ${fonts.heading}, sans-serif;`);
    }
    return parts.join(" ");
  }

  function themeCss(list) {
    return list
      .map((t) =>
        t.modes
          ? `:root[data-theme="${t.id}"][data-mode="light"] { ${themeBlock(t.modes.light, "light", t.fonts)} }\n:root[data-theme="${t.id}"][data-mode="dark"] { ${themeBlock(t.modes.dark, "dark", t.fonts)} }`
          : `:root[data-theme="${t.id}"] { ${themeBlock(t.colors, t.scheme, t.fonts)} }`,
      )
      .join("\n");
  }

  function installed() {
    if (installedList !== null) return installedList;
    try {
      const el = document.getElementById(CATALOG_ID);
      const parsed = JSON.parse(el?.textContent || "[]");
      installedList = Array.isArray(parsed) ? parsed.map(validateTheme).filter(Boolean) : [];
    } catch {
      installedList = [];
    }
    return installedList;
  }

  function custom() {
    if (customList !== null) return customList;
    try {
      const parsed = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]");
      const seen = new Set();
      customList = (Array.isArray(parsed) ? parsed : []).flatMap((raw) => {
        const t = validateTheme(raw);
        if (!t || seen.has(t.id)) return [];
        seen.add(t.id);
        return [{ ...t, custom: true }];
      });
    } catch {
      customList = [];
    }
    syncCustomStyle();
    return customList;
  }

  function syncCustomStyle() {
    const el = document.getElementById(CUSTOM_STYLE_ID);
    if (el) el.textContent = themeCss(customList || []);
  }

  function saveCustom(list) {
    customList = list.map((t) => ({ ...t, custom: true }));
    syncCustomStyle();
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(customList));
    } catch {}
  }

  function replaceInstalled(list) {
    installedList = (Array.isArray(list) ? list : []).map(validateTheme).filter(Boolean);
    const el = document.getElementById(INSTALLED_STYLE_ID);
    if (el) el.textContent = themeCss(installedList);
  }

  function all() {
    return [...installed(), ...custom()];
  }

  function byId(id) {
    if (!id) return undefined;
    return all().find((t) => t.id === id);
  }

  function freshId(name) {
    const taken = new Set(["light", "dark", "system", ...all().map((t) => t.id)]);
    const base =
      String(name || "theme")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 28) || "theme";
    let id = `my-${base}`;
    for (let n = 2; taken.has(id); n++) id = `my-${base}-${n}`;
    return id;
  }

  function exportTheme(t) {
    return JSON.stringify(
      {
        name: t.name,
        scheme: t.scheme,
        colors: t.colors,
        ...(t.fonts ? { fonts: t.fonts } : {}),
        ...(t.css ? { css: t.css } : {}),
        ...(t.effect ? { effect: t.effect } : {}),
      },
      null,
      2,
    );
  }

  function importTheme(text) {
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof raw !== "object" || raw === null) return null;
    const name = String(raw.name ?? "Imported").slice(0, 40) || "Imported";
    const t = validateTheme({ ...raw, id: freshId(name), name });
    return t ? { ...t, custom: true } : null;
  }

  function apply(themePackId, modeSetting, systemDark) {
    custom();
    const resolvedMode = modeSetting === "Light" || modeSetting === "Dark" ? modeSetting.toLowerCase() : systemDark ? "dark" : "light";
    const t = byId(themePackId) || byId("mono");
    const style = document.getElementById(THEME_STYLE_ID);
    if (t) {
      const effectiveMode = t.modes ? resolvedMode : t.scheme;
      document.documentElement.dataset.theme = t.id;
      document.documentElement.dataset.mode = effectiveMode;
      const css = safeMode() ? "" : (t.css || "");
      const hasBg = !safeMode() && Boolean(css || t.effect);
      if (hasBg) document.documentElement.dataset.themeBg = "true";
      else delete document.documentElement.dataset.themeBg;
      if (style && style.textContent !== css) style.textContent = css;
      window.WindlineThemeEffects?.syncEffect(safeMode() ? undefined : t.effect, t.id);
      return effectiveMode;
    }
    document.documentElement.dataset.theme = resolvedMode;
    document.documentElement.dataset.mode = resolvedMode;
    delete document.documentElement.dataset.themeBg;
    if (style && style.textContent !== "") style.textContent = "";
    window.WindlineThemeEffects?.syncEffect(undefined);
    return resolvedMode;
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function renderGallery(activePack, activeMode = "dark") {
    const favs = favorites();
    const list = [...all()].sort((a, b) => Number(favs.has(b.id)) - Number(favs.has(a.id)));
    const cards = list
      .map((t) => {
        const active = (activePack || "mono") === t.id;
        const starred = favs.has(t.id);
        const palette = t.modes ? t.modes[activeMode === "light" ? "light" : "dark"] : t.colors;
        const modeLabel = t.modes ? "light & dark" : t.scheme;
        return `<div class="theme-card" data-theme-id="${esc(t.id)}" ${active ? 'data-active="true"' : ""} ${starred ? 'data-fav="true"' : ""}>
          <button type="button" class="theme-pick" data-act="theme-select" data-id="${esc(t.id)}" aria-pressed="${active}" title="${esc(t.name)} (${modeLabel}${t.custom ? ", custom" : ""})">
            <span class="theme-swatches" aria-hidden="true">
              <i style="background:${esc(palette.bg)}"></i>
              <i style="background:${esc(palette.accent)}"></i>
              <i style="background:${esc(palette.text)}"></i>
            </span>
            <span class="theme-name">${esc(t.name)}</span>
          </button>
          <div class="theme-card-acts">
            <button type="button" class="ibtn sm theme-star" data-act="theme-fav" data-id="${esc(t.id)}" aria-pressed="${starred}" title="${starred ? "Unfavorite" : "Favorite"}" aria-label="${starred ? "Unfavorite" : "Favorite"} ${esc(t.name)}">${typeof icon === "function" ? icon("star") : "★"}</button>
            <button type="button" class="ibtn sm" data-act="theme-edit" data-id="${esc(t.id)}" title="${t.custom ? "Edit theme" : "Duplicate & edit"}" aria-label="${t.custom ? "Edit" : "Duplicate"} ${esc(t.name)}">${typeof icon === "function" ? icon("pencil") : "Edit"}</button>
            <button type="button" class="ibtn sm" data-act="theme-export" data-id="${esc(t.id)}" title="Copy JSON" aria-label="Copy ${esc(t.name)} JSON">${typeof icon === "function" ? icon("copy") : "Copy"}</button>
            ${t.custom ? `<button type="button" class="ibtn sm" data-act="theme-delete" data-id="${esc(t.id)}" title="Delete" aria-label="Delete ${esc(t.name)}">${typeof icon === "function" ? icon("trash-2") : "Del"}</button>` : ""}
          </div>
        </div>`;
      })
      .join("");
    return `<section class="sec theme-gallery-sec">
      <div class="theme-head">
        <h2>Themes</h2>
        <div class="theme-head-acts">
          <button type="button" class="btn quiet" data-act="theme-create">New theme</button>
          <button type="button" class="btn quiet" data-act="theme-import">Import JSON</button>
        </div>
      </div>
      <div class="theme-grid">${cards}</div>
    </section>`;
  }

  return {
    installed,
    custom,
    all,
    byId,
    favorites,
    toggleFavorite,
    deriveColors,
    validateTheme,
    themeCss,
    saveCustom,
    replaceInstalled,
    freshId,
    exportTheme,
    importTheme,
    apply,
    renderGallery,
  };
})();
