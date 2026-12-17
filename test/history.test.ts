import { test, expect } from "bun:test";
import { historyReader } from "../src/history";
import type { AgentScope, Message } from "@windline/sdk";

for (const modern of [false, true])
  test("tail history with " + (modern ? "both cursors" : "only the forward cursor"), async () => {
    const messages = Array.from({ length: 1052 }, (_, i) => ({ seq: i + 1 }) as Message);
    const read: AgentScope["getSessionMessages"] = async (_, opts) => {
      const { beforeSeq } = opts as { beforeSeq?: number };
      if (modern && beforeSeq) return messages.filter((m) => m.seq < beforeSeq).slice(-opts.limit!);
      return messages.filter((m) => m.seq > (opts.afterSeq ?? 0)).slice(0, opts.limit);
    };
    const history = historyReader();
    const latest = await history(read, "s", "proof");
    expect(latest[0].seq).toEqual(1003);
    const previous = await history(read, "s", "proof", latest[0].seq);
    expect(previous[0].seq).toEqual(953);
    expect(await history(read, "s", "proof", 1)).toEqual([]);
  });
