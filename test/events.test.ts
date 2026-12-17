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
