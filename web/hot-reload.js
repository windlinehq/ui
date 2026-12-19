// Included only in development builds. Recheck hashes on reconnect in case a save was missed.
(() => {
  const script = document.currentScript.getAttribute("src");
  const catalog = document.getElementById("installed-themes");
  let stylesheet = document.querySelector('link[rel="stylesheet"][href^="/ui."]');
  let revision = 0;
  let retry;

  function reloadBlocker() {
    if (sending.size) return "the message to finish sending";
    if (WindlineAttach.hasDrafts()) return "you to send or remove draft attachments";
    if ([...settingsRecords.values()].some(record => record.busy || record.snapshot?.dirty?.length))
      return "you to finish editing settings";
  }

  function retryWhenSafe() {
    if (reloadBlocker()) retry = setTimeout(retryWhenSafe, 1000);
    else void check();
  }

  async function check(failed = false) {
    if (failed) return toast("UI rebuild failed. Check the Windline logs.");
    const mine = ++revision;
    try {
      const res = await fetch("/ui-version.json", { cache: "no-store" });
      if (!res.ok || mine !== revision) return;
      const next = await res.json();
      if (mine !== revision) return;
      clearTimeout(retry);
      if (next.script !== script) {
        const blocker = reloadBlocker();
        if (!blocker) return location.reload();
        if (!retry) toast("UI update waiting for " + blocker + ".");
        retry = setTimeout(retryWhenSafe, 1000);
      } else retry = undefined;
      if (next.style !== stylesheet.getAttribute("href")) {
        // Keep the old rules in place until the new sheet has loaded.
        const link = stylesheet.cloneNode();
        link.href = next.style;
        link.onload = () => {
          if (mine !== revision) return link.remove();
          stylesheet.remove();
          stylesheet = link;
        };
        link.onerror = () => link.remove();
        stylesheet.after(link);
      }
      if (next.themes !== catalog.dataset.src) {
        const response = await fetch(next.themes);
        if (!response.ok) return;
        const themes = await response.json();
        if (mine !== revision) return;
        catalog.dataset.src = next.themes;
        catalog.textContent = JSON.stringify(themes);
        WindlineThemes.replaceInstalled(themes);
        applyTheme();
        if (state.route?.page === "appearance") render();
      }
    } catch (error) {
      console.warn("Could not refresh UI assets", error);
    }
  }

  window.checkUiAssets = check;
  // The authenticated event stream isn't available on the sign-in screen.
  const poll = setInterval(() => {
    if (WindlineAuth.signedIn) clearInterval(poll);
    else if (!document.hidden) void check();
  }, 1500);
})();
