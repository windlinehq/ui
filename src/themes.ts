export interface ThemeColors {
  bg: string;
  panel: string;
  surface: string;
  raised: string;
  border: string;
  strong: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  "on-accent": string;
  user: string;
  code: string;
  danger: string;
  warn: string;
  ok: string;
  shadow: string;
}

export interface ThemeFonts {
  sans: string;
  mono: string;
  heading?: string;
}

export interface Theme {
  id: string;
  name: string;
  scheme: "dark" | "light";
  colors: ThemeColors;
  modes?: { light: ThemeColors; dark: ThemeColors };
  fonts?: ThemeFonts;
  css?: string;
  effect?: string;
  custom?: boolean;
}

export const CSS_MAX = 64_000;
export const COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]{3,40}\))$/i;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FONT_ITEM_RE = /^(?:"[\w .-]+"|'[\w .-]+'|[\w .-]+)$/;
export const THEME_EFFECTS = [
  "fluid",
  "aurora",
  "lava-lamp",
  "synthwave",
  "neon-anime-rice",
  "golden-hour",
  "frutiger-aero",
  "phosphor",
  "under-construction",
  "glasshouse",
  "xp-blue",
  "pinstripe",
  "corkboard",
  "paper-grain",
] as const;

const EFFECTS = new Set<string>(THEME_EFFECTS);

const COLOR_KEYS: (keyof ThemeColors)[] = [
  "bg",
  "panel",
  "surface",
  "raised",
  "border",
  "strong",
  "text",
  "muted",
  "faint",
  "accent",
  "on-accent",
  "user",
  "code",
  "danger",
  "warn",
  "ok",
  "shadow",
];

export function cleanFontStack(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const items = raw.split(",").map((i) => i.trim());
  if (items.length > 12 || !items.every((i) => i.length > 0 && FONT_ITEM_RE.test(i))) return null;
  return items.join(", ");
}

function validateColors(raw: unknown): ThemeColors | null {
  if (typeof raw !== "object" || raw === null) return null;
  const src = raw as Record<string, unknown>;
  const colors = {} as ThemeColors;
  for (const k of COLOR_KEYS) {
    const v = src[k];
    if (typeof v !== "string" || !COLOR_RE.test(v)) return null;
    colors[k] = v;
  }
  return colors;
}

export function validateTheme(raw: unknown): Theme | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id)) return null;
  if (typeof r.name !== "string" || r.name.trim() === "") return null;
  let modes: { light: ThemeColors; dark: ThemeColors } | undefined;
  if (r.modes !== undefined) {
    if (typeof r.modes !== "object" || r.modes === null) return null;
    const m = r.modes as Record<string, unknown>;
    const light = validateColors(m.light);
    const dark = validateColors(m.dark);
    if (!light || !dark) return null;
    modes = { light, dark };
  }
  const scheme = r.scheme === "light" || r.scheme === "dark" ? r.scheme : modes ? "dark" : null;
  if (!scheme) return null;
  const colors = r.colors !== undefined ? validateColors(r.colors) : modes ? modes[scheme] : null;
  if (!colors) return null;
  const theme: Theme = { id: r.id, name: r.name.trim().slice(0, 40), scheme, colors, ...(modes ? { modes } : {}) };
  if (r.css !== undefined) {
    if (typeof r.css !== "string" || r.css.length > CSS_MAX) return null;
    if (r.css.trim() !== "") theme.css = r.css;
  }
  if (r.effect !== undefined) {
    if (typeof r.effect !== "string" || !EFFECTS.has(r.effect)) return null;
    theme.effect = r.effect;
  }
  if (r.fonts !== undefined) {
    const f = r.fonts as Record<string, unknown> | null;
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

export function exportTheme(t: Theme): string {
  return JSON.stringify(
    {
      name: t.name,
      scheme: t.scheme,
      colors: t.colors,
      ...(t.modes ? { modes: t.modes } : {}),
      ...(t.fonts ? { fonts: t.fonts } : {}),
      ...(t.css ? { css: t.css } : {}),
      ...(t.effect ? { effect: t.effect } : {}),
    },
    null,
    2,
  );
}

export function themeBlock(c: ThemeColors, scheme: "dark" | "light", fonts?: ThemeFonts): string {
  const dark = scheme === "dark";
  const parts = [
    `color-scheme: ${scheme};`,
    // Valet-compatible variables (used by bundled/custom theme.css)
    ...Object.entries(c).map(([k, v]) => `--${k}: ${v};`),
    // Windline semantic variables mapped from theme colors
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

export function themeCss(list: Theme[]): string {
  return list
    .map((t) =>
      t.modes
        ? `:root[data-theme="${t.id}"][data-mode="light"] { ${themeBlock(t.modes.light, "light", t.fonts)} }\n:root[data-theme="${t.id}"][data-mode="dark"] { ${themeBlock(t.modes.dark, "dark", t.fonts)} }`
        : `:root[data-theme="${t.id}"] { ${themeBlock(t.colors, t.scheme, t.fonts)} }`,
    )
    .join("\n");
}
