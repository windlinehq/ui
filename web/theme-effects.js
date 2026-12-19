/* WebGPU background and overlay effects for heavy themes, with WebGL2/CSS fallbacks and reduced-motion support. */
window.WindlineThemeEffects = (() => {
  let running = null;

  const FALLBACK_LIST = [
    { id: "fluid", label: "Fluid simulation (WebGPU)", animated: true },
    { id: "aurora", label: "Aurora (WebGPU)", animated: true },
    { id: "lava-lamp", label: "Lava Lamp (WebGPU)", animated: true },
    { id: "synthwave", label: "Synthwave (WebGPU)", animated: true },
    { id: "neon-anime-rice", label: "Neon Anime Rice (WebGPU)", animated: true },
    { id: "golden-hour", label: "Golden Hour (WebGPU)", animated: true },
    { id: "frutiger-aero", label: "Frutiger Aero (WebGPU)", animated: true },
    { id: "phosphor", label: "Phosphor CRT (WebGPU)", animated: true },
    { id: "under-construction", label: "Under Construction (WebGPU)", animated: true },
    { id: "glasshouse", label: "Glasshouse (WebGPU)", animated: true },
    { id: "xp-blue", label: "Bliss Sky (WebGPU)", animated: true },
    { id: "pinstripe", label: "Felt Desk (WebGPU)", animated: false },
    { id: "corkboard", label: "Corkboard (WebGPU)", animated: false },
    { id: "paper-grain", label: "Paper Grain (WebGPU)", animated: false },
  ];

  const list = window.WindlineGpu?.EFFECT_LIST || FALLBACK_LIST;
  const EFFECTS = {};
  for (const item of list) {
    EFFECTS[item.id] = {
      label: item.label,
      animated: item.animated,
      start: (opts) =>
        window.WindlineGpu?.startEffect?.(item.id, opts) ??
        (item.id === "fluid" && !opts?.reduced ? window.WindlineFluid?.startFluid?.(opts) ?? null : null),
    };
  }

  function isEffect(name) {
    return typeof name === "string" && Object.hasOwn(EFFECTS, name);
  }

  function reducedMotion() {
    return (
      document.documentElement.dataset.motion === "reduce" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function syncEffect(name, themeId) {
    const reduced = reducedMotion();
    const want = name && isEffect(name) ? name : undefined;
    const keyTheme = want === "paper-grain" ? themeId || "" : "";
    if (running && running.name === want && running.reduced === reduced && running.theme === keyTheme) return;
    if (running) {
      running.effect.stop();
      running = null;
    }
    if (!want) return;
    const started = EFFECTS[want].start({ reduced });
    if (started) running = { name: want, reduced, theme: keyTheme, effect: started };
  }

  function pulseThemeEffect() {
    if (!document.hidden && running && running.effect.pulse) running.effect.pulse();
  }

  return { EFFECTS, isEffect, syncEffect, pulseThemeEffect };
})();
