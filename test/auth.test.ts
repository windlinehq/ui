import { expect, test } from "bun:test";
import { Auth } from "../src/auth";
import type { PluginContext, ScopesHandle, VerifiedToken } from "@windline/sdk";

const origin = "http://127.0.0.1:7418";
const initialChallenge = "server-only-initial-challenge";
const nextChallenge = "server-only-continuation-challenge";

function harness() {
  const logs: string[] = [];
  const live = new Map<string, { userId: string; expiresAt: number | null }>();
  let challengeNumber = 0;
  let revoked = 0;
  const form = {
    fields: [
      { id: "username", type: "text", label: "Username", required: true, autocomplete: "username" },
      { id: "password", type: "secret", label: "Password", required: true, autocomplete: "current-password" },
    ],
    submitLabel: "Sign in",
  } as const;
  const providers = {
    local: {
      describe: async () => ({ id: "localauth", label: "Local account", flow: "credentials", form }),
      beginLogin: async () => ({
        challengeId: ++challengeNumber === 1 ? initialChallenge : `challenge-${challengeNumber}`,
        flow: "credentials",
        expiresAt: Date.now() + 60_000,
      }),
      completeLogin: async ({
        challengeId,
        payload,
      }: {
        challengeId: string;
        payload: Record<string, string>;
      }) => {
        if (challengeId === initialChallenge)
          return {
            status: "continue" as const,
            challengeId: nextChallenge,
            flow: "credentials" as const,
            expiresAt: Date.now() + 60_000,
            form: {
              title: "Verify your sign-in",
              fields: [
                { id: "code", type: "secret", label: "Code", required: true, autocomplete: "one-time-code" },
              ],
              submitLabel: "Verify",
            },
          };
        if (challengeId === nextChallenge && payload.code === "001234") return login();
        throw new Error("Login failed.");
      },
    },
    redirect: {
      describe: async () => ({ id: "oidc", label: "Example SSO", flow: "redirect" }),
      beginLogin: async ({ redirectUri }: { redirectUri?: string }) => ({
        challengeId: "redirect-challenge-private",
        flow: "redirect",
        expiresAt: Date.now() + 60_000,
        authorizeUrl: `https://id.example.test/authorize?callback=${encodeURIComponent(redirectUri || "")}`,
      }),
      completeLogin: async ({ payload }: { payload: Record<string, string> }) =>
        payload.code === "verify"
          ? {
              status: "continue",
              challengeId: "private-step",
              flow: "credentials",
              expiresAt: Date.now() + 60_000,
              form,
            }
          : payload.code === "auth-code"
            ? login()
            : Promise.reject(new Error("failed")),
    },
    device: {
      describe: async () => ({ id: "device", label: "Device login", flow: "device_code" }),
      beginLogin: async () => ({
        challengeId: "device-private-challenge",
        flow: "device_code",
        userCode: "ABCD-1234",
        verificationUri: "https://example.test/device",
        expiresAt: Date.now() + 60_000,
      }),
      completeLogin: async () => login(),
    },
  };
  function login() {
    const token = `opaque-core-token-${crypto.randomUUID()}`;
    live.set(token, { userId: "alice", expiresAt: Date.now() + 60_000 });
    return {
      token,
      tokenId: `token-${crypto.randomUUID()}`,
      userId: "alice",
      provider: "localauth",
      externalId: "external-alice",
      authenticatedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
  }
  const scopes: ScopesHandle = {
    providers: () => Object.keys(providers),
    as: () => scopes,
    async call(_ref, providerName, method, ...args) {
      const provider = providers[providerName as keyof typeof providers] as Record<
        string,
        (...callArgs: unknown[]) => unknown
      >;
      return provider[method](...args);
    },
  };
  const tokens = {
    mint: () => {
      throw new Error("not used");
    },
    verify(token: string): VerifiedToken {
      const value = live.get(token);
      if (!value || (value.expiresAt !== null && value.expiresAt <= Date.now()))
        throw new Error("revoked or expired");
      return { tokenId: "verified-token", ...value };
    },
    revoke() {
      revoked++;
      return true;
    },
    revokeProviderTokens() {
      return 0;
    },
    signDelegation() {
      throw new Error("not used");
    },
    verifyDelegation() {
      throw new Error("not used");
    },
    revokeDelegation() {
      return false;
    },
  };
  const context = {
    name: "ui",
    log: (message: string) => logs.push(message),
    dataDir: "/tmp",
    missingWantedScopes: [],
    config: {},
    scopes,
    tokens,
  } as unknown as PluginContext;
  return {
    auth: new Auth(context),
    logs,
    tokens,
    live,
    get revoked() {
      return revoked;
    },
  };
}

function post(path: string, body: unknown, cookie?: string, requestOrigin = origin) {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: {
      Origin: requestOrigin,
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

function cookieFrom(response: Response, name = "wl_session"): string {
  const value = response.headers.get("set-cookie") || "";
  const match = value.match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
  if (!match) throw new Error(`Missing ${name} cookie`);
  return `${name}=${match[1]}`;
}

test("discovery exposes only validated provider descriptions", async () => {
  const { auth } = harness();
  const response = await auth.handle(new Request(`${origin}/api/auth/providers`));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.providers.map((provider: { name: string }) => provider.name)).toEqual([
    "local",
    "redirect",
    "device",
  ]);
  expect(JSON.stringify(body)).not.toContain("challenge");
});

test("credential challenges stay server-side through a provider continuation and cookie session", async () => {
  const { auth, live } = harness();
  const start = await auth.handle(post("/api/auth/begin", { provider: "local", returnTo: "#/s/session-7" }));
  expect(start.status).toBe(200);
  const initial = await start.json();
  expect(initial).not.toHaveProperty("challengeId");
  expect(JSON.stringify(initial)).not.toContain(initialChallenge);

  const first = await auth.handle(
    post(
      "/api/auth/complete",
      { attemptId: initial.attemptId, payload: { username: "alice", password: "correct horse" } },
      cookieFrom(start, "wl_auth_visitor"),
    ),
  );
  expect(first.status).toBe(200);
  const continuation = await first.json();
  expect(continuation.status).toBe("continue");
  expect(continuation.form.fields[0].id).toBe("code");
  expect(JSON.stringify(continuation)).not.toContain(nextChallenge);

  const finish = await auth.handle(
    post(
      "/api/auth/complete",
      { attemptId: initial.attemptId, payload: { code: "001234" } },
      cookieFrom(start, "wl_auth_visitor"),
    ),
  );
  expect(finish.status).toBe(200);
  const result = await finish.json();
  expect(result).toEqual({ status: "authenticated", userId: "alice", returnTo: "#/s/session-7" });
  expect(JSON.stringify(result)).not.toContain("opaque-core-token");
  const sessionCookie = cookieFrom(finish);
  expect(finish.headers.get("set-cookie")).toContain("HttpOnly");
  expect(finish.headers.get("set-cookie")).toContain("SameSite=Lax");

  expect(sessionCookie).not.toContain("opaque-core-token");
  const urlOnly = new URL("/api/auth/session", origin);
  urlOnly.searchParams.set("_wl_auth", sessionCookie.slice("wl_session=".length));
  expect(auth.verify(new Request(urlOnly))).toBeNull();
  expect(await (await auth.handle(new Request(urlOnly))).json()).toEqual({ authenticated: false });

  const verifyRequest = new Request(`${origin}/api/auth/session`, { headers: { Cookie: sessionCookie } });
  expect(auth.verify(verifyRequest)).toEqual({
    token: expect.stringContaining("opaque-core-token"),
    userId: "alice",
  });
  expect((await (await auth.handle(verifyRequest)).json()).userId).toBe("alice");

  const token = auth.verify(verifyRequest)?.token;
  if (!token) throw new Error("Expected session token");
  live.delete(token);
  expect(auth.verify(verifyRequest)).toBeNull();
  expect((await auth.handle(verifyRequest)).status).toBe(401);
});

test("failed answers stay generic and replace the consumed provider challenge", async () => {
  const { auth } = harness();
  const start = await auth.handle(post("/api/auth/begin", { provider: "local" }));
  const attempt = await start.json();
  const first = await auth.handle(
    post(
      "/api/auth/complete",
      { attemptId: attempt.attemptId, payload: { username: "alice", password: "bad" } },
      cookieFrom(start, "wl_auth_visitor"),
    ),
  );
  const continuation = await first.json();
  const failed = await auth.handle(
    post(
      "/api/auth/complete",
      { attemptId: attempt.attemptId, payload: { code: "wrong" } },
      cookieFrom(start, "wl_auth_visitor"),
    ),
  );
  const body = await failed.json();
  expect(failed.status).toBe(401);
  expect(body.error).toBe("Those details didn't work. Check them and try again.");
  expect(body.form.fields[0].id).toBe("username");
  expect(body).not.toHaveProperty("challengeId");
  expect(JSON.stringify(body)).not.toContain(nextChallenge);
  expect(continuation).not.toHaveProperty("challengeId");
});

test("redirect callback receives provider parameters and returns with an HttpOnly session", async () => {
  const { auth } = harness();
  const started = await auth.handle(post("/api/auth/begin", { provider: "redirect", returnTo: "#/new" }));
  const begin = await started.json();
  expect(begin.flow).toBe("redirect");
  expect(new URL(begin.authorizeUrl).searchParams.get("callback")).toContain("/api/auth/callback");
  expect(JSON.stringify(begin)).not.toContain("redirect-challenge-private");
  const forwarded = await auth.handle(
    new Request(`${origin}/api/auth/callback?a=${begin.attemptId}&code=auth-code&state=provider-state`),
  );
  expect(forwarded.headers.get("set-cookie")).toBeNull();
  expect(forwarded.headers.get("location")).toBe(`${origin}/#/signin?error=1`);

  const callback = await auth.handle(
    new Request(`${origin}/api/auth/callback?a=${begin.attemptId}&code=auth-code&state=provider-state`, {
      headers: { cookie: cookieFrom(started, "wl_auth_visitor") },
    }),
  );
  expect(callback.status).toBe(303);
  expect(callback.headers.get("location")).toBe(`${origin}/#/new`);
  expect(callback.headers.get("set-cookie")).toContain("HttpOnly");
});

test("device polling completes without returning provider challenges", async () => {
  const { auth } = harness();
  const started = await auth.handle(post("/api/auth/begin", { provider: "device" }));
  const begin = await started.json();
  expect(begin.userCode).toBe("ABCD-1234");
  expect(begin).not.toHaveProperty("challengeId");
  const poll = await auth.handle(
    post("/api/auth/device/poll", { attemptId: begin.attemptId }, cookieFrom(started, "wl_auth_visitor")),
  );
  const result = await poll.json();
  expect(result.status).toBe("authenticated");
  expect(poll.headers.get("set-cookie")).toContain("HttpOnly");
});

test("POST routes reject cross-origin callers and logout clears the session cookie", async () => {
  const state = harness();
  const { auth } = state;
  expect(
    (await auth.handle(post("/api/auth/begin", { provider: "local" }, undefined, "https://attacker.example")))
      .status,
  ).toBe(403);

  const started = await auth.handle(post("/api/auth/begin", { provider: "redirect" }));
  const begin = await started.json();
  const callback = await auth.handle(
    new Request(`${origin}/api/auth/callback?a=${begin.attemptId}&code=auth-code`, {
      headers: { cookie: cookieFrom(started, "wl_auth_visitor") },
    }),
  );
  const cookie = cookieFrom(callback);
  const logout = await auth.handle(post("/api/auth/logout", {}, cookie));
  expect(logout.status).toBe(200);
  expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(
    (await auth.handle(new Request(`${origin}/api/auth/session`, { headers: { Cookie: cookie } }))).status,
  ).toBe(401);
  expect(state.revoked).toBe(1);
});

test("per-browser begin limits bound repeated challenge creation", async () => {
  const { auth } = harness();
  let visitor: string | undefined;
  for (let index = 0; index < 20; index++) {
    const response = await auth.handle(post("/api/auth/begin", { provider: "local" }, visitor));
    expect(response.status).toBe(200);
    visitor ||= cookieFrom(response, "wl_auth_visitor");
  }
  const limited = await auth.handle(post("/api/auth/begin", { provider: "local" }, visitor));
  expect(limited.status).toBe(429);
});

test("redirect providers may ask for another form in the starting browser", async () => {
  const { auth } = harness();
  const start = await auth.handle(post("/api/auth/begin", { provider: "redirect" }));
  const { attemptId } = await start.json();
  const cookie = cookieFrom(start, "wl_auth_visitor");
  const callback = await auth.handle(
    new Request(`${origin}/api/auth/callback?a=${attemptId}&code=verify`, { headers: { cookie } }),
  );
  expect(callback.headers.get("location")).toBe(`${origin}/#/signin/redirect?resume=${attemptId}`);
  const body = { attemptId, provider: "redirect" };
  expect((await auth.handle(post("/api/auth/resume", body))).status).toBe(410);
  const step = await (await auth.handle(post("/api/auth/resume", body, cookie))).json();
  expect(step.flow).toBe("credentials");
  expect(JSON.stringify(step)).not.toContain("private-step");
});

test("logout reports revocation failure without logging the token or retaining the session", async () => {
  const { auth, tokens, logs } = harness();
  const start = await auth.handle(post("/api/auth/begin", { provider: "device" }));
  const { attemptId } = await start.json();
  const login = await auth.handle(
    post("/api/auth/device/poll", { attemptId }, cookieFrom(start, "wl_auth_visitor")),
  );
  const cookie = cookieFrom(login);
  tokens.revoke = () => { throw new Error("private token details"); };
  const logout = await auth.handle(post("/api/auth/logout", {}, cookie));
  expect(logout.status).toBe(200);
  expect(logs).toEqual(["Token revocation failed. The browser session was removed."]);
  expect((await auth.handle(new Request(origin + "/api/auth/session", { headers: { Cookie: cookie } }))).status).toBe(401);
});
