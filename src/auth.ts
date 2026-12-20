import { pluginMetadata } from "./plugin-metadata";
import { warn } from "./log";
import { getAuthForm, isAuthFormPayload } from "@windline/sdk";
import type {
  AuthForm,
  AuthProviderInfo,
  BeginLoginResult,
  CompleteLoginResult,
  LoginContinuation,
  LoginResult,
  PluginContext,
  ScopesHandle,
} from "@windline/sdk";

const AUTH_REF = "auth@1";
const SESSION_COOKIE = "wl_session";
const VISITOR_COOKIE = "wl_auth_visitor";
const ATTEMPT_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 2_048;
const MAX_SESSIONS = 10_000;
const MAX_VISITORS = 4_096;
const MAX_BODY_BYTES = 32 * 1024;
const RATE_WINDOW_MS = 15 * 60_000;
const RATE_TTL_MS = 24 * 60 * 60_000;
const PRUNE_INTERVAL_MS = 30_000;
const MAX_BEGINS = 20;
const MAX_COMPLETIONS = 30;
const MAX_POLLS_PER_MINUTE = 30;
const GENERIC_ERROR = "Those details didn't work. Check them and try again.";

type PublicFlow = "credentials" | "redirect" | "device_code" | string;

interface ProviderEntry {
  name: string;
  info: AuthProviderInfo;
  form?: AuthForm;
}

interface Attempt {
  visitorId: string;
  id: string;
  provider: string;
  label: string;
  info: AuthProviderInfo;
  handle: ScopesHandle;
  step: BeginLoginResult | LoginContinuation;
  form?: AuthForm;
  returnTo: string;
  createdAt: number;
  busy: boolean;
  lastPollAt: number;
}

interface BrowserSession {
  token: string;
  userId: string;
  expiresAt: number | null;
}

interface RateBucket {
  startedAt: number;
  begins: number;
  completions: number;
  pollsStartedAt: number;
  polls: number;
  touchedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function text(value: unknown, max = 512): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function opaqueId(): string {
  return crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
}

function sanitizeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length > 2_048 || !value.startsWith("#/")) return "#/new";
  if (value.startsWith("//") || /[\r\n]/.test(value)) return "#/new";
  return value;
}

function safeHttpUrl(value: unknown, allowLoopbackHttp = true): string | null {
  if (!text(value, 4_096)) return null;
  try {
    const url = new URL(value);
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (
      url.username ||
      url.password ||
      (url.protocol !== "https:" && !(allowLoopbackHttp && url.protocol === "http:" && loopback))
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function publicForm(form: AuthForm | undefined): AuthForm | undefined {
  if (!form) return undefined;
  return {
    ...(form.title ? { title: form.title } : {}),
    ...(form.description ? { description: form.description } : {}),
    ...(form.submitLabel ? { submitLabel: form.submitLabel } : {}),
    fields: form.fields.map((field) => ({
      id: field.id,
      type: field.type,
      label: field.label,
      ...(field.description ? { description: field.description } : {}),
      ...(field.required !== undefined ? { required: field.required } : {}),
      ...("autocomplete" in field && field.autocomplete ? { autocomplete: field.autocomplete } : {}),
      ...(field.type === "select"
        ? { options: field.options.map((option) => ({ value: option.value, label: option.label })) }
        : {}),
    })) as AuthForm["fields"],
  };
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  const len = header.length;
  const nameLen = name.length;
  let start = 0;
  while (start < len) {
    let end = header.indexOf(";", start);
    if (end === -1) end = len;
    const eq = header.indexOf("=", start);
    if (eq !== -1 && eq < end) {
      let ns = start;
      while (ns < eq && header.charCodeAt(ns) <= 32) ns++;
      let ne = eq;
      while (ne > ns && header.charCodeAt(ne - 1) <= 32) ne--;
      if (ne - ns === nameLen && header.startsWith(name, ns)) {
        let vs = eq + 1;
        while (vs < end && header.charCodeAt(vs) <= 32) vs++;
        let ve = end;
        while (ve > vs && header.charCodeAt(ve - 1) <= 32) ve--;
        const raw = header.slice(vs, ve);
        try {
          return raw.includes("%") ? decodeURIComponent(raw) : raw;
        } catch {
          return null;
        }
      }
    }
    start = end + 1;
  }
  return null;
}

function json(payload: unknown, status = 200, headers: HeadersInit = {}): Response {
  const out = new Headers(headers);
  out.set("content-type", "application/json; charset=utf-8");
  out.set("cache-control", "no-store");
  out.set("x-content-type-options", "nosniff");
  out.set("referrer-policy", "no-referrer");
  return new Response(JSON.stringify(payload), { status, headers: out });
}

function errorJson(message: string, status: number, headers: HeadersInit = {}): Response {
  return json({ error: message }, status, headers);
}

function setCookie(id: string, req: Request, maxAgeSeconds?: number): string {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAgeSeconds === undefined ? "" : `; Max-Age=${Math.max(0, maxAgeSeconds)}`}`;
}

function clearCookie(req: Request): string {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function appendCookie(headers: Headers, cookie: string): void {
  headers.append("set-cookie", cookie);
}

async function readLimitedBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(joined);
  } catch {
    return "";
  }
}

export class Auth {
  private readonly attempts = new Map<string, Attempt>();
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly rates = new Map<string, RateBucket>();
  private lastFullPruneAt = 0;
  private ratesMonotonic = true;
  private lastRateTouchAt = -Infinity;
  private closed = false;

  constructor(private readonly ctx: PluginContext) {}

  sessionId(req: Request): string | null {
    return cookieValue(req, SESSION_COOKIE);
  }

  /** Verify an already-extracted session ID and expected token without re-parsing cookies. */
  verifySession(id: string, expectedToken: string): boolean {
    if (this.closed) return false;
    const session = this.sessions.get(id);
    if (!session || session.token !== expectedToken) return false;
    const now = Date.now();
    if (session.expiresAt !== null && session.expiresAt <= now) {
      this.sessions.delete(id);
      return false;
    }
    try {
      const verified = this.ctx.tokens.verify(session.token);
      if (
        verified.userId !== session.userId ||
        (verified.expiresAt !== null && verified.expiresAt <= now)
      ) {
        this.sessions.delete(id);
        return false;
      }
      return true;
    } catch {
      this.sessions.delete(id);
      return false;
    }
  }

  /** Resolve the signed-in Windline identity and verify revocation/expiry on every call. */
  verify(req: Request): { token: string; userId: string } | null {
    if (this.closed) return null;
    const id = cookieValue(req, SESSION_COOKIE);
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session || (session.expiresAt !== null && session.expiresAt <= Date.now())) {
      this.sessions.delete(id);
      return null;
    }
    try {
      const verified = this.ctx.tokens.verify(session.token);
      if (
        verified.userId !== session.userId ||
        (verified.expiresAt !== null && verified.expiresAt <= Date.now())
      ) {
        this.sessions.delete(id);
        return null;
      }
      return { token: session.token, userId: session.userId };
    } catch {
      this.sessions.delete(id);
      return null;
    }
  }

  async handle(req: Request): Promise<Response> {
    try {
      if (this.closed) return errorJson("Authentication is unavailable.", 503);
      const url = new URL(req.url);
      if (!url.pathname.startsWith("/api/auth/")) return errorJson("Not found.", 404);
      this.prune();

      if (req.method === "GET" && url.pathname === "/api/auth/callback") return await this.callback(req, url);
      if (req.method === "GET" && url.pathname === "/api/auth/providers") return await this.providers();
      if (req.method === "GET" && url.pathname === "/api/auth/session") {
        const identity = this.verify(req);
        if (identity) return json({ authenticated: true, userId: identity.userId });
        const headers = new Headers();
        if (!cookieValue(req, SESSION_COOKIE)) return json({ authenticated: false });
        appendCookie(headers, clearCookie(req));
        return errorJson("Not signed in.", 401, headers);
      }
      if (req.method !== "POST") return errorJson("Not found.", 404);
      if (!this.validOrigin(req)) return errorJson("Invalid request origin.", 403);
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") || ""))
        return errorJson("Expected JSON.", 415);
      const raw = await readLimitedBody(req);
      if (raw === null) return errorJson("Request is too large.", 413);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return errorJson("Invalid request.", 400);
      }
      if (!isRecord(body)) return errorJson("Invalid request.", 400);

      const visitor = this.visitor(req);
      const headers = new Headers();
      if (!visitor.existing) appendCookie(headers, this.visitorCookie(visitor.id, req));
      const rateResponse = this.rateLimit(visitor.bucket, url.pathname, headers);
      if (rateResponse) return rateResponse;

      if (url.pathname === "/api/auth/resume") {
        const attempt = this.currentAttempt(req, body.attemptId);
        if (!attempt || attempt.provider !== body.provider || attempt.step.status !== "continue")
          return errorJson("Sign-in expired. Start again.", 410, headers);
        return json({ attemptId: attempt.id, ...this.publicStep(attempt) }, 200, headers);
      }
      if (url.pathname === "/api/auth/begin") return await this.begin(body, req, headers, visitor.id);
      if (url.pathname === "/api/auth/complete") return await this.complete(body, req, headers);
      if (url.pathname === "/api/auth/device/poll") return await this.poll(body, req, headers);
      if (url.pathname === "/api/auth/logout") return await this.logout(req, headers);
      return errorJson("Not found.", 404, headers);
    } catch {
      return errorJson("Authentication request failed.", 500);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.attempts.clear();
    for (const [id, session] of this.sessions) {
      this.revoke(session.token);
      this.sessions.delete(id);
    }
    this.rates.clear();
  }

  private validOrigin(req: Request): boolean {
    const origin = req.headers.get("origin");
    if (!origin) return false;
    try {
      return new URL(origin).origin === new URL(req.url).origin;
    } catch {
      return false;
    }
  }

  private async readProvider(name: string, handle: ScopesHandle): Promise<ProviderEntry | null> {
    try {
      const value = (await handle.call(AUTH_REF, name, "describe")) as AuthProviderInfo;
      if (!isRecord(value) || !text(value.id, 256) || !text(value.label, 160) || !text(value.flow, 64))
        return null;
      let form: AuthForm | undefined;
      if (value.flow === "credentials") {
        form = getAuthForm(value);
      } else if (value.flow === "redirect" || value.flow === "device_code") {
        try {
          form = getAuthForm(value);
        } catch {
          /* malformed provider form is omitted */
        }
      }
      return { name, info: value, ...(form ? { form } : {}) };
    } catch {
      return null;
    }
  }

  private async providers(): Promise<Response> {
    let names: string[];
    try {
      names = this.ctx.scopes.providers(AUTH_REF);
    } catch {
      warn(this.ctx, "Authentication provider discovery failed.");
      names = [];
    }
    const validNames = names.filter((name) => text(name, 256));
    const entries = await Promise.all(
      validNames.map((name) => this.readProvider(name, this.ctx.scopes.as(`discover-${opaqueId()}`))),
    );
    const found: Array<{ name: string; label: string; flow: PublicFlow; form?: AuthForm }> = validNames.map(
      (name, index) => {
        const entry = entries[index];
        if (!entry) return { name, label: name, flow: "unavailable" };
        if (!["credentials", "redirect", "device_code"].includes(entry.info.flow))
          return { name, label: entry.info.label, flow: "unavailable" };
        const form = entry.form ? publicForm(entry.form) : undefined;
        return { name, label: entry.info.label, flow: entry.info.flow, ...(form ? { form } : {}) };
      },
    );
    const plugins = pluginMetadata(this.ctx, found.map(item => item.name));
    return json({ providers: found, plugins });
  }

  private async begin(
    body: Record<string, unknown>,
    req: Request,
    headers: Headers,
    visitorId: string,
  ): Promise<Response> {
    if (!text(body.provider, 256)) return errorJson("Invalid sign-in method.", 400, headers);
    if (this.attempts.size >= MAX_ATTEMPTS) {
      this.pruneAll(Date.now());
      if (this.attempts.size >= MAX_ATTEMPTS) return errorJson("Sign-in is busy. Try again shortly.", 503, headers);
    }
    const id = opaqueId();
    const handle = this.ctx.scopes.as(id);
    const entry = await this.readProvider(body.provider, handle);
    if (!entry) return errorJson("This sign-in method is unavailable.", 503, headers);
    const returnTo = sanitizeReturnTo(body.returnTo);
    const callback = new URL("/api/auth/callback", req.url);
    callback.searchParams.set("a", id);
    try {
      const step = (await handle.call(AUTH_REF, entry.name, "beginLogin", {
        redirectUri: callback.toString(),
      })) as BeginLoginResult;
      if (this.closed) return errorJson("Authentication is unavailable.", 503, headers);
      if (
        !isRecord(step) ||
        !text(step.challengeId, 512) ||
        !text(step.flow, 64) ||
        !["credentials", "redirect", "device_code"].includes(step.flow) ||
        typeof step.expiresAt !== "number" ||
        !Number.isFinite(step.expiresAt) ||
        step.expiresAt <= Date.now()
      ) {
        return errorJson("This sign-in method is unavailable.", 503, headers);
      }
      const form = getAuthForm(entry.info, step);
      if (step.flow === "credentials" && !form)
        return errorJson("This sign-in method is unavailable.", 503, headers);
      const attempt: Attempt = {
        id,
        visitorId,
        provider: entry.name,
        label: entry.info.label,
        info: entry.info,
        handle,
        step,
        ...(form ? { form } : {}),
        returnTo,
        createdAt: Date.now(),
        busy: false,
        lastPollAt: 0,
      };
      const publicData = this.publicStep(attempt);
      this.attempts.set(id, attempt);
      return json(
        { attemptId: id, provider: { name: entry.name, label: entry.info.label }, ...publicData },
        200,
        headers,
      );
    } catch {
      this.attempts.delete(id);
      return errorJson("This sign-in method is unavailable.", 503, headers);
    }
  }

  private publicStep(attempt: Attempt): Record<string, unknown> {
    const step = attempt.step;
    const result: Record<string, unknown> = { flow: step.flow, expiresAt: step.expiresAt };
    if (attempt.form) result.form = publicForm(attempt.form);
    if (step.status === "continue") result.continuation = true;
    if (step.flow === "redirect") {
      const authorizeUrl = safeHttpUrl((step as BeginLoginResult).authorizeUrl);
      if (!authorizeUrl) throw new Error("Invalid provider redirect URL.");
      result.authorizeUrl = authorizeUrl;
    }
    if (step.flow === "device_code") {
      const device = step as BeginLoginResult;
      const verificationUri = safeHttpUrl(device.verificationUri);
      if (!text(device.userCode, 256) || !verificationUri) throw new Error("Invalid device sign-in details.");
      result.userCode = device.userCode;
      result.verificationUri = verificationUri;
    }
    return result;
  }

  private currentAttempt(req: Request, value: unknown): Attempt | null {
    if (!text(value, 128)) return null;
    const attempt = this.attempts.get(value);
    if (!attempt || attempt.visitorId !== cookieValue(req, VISITOR_COOKIE)) return null;
    if (attempt.createdAt + ATTEMPT_TTL_MS <= Date.now() || attempt.step.expiresAt <= Date.now()) {
      this.attempts.delete(value);
      return null;
    }
    return attempt;
  }

  private async complete(body: Record<string, unknown>, req: Request, headers: Headers): Promise<Response> {
    const attempt = this.currentAttempt(req, body.attemptId);
    if (!attempt || attempt.step.flow !== "credentials" || !attempt.form)
      return errorJson("Sign-in expired. Start again.", 410, headers);
    if (!isAuthFormPayload(attempt.form, body.payload))
      return errorJson("Check the required fields and try again.", 400, headers);
    return this.completeAttempt(attempt, body.payload as Record<string, string>, req, headers, false);
  }

  private async poll(body: Record<string, unknown>, req: Request, headers: Headers): Promise<Response> {
    const attempt = this.currentAttempt(req, body.attemptId);
    if (!attempt || attempt.step.flow !== "device_code")
      return errorJson("Sign-in expired. Start again.", 410, headers);
    if (Date.now() - attempt.lastPollAt < 1_800) return json({ status: "pending" }, 200, headers);
    attempt.lastPollAt = Date.now();
    return this.completeAttempt(attempt, {}, req, headers, true);
  }

  private async completeAttempt(
    attempt: Attempt,
    payload: Record<string, string>,
    req: Request,
    headers: Headers,
    devicePoll: boolean,
  ): Promise<Response> {
    if (attempt.busy) return json({ status: "pending" }, 200, headers);
    if (attempt.step.expiresAt <= Date.now()) {
      this.attempts.delete(attempt.id);
      return errorJson("Sign-in expired. Start again.", 410, headers);
    }
    attempt.busy = true;
    try {
      let result: CompleteLoginResult;
      try {
        result = (await attempt.handle.call(AUTH_REF, attempt.provider, "completeLogin", {
          challengeId: attempt.step.challengeId,
          payload,
        })) as CompleteLoginResult;
      } catch {
        if (devicePoll) return json({ status: "pending" }, 200, headers);
        const restarted = await this.restart(attempt, req);
        return json(
          {
            status: "failed",
            error: GENERIC_ERROR,
            ...(restarted ? this.publicStep(attempt) : { restartRequired: true }),
          },
          401,
          headers,
        );
      }
      if (this.closed) return errorJson("Authentication is unavailable.", 503, headers);
      if (isRecord(result) && result.status === "continue") {
        const continuation = result as unknown as LoginContinuation;
        if (
          !text(continuation.challengeId, 512) ||
          continuation.flow !== "credentials" ||
          typeof continuation.expiresAt !== "number" ||
          continuation.expiresAt <= Date.now()
        ) {
          this.attempts.delete(attempt.id);
          return errorJson("This sign-in method is unavailable.", 502, headers);
        }
        const form = getAuthForm(attempt.info, continuation);
        if (!form) {
          this.attempts.delete(attempt.id);
          return errorJson("This sign-in method is unavailable.", 502, headers);
        }
        attempt.step = continuation;
        attempt.form = form;
        attempt.createdAt = Date.now();
        return json({ status: "continue", ...this.publicStep(attempt) }, 200, headers);
      }
      const login = result as LoginResult;
      if (!isRecord(login) || !text(login.token, 16_384) || !text(login.userId, 512)) {
        this.attempts.delete(attempt.id);
        return errorJson("This sign-in method is unavailable.", 502, headers);
      }
      let verified: { userId: string; expiresAt: number | null };
      try {
        verified = this.ctx.tokens.verify(login.token);
      } catch {
        this.attempts.delete(attempt.id);
        return errorJson("This sign-in method is unavailable.", 502, headers);
      }
      if (verified.userId !== login.userId || (verified.expiresAt !== null && verified.expiresAt <= Date.now())) {
        this.attempts.delete(attempt.id);
        return errorJson("This sign-in method is unavailable.", 502, headers);
      }
      const expiry = Math.min(
        typeof login.expiresAt === "number" && Number.isFinite(login.expiresAt)
          ? login.expiresAt
          : Number.POSITIVE_INFINITY,
        verified.expiresAt ?? Number.POSITIVE_INFINITY,
      );
      if (expiry <= Date.now()) {
        this.attempts.delete(attempt.id);
        return errorJson("This sign-in method is unavailable.", 502, headers);
      }
      if (this.sessions.size >= MAX_SESSIONS) {
        this.pruneAll(Date.now());
        if (this.sessions.size >= MAX_SESSIONS)
          return errorJson("Too many active sessions. Try again later.", 503, headers);
      }
      const previous = cookieValue(req, SESSION_COOKIE);
      if (previous) {
        const prior = this.sessions.get(previous);
        if (prior && prior.token !== login.token) this.revoke(prior.token);
        this.sessions.delete(previous);
      }
      const sessionId = opaqueId();
      this.sessions.set(sessionId, {
        token: login.token,
        userId: login.userId,
        expiresAt: Number.isFinite(expiry) ? expiry : null,
      });
      this.attempts.delete(attempt.id);
      appendCookie(
        headers,
        setCookie(sessionId, req, Number.isFinite(expiry) ? Math.floor((expiry - Date.now()) / 1000) : undefined),
      );
      return json({ status: "authenticated", userId: login.userId, returnTo: attempt.returnTo }, 200, headers);
    } finally {
      attempt.busy = false;
    }
  }

  private async restart(attempt: Attempt, req: Request): Promise<boolean> {
    try {
      const callback = new URL("/api/auth/callback", req.url);
      callback.searchParams.set("a", attempt.id);
      const step = (await attempt.handle.call(AUTH_REF, attempt.provider, "beginLogin", {
        redirectUri: callback.toString(),
      })) as BeginLoginResult;
      if (
        !isRecord(step) ||
        !text(step.challengeId, 512) ||
        !text(step.flow, 64) ||
        !["credentials", "redirect", "device_code"].includes(step.flow) ||
        typeof step.expiresAt !== "number" ||
        step.expiresAt <= Date.now()
      )
        return false;
      const form = getAuthForm(attempt.info, step);
      if (step.flow === "credentials" && !form) return false;
      attempt.step = step;
      attempt.form = form;
      attempt.createdAt = Date.now();
      return true;
    } catch {
      this.attempts.delete(attempt.id);
      return false;
    }
  }

  private async callback(req: Request, url: URL): Promise<Response> {
    const attempt = this.currentAttempt(req, url.searchParams.get("a"));
    if (!attempt || attempt.step.flow !== "redirect") return this.redirect(req, "#/signin?error=1");
    const payload: Record<string, string> = Object.create(null);
    for (const [key, value] of url.searchParams) {
      if (key === "a") continue;
      if (Object.hasOwn(payload, key) || key.length > 256 || value.length > 8_192)
        return this.redirect(req, this.failedRoute(attempt));
      payload[key] = value;
    }
    const headers = new Headers();
    const response = await this.completeAttempt(attempt, payload, req, headers, false);
    if (response.status >= 200 && response.status < 300) {
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (data.status === "continue") {
        return this.redirect(req, `#/signin/${encodeURIComponent(attempt.provider)}?resume=${attempt.id}`);
      }
      if (data.status === "authenticated") {
        const out = new Headers(response.headers);
        out.set("location", this.locationForReturn(req, String(data.returnTo || "#/new")));
        out.set("cache-control", "no-store");
        out.set("referrer-policy", "no-referrer");
        return new Response(null, { status: 303, headers: out });
      }
    }
    this.attempts.delete(attempt.id);
    return this.redirect(req, this.failedRoute(attempt), response.headers);
  }

  private failedRoute(attempt: Attempt): string {
    return `#/signin/${encodeURIComponent(attempt.provider)}?error=1`;
  }

  private locationForReturn(req: Request, hash: string): string {
    return new URL(`/${sanitizeReturnTo(hash)}`, req.url).toString();
  }

  private redirect(req: Request, hash: string, previous?: Headers): Response {
    const headers = new Headers(previous);
    headers.set("location", this.locationForReturn(req, hash));
    headers.set("cache-control", "no-store");
    headers.set("referrer-policy", "no-referrer");
    return new Response(null, { status: 303, headers });
  }

  private async logout(req: Request, headers: Headers): Promise<Response> {
    const id = cookieValue(req, SESSION_COOKIE);
    if (id) {
      const session = this.sessions.get(id);
      if (session) this.revoke(session.token);
      this.sessions.delete(id);
    }
    appendCookie(headers, clearCookie(req));
    return json({ returnTo: "#/signin" }, 200, headers);
  }

  private revoke(token: string): void {
    try {
      this.ctx.tokens.revoke(token, { token });
    } catch {
      warn(this.ctx, "Token revocation failed. The browser session was removed.");
    }
  }

  private visitor(req: Request): { id: string; existing: boolean; bucket: RateBucket } {
    const current = cookieValue(req, VISITOR_COOKIE);
    if (current && /^[A-Za-z0-9_-]{32,128}$/.test(current)) {
      return { id: current, existing: true, bucket: this.rateBucket(current) };
    }
    const id = opaqueId();
    return { id, existing: false, bucket: this.rateBucket(id) };
  }

  private visitorCookie(id: string, req: Request): string {
    const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
    return `${VISITOR_COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`;
  }

  private rateBucket(id: string): RateBucket {
    const now = Date.now();
    let bucket = this.rates.get(id);
    if (!bucket) {
      if (this.rates.size >= MAX_VISITORS) {
        const oldest = this.rates.keys().next().value;
        if (oldest !== undefined) this.rates.delete(oldest);
      }
      bucket = { startedAt: now, begins: 0, completions: 0, pollsStartedAt: now, polls: 0, touchedAt: now };
    } else {
      // Refresh LRU insertion order so the oldest-touched bucket stays at the front.
      this.rates.delete(id);
    }
    if (now - bucket.startedAt >= RATE_WINDOW_MS) {
      bucket.startedAt = now;
      bucket.begins = 0;
      bucket.completions = 0;
    }
    if (now - bucket.pollsStartedAt >= 60_000) {
      bucket.pollsStartedAt = now;
      bucket.polls = 0;
    }
    bucket.touchedAt = now;
    if (now < this.lastRateTouchAt) this.ratesMonotonic = false;
    else this.lastRateTouchAt = now;
    this.rates.set(id, bucket);
    return bucket;
  }

  private rateLimit(bucket: RateBucket, path: string, headers: Headers): Response | null {
    if (path === "/api/auth/begin" && ++bucket.begins > MAX_BEGINS)
      return errorJson("Too many sign-in attempts. Try again later.", 429, headers);
    if (path === "/api/auth/complete" && ++bucket.completions > MAX_COMPLETIONS)
      return errorJson("Too many sign-in attempts. Try again later.", 429, headers);
    if (path === "/api/auth/device/poll" && ++bucket.polls > MAX_POLLS_PER_MINUTE)
      return errorJson("Sign-in is still waiting. Try again shortly.", 429, headers);
    return null;
  }

  private pruneRates(now: number): void {
    for (const [id, bucket] of this.rates) {
      if (now - bucket.touchedAt > RATE_TTL_MS) {
        this.rates.delete(id);
      } else if (this.ratesMonotonic) {
        break;
      }
    }
    if (this.rates.size === 0) {
      this.ratesMonotonic = true;
      this.lastRateTouchAt = -Infinity;
    }
  }

  private pruneAll(now: number): void {
    this.lastFullPruneAt = now;
    for (const [id, attempt] of this.attempts) {
      if (attempt.createdAt + ATTEMPT_TTL_MS <= now || attempt.step.expiresAt <= now) this.attempts.delete(id);
    }
    for (const [id, session] of this.sessions) {
      if (session.expiresAt !== null && session.expiresAt <= now) this.sessions.delete(id);
    }
    this.pruneRates(now);
  }

  private prune(): void {
    const now = Date.now();
    this.pruneRates(now);
    if (now - this.lastFullPruneAt >= PRUNE_INTERVAL_MS) {
      this.pruneAll(now);
    }
  }
}
