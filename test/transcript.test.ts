import { expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { assets } from "../src/assets";
import type { Message, RunRecord, TurnStreamDelta } from "@windline/sdk";
import { map, markdown, workRows } from "../web/transcript";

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

test("reply files stay separate from editable prompt files and live workspace links", () => {
  const file = { type: "file" as const, blobId: "abc", mimeType: "text/plain", name: "notes.txt", sizeBytes: 3 };
  const { turns, files } = map([
    message({ id: "in", seq: 1, role: "user", kind: "user", parts: [file] }),
    message({ id: "out", seq: 2, role: "assistant", kind: "internal", parts: [file] }),
    message({ id: "more", seq: 3, role: "assistant", kind: "internal", parts: [{ ...file, name: "copy.txt" }] }),
  ], [], null);
  expect(turns[0].files).toEqual([{ ...file, messageId: "in", sessionId }]);
  expect(turns[0].replyFiles).toEqual([
    { ...file, messageId: "out", sessionId },
    { ...file, name: "copy.txt", messageId: "more", sessionId },
  ]);
  expect(files).toEqual([]);
});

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

test("other internal inputs share work time without counting the idle gap", () => {
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "start", parts: [] });
  const resume = message({ id: "event", seq: 2, role: "user", kind: "internal", runId: "resume", parts: [] });
  const runs = [
    run({ runId: "start", status: "completed", startedAt, endedAt: "2026-01-01T00:00:15.000Z" }),
    run({ runId: "resume", status: "completed", createdAt: "2026-01-01T00:00:30.000Z",
      startedAt: "2026-01-01T00:00:30.000Z", endedAt: "2026-01-01T00:00:31.000Z" }),
  ];
  expect(map([prompt, resume], runs, null).turns[0].took).toBe("16s");
});

test("structured interruptions take precedence over model text and ordinary prompts stay visible", () => {
  const interruption = { title: "Review ready", content: "Two files changed.\nMore details." };
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", parts: [] });
  const event = message({
    id: "event", seq: 2, role: "user", kind: "internal", untrusted: true, runId: "resume", interruption,
    parts: [{ type: "text", text: "Background shell job unrelated finished (exit code 1)." }],
  });
  const { turns } = map([prompt, event], [], { runId: "resume", deltas: [{ type: "text_delta", text: "Parent reply" }] });
  expect(turns).toHaveLength(2);
  expect(turns[1].interruption).toEqual(interruption);
  expect(turns[1].blocks).toEqual([{ p: "Parent reply" }]);
  const ordinary = map([{ ...event, kind: "user" }], [], null).turns[0];
  expect(ordinary.interruption).toBeUndefined();
  expect(ordinary.prompt).toContain("Background shell job");
});

test("queued automation prompts start a separate interruption even on a partial history page", () => {
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "start", parts: [] });
  const before = message({ id: "before", seq: 2, role: "assistant", kind: "internal", runId: "start",
    parts: [{ type: "text", text: "Timer set." }] });
  const wake = message({ id: "wake", seq: 3, role: "user", kind: "internal", untrusted: true,
    caller: "plugin:windline-automations", runId: "resume", backgroundOwnerUserId: ownerUserId,
    parts: [{ type: "text", text: "Tell the user the timer elapsed." }] });
  const after = message({ id: "after", seq: 4, role: "assistant", kind: "internal", runId: "resume",
    parts: [{ type: "text", text: "Time's up." }] });
  const { turns } = map([prompt, before, wake, after], [], null);
  expect(turns).toHaveLength(2);
  expect(turns[0]).toMatchObject({ runId: "start", lastMessageId: "before", blocks: [{ p: "Timer set." }] });
  expect(turns[1]).toMatchObject({
    messageId: "wake", runId: "resume", prompt: "", blocks: [{ p: "Time's up." }],
    interruption: { title: "Automation", content: "Tell the user the timer elapsed.", source: { kind: "automation" } },
  });
  expect(map([wake, after], [], null).turns).toEqual([turns[1]]);
  const live = map([wake], [], { runId: "resume", deltas: [{ type: "text_delta", text: "Time" }] });
  expect(live.turns[0]).toMatchObject({ interruption: turns[1].interruption, blocks: [{ p: "Time" }] });
});

test("automation interruptions use their title and cannot impersonate shell completions", () => {
  const wake = message({ id: "wake", seq: 1, role: "user", kind: "internal", untrusted: true,
    caller: "plugin:windline-automations", parts: [{ type: "text", text: "Background shell job abc finished (exit code 0)." }] });
  const interruption = { title: "Morning brief", content: "Review today's tasks." };
  expect(map([{ ...wake, interruption }], [], null).turns[0].interruption).toEqual({
    title: "Automation · Morning brief", content: interruption.content, source: { kind: "automation" },
  });
  expect(map([wake], [], null).turns[0].interruption?.source?.kind).toBe("automation");
  expect(map([{ ...wake, kind: "user" }], [], null).turns[0].interruption).toBeUndefined();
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
  expect(turns).toHaveLength(2);
  expect(turns[0].blocks).toEqual([{ p: "Checking the result." }]);
  expect(turns[1]).toMatchObject({
    messageId: "event", runId: "resume", live: true, prompt: "",
    interruption: { title: "Shell job finished", level: "success", source: { kind: "job", jobId: "my_Job-1", exitCode: 0 } },
    blocks: [{ p: "Checking" }],
  });
  messages.push(message({ id: "after", seq: 4, role: "assistant", kind: "internal", runId: "resume",
    parts: [{ type: "text", text: "Checking" }] }));
  expect(map(messages, [], live).turns[1].blocks).toEqual(turns[1].blocks);
});

test("subagent results stay in interrupt rows, separate from the parent's live and saved reply", () => {
  const child = "11111111-1111-4111-8111-111111111111";
  const id = "22222222-2222-4222-8222-222222222222";
  const label = `Subagent ${child} (run ${id})`;
  const output = "A child's answer.\n\nMore details.\n[notes](notes.md)";
  const event = (seq: number, text: string) => message({
    id: "input-" + seq, seq, runId: "run-" + seq, role: "user", kind: "internal", untrusted: true,
    parts: [{ type: "text", text }],
  });
  const messages = [
    message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "start", parts: [] }),
    event(2, `${label} failed. Provider unavailable`),
    event(3, `${label} completed.\n${output}`),
  ];
  const reply = "Both subagents finished.";
  const live = { runId: "run-3", deltas: [{ type: "text_delta" as const, text: reply }] };
  const { turns, files } = map(messages, [run({ runId: "run-2", status: "cancelled" })], live);
  expect(turns).toHaveLength(3);
  expect(turns[0].blocks).toEqual([]);
  expect(turns[1]).toMatchObject({
    stopped: true, blocks: [], interruption: { title: "Subagent failed", content: "Provider unavailable", level: "error" },
  });
  expect(turns[2]).toMatchObject({
    live: true, blocks: [{ p: reply }],
    interruption: { title: "Subagent completed", content: output, source: { kind: "subagent", sessionId: child, runId: id } },
  });
  expect(files).toEqual([]);
  messages.push(message({ id: "reply", seq: 4, runId: "run-3", role: "assistant", kind: "internal",
    parts: [{ type: "text", text: reply }] }));
  expect(map(messages, [], null).turns[2].blocks).toEqual([{ p: reply }]);
  const quoted = { ...messages[2], role: "assistant" as const };
  expect(map([messages[0], quoted], [], null).turns[0].blocks).toEqual([{ p: `${label} completed.\n${output}` }]);
});

test("each job interrupt starts independent work even when tool call IDs repeat", () => {
  const job = (seq: number, runId: string) => message({
    id: runId, seq, runId, role: "user", kind: "internal", untrusted: true,
    parts: [{ type: "text", text: `Background shell job ${runId} finished (exit code 0).` }],
  });
  const call = (seq: number, runId: string) => message({
    id: "call-" + runId, seq, runId, role: "assistant", kind: "internal",
    parts: [{ type: "tool_call", name: "shell", callId: "same", input: { command: runId } }],
  });
  const messages = [
    message({ id: "prompt", seq: 1, role: "user", kind: "user", runId: "first", parts: [] }),
    call(2, "first"), job(3, "second"), call(4, "second"), job(5, "third"),
  ];
  const runs = [
    run({ runId: "first", status: "cancelled", startedAt, endedAt: messages[2].createdAt }),
    run({ runId: "second", status: "cancelled", startedAt: messages[2].createdAt, endedAt: messages[4].createdAt }),
    run({ runId: "third", status: "running", startedAt: messages[4].createdAt }),
  ];
  const live = { runId: "third", deltas: [{ type: "tool_call_start" as const, callId: "same", toolName: "shell",
    input: {}, mediation: "windline" as const, toolProvider: "shell" }] };
  const { turns } = map(messages, runs, live);
  expect(turns.map(t => [t.runId, t.interruption?.source?.kind === "job" ? t.interruption.source.jobId : undefined, t.took, t.live, t.steps.length, t.steps[0].running])).toEqual([
    ["first", undefined, "3s", false, 1, false],
    ["second", "second", "2s", false, 1, false],
    ["third", "third", undefined, true, 1, true],
  ]);
  expect(map(messages.slice(2), runs, null).turns.map(t => t.messageId)).toEqual(["second", "third"]);
});

test("recognizes only complete internal job notifications and preserves unknown text", () => {
  const prompt = message({ id: "prompt", seq: 1, role: "user", kind: "user", parts: [] });
  const text = "Background build job abc finished (exit code 7).";
  const event = message({ id: "event", seq: 2, role: "user", kind: "internal", untrusted: true,
    parts: [{ type: "text", text }] });
  const last = (overrides: Partial<Message>) => map([prompt, { ...event, ...overrides }], [], null).turns.at(-1)!;
  const blocks = (overrides: Partial<Message>) => last(overrides).blocks;
  expect(last({}).interruption).toMatchObject({ title: "Build job failed", level: "error", source: { exitCode: 7 } });
  for (const status of ["timed_out", "killed", "lost", "exited"] as const) {
    const notice = last({ parts: [{ type: "text", text: text.replace("exit code 7", status) }] }).interruption;
    expect(notice?.title).toBe("Build job " + (status === "exited" ? "finished" : status.replace("_", " ")));
    expect(notice?.source).toEqual({ kind: "job", jobId: "abc" });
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
  expect(turn.steps[1]).toEqual({ kind: "commentary", label: "The first check passed." });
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

test("renders workspace links, line targets, and images as file chips", () => {
  const relative = markdown("[source](src/auth.ts:37)");
  expect(relative).toContain('data-open-file="src/auth.ts"');
  expect(relative).toContain('data-line="37"');

  const hashLine = markdown("[source](./src/auth.ts#L37)");
  expect(hashLine).toContain('data-open-file="src/auth.ts"');
  expect(hashLine).toContain('data-line="37"');

  const reference = markdown("[[src/auth.ts:37]] [[src/other.ts#L12]]");
  expect(reference).toContain('<button type="button" class="file-chip" data-open-file="src/auth.ts" data-line="37"');
  expect(reference).toContain('data-open-file="src/other.ts" data-line="12"');

  const image = markdown("![Preview](./assets/preview.png#L8)");
  expect(image).toContain('<a href="./assets/preview.png#L8" class="file-chip" data-open-file="assets/preview.png" data-line="8"');
  expect(image).toContain(">Preview</a>");
  expect(image).not.toContain("<img");
});

test("external links and images open safe URLs without nested anchors", () => {
  const link = markdown("[external](https://example.com/docs)");
  expect(link).toContain('href="https://example.com/docs"');
  expect(link).toContain('data-open-url="https://example.com/docs"');
  expect(link).toContain('rel="noopener noreferrer" target="_blank"');

  const image = markdown("![Remote preview](https://example.com/preview.png)");
  expect(image).toContain('<a href="https://example.com/preview.png" data-open-url="https://example.com/preview.png"');
  expect(image).toContain('rel="noopener noreferrer" target="_blank"');
  expect(image).toContain(">Remote preview</a>");
  expect(image).not.toContain("<img");

  const linkedImage = markdown("[![label](https://example.com/image.png)](https://example.com/page)");
  expect((linkedImage.match(/<a\b/g) ?? [])).toHaveLength(1);
  expect(linkedImage).not.toContain("<img");
});

test("preserves mail and telephone links and disables malformed workspace destinations", () => {
  const mail = markdown("[mail](mailto:help@example.com) [call](tel:+15551234567)");
  expect(mail).toContain('href="mailto:help@example.com"');
  expect(mail).toContain('href="tel:+15551234567"');
  expect(mail).not.toContain("data-open-url");
  expect(mail).not.toContain('target="_blank"');

  const unsafe = markdown(
    "[traversal](%2e%2e/private.txt) [malformed](%E0%A4%A) [javascript](javascript:alert(1))",
  );
  expect(unsafe).not.toContain("data-open-file");
  expect(unsafe).not.toContain("data-open-url");
  expect(unsafe).not.toContain("<a href=");
  expect(unsafe).not.toContain('href="javascript:');
});

test("discovers the same workspace paths for the file list and the preview", () => {
  const text = "[entry](./src/main.ts#L2) [[src/main.ts:5]] ![shot](img/demo.png) [docs](https://example.com)";
  const { files } = map([message({
    id: "prompt", seq: 1, role: "user", kind: "user", runId: "turn", parts: [{ type: "text", text }],
  })], [], null);
  expect(files.map(file => file.path)).toEqual(["img/demo.png", "src/main.ts"]);
  const nested = markdown("[example [[src/main.ts]]](https://example.com/)");
  expect(nested).toContain("src/main.ts");
  expect(nested).not.toContain("<button");
});

test("serves stable and streamed Markdown helpers on the chat browser global", async () => {
  const scripts = await assets();
  const url = [...scripts.keys()].find((path) => path.startsWith("/ui.") && path.endsWith(".js"));
  expect(url).toBeDefined();
  const source = await scripts.get(url!)!(new Request("http://localhost" + url)).text();
  const registration = source.indexOf("window.Transcript=");
  expect(registration).toBeGreaterThan(-1);
  const rendererEnd = source.indexOf("})();", registration);
  expect(rendererEnd).toBeGreaterThan(registration);
  const renderer = source.slice(0, rendererEnd + "})();".length);
  const browser = createContext({});
  runInContext("window = globalThis", browser);
  runInContext(renderer, browser);

  const renderChatMarkdown = (transcript: typeof browser.Transcript) => {
    const stable = transcript.markdownStable("## Saved reply\n\nSee [[src/main.ts:8]].");
    const first = transcript.markdownStream("## Live reply\n\nFirst paragraph.\n\n**typing");
    const streamed = transcript.markdownStream(
      "## Live reply\n\nFirst paragraph.\n\n**typing continues**",
      first,
    );
    return { stable, first, streamed };
  };

  const rendered = renderChatMarkdown(browser.Transcript);
  expect(rendered.stable).toContain(">Saved reply</h2>");
  expect(rendered.stable).toContain('data-open-file="src/main.ts" data-line="8"');
  expect(rendered.streamed.stableHtml).toContain(">First paragraph.</p>");
  expect(rendered.streamed.stableHtml).toBe(rendered.first.stableHtml);
  expect(rendered.streamed.tailHtml).toContain("<strong>typing continues</strong>");

  const withoutRegistration = renderer.replace(
    /,markdownStable:[\w$]+,markdownStream:[\w$]+(?=};if\(typeof window)/,
    "",
  );
  expect(withoutRegistration).not.toBe(renderer);
  const legacyBrowser = createContext({});
  runInContext("window = globalThis", legacyBrowser);
  runInContext(withoutRegistration, legacyBrowser);
  expect(() => renderChatMarkdown(legacyBrowser.Transcript)).toThrow();
});

test("highlights multiline source and balances Prism tokens at each file line", async () => {
  const scripts = await assets();
  const context = createContext({});
  runInContext("window = globalThis", context);
  for (const path of ["core", "components/markup", "components/clike", "components/javascript", "components/typescript"]) {
    const url = "/prism/" + path + ".js";
    const response = scripts.get(url)!(new Request("http://localhost" + url));
    runInContext(await response.text(), context);
  }
  runInContext(await Bun.file(new URL("../web/highlight.js", import.meta.url)).text(), context);
  const highlight = context.WindlineHighlight;

  expect(highlight.language("src/main.ts")).toBe("TypeScript");
  expect(highlight.language("src/main.tsx")).toBe("TypeScript");
  expect(highlight.language("src/main.jsx")).toBe("JavaScript");
  expect(highlight.language("src/config.toml")).toBe("TOML");
  expect(highlight.language("src/readme.unknown")).toBeUndefined();

  const code = [
    "const template = `first",
    "second ${value}`;",
    "/* comment starts",
    "and ends */ const done: boolean = true;",
  ].join("\n");
  const html = highlight.renderSource("src/main.ts", code, 3);
  const rows = html.match(/<div class="l[^\"]*"[^>]*>[\s\S]*?<\/div>/g) ?? [];

  expect(rows).toHaveLength(4);
  expect(rows[2]).toContain('class="l hl"');
  expect(rows[2]).toContain('<span class="token comment">/* comment starts</span>');
  expect(rows[3]).toContain('<span class="token comment">and ends */</span>');
  expect(html).toMatch(/token (?:template-string|string)/);
  for (const row of rows) {
    expect((row.match(/<span\b/g) ?? []).length).toBe((row.match(/<\/span>/g) ?? []).length);
  }

  const diff = highlight.fileCodeHtml("main.ts", [["-", "/* removed"], ["+", "const next = 1;"]]);
  expect(diff).toContain('<span class="token keyword">const</span>');
  expect(diff).toContain('data-d="-"><span class="n"></span>');
  expect(highlight.renderSource("example.txt", "<script>&")).toContain("&lt;script&gt;&amp;");
  for (const large of ["a".repeat(150001), "\n".repeat(5000)]) {
    expect(highlight.renderSource("main.ts", large)).toStartWith('<pre class="v-plain">');
  }
});

test("groups only adjacent work and keeps the final answer outside the trace", () => {
  const prompt = message({ id: "p", seq: 1, role: "user", kind: "user", runId: "r", parts: [] });
  const call = (callId: string) => ({ type: "tool_call" as const, callId, name: "lookup", input: {} });
  const think = { type: "reasoning" as const, text: "Checking." };
  const reply = message({ id: "a", seq: 2, role: "assistant", kind: "internal", runId: "r", parts: [
    { type: "text", text: "First." }, think, call("one"),
    { type: "text", text: "Next." }, call("two"), call("three"),
    { type: "tool_result", callId: "two", name: "lookup", content: [], isError: true },
    { type: "notice", level: "warn", text: "Check failed." }, call("four"),
    { type: "compaction", compactionId: "c", owner: "harness", coversThroughMessageId: "p" },
    think, think, { type: "text", text: "Done." },
  ] });
  const turn = map([prompt, reply], [], null).turns[0];
  expect(turn.blocks).toEqual([{ p: "> **Warning:** Check failed." }, { p: "Done." }]);
  const rows = workRows(turn.steps);
  expect(rows.map(row => row.label ?? turn.steps[row.start].label)).toEqual([
    "First.", "Thinking · 1 tool call", "Next.", "2 tool calls", "lookup", "Context compacted by harness", "Thinking",
  ]);
  expect(rows[3].failed).toBe(true);
  expect(workRows([...turn.steps.slice(4, 6), { kind: "agent", label: "Child" }])).toHaveLength(2);
});

test("replaying a live snapshot preserves saved boundaries and counts each call once", () => {
  const prompt = message({ id: "p", seq: 1, role: "user", kind: "user", runId: "r", parts: [] });
  const internal = { role: "assistant", kind: "internal", runId: "r" } as const;
  const history = [
    prompt,
    message({ ...internal, id: "intro", seq: 2, parts: [
      { type: "text", text: "First." }, { type: "reasoning", text: "Checking." },
    ] }),
    message({ ...internal, id: "call", seq: 3, parts: [
      { type: "tool_call", callId: "one", name: "lookup", input: {} },
    ] }),
  ];
  const call = { toolName: "lookup", mediation: "native" } as const;
  const deltas: TurnStreamDelta[] = [
    { type: "text_delta", text: "Fir" }, { type: "text_delta", text: "st." },
    { type: "reasoning_delta", text: "Checking." },
    { type: "tool_call_start", callId: "one", ...call, input: {} },
    { type: "tool_call_end", callId: "one", ...call, result: { content: [{ type: "text", text: "OK" }] } },
    { type: "text_delta", text: "Next." },
    { type: "tool_call_start", callId: "two", ...call, input: {} },
    { type: "tool_call_start", callId: "three", ...call, input: {} },
    { type: "text_delta", text: "Answer." },
  ];
  const live = { runId: "r", deltas };
  const turn = map(history, [], live).turns[0];
  expect(turn.steps).toEqual(map([prompt], [], live).turns[0].steps);
  expect(turn.blocks).toEqual([{ p: "Answer." }]);
  expect(workRows(turn.steps).map(r => [r.label, r.running])).toEqual([
    [undefined, undefined], ["Thinking · 1 tool call", false], [undefined, undefined], ["2 tool calls", true],
  ]);
  expect(turn.steps[2].output).toBe("OK");
});

test("tool searches keep their position and matches through replay and completion", () => {
  const runId = "r";
  const prompt = message({ id: "p", seq: 1, runId, role: "user", kind: "user", parts: [] });
  const history = [prompt];
  const deltas: TurnStreamDelta[] = [];
  const matches = (schema = false) => JSON.stringify({
    tools: [{ name: "calendar/forecast", ...(schema ? { inputSchema: { type: "object" } } : {}) }],
    truncated: false,
  });
  for (const [callId, name, input, output] of [
    ["before", "read", {}, "Weather request"],
    ["search", "tool_search", { query: "weather" }, matches()],
    ["after", "forecast", {}, "Sunny"],
  ] as const) {
    const call = { callId, toolName: name, mediation: "windline" } as const;
    deltas.push(
      { type: "tool_call_start", ...call, input },
      { type: "tool_call_end", ...call, result: { content: [{ type: "text", text: name === "tool_search" ? matches(true) : output }] } },
    );
    history.push(
      message({ id: callId, seq: history.length + 1, runId, role: "assistant", kind: "internal", parts: [
        { type: "tool_call", callId, name, input, mediation: "windline" },
      ] }),
      message({ id: callId + "-result", seq: history.length + 2, runId, role: "tool", kind: "internal", parts: [
        { type: "tool_result", callId, name, content: [{ type: "text", text: output }] },
      ] }),
    );
  }
  const live = { runId, deltas };
  const steps = map([prompt], [], live).turns[0].steps;
  expect(steps.map(step => step.label)).toEqual(["Read file", "Search tools", "forecast"]);
  expect(steps[1]).toMatchObject({ running: false, output: "Query: weather\n\ncalendar/forecast" });
  expect(map(history, [], live).turns[0].steps).toEqual(steps);
  expect(map(history, [run({ runId, status: "completed" })], null).turns[0].steps).toEqual(steps);
});

test("legacy answer-first messages keep their answers visible", () => {
  const turn = map([
    message({ id: "p", seq: 1, role: "user", kind: "user", parts: [] }),
    message({ id: "a", seq: 2, role: "assistant", kind: "internal", parts: [
      { type: "text", text: "Answer." }, { type: "reasoning", text: "Checking." },
    ] }),
  ], [], null).turns[0];
  expect(turn.blocks).toEqual([{ p: "Answer." }]);
  expect(turn.steps).toEqual([{ kind: "think", label: "Reasoning", output: "Checking." }]);
});
