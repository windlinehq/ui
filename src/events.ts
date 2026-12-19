import type { EventEnd, TurnStreamDelta } from "@windline/sdk";

type Client = { user: string; send: (value: unknown) => void; close: () => void };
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
  private active = new Map<string, Stream>();
  private timer = setInterval(() => this.send({ type: "ping" }), 15_000);

  connect(user: string, authorized: () => boolean, signal: AbortSignal) {
    const clients = this.clients;
    let client: Client;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        client = {
          user,
          close() {
            if (!clients.delete(client)) return;
            signal.removeEventListener("abort", client.close);
            try {
              controller.close();
            } catch {
              /* disconnected */
            }
          },
          send(value) {
            if (!authorized() || (controller.desiredSize ?? 0) < -128) return client.close();
            try {
              controller.enqueue(encoder.encode("data: " + JSON.stringify(value) + "\n\n"));
            } catch {
              client.close();
            }
          },
        };
        clients.add(client);
        signal.addEventListener("abort", client.close, { once: true });
        client.send({ type: "ready" });
      },
      cancel() {
        client.close();
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  }

  send(value: unknown, user?: string) {
    for (const c of this.clients) if (user === undefined || c.user === user) c.send(value);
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
    let finished = false;
    let pending: TurnStreamDelta[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (!stream.runId || !pending.length) return;
      this.send({ type: "delta", sessionId, runId: stream.runId, seq: stream.seq, deltas: pending }, user);
      pending = [];
    };
    const result = await start((delta) => {
      if (finished) return;
      if (delta.type === "finish") {
        finished = true;
        clearTimeout(timer);
        pending = [];
        if (stream.runId) this.active.delete(stream.runId);
        this.send({ type: "session", sessionId }, user);
        return;
      }
      const size = JSON.stringify(delta).length;
      if (stream.size + size > 4_000_000) return; // durable history replaces the preview
      stream.size += size;
      stream.seq++;
      stream.deltas.push(delta);
      pending.push(delta);
      timer ??= setTimeout(flush, 32);
    });
    stream.runId = result.runId;
    if (!finished) this.active.set(result.runId, stream);
    this.send({ type: "session", sessionId }, user);
    if (pending.length) timer ??= setTimeout(flush, 32);
    return result;
  }

  hook({ envelope, cancelled, runError }: EventEnd) {
    if (cancelled || runError) return;
    if (envelope.scope === "settings@1")
      return this.send({ type: "settings", provider: envelope.emitter.replace(/^plugin:/, "") });
    if (envelope.scope === "core") return this.send({ type: "sync" });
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
    this.active.clear();
  }
}
