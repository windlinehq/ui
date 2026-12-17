import type { AgentScope, Message } from "@windline/sdk";

// Earlier agent@1 releases only understand afterSeq. Detect that once per
// loaded provider, then scan forward in bounded pages on those installations.
export function historyReader() {
  let supportsBefore: boolean | undefined;
  return async (
    read: AgentScope["getSessionMessages"],
    sessionId: string,
    delegation: string,
    beforeSeq = Number.MAX_SAFE_INTEGER,
    limit = 50,
  ): Promise<Message[]> => {
    if (supportsBefore !== false) {
      const options = { delegation, beforeSeq, limit };
      const page = await read(sessionId, options);
      if (supportsBefore === undefined && (page.length === limit || page.some((m) => m.seq >= beforeSeq))) {
        const probe = { delegation, beforeSeq: 1, limit: 1 };
        supportsBefore = !(await read(sessionId, probe)).length;
      }
      if (supportsBefore !== false) return page;
    }
    let tail: Message[] = [],
      afterSeq = 0;
    while (afterSeq < beforeSeq - 1) {
      const page = await read(sessionId, { delegation, afterSeq, limit: 500 });
      if (!page.length) break;
      const next = page[page.length - 1].seq;
      if (next <= afterSeq) throw new Error("History cursor did not advance");
      tail = tail.concat(page.filter((m) => m.seq < beforeSeq)).slice(-limit);
      afterSeq = next;
      if (page.length < 500) break;
    }
    return tail;
  };
}
