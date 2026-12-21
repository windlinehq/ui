import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

test("sign-in provider stream reconciles on first ready and closes after authentication", async () => {
  const handlers = new Map<string, (event: any) => void>();
  let renders = 0;
  let providerReads = 0;
  const sources: Array<{ onmessage?: (event: { data: string }) => void; closed: boolean; close(): void }> = [];
  const provider = { name: "local", label: "Local", flow: "credentials" };
  const context = createContext({
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {
      addEventListener() {},
      wl: { render: () => renders++, go() {}, state: { route: { view: "signin" } } },
    },
    document: {
      addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
      querySelectorAll: () => [{ value: "alice", type: "text" }],
    },
    location: { href: "http://127.0.0.1:7418/#/signin", hash: "#/signin", reload() {}, assign() {} },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {} },
    EventSource: class {
      onmessage?: (event: { data: string }) => void;
      closed = false;
      constructor() { sources.push(this); }
      close() { this.closed = true; }
    },
    fetch: async (path: string) => {
      if (path === "/api/auth/session") return { ok: true, json: async () => ({ authenticated: false }) };
      if (path === "/api/auth/providers") {
        providerReads++;
        return { ok: true, json: async () => ({ providers: [provider] }) };
      }
      if (path === "/api/auth/begin") return {
        ok: true,
        json: async () => ({ attemptId: "attempt", flow: "credentials", form: { fields: [{ id: "user", type: "text", label: "User" }] } }),
      };
      if (path === "/api/auth/complete") return { ok: true, json: async () => ({ status: "authenticated", userId: "alice" }) };
      throw new Error(`Unexpected request: ${path}`);
    },
  });
  runInContext(readFileSync(new URL("../web/signin.js", import.meta.url), "utf8"), context);

  await runInContext("WindlineAuth.init()", context);
  const source = sources[0];
  source.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(providerReads).toBe(2);
  expect(renders).toBe(0);

  runInContext('WindlineAuth.sync("local", "")', context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  handlers.get("submit")?.({ target: { id: "signin-form" }, preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(source.closed).toBeTrue();
});
