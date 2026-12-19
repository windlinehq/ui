// Only generic status text may reach the lock screen.
const ChatNotifications = (() => {
  const messages = { completed: "Reply ready", failed: "Reply failed", input: "Your input is needed" };
  const open = new Set();
  let audio;

  function unlockSound() {
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") audio.resume().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  function chime() {
    if (audio?.state !== "running") return;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    const now = audio.currentTime;
    tone.frequency.value = 660;
    volume.gain.setValueAtTime(0, now);
    volume.gain.linearRampToValueAtTime(0.08, now + 0.01);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    tone.connect(volume).connect(audio.destination);
    tone.start(now);
    tone.stop(now + 0.31);
  }

  function close() {
    for (const alert of open) alert.close();
    open.clear();
  }

  async function enableDesktop() {
    try {
      if (window.Notification && (Notification.permission === "granted" ||
          (Notification.permission === "default" && await Notification.requestPermission() === "granted"))) return true;
    } catch {}
    toast(window.Notification ? "Allow notifications in your browser’s site settings." : "Desktop notifications are unavailable here.");
    return false;
  }

  function show(id, notice) {
    if (!WindlineAuth.signedIn || !Object.hasOwn(messages, notice)) return;
    if (state.settings.notificationSounds) {
      // Audio may be suspended or revoked independently of desktop alerts.
      try { chime(); } catch {}
    }
    if (!state.settings.desktopNotifications || window.Notification?.permission !== "granted") return;
    if (!document.hidden && document.hasFocus() && state.route?.id === id) return;
    const user = WindlineAuth.userId;
    try {
      const alert = new Notification("Windline", {
        body: messages[notice], tag: "windline-" + id, silent: true,
      });
      open.add(alert);
      alert.onclose = alert.onerror = () => open.delete(alert);
      alert.onclick = () => {
        alert.close();
        if (WindlineAuth.signedIn && WindlineAuth.userId === user) {
          window.focus();
          go("#/s/" + id);
        }
      };
    } catch {
      state.settings.desktopNotifications = false;
      saveSettings();
      toast("Desktop notifications are unavailable here.");
    }
  }

  // After a reload the browser may require a new gesture to resume audio.
  function resume() {
    if (state.settings.notificationSounds && audio?.state !== "running") unlockSound();
  }
  document.addEventListener("pointerdown", resume);
  document.addEventListener("keydown", resume);
  return { enableDesktop, unlockSound, close, show };
})();
