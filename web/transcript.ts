import { markdown, markdownStable, markdownStream } from "./markdown/md-render";
import { fileRef, safePath } from "./markdown/file-ref";
import type { AgentInterruption, Message, MessagePart, ModelRef, RunRecord, ToolResult, TurnStreamDelta } from "@windline/sdk";

export type TranscriptBlock = { p: string };

type TranscriptInterruption = Omit<AgentInterruption, "source"> & {
  source?: AgentInterruption["source"] | { kind: "automation" };
};

export interface TranscriptStep {
  kind: string;
  label: string;
  output?: string;
  file?: string;
  diff?: string;
  detail?: string;
  exit?: number;
  tool?: boolean;
  running?: boolean;
  failed?: boolean;
  breakBefore?: boolean;
}

export type TranscriptAttachment = Extract<MessagePart, { type: "file" }> & {
  messageId: string;
  sessionId: string;
};

export interface TranscriptTurn {
  at: number;
  endAt?: number;
  prompt: string;
  interruption?: TranscriptInterruption;
  blocks: TranscriptBlock[];
  steps: TranscriptStep[];
  files?: TranscriptAttachment[];
  replyFiles?: TranscriptAttachment[];
  model?: [provider: string, id: string];
  took?: string;
  stopped?: boolean;
  failed?: string;
  live?: boolean;
  queued?: boolean;
  runId?: string;
  messageId: string;
  lastMessageId: string;
  summary?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    contextTokens?: number;
  };
}

export type DiffLine = [kind: "" | "+" | "-", text: string];

/** Source is loaded by the caller only after a user opens a path-only file. */
export interface TranscriptFile {
  path: string;
  lang: string;
  lines?: DiffLine[];
  change?: { add: number; del: number };
  source?: string;
  /** Legacy prototype field; treated as source text and never rendered as a document. */
  html?: string;
  produced?: boolean;
}

export interface TranscriptMap {
  turns: TranscriptTurn[];
  files: TranscriptFile[];
}

interface MutableStep extends TranscriptStep {
  callId?: string;
  input?: unknown;
  toolName?: string;
  resultSeen?: boolean;
}

interface MutableTurn extends TranscriptTurn {
  steps: MutableStep[];
  seq: number;
  stepByCallId: Map<string, MutableStep>;
  run?: RunRecord;
  pendingText?: number;
  breakBefore?: boolean;
}

export { markdown, markdownStable, markdownStream };

/**
 * Convert SDK history and one optional direct stream into the compact turn model used by the UI.
 * The function only reads its arguments; grouping and file discovery state is local to a call.
 */
export function map(
  messages: Message[],
  runs: RunRecord[],
  live: { runId: string; deltas: TurnStreamDelta[] } | null,
): TranscriptMap {
  const orderedMessages = [...messages].sort((a, b) => a.seq - b.seq || time(a.createdAt) - time(b.createdAt));
  const orderedRuns = [...runs].sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const runsById = new Map(orderedRuns.map((run) => [run.runId, run]));
  const turns: MutableTurn[] = [];
  const turnByMessageId = new Map<string, MutableTurn>();
  const turnByRunId = new Map<string, MutableTurn>();
  const workedMs = new Map<MutableTurn, number>();
  const filesByPath = new Map<string, TranscriptFile>();
  let current: MutableTurn | undefined;
  const saved = { text: "", reasoning: "" };
  const lastAssistant = new Map(orderedMessages.filter(m => m.role === "assistant").map(m => [m.runId, m]));

  const registerFile = (pathValue: unknown, diff?: string, produced = false): void => {
    const path = safePath(pathValue);
    if (!path) return;
    const existing = filesByPath.get(path);
    const lines = diff === undefined ? undefined : parseDiffLines(diff);
    const change = lines ? countChanges(lines) : undefined;
    if (existing) {
      if (lines?.length && (!existing.lines || existing.lines.length < lines.length)) {
        existing.lines = lines;
        existing.change = change;
      }
      if (produced) existing.produced = true;
      return;
    }
    filesByPath.set(path, {
      path,
      lang: language(path),
      ...(lines?.length ? { lines, change } : {}),
      ...(produced ? { produced: true } : {}),
    });
  };

  const ensureTurn = (message: Message): MutableTurn => {
    const existing = turnByMessageId.get(message.id);
    if (existing) return existing;
    const run = message.runId ? runsById.get(message.runId) : undefined;
    const turn: MutableTurn = {
      at: time(message.createdAt),
      prompt: "",
      blocks: [],
      steps: [],
      messageId: message.id,
      lastMessageId: message.id,
      ...(message.runId ? { runId: message.runId } : {}),
      seq: message.seq,
      stepByCallId: new Map(),
      ...(run ? { run } : {}),
    };
    turns.push(turn);
    turnByMessageId.set(message.id, turn);
    if (message.runId) turnByRunId.set(message.runId, turn);
    return turn;
  };

  const attachRun = (turn: MutableTurn, run: RunRecord): void => {
    turn.run = run;
    turn.runId = run.runId;
    turnByRunId.set(run.runId, turn);
    const model = (run as RunRecord & { model?: ModelRef }).model;
    if (model) turn.model = [model.provider, model.model];
  };

  const forMessage = (message: Message): MutableTurn | undefined => {
    if (message.runId) {
      const runTurn = turnByRunId.get(message.runId);
      if (runTurn) return runTurn;
    }
    return current;
  };

  const stepForCall = (
    turn: MutableTurn,
    callId: string,
    name: string,
    input?: unknown,
    provider?: string,
  ): MutableStep => {
    let step = turn.stepByCallId.get(callId);
    if (!step) {
      step = {
        kind: toolKind(name, input),
        label: toolLabel(name),
        callId,
        toolName: name,
        ...(input === undefined ? {} : { input }),
      };
      turn.stepByCallId.set(callId, step);
      addActivity(turn, step);
    } else {
      if (name) step.toolName = name;
      if (input !== undefined) step.input = input;
      if (step.kind === "tool" && name) step.kind = toolKind(name, input);
    }
    const normalizedName = normalizeToolName(name);
    const fileTool = /(read|open|edit|write|patch|file|cat)/.test(normalizedName);
    const isEdit = /(patch|edit|write|create|delete|file_change)/.test(normalizedName);
    const file = fileTool ? firstPath(input) : undefined;
    if (file) {
      step.file = file;
      registerFile(file, undefined, isEdit);
    }
    if (input !== undefined && fileTool) {
      const diff = collectInputFiles(input, (path, patch) => registerFile(path, patch, isEdit));
      if (diff) step.diff = diffLabel(diff);
    }
    if (provider && !step.detail) step.detail = provider;
    return step;
  };

  for (const message of orderedMessages) {
    const interruption = interruptionFor(message);
    if (interruption) {
      current = ensureTurn(message);
      current.interruption = interruption;
      continue;
    }
    if (message.role === "user" && message.kind === "user") {
      const turn = ensureTurn(message);
      current = turn;
      turn.prompt = message.parts
        .filter((part): part is Extract<MessagePart, { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("\n\n");
      const attachments = message.parts.filter(
        (part): part is Extract<MessagePart, { type: "file" }> => part.type === "file",
      );
      if (attachments.length) {
        turn.files = attachments.map((part) => ({
          ...part,
          messageId: message.id,
          sessionId: message.sessionId,
        }));
      }
      if (message.aborted) turn.stopped = true;
      for (const part of message.parts) {
        if (part.type === "text") collectMarkdownReferences(part.text, registerFile);
        else if (part.type === "notice") appendNotice(turn, part.level, part.text);
      }
      continue;
    }

    const turn = forMessage(message);
    if (!turn) continue;
    turn.lastMessageId = message.id;
    turn.endAt = Math.max(turn.endAt ?? 0, time(message.createdAt));
    if (message.runId) turnByRunId.set(message.runId, turn);

    if (message.kind === "compaction" && !message.parts.some((part) => part.type === "compaction")) {
      turn.steps.push({ kind: "compaction", label: "Context compacted" });
    }

    // Older agents stored the final answer first, followed by aggregated reasoning.
    const parts = message.parts;
    const legacy = (!live || live.runId !== message.runId) &&
      lastAssistant.get(message.runId) === message && parts.length === 2 &&
      parts[0].type === "text" && parts[1].type === "reasoning";
    for (const part of legacy ? [parts[1], parts[0]] : parts) {
      if (live && message.runId === live.runId && message.role === "assistant" &&
          (part.type === "text" || part.type === "reasoning")) saved[part.type] += part.text;
      if (part.type === "file" && message.role === "assistant") {
        (turn.replyFiles ??= []).push({ ...part, messageId: message.id, sessionId: message.sessionId });
      } else if (part.type === "text") {
        if (message.role === "assistant") turn.pendingText ??= turn.blocks.length;
        else {
          turn.pendingText = undefined;
          turn.breakBefore = true;
        }
        turn.blocks.push({ p: part.text });
        collectMarkdownReferences(part.text, registerFile);
      } else if (part.type === "reasoning") {
        addActivity(turn, { kind: "think", label: "Reasoning", output: part.text });
      } else if (part.type === "notice") {
        appendNotice(turn, part.level, part.text);
      } else if (part.type === "compaction") {
        turn.steps.push({
          kind: "compaction",
          label: part.owner === "harness" ? "Context compacted by harness" : "Context compacted",
          ...(part.summary ? { output: part.summary } : {}),
        });
        if (part.summary) turn.summary = part.summary;
      } else if (part.type === "tool_call") {
        const step = stepForCall(turn, part.callId, part.name, part.input, part.provider);
        if (part.mediation) step.detail = part.mediation;
      } else if (part.type === "tool_result") {
        const step = stepForCall(turn, part.callId, part.name);
        applyToolResult(step, part, registerFile);
      }
    }
  }

  for (const run of orderedRuns) {
    if (run.kind !== "turn") continue;
    const turn = (run.messageId ? turnByMessageId.get(run.messageId) : undefined) ?? turnByRunId.get(run.runId);
    if (!turn) continue;
    attachRun(turn, run);
    // Other internal inputs can still share a visible turn.
    const start = run.startedAt && time(run.startedAt);
    const end = run.endedAt && time(run.endedAt);
    if (start && end && end >= start) workedMs.set(turn, (workedMs.get(turn) ?? 0) + (end - start));
  }

  for (const turn of turns) {
    const run = turn.run;
    if (!run) continue;
    if (run.status === "queued") {
      turn.queued = true;
      turn.live = true;
    } else if (run.status === "running") {
      turn.live = true;
    } else {
      turn.live = false;
    }
    if (run.status === "cancelled" || run.outcome === "cancelled") turn.stopped = true;
    if (run.status === "failed" || run.outcome === "failed")
      turn.failed = run.error || run.errorCode || "Run failed";
    if (run.endedAt) turn.endAt = Math.max(turn.endAt ?? 0, time(run.endedAt));
    const duration = workedMs.get(turn);
    if (!turn.live && duration !== undefined) turn.took = elapsed(duration);
    if (run.usage) turn.usage = { ...run.usage };
    if (turn.live) turn.endAt = undefined;
  }

  if (live) {
    let liveTurn = turnByRunId.get(live.runId);
    if (!liveTurn) {
      const liveRun = runsById.get(live.runId);
      liveTurn = {
        at: liveRun ? time(liveRun.createdAt) : 0,
        prompt: "",
        blocks: [],
        steps: [],
        runId: live.runId,
        messageId: "live:" + live.runId,
        lastMessageId: "live:" + live.runId,
        seq: Number.MAX_SAFE_INTEGER,
        ...(liveRun ? { run: liveRun } : {}),
        stepByCallId: new Map(),
      };
      turns.push(liveTurn);
      turnByRunId.set(live.runId, liveTurn);
    }
    applyLiveDeltas(liveTurn, live.deltas, saved, stepForCall, registerFile);
    const terminalRun = liveTurn.run && liveTurn.run.status !== "queued" && liveTurn.run.status !== "running";
    liveTurn.live = !terminalRun && !live.deltas.some((delta) => delta.type === "finish");
    if (liveTurn.live && liveTurn.run?.status !== "queued") liveTurn.queued = false;
    if (liveTurn.live) liveTurn.endAt = undefined;
  }

  turns.sort((a, b) => a.seq - b.seq || a.at - b.at);
  return {
    turns: turns.map(
      ({
        seq: _seq,
        stepByCallId: _stepsByCall,
        run: _run,
        pendingText: _pendingText,
        breakBefore: _breakBefore,
        steps,
        ...turn
      }) => ({
        ...turn,
        steps: steps.map(
          ({ callId, input: _input, toolName: _toolName, resultSeen, ...step }) =>
            callId === undefined ? step : { ...step, tool: true, running: !!turn.live && !resultSeen },
        ),
      }),
    ),
    files: [...filesByPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

/** Keep indices into the original step list so disclosures survive a growing group. */
export function workRows(steps: TranscriptStep[]) {
  const rows: { start: number; end: number; label?: string; running?: boolean; failed?: boolean }[] = [];
  const activity = (step: TranscriptStep) => step.tool || step.kind === "think";
  for (let start = 0; start < steps.length;) {
    let end = start + 1;
    if (activity(steps[start])) {
      while (end < steps.length && !steps[end].breakBefore && activity(steps[end])) end++;
    }
    if (end === start + 1) rows.push({ start, end });
    else {
      const group = steps.slice(start, end);
      const tools = group.filter(step => step.tool).length;
      const calls = tools === 1 ? "1 tool call" : tools + " tool calls";
      rows.push({
        start, end,
        label: !tools ? "Thinking" : tools === group.length ? calls : "Thinking · " + calls,
        running: group.some(step => step.running),
        failed: group.some(step => step.failed || step.exit),
      });
    }
    start = end;
  }
  return rows;
}

// Text becomes commentary only once more work follows it. The trailing text
// stays in the reply, including while it streams and when the work is folded.
function addActivity(turn: MutableTurn, step: MutableStep): void {
  if (turn.pendingText !== undefined) {
    for (const block of turn.blocks.splice(turn.pendingText)) {
      if (block.p?.trim()) turn.steps.push({ kind: "commentary", label: block.p });
    }
    turn.pendingText = undefined;
  }
  if (turn.breakBefore) {
    step.breakBefore = true;
    turn.breakBefore = false;
  }
  turn.steps.push(step);
}

function applyLiveDeltas(
  turn: MutableTurn,
  deltas: TurnStreamDelta[],
  saved: { text: string; reasoning: string },
  stepForCall: (
    turn: MutableTurn,
    callId: string,
    name: string,
    input?: unknown,
    provider?: string,
  ) => MutableStep,
  registerFile: (path: unknown, diff?: string, produced?: boolean) => void,
): void {
  // A snapshot replays the run from its start. Consume its saved prefix
  // independently for each channel, without merging across intervening calls.
  const offset = { text: 0, reasoning: 0 };
  for (const delta of deltas) {
    if (delta.type === "text_delta" || delta.type === "reasoning_delta") {
      const kind = delta.type === "text_delta" ? "text" : "reasoning";
      const start = offset[kind];
      const prefix = saved[kind].slice(start, start + delta.text.length);
      const text = delta.text.startsWith(prefix) ? delta.text.slice(prefix.length) : delta.text;
      offset[kind] += delta.text.length;
      if (!text) continue;
      if (kind === "text") {
        const last = turn.blocks.at(-1);
        if (turn.pendingText !== undefined && last?.p !== undefined) last.p += text;
        else {
          turn.pendingText = turn.blocks.length;
          turn.blocks.push({ p: text });
        }
      } else {
        const last = turn.steps.at(-1);
        if (last?.kind === "think" && turn.pendingText === undefined && !turn.breakBefore) {
          last.output = (last.output ?? "") + text;
        } else addActivity(turn, { kind: "think", label: "Reasoning", output: text });
      }
    } else if (delta.type === "tool_call_start") {
      const step = stepForCall(turn, delta.callId, delta.toolName, delta.input, delta.toolProvider);
      step.detail = delta.mediation;
    } else if (delta.type === "tool_call_end") {
      const step = stepForCall(turn, delta.callId, delta.toolName, undefined, delta.toolProvider);
      applyToolResult(step, delta.result, registerFile);
    } else if (delta.type === "usage") {
      turn.usage = { ...delta.usage };
    } else if (delta.type === "compaction") {
      turn.steps.push({ kind: "compaction", label: "Context compacted by harness" });
    } else if (delta.type === "finish") {
      if (delta.usage) turn.usage = { ...delta.usage };
      if (delta.outcome === "cancelled") turn.stopped = true;
      if (delta.outcome === "failed") turn.failed = delta.error || delta.errorCode || "Run failed";
      turn.live = false;
      turn.queued = false;
    }
  }
}

function interruptionFor(message: Message): TranscriptInterruption | undefined {
  if (message.role !== "user" || message.kind !== "internal" || !message.untrusted) return;
  const event = message.interruption;
  if (event?.source) return event;
  // Queued automations have no interruption metadata. Identify the sender
  // before interpreting any prompt text as a legacy job notification.
  if (message.caller === "plugin:windline-automations") {
    return {
      ...event,
      source: { kind: "automation" },
      title: event?.title ? `Automation · ${event.title}` : "Automation",
      content: event?.content ?? message.parts.filter(p => p.type === "text").map(p => p.text).join("\n\n"),
    };
  }
  return event ?? legacyInterruption(message);
}

// Agent uses UUIDs for both the child session and its run.
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const childNotice = new RegExp(`^Subagent (${uuid}) \\(run (${uuid})\\) (completed\\.\\n|failed\\. )([\\s\\S]+)$`);

// Older agents only persisted the model-facing text of background completions.
function legacyInterruption(message: Message): AgentInterruption | undefined {
  if (message.parts.length !== 1) return;
  const part = message.parts[0];
  if (part.type !== "text") return;
  const child = childNotice.exec(part.text);
  if (child) {
    const [, sessionId, id, outcome, output] = child;
    const failed = outcome.startsWith("failed");
    return {
      title: failed ? "Subagent failed" : "Subagent completed", content: output,
      level: failed ? "error" : "success", source: { kind: "subagent", sessionId, runId: id },
    };
  }
  const match = /^Background (\S+) job ([A-Za-z0-9_-]{1,128}) finished \((exited|timed_out|lost|killed|exit code (-?\d+))\)\.$/.exec(part.text);
  if (!match) return;
  const [, tool, id, status, code] = match;
  const exitCode = code === undefined ? undefined : Number(code);
  const outcome = status === "exited" || code !== undefined
    ? (exitCode ? "failed" : "finished") : status.replace("_", " ");
  return {
    title: `${tool[0].toUpperCase() + tool.slice(1)} job ${outcome}`, content: part.text,
    level: outcome !== "finished" ? "error" : exitCode === 0 ? "success" : "info",
    source: { kind: "job", jobId: id, exitCode },
  };
}

function appendNotice(turn: MutableTurn, level: "info" | "warn" | "error", text: string): void {
  const label = level === "warn" ? "Warning" : level === "error" ? "Error" : "Notice";
  turn.pendingText = undefined;
  turn.breakBefore = true;
  turn.blocks.push({ p: "> **" + label + ":** " + text });
}

function applyToolResult(
  step: MutableStep,
  result: ToolResult,
  registerFile: (path: unknown, diff?: string, produced?: boolean) => void,
): void {
  step.resultSeen = true;
  if (result.cancelled) step.detail = "Cancelled";
  else if (result.isError || result.errorCode) {
    step.detail = result.errorCode ?? "Failed";
    step.failed = true;
  }
  const output = result.content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "resource") return part.text ?? "Resource: " + part.uri;
      return "[Image result: " + part.mimeType + "]";
    })
    .filter(Boolean)
    .join("\n");
  if (step.toolName === "tool_search" && isRecord(step.input) && typeof step.input.query === "string") {
    step.output = ["Query: " + step.input.query, toolSearchMatches(output)].filter(Boolean).join("\n\n");
    return;
  }
  step.output = [commandText(step.input, step.toolName), output].filter(Boolean).join("\n\n");
  const exit = findExitCode(output);
  if (exit !== undefined) step.exit = exit;
  const diff = extractChangedFiles(output, registerFile);
  if (diff) step.diff = diffLabel(diff);
}

// Live results include schemas. History keeps just the names and truncation flag.
function toolSearchMatches(output: string): string {
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    return output; // Search errors are plain text.
  }
  if (!isRecord(result) || !Array.isArray(result.tools) || typeof result.truncated !== "boolean") return output;
  const names: string[] = [];
  for (const tool of result.tools) {
    if (!isRecord(tool) || typeof tool.name !== "string") return output;
    names.push(tool.name);
  }
  if (result.truncated) names.push("More matches omitted.");
  return names.join("\n") || "No matching tools.";
}

function commandText(input: unknown, name = ""): string {
  if (!isRecord(input)) {
    return typeof input === "string" && /(exec|command|shell|terminal|run)/.test(normalizeToolName(name))
      ? "Command: " + input
      : "";
  }
  for (const key of ["command", "cmd", "script"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return "Command: " + value;
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      return "Command: " + value.join(" ");
    }
  }
  if (Array.isArray(input.argv) && input.argv.every((item) => typeof item === "string")) {
    return "Command: " + input.argv.join(" ");
  }
  return "";
}

function toolLabel(name: string): string {
  const normalized = normalizeToolName(name).replace(/[^a-z0-9]+/g, "_");
  if (normalized === "tool_search") return "Search tools";
  if (normalized === "attach") return "Attach files";
  if (/(exec|command|shell|terminal|run)/.test(normalized)) return "Run command";
  if (/(patch|edit|write|create|delete|file_change)/.test(normalized)) return "Edit files";
  if (/(read|open|cat)/.test(normalized)) return "Read file";
  if (/(search|grep|find)/.test(normalized)) return "Search";
  return name.replace(/[_-]+/g, " ") || "Tool";
}

function toolKind(name: string, input: unknown): string {
  const normalized = normalizeToolName(name);
  if (/(exec|command|shell|terminal|run)/.test(normalized) || commandText(input, name)) return "run";
  if (/(patch|edit|write|create|delete|file_change)/.test(normalized)) return "edit";
  if (/(search|grep|find)/.test(normalized)) return "search";
  if (/(read|open|cat)/.test(normalized)) return "read";
  return "tool";
}

function collectInputFiles(input: unknown, add: (path: unknown, diff?: string, produced?: boolean) => void): { add: number; del: number } | undefined {
  let visited = 0;
  const totals = { add: 0, del: 0 };
  let found = false;
  const walk = (value: unknown, depth: number): void => {
    if (depth > 6 || visited++ > 300) return;
    if (typeof value === "string") {
      const change = extractChangedFiles(value, add) || (() => {
        const lines = parseDiffLines(value);
        return lines ? countChanges(lines) : undefined;
      })();
      if (change) {
        totals.add += change.add;
        totals.del += change.del;
        found ||= change.add + change.del > 0;
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value) walk(child, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    const path = firstPath(value);
    const diff =
      typeof value.diff === "string" ? value.diff : typeof value.patch === "string" ? value.patch : undefined;
    if (path) add(path, diff, true);
    for (const child of Object.values(value)) walk(child, depth + 1);
  };
  walk(input, 0);
  return found ? totals : undefined;
}

function firstPath(value: unknown, depth = 0): string | undefined {
  if (depth > 6) return undefined;
  if (Array.isArray(value)) {
    for (const child of value) {
      const path = firstPath(child, depth + 1);
      if (path) return path;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of ["path", "filePath", "file_path", "filepath", "filename", "file"]) {
    if (typeof value[key] === "string" && safePath(value[key])) return value[key] as string;
  }
  for (const child of Object.values(value)) {
    const path = firstPath(child, depth + 1);
    if (path) return path;
  }
  return undefined;
}

function collectMarkdownReferences(text: string, add: (path: unknown) => void): void {
  const references = /\[\[([^\]\r\n]+)\]\]/g;
  for (const match of text.matchAll(references)) {
    const file = fileRef(match[1].trim(), true);
    if (file) add(file.path);
  }
  for (const match of text.matchAll(/\[[^\]\r\n]*\]\(([^\s)]+)\)/g)) {
    const file = fileRef(match[1]);
    if (file) add(file.path);
  }
}

function extractChangedFiles(text: string, add: (path: unknown, diff?: string, produced?: boolean) => void): { add: number; del: number } | undefined {
  const patchHeaders = [...text.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/gm)];
  for (let index = 0; index < patchHeaders.length; index++) {
    const match = patchHeaders[index];
    const start = (match.index ?? 0) + match[0].length;
    const end = patchHeaders[index + 1]?.index ?? text.length;
    add(match[1], text.slice(start, end), true);
  }

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const header =
      /^(?:added|created|deleted|modified|updated|changed|create|delete|modify|update):\s*(.+?)\s*$/i.exec(
        lines[index],
      );
    if (!header) continue;
    const path = header[1].replace(/^["']|["']$/g, "");
    let end = index + 1;
    while (
      end < lines.length &&
      !/^(?:added|created|deleted|modified|updated|changed|create|delete|modify|update):\s*/i.test(lines[end])
    )
      end++;
    add(path, lines.slice(index + 1, end).join("\n"), true);
  }

  for (let index = 0; index < lines.length; index++) {
    const plus = /^\+\+\+\s+(?:[ab]\/)?(.+?)\s*$/.exec(lines[index]);
    if (!plus) continue;
    let path = plus[1];
    if (path === "/dev/null") {
      const minus = index > 0 ? /^---\s+(?:[ab]\/)?(.+?)\s*$/.exec(lines[index - 1]) : null;
      if (!minus || minus[1] === "/dev/null") continue;
      path = minus[1];
    }
    let start = index;
    while (
      start > 0 &&
      !/^diff --git /.test(lines[start - 1]) &&
      !/^\*\*\* (?:Add|Update|Delete) File:/.test(lines[start - 1])
    )
      start--;
    let end = index + 1;
    while (
      end < lines.length &&
      !/^diff --git /.test(lines[end]) &&
      !/^\*\*\* (?:Add|Update|Delete) File:/.test(lines[end])
    )
      end++;
    add(path, lines.slice(start, end).join("\n"), true);
  }
  return outputDiffSummary(text);
}

const parsedDiffs = new Map<string, DiffLine[]>();
function parseDiffLines(diff: string): DiffLine[] | undefined {
  const cached = parsedDiffs.get(diff);
  if (cached) {
    parsedDiffs.delete(diff);
    parsedDiffs.set(diff, cached);
    return cached;
  }
  if (!diff || !/^(?:diff --git |--- |\+\+\+ |@@|\*\*\* |[+-])/m.test(diff)) return undefined;
  const output: DiffLine[] = [];
  let inPatch = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      inPatch = true;
      continue;
    }
    if (
      line.startsWith("*** Begin Patch") ||
      line.startsWith("*** End Patch") ||
      line.startsWith("*** Add File:") ||
      line.startsWith("*** Update File:") ||
      line.startsWith("*** Delete File:")
    ) {
      inPatch = true;
      continue;
    }
    if (
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("\\ No newline")
    )
      continue;
    if (line.startsWith("+")) {
      output.push(["+", line.slice(1)]);
      inPatch = true;
    } else if (line.startsWith("-")) {
      output.push(["-", line.slice(1)]);
      inPatch = true;
    } else if (line.startsWith(" ") && inPatch) {
      output.push(["", line.slice(1)]);
    } else if (inPatch && line === "") {
      output.push(["", ""]);
    }
  }
  if (!output.length) return undefined;
  // Repeated live transcript mapping sees the same immutable tool inputs. Keep a small LRU so
  // those maps can reuse parsed line rows without retaining an unbounded session history.
  if (diff.length <= 100_000) {
    parsedDiffs.set(diff, output);
    if (parsedDiffs.size > 24) parsedDiffs.delete(parsedDiffs.keys().next().value!);
  }
  return output;
}

function countChanges(lines: DiffLine[]): { add: number; del: number } {
  let add = 0, del = 0;
  for (const [kind] of lines) {
    if (kind === "+") add++;
    else if (kind === "-") del++;
  }
  return { add, del };
}

function outputDiffSummary(value: string): { add: number; del: number } | undefined {
  if (!/^(?:diff --git |--- |\+\+\+ |@@|\*\*\* )/m.test(value)) return undefined;
  const lines = parseDiffLines(value);
  if (!lines) return undefined;
  const result = countChanges(lines);
  return result.add + result.del ? result : undefined;
}

function diffLabel(change: { add: number; del: number }): string {
  return (
    (change.add ? "+" + change.add : "") +
    (change.add && change.del ? " " : "") +
    (change.del ? "−" + change.del : "")
  );
}

function language(path: string): string {
  const extension = /\.([^.\/]+)$/.exec(path)?.[1]?.toLowerCase();
  const known: Record<string, string> = {
    cjs: "JavaScript",
    css: "CSS",
    go: "Go",
    htm: "HTML",
    html: "HTML",
    java: "Java",
    js: "JavaScript",
    json: "JSON",
    jsx: "JavaScript",
    md: "Markdown",
    mjs: "JavaScript",
    py: "Python",
    rb: "Ruby",
    rs: "Rust",
    sh: "Shell",
    sql: "SQL",
    toml: "TOML",
    ts: "TypeScript",
    tsx: "TypeScript",
    xml: "XML",
    yaml: "YAML",
    yml: "YAML",
  };
  return extension ? (known[extension] ?? extension.toUpperCase()) : "Text";
}

function normalizeToolName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function findExitCode(output: string): number | undefined {
  const match = /(?:exit(?:ed)?(?:\s+code)?|code)\s*[:=]?\s*(-?\d+)/i.exec(output);
  return match ? Number(match[1]) : undefined;
}

function elapsed(duration: number): string {
  const seconds = Math.floor(duration / 1000);
  if (seconds < 60) return seconds + "s";
  return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}

function time(value: string): number {
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const browserTranscript = { map, workRows, markdown, markdownStable, markdownStream };

declare global {
  interface Window {
    Transcript: typeof browserTranscript;
  }
}

if (typeof window !== "undefined") window.Transcript = browserTranscript;
