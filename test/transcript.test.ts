import { expect, test } from "bun:test";
import type { Message, RunRecord, TurnStreamDelta } from "@windline/sdk";
import { map, markdown } from "../web/transcript";

const sessionId = "session-1";
const ownerUserId = "user-1";
const caller = "windline-codex";
const startedAt = "2026-01-01T00:00:00.000Z";

function message(overrides: Partial<Message> & Pick<Message, "id" | "seq" | "role" | "kind" | "parts">): Message {
  return {
    sessionId,
    ownerUserId,
    caller,
    createdAt: new Date(Date.parse(startedAt) + overrides.seq * 1000).toISOString(),
    ...overrides,
  };
}

function run(overrides: Partial<RunRecord> & Pick<RunRecord, "runId" | "status">): RunRecord {
  return {
    sessionId,
    kind: "turn",
    ownerUserId,
    caller,
    createdAt: startedAt,
    ...overrides,
  };
}

test("maps messages, tools, notices, compaction, usage, attachments and changed files", () => {
  const messages: Message[] = [
    message({
      id: "user-message",
      seq: 1,
      role: "user",
      kind: "user",
      runId: "run-1",
      parts: [
        { type: "text", text: "Please review [[src/index.ts]]." },
        { type: "file", blobId: "blob-1", mimeType: "text/plain", name: "notes.txt", sizeBytes: 12 },
      ],
    }),
    message({
      id: "call-message",
      seq: 2,
      role: "assistant",
      kind: "internal",
      runId: "run-1",
      parts: [
        { type: "reasoning", text: "Inspect the file first." },
        { type: "tool_call", callId: "call-1", name: "exec_command", input: { command: "bun test" } },
        {
          type: "tool_call",
          callId: "file-change-1",
          name: "fileChange",
          input: { changes: [{ path: "src/index.ts", kind: "modify", diff: "@@\n-old\n+new" }] },
        },
        {
          type: "tool_call",
          callId: "patch-call",
          name: "apply_patch",
          input: {
            patch: "*** Begin Patch\n*** Update File: src/other.ts\n@@\n-old line\n+new line\n*** End Patch",
          },
        },
      ],
    }),
    message({
      id: "result-message",
      seq: 3,
      role: "tool",
      kind: "internal",
      runId: "run-1",
      parts: [
        {
          type: "tool_result",
          callId: "call-1",
          name: "exec_command",
          content: [{ type: "text", text: "modify: src/index.ts\n@@\n-old\n+new\nExit code: 0" }],
        },
      ],
    }),
    message({
      id: "answer-message",
      seq: 4,
      role: "assistant",
      kind: "internal",
      runId: "run-1",
      parts: [
        { type: "text", text: "Updated the file." },
        { type: "notice", level: "warn", text: "One check was skipped." },
      ],
    }),
    message({
      id: "compact-message",
      seq: 5,
      role: "assistant",
      kind: "compaction",
      runId: "run-1",
      parts: [
        {
          type: "compaction",
          compactionId: "compact-1",
          owner: "harness",
          coversThroughMessageId: "answer-message",
          summary: "Keep the review outcome.",
        },
      ],
    }),
  ];
  const runs: RunRecord[] = [
    Object.assign(
      run({
        runId: "run-1",
        messageId: "user-message",
        status: "completed",
        outcome: "completed",
        startedAt,
        endedAt: "2026-01-01T00:01:05.000Z",
        usage: { inputTokens: 1200, outputTokens: 340, reasoningTokens: 45, contextTokens: 1600 },
      }),
      { model: { provider: "codex", model: "gpt-6.1" } },
    ),
  ];
  const originalOrder = messages.map((item) => item.id);
  const result = map(messages, runs, null);

  expect(result.turns).toHaveLength(1);
  const turn = result.turns[0];
  expect(turn).toMatchObject({
    messageId: "user-message",
    lastMessageId: "compact-message",
    runId: "run-1",
    model: ["codex", "gpt-6.1"],
    prompt: "Please review [[src/index.ts]].",
    took: "1m 5s",
    summary: "Keep the review outcome.",
    usage: { inputTokens: 1200, outputTokens: 340, reasoningTokens: 45 },
  });
  expect(turn.files?.[0]).toMatchObject({
    blobId: "blob-1",
    messageId: "user-message",
    sessionId,
  });
  expect(turn.blocks.map((block) => block.p).join("\n")).toContain("Updated the file.");
  expect(turn.blocks.map((block) => block.p).join("\n")).toContain("Warning:");
  expect(turn.steps.some((step) => step.kind === "usage")).toBe(false);
  expect(turn.steps.filter((step) => step.kind === "compaction")).toHaveLength(1);
  expect(turn.steps.find((step) => step.kind === "think")?.output).toBe("Inspect the file first.");
  const command = turn.steps.find((step) => step.label === "Run command");
  expect(command?.output).toContain("Command: bun test");
  expect(command?.output).toContain("Exit code: 0");
  expect(command?.exit).toBe(0);
  expect(command).not.toHaveProperty("input");
  expect(turn.steps.find((step) => step.label === "Edit files")).toMatchObject({
    file: "src/index.ts",
    diff: "+1 −1",
  });
  expect(result.files).toContainEqual(
    expect.objectContaining({
      path: "src/index.ts",
      lang: "TypeScript",
      change: { add: 1, del: 1 },
      produced: true,
      lines: [
        ["-", "old"],
        ["+", "new"],
      ],
    }),
  );
  expect(result.files).toContainEqual(
    expect.objectContaining({
      path: "src/other.ts",
      change: { add: 1, del: 1 },
    }),
  );
  expect(messages.map((item) => item.id)).toEqual(originalOrder);
});

test("work time includes both runs around an interrupt and excludes the idle gap", () => {
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "start", parts: [] });
  const resume = message({ id: "event", seq: 2, role: "user", kind: "internal", runId: "resume", parts: [] });
  const runs = [
    run({ runId: "start", status: "completed", startedAt, endedAt: "2026-01-01T00:00:15.000Z" }),
    run({ runId: "resume", status: "completed", createdAt: "2026-01-01T00:00:30.000Z",
      startedAt: "2026-01-01T00:00:30.000Z", endedAt: "2026-01-01T00:00:31.000Z" }),
  ];
  expect(map([prompt, resume], runs, null).turns[0].took).toBe("16s");
});

test("keeps background job events between the original reply and the resumed stream", () => {
  const messages = [
    message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "start", parts: [] }),
    message({ id: "before", seq: 2, role: "assistant", kind: "internal", runId: "start",
      parts: [{ type: "text", text: "Checking the result." }] }),
    message({ id: "event", seq: 3, role: "user", kind: "internal", runId: "resume", untrusted: true,
      parts: [{ type: "text", text: "Background shell job my_Job-1 finished (exit code 0)." }] }),
  ];
  const live = { runId: "resume", deltas: [{ type: "text_delta" as const, text: "Checking" }] };
  const turns = map(messages, [run({ runId: "resume", status: "running" })], live).turns;
  expect(turns).toHaveLength(1);
  expect(turns[0].blocks).toEqual([
    { p: "Checking the result." },
    { job: { messageId: "event", at: Date.parse(messages[2].createdAt), tool: "shell", id: "my_Job-1", status: "exited", exit: 0 } },
    { p: "Checking" },
  ]);
  messages.push(message({ id: "after", seq: 4, role: "assistant", kind: "internal", runId: "resume",
    parts: [{ type: "text", text: "Checking" }] }));
  expect(map(messages, [], live).turns[0].blocks).toEqual(turns[0].blocks);
});

test("recognizes only complete internal job notifications and preserves unknown text", () => {
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", parts: [] });
  const text = "Background build job abc finished (exit code 7).";
  const event = message({ id: "event", seq: 2, role: "user", kind: "internal", untrusted: true,
    parts: [{ type: "text", text }] });
  const blocks = (overrides: Partial<Message>) => map([prompt, { ...event, ...overrides }], [], null).turns[0].blocks;
  expect(blocks({})[0].job).toMatchObject({ tool: "build", status: "exited", exit: 7 });
  for (const status of ["timed_out", "killed", "lost", "exited"] as const) {
    const job = blocks({ parts: [{ type: "text", text: text.replace("exit code 7", status) }] })[0].job;
    expect(job?.status).toBe(status);
    expect(job?.exit).toBeUndefined();
  }
  expect(blocks({ role: "assistant" })).toEqual([{ p: text }]);
  expect(blocks({ untrusted: false })).toEqual([{ p: text }]);
  expect(blocks({ parts: [...event.parts, ...event.parts] })).toEqual([{ p: text }, { p: text }]);
  expect(blocks({ parts: [{ type: "text", text: text + " More." }] })).toEqual([{ p: text + " More." }]);
  expect(map([{ ...event, kind: "user" }], [], null).turns[0].prompt).toBe(text);
});

test("merges live deltas into the matching turn and reports cancellation", () => {
  const messages = [
    message({
      id: "user-message",
      seq: 1,
      role: "user",
      kind: "user",
      runId: "run-live",
      parts: [{ type: "text", text: "Run the checks." }],
    }),
  ];
  const deltas: TurnStreamDelta[] = [
    { type: "reasoning_delta", text: "Checking. " },
    { type: "reasoning_delta", text: "Waiting." },
    { type: "text_delta", text: "The first " },
    { type: "text_delta", text: "check passed." },
    {
      type: "tool_call_start",
      callId: "shell-1",
      toolName: "exec_command",
      mediation: "native",
      input: { command: "bun test" },
    },
    {
      type: "tool_call_end",
      callId: "shell-1",
      toolName: "exec_command",
      mediation: "native",
      result: { content: [{ type: "text", text: "cancelled" }], cancelled: true },
    },
    { type: "usage", usage: { inputTokens: 20, outputTokens: 8 } },
    { type: "finish", outcome: "cancelled" },
  ];
  const result = map(messages, [], { runId: "run-live", deltas });
  const turn = result.turns[0];
  expect(turn.live).toBe(false);
  expect(turn.stopped).toBe(true);
  expect(turn.blocks).toEqual([{ p: "The first check passed." }]);
  expect(turn.steps.find((step) => step.kind === "think")?.output).toBe("Checking. Waiting.");
  expect(turn.steps.find((step) => step.label === "Run command")?.detail).toBe("Cancelled");
  expect(turn.usage).toEqual({ inputTokens: 20, outputTokens: 8 });
  expect(turn.steps.some((step) => step.kind === "usage")).toBe(false);
});

test("usage alone never creates work and the final count replaces the streamed count", () => {
  const deltas: TurnStreamDelta[] = [{ type: "usage", usage: { inputTokens: 50, outputTokens: 1 } }];
  const live = { runId: "usage-only", deltas };
  expect(map([], [], live).turns[0]).toMatchObject({ live: true, steps: [] });
  const usage = { inputTokens: 50, outputTokens: 5, cacheReadTokens: 20 };
  deltas.push({ type: "finish", outcome: "completed", usage });
  expect(map([], [], live).turns[0]).toMatchObject({ live: false, steps: [], usage });
});

test("keeps queued and failed run states distinct", () => {
  const prompt = message({
    id: "user-message",
    seq: 1,
    role: "user",
    kind: "user",
    runId: "run-queued",
    parts: [{ type: "text", text: "Wait for the slot." }],
  });
  const queued = map([prompt], [run({ runId: "run-queued", messageId: prompt.id, status: "queued" })], {
    runId: "run-queued",
    deltas: [],
  });
  expect(queued.turns[0]).toMatchObject({ live: true, queued: true });

  const failed = map(
    [prompt],
    [
      run({
        runId: "run-queued",
        messageId: prompt.id,
        status: "failed",
        outcome: "failed",
        error: "Provider unavailable.",
      }),
    ],
    null,
  );
  expect(failed.turns[0]).toMatchObject({ live: false, failed: "Provider unavailable." });
});

test("renders safe Markdown, disables remote images, and keeps file chips escaped", () => {
  const html = markdown(
    '<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n[obfuscated](java&#x09;script:alert(1))\n\n![tracker](https://example.com/pixel.png)\n\n[[src/\" onclick=\"alert(1).ts]]',
  );
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain('href="java');
  expect(html).not.toContain("<img");
  expect(html).toContain("tracker");
  expect(html).toContain('data-open-file="src/&quot; onclick=&quot;alert(1).ts"');
  expect(html).not.toContain(' onclick="alert(1)');
});

test("workspace links open in the viewer and web links isolate the new tab", () => {
  expect(markdown("[entry](./src/main.ts#L2)")).toContain('data-open-file="src/main.ts"');
  expect(markdown("[up](%2e%2e/file)")).not.toContain("data-open-file");
  expect(markdown("[external](https://example.com/)")).toContain('rel="noopener noreferrer"');
  expect(markdown("[example [[src/main.ts]]](https://example.com/)")).toContain("src/main.ts");
});
