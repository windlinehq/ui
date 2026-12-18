import type {
  InferenceRunOptions,
  InferenceRunRequest,
  InferenceRunResult,
  InferenceScopeProvider,
  ModelInfo,
  PluginDefinition,
  TokenUsage,
} from "@windline/sdk";

export const inferenceProvider = "windline-test-inference";
export const inferenceModel = "project-inspector";

const model: ModelInfo = {
  provider: inferenceProvider,
  id: inferenceModel,
  label: "Project Inspector",
  contextWindow: 32_000,
  maxOutputTokens: 2_048,
  supportsTools: true,
  supportsStreaming: true,
  supportsStructuredOutput: true,
  supportsImages: true,
  supportsFast: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
};

const hiddenModels: ModelInfo[] = [
  { ...model, id: "auto-review", label: "Auto Review", metadata: { visibility: "hide" } },
  { ...model, id: "reserve", label: "Reserve", metadata: { visibility: "hide" } },
];

const reasoning = [
  "I’ll trace the starter project from `README.md` into the TypeScript entry point. ",
  "Then I’ll suggest a short inspection path and the first checks to run.",
];

const answer = [
  "## A good first pass\n\n",
  "Start with `README.md` for the project’s intent, then follow imports from [[src/index.ts]]. ",
  "The workspace is a small TypeScript service, so the package scripts and tests are the quickest way to find its current boundaries.\n\n",
  "I’d inspect it in this order:\n\n",
  "1. Read the entry point and note the modules it calls.\n2. Check the package scripts and test layout.\n3. Run the existing checks before changing behavior.\n\n",
  "```sh\nbun test\nbun run typecheck\n```\n\n",
  "Then make one small change at a time and use the tests to confirm the expected behavior.",
];

function pause(milliseconds: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve(true);
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function usageFor(request: InferenceRunRequest, text: string, thoughts: string): TokenUsage {
  const input =
    request.handoff?.entries.reduce(
      (total, entry) =>
        total + entry.parts.reduce((count, part) => count + (part.type === "text" ? part.text.length : 0), 0),
      0,
    ) ??
    request.messages?.reduce(
      (total, message) =>
        total + message.parts.reduce((count, part) => count + (part.type === "text" ? part.text.length : 0), 0),
      0,
    ) ??
    0;
  return {
    inputTokens: Math.max(1, Math.ceil(input / 4)),
    outputTokens: Math.ceil(text.length / 4),
    reasoningTokens: Math.ceil(thoughts.length / 4),
    // The active turn can have a different capacity from the catalog.
    contextWindow: 28_000,
    contextTokens: Math.max(1, Math.ceil((input + text.length + thoughts.length) / 4)),
  };
}

async function run(
  _call: Parameters<InferenceScopeProvider["run"]>[0],
  request: InferenceRunRequest,
  options?: InferenceRunOptions,
): Promise<InferenceRunResult> {
  if (request.model !== inferenceModel) {
    return {
      reason: "error",
      text: "",
      error: { code: "model_not_found", message: "The requested fixture model was not found.", retryable: false },
    };
  }

  let streamedReasoning = "";
  let streamedText = "";
  const events: NonNullable<InferenceRunOptions["onEvent"]> = options?.onEvent ?? (() => {});
  const signal = options?.signal;

  for (const chunk of reasoning) {
    if (!(await pause(350, signal)))
      return { reason: "cancelled", text: streamedText, reasoning: streamedReasoning };
    streamedReasoning += chunk;
    events({ type: "reasoning_delta", text: chunk });
  }

  for (const chunk of answer) {
    if (!(await pause(350, signal)))
      return { reason: "cancelled", text: streamedText, reasoning: streamedReasoning };
    streamedText += chunk;
    events({ type: "text_delta", text: chunk });
  }

  const usage = usageFor(request, streamedText, streamedReasoning);
  events({ type: "usage", usage });
  return {
    reason: "stop",
    text: streamedText,
    reasoning: streamedReasoning,
    effortUsed: request.effort ?? "medium",
    usage,
  };
}

const inference: InferenceScopeProvider = {
  async listModels() {
    return [model, ...hiddenModels];
  },
  async getCapabilities() {
    return {
      provider: inferenceProvider,
      label: "Windline fixture inference",
      supportsStreaming: true,
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsImages: true,
      canDisableNativeTools: true,
      nativeToolsDisabled: true,
      unmediatedNativeTools: [],
      triggersOwnCompaction: false,
      exposesCompactionBoundary: false,
    };
  },
  run,
};

export default {
  init() {},
  scopes: { "inference@1": inference },
} satisfies PluginDefinition;
