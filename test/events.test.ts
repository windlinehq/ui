import { expect, test } from "bun:test";
import { Events } from "../src/events";
import type { TurnStreamDelta } from "@windline/sdk";

test("direct deltas are scoped to the submitting user, recovered until finish, and revoked on disconnect", async () => {
  const hub = new Events();
  try {
    const controller = new AbortController();
    let valid = true;
    const reader = hub.connect("alice", () => valid, controller.signal).body!.getReader();
    expect((await reader.read()).done).toBeFalse();
    let emit!: (d: TurnStreamDelta) => void;
    await hub.capture("alice", "s", async (cb) => {
      emit = cb;
      return { runId: "r" };
    });
    await reader.read();
    emit({ type: "text_delta", text: "private" });
    expect(hub.snapshot("bob", "r")).toBeNull();
    expect(hub.snapshot("alice", "r")?.deltas).toHaveLength(1);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("private");
    valid = false;
    emit({ type: "finish", outcome: "completed" });
    expect((await reader.read()).done).toBeTrue();
    expect(hub.snapshot("alice", "r")).toBeNull();
  } finally {
    hub.close();
  }
});

test("synchronous finish cannot leave a replayable active run", async () => {
  const hub = new Events();
  try {
    await hub.capture("alice", "s", async (emit) => {
      emit({ type: "text_delta", text: "temporary" });
      emit({ type: "finish", outcome: "completed" });
      return { runId: "r" };
    });
    expect(hub.snapshot("alice", "r")).toBeNull();
  } finally {
    hub.close();
  }
});

test("post-load and removal invalidate signed-in catalogs and signed-out provider choices", async () => {
  const hub = new Events();
  try {
    const signal = new AbortController().signal;
    const signedIn = hub.connect("alice", () => true, signal).body!.getReader();
    const signedOut = hub.connectProviders(signal).body!.getReader();
    const read = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
      JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    expect(await read(signedIn)).toEqual({ type: "ready" });
    expect(await read(signedOut)).toEqual({ type: "ready" });

    const emit = (event: string) => hub.hook({
      cancelled: false,
      cancels: [],
      envelope: { scope: "core", emitter: "core", event, data: {} },
    });
    emit("PluginPostLoad");
    expect(await read(signedIn)).toEqual({ type: "sync" });
    expect(await read(signedOut)).toEqual({ type: "providers" });
    emit("PluginUnloaded");
    expect(await read(signedIn)).toEqual({ type: "sync" });
    expect(await read(signedOut)).toEqual({ type: "providers" });
  } finally {
    hub.close();
  }
});

test("only the owner gets status notices, without message text or duplicate tool notices", async () => {
  const hub = new Events();
  try {
    const signal = new AbortController().signal;
    const connect = (user: string) => {
      const reader = hub.connect(user, () => true, signal).body!.getReader();
      return async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    };
    const alice = connect("alice");
    const bob = connect("bob");
    await alice();
    await bob();
    function emit(event: string, kind: string, outcome?: string) {
      hub.hook({
        cancelled: false, cancels: [],
        envelope: {
          scope: "agent@1", emitter: "plugin:windline-agent", event,
          data: { sessionId: "s", ownerUserId: "alice", kind, outcome, prompt: "private" },
        },
      });
    }
    const base = { type: "session", sessionId: "s" };
    emit("AgentInteraction", "approval");
    emit("RunEnded", "tool", "completed");
    emit("RunEnded", "turn", "cancelled");
    emit("RunEnded", "turn", "completed");
    emit("RunEnded", "turn", "failed");
    hub.send({ type: "ping" });
    expect(await alice()).toEqual({ ...base, notice: "input" });
    expect(await alice()).toEqual(base);
    expect(await alice()).toEqual(base);
    expect(await alice()).toEqual({ ...base, notice: "completed" });
    expect(await alice()).toEqual({ ...base, notice: "failed" });
    expect(await bob()).toEqual({ type: "ping" });
  } finally {
    hub.close();
  }
});
