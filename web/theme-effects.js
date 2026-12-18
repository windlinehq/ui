/* Background effects for themes (e.g. "fluid"). Respects reduced motion. */
window.WindlineThemeEffects = (() => {
  let running = null;

  const EFFECTS = {
    fluid: {
      label: "Fluid simulation",
      start: () => window.WindlineFluid?.startFluid?.() ?? null,
    },
  };

  function isEffect(name) {
    return typeof name === "string" && Object.hasOwn(EFFECTS, name);
  }

  function reducedMotion() {
    return (
      document.documentElement.dataset.motion === "reduce" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function syncEffect(name) {
    const want = name && !reducedMotion() && isEffect(name) ? name : undefined;
    if (running && running.name === want) return;
    if (running) {
      running.effect.stop();
      running = null;
    }
    if (!want) return;
    const started = EFFECTS[want].start();
    if (started) running = { name: want, effect: started };
  }

  function pulseThemeEffect() {
    if (!document.hidden && running && running.effect.pulse) running.effect.pulse();
  }

  return { EFFECTS, isEffect, syncEffect, pulseThemeEffect };
})();
