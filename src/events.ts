import type { EventEnd, TurnStreamDelta } from "@windline/sdk";

const encoder = new TextEncoder();
const PING = encoder.encode('data: {"type":"ping"}\n\n');
const READY = encoder.encode('data: {"type":"ready"}\n\n');

type Client = { user?: string; sendRaw: (frame: Uint8Array) => void; close: () => void };
type Stream = {
  user: string;
  sessionId: string;
  runId: string;
  deltas: TurnStreamDelta[];
  size: number;
  seq: number;
};

// Core events are invalidations only. Full deltas belong to the delegated
// submitter and can be recovered from memory while the turn is running.
export class Events {
  private clients = new Set<Client>();
  private clientsByUser = new Map<string, Set<Client>>();
  private providerClients = new Set<Client>();
  private active = new Map<string, Stream>();
  private timer = setInterval(() => this.sendFrame(PING), 15_000);

  connect(user: string, authorized: () => boolean, signal: AbortSignal) {
    return this.connectClient(this.clients, user, authorized, signal);
  }

  connectProviders(signal: AbortSignal) {
    return this.connectClient(this.providerClients, undefined, () => true, signal);
  }

  private connectClient(clients: Set<Client>, user: string | undefined, authorized: () => boolean, signal: AbortSignal) {
    const thisEvents = this;
    let client: Client;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        client = {
          user,
          close() {
            if (!clients.delete(client)) return;
            if (user) {
              const group = thisEvents.clientsByUser.get(user);
              if (group) {
                group.delete(client);
                if (group.size === 0) thisEvents.clientsByUser.delete(user);
              }
            }
            signal.removeEventListener("abort", client.close);
            try {
              controller.close();
            } catch {
              /* disconnected */
            }
          },
          sendRaw(frame) {
            if (!authorized() || (controller.desiredSize ?? 0) < -128) return client.close();
            try {
              controller.enqueue(frame);
            } catch {
              client.close();
            }
          },
        };
        clients.add(client);
        if (user) {
          let group = thisEvents.clientsByUser.get(user);
          if (!group) {
            group = new Set();
            thisEvents.clientsByUser.set(user, group);
          }
          group.add(client);
        }
        signal.addEventListener("abort", client.close, { once: true });
        client.sendRaw(READY);
      },
      cancel() {
        client.close();
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  }

  private sendFrame(frame: Uint8Array, user?: string) {
    if (user !== undefined) {
      const group = this.clientsByUser.get(user);
      if (!group) return;
      for (const c of group) c.sendRaw(frame);
      return;
    }
    if (this.clients.size === 0 && this.providerClients.size === 0) return;
    for (const c of this.clients) c.sendRaw(frame);
    for (const c of this.providerClients) c.sendRaw(frame);
  }

  send(value: unknown, user?: string) {
    if (user !== undefined) {
      const group = this.clientsByUser.get(user);
      if (!group) return;
      const frame = encoder.encode("data: " + JSON.stringify(value) + "\n\n");
      for (const c of group) c.sendRaw(frame);
      return;
    }
    if (this.clients.size === 0) return;
    const frame = encoder.encode("data: " + JSON.stringify(value) + "\n\n");
    for (const c of this.clients) c.sendRaw(frame);
  }

  private sendProviderChange() {
    if (this.providerClients.size === 0) return;
    const frame = encoder.encode('data: {"type":"providers"}\n\n');
    for (const c of this.providerClients) c.sendRaw(frame);
  }

  snapshot(user: string, runId?: string) {
    const stream = runId && this.active.get(runId);
    if (stream && stream.user === user) return { runId, deltas: stream.deltas, seq: stream.seq };
    return null;
  }

  async capture<T extends { runId: string }>(
    user: string,
    sessionId: string,
    start: (onDelta: (delta: TurnStreamDelta) => void) => Promise<T>,
  ) {
    const stream: Stream = { user, sessionId, runId: "", deltas: [], seq: 0, size: 0 };
    const sessionIdJson = JSON.stringify(sessionId);
    let runIdJson = "";
    let finished = false;
    let pendingRaw: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (!stream.runId || !pendingRaw.length) return;
      const group = this.clientsByUser.get(user);
      if (group) {
        const frame = encoder.encode(
          `data: {"type":"delta","sessionId":${sessionIdJson},"runId":${runIdJson},"seq":${stream.seq},"deltas":[${pendingRaw.join(",")}]}\n\n`,
        );
        for (const c of group) c.sendRaw(frame);
      }
      pendingRaw = [];
    };
    const result = await start((delta) => {
      if (finished) return;
      if (delta.type === "finish") {
        finished = true;
        clearTimeout(timer);
        pendingRaw = [];
        if (stream.runId) this.active.delete(stream.runId);
        this.send({ type: "session", sessionId }, user);
        return;
      }
      const raw = JSON.stringify(delta);
      const size = raw.length;
      if (stream.size + size > 4_000_000) return; // durable history replaces the preview
      stream.size += size;
      stream.seq++;
      stream.deltas.push(delta);
      pendingRaw.push(raw);
      timer ??= setTimeout(flush, 32);
    });
    stream.runId = result.runId;
    runIdJson = JSON.stringify(result.runId);
    if (!finished) this.active.set(result.runId, stream);
    this.send({ type: "session", sessionId }, user);
    if (pendingRaw.length) timer ??= setTimeout(flush, 32);
    return result;
  }

  hook({ envelope, cancelled, runError }: EventEnd) {
    if (cancelled || runError) return;
    if (envelope.scope === "core") {
      this.send({ type: "sync" });
      if (envelope.event === "PluginPostLoad" || envelope.event === "PluginUnloaded" || envelope.event === "PluginKIA")
        this.sendProviderChange();
      return;
    }
    const { sessionId, ownerUserId, runId, kind, outcome } = envelope.data as {
      sessionId?: string;
      ownerUserId: string;
      runId?: string;
      kind?: string;
      outcome?: string;
    };
    if (!ownerUserId) return;
    if (envelope.event === "TurnDelta") {
      if (runId && !this.active.has(runId)) this.hint(ownerUserId, sessionId);
      return;
    }
    if (envelope.event === "RunEnded" && runId) this.active.delete(runId);
    let notice: "input" | "completed" | "failed" | undefined;
    if (envelope.event === "AgentInteraction") notice = "input";
    if (envelope.event === "RunEnded" && kind === "turn" && (outcome === "completed" || outcome === "failed"))
      notice = outcome;
    this.send(
      { type: sessionId && envelope.event !== "SessionDelete" ? "session" : "workspace", sessionId, notice },
      ownerUserId,
    );
  }

  private hinted = new Set<string>();
  private hint(user: string, sessionId?: string) {
    if (!sessionId || this.hinted.has(sessionId)) return;
    this.hinted.add(sessionId);
    this.send({ type: "session", sessionId }, user);
    setTimeout(() => this.hinted.delete(sessionId), 5000);
  }

  close() {
    clearInterval(this.timer);
    for (const c of this.clients) c.close();
    for (const c of this.providerClients) c.close();
    this.clientsByUser.clear();
    this.active.clear();
  }
}
