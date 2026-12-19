// The browser only holds an HttpOnly cookie. Bind every request to the
// account this tab opened with, including after a login in a different tab.
async function request(method, body, signal, keepalive = false) {
  const res = await fetch("/api/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Windline-User": encodeURIComponent(WindlineAuth.userId) },
    body: JSON.stringify(body),
    signal,
    keepalive,
    cache: "no-store",
  });
  if (res.status === 401) {
    clearWorkspace();
    location.reload();
    throw new Error("Sign in again.");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const error = new Error(data?.error || "Windline is unavailable. Try again.");
    error.status = res.status;
    throw error;
  }
  return res;
}

async function api(method, body = {}) {
  return (await request(method, body)).json();
}

function report(error) {
  toast(error instanceof TypeError ? "Connection lost. Check the result before trying again." : error.message);
}

let channel;
function connect() {
  channel?.abort();
  channel = new AbortController();
  const signal = channel.signal;
  async function listen() {
    let backoff = 500;
    let reconnect = false;
    while (!signal.aborted) {
      try {
        const response = await request("events", {}, signal);
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let end;
          while ((end = buffer.indexOf("\n\n")) !== -1) {
            const event = JSON.parse(buffer.slice(6, end));
            buffer = buffer.slice(end + 2);
            if (event.type === "ready") {
              backoff = 500;
              document.getElementById("connection")?.remove();
              if (reconnect) synchronize();
              window.checkUiAssets?.();
            } else if (event.type === "assets") window.checkUiAssets?.(event.failed);
            else handleEvent(event);
          }
        }
      } catch {
        /* A reconnect always reconciles from the authoritative transcript. */
      }
      if (signal.aborted) return;
      reconnect = true;
      if (!document.getElementById("connection")) {
        const note = document.createElement("div");
        note.id = "connection";
        note.setAttribute("role", "status");
        note.textContent = "Connection lost. Reconnecting…";
        document.body.append(note);
      }
      await new Promise((resolve) => setTimeout(resolve, backoff + Math.random() * 200));
      backoff = Math.min(12000, backoff * 2);
    }
  }
  void listen();
}
window.addEventListener("pagehide", () => channel?.abort());
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && channel) synchronize();
});
