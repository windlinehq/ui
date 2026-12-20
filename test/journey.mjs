import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
const site = JSON.parse(readFileSync(0, "utf8"));
const output = process.env.SCREENSHOTS || "screenshots";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const errors = [];
const createdSessions = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
page.setDefaultTimeout(5500);
page.on("request", (request) => {
  if (request.url().endsWith("/api/createSession")) createdSessions.push(request.postDataJSON());
});
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().endsWith("auth/session")) console.error(r.status(), r.url().split("?")[0]);
});
const click = (selector) => page.locator(selector).first().click();
const setEffort = (index) => page.locator(".mp-slider input").evaluate((input, i) => {
  input.value = String(i);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}, index);
const effortIs = (name) => page.waitForSelector(`.mp-slider input[aria-valuetext="${name}"]`);
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(520);
  await page.screenshot({ path: join(output, name + ".png") });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
};
async function checkMobileToolbar() {
  const tools = page.locator("#message-form .tools");
  assert.ok(await tools.locator(".approval-pick > .icon:first-child").isVisible());
  assert.equal(await tools.locator(".approval-label:visible, .approval-pick .chev:visible").count(), 0);
  assert.ok(await tools.evaluate(row => {
    const buttons = [...row.querySelectorAll("button")];
    const [attach, model, approval] = buttons;
    return attach.dataset.act === "attach" && model.dataset.act === "model" && approval.dataset.act === "approval"
      && model.offsetLeft >= attach.offsetLeft + attach.offsetWidth
      && buttons.every(b => b.offsetTop + b.offsetHeight / 2 === attach.offsetTop + attach.offsetHeight / 2)
      && row.scrollWidth <= row.clientWidth;
  }));
}
async function checkPrompt() {
  const { width, rightGap, available } = await page.locator(".prompt").first().evaluate(el => {
    const bubble = el.getBoundingClientRect();
    const turn = el.closest(".turn").getBoundingClientRect();
    return { width: bubble.width, rightGap: turn.right - bubble.right, available: turn.width };
  });
  assert.ok(Math.abs(rightGap) < 1 && width <= available * 0.8 + 1);
  if (available > 600) assert.ok(width < available / 2);
}
async function checkPromptMarkdown() {
  const demo = await browser.newPage({
    storageState: await page.context().storageState(), viewport: { width: 390, height: 844 },
  });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const snippet = "const energy = mass * speedOfLight ** 2;";
  const source = [
    "Check **this formula** in [[src/index.ts]]", "Does $E = mc^2$ look right?", "",
    "```js", snippet, "```", "", "> [!NOTE]", "> Keep the `units` consistent.",
    "", "<details>", "<summary>More</summary>", "Use ==SI units==.", "</details>",
  ].join("\n");
  try {
    await demo.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copiedText = text; } },
    }));
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      prompt.parts = [{ type: "text", text: source }];
      await route.fulfill({ response, json: data });
    });
    await demo.goto(page.url());
    const bubble = demo.locator(".prompt").first();
    // The reply opens scrolled to the bottom. Offscreen math and code are lazy.
    await bubble.scrollIntoViewIfNeeded();
    await bubble.locator(".katex").waitFor();
    await bubble.locator(".token.keyword").waitFor();
    assert.equal(await bubble.locator("strong").textContent(), "this formula");
    assert.equal(await bubble.locator(".file-chip").getAttribute("data-open-file"), "src/index.ts");
    assert.equal(await bubble.locator(".md-note code").textContent(), "units");
    await bubble.locator("summary").click();
    await bubble.locator("mark").waitFor();
    assert.ok(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth));
    await demo.evaluate(() => document.fonts.ready);
    await demo.screenshot({ path: join(output, "prompt-markdown.png") });
    await bubble.getByRole("button", { name: "Copy code" }).click();
    assert.equal(await demo.evaluate(() => window.copiedText), snippet);
    await demo.getByRole("button", { name: "Copy message" }).click();
    assert.equal(await demo.evaluate(() => window.copiedText), source);
    await demo.getByRole("button", { name: "Edit and resend" }).click();
    assert.equal(await demo.locator("#input").inputValue(), source);
    await demo.route("**/api/sendMessage", route => route.fulfill({ json: {} }));
    const sent = demo.waitForRequest("**/api/sendMessage");
    await demo.locator(".send").click();
    assert.deepEqual((await sent).postDataJSON().parts, [{ type: "text", text: source }]);
  } finally {
    await demo.close();
  }
}

async function checkReplyFiles() {
  const demo = await browser.newPage({ storageState: await page.context().storageState() });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"><rect width="900" height="300" fill="#59808f"/></svg>');
  const archive = Buffer.alloc(20 * 1024 * 1024 + 1, 17);
  const files = [
    { type: "file", blobId: "a".repeat(64), name: "banner.svg", mimeType: "image/svg+xml", sizeBytes: image.length },
    { type: "file", blobId: "b".repeat(64), name: "project.zip", mimeType: "application/zip", sizeBytes: archive.length },
  ];
  const requests = [];
  try {
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      data.messages = [
        { ...prompt, parts: [{ type: "text", text: "Send me the banner and the project files." }] },
        { ...prompt, id: "out", seq: prompt.seq + 1, kind: "internal", role: "assistant",
          parts: [{ type: "text", text: "Here are both files." }, ...files] },
      ];
      await route.fulfill({ response, json: data });
    });
    await demo.route("**/api/getMessageFile", async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      const file = files.find(f => f.blobId === body.blobId);
      const bytes = file === files[0] ? image : archive;
      await route.fulfill({ json: { data: bytes.toString("base64"), mimeType: file.mimeType, name: file.name } });
    });
    await demo.goto(page.url());
    await demo.locator(".reply-image img").waitFor();
    assert.deepEqual(requests.map(r => r.blobId), [files[0].blobId]);
    await demo.setViewportSize({ width: 390, height: 844 });
    await demo.waitForTimeout(450);
    assert.ok(await demo.locator(".reply-files").evaluate(el => el.scrollWidth <= el.clientWidth));
    await demo.screenshot({ path: join(output, "reply-files.png") });
    const pending = demo.waitForEvent("download", { timeout: 15000 });
    await demo.getByRole("button", { name: "Download project.zip" }).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), "project.zip");
    assert.ok(archive.equals(readFileSync(await download.path())));
    assert.deepEqual(requests.map(r => r.messageId), ["out", "out"]);
    await demo.locator(".reply-image").click();
    await demo.locator(".peek-img").waitFor();
    await demo.keyboard.press("ArrowRight");
    assert.equal(await demo.locator("#peek-h").textContent(), "project.zip");
  } finally {
    await demo.close();
  }
}

async function checkRichMarkdown() {
  const demo = await browser.newPage({ viewport: { width: 720, height: 840 }, colorScheme: "dark" });
  const requests = [];
  demo.setDefaultTimeout(5000);
  demo.on("request", req => requests.push(new URL(req.url()).pathname));
  demo.on("pageerror", error => errors.push(error.message));
  const snippet = 'function greet(name) {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet("Windline")); // a\u00a0b';
  const source = [
    "<details>", "<summary>Open this disclosure</summary>", "", "Markdown **inside** an HTML disclosure.",
    "", "Inline math: $E = mc^2$.", "", "$$", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", "$$",
    "", "```javascript", snippet, "```", "", "</details>", "",
    "<kbd>Ctrl</kbd> + <kbd>Enter</kbd> and H<sub>2</sub>O and x<sup>2</sup>.", "",
    "> [!NOTE]", "> A note with **formatted text**.", "", "> [!TIP]", "> A short tip.", "",
    "> [!IMPORTANT]", "> An important message.", "", "> [!WARNING]", "> A warning.", "",
    "> [!CAUTION]", "> A caution.", "", "Definition term", ": A ==highlighted== definition.",
  ].join("\n");
  try {
    await demo.goto(site.url);
    await demo.locator("#signin-form").waitFor();
    await demo.evaluate(text => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.copiedText = value; } } });
      const root = document.createElement("article");
      root.className = "prose";
      root.style.cssText = "position:fixed;inset:0;overflow:auto;padding:20px;background:var(--bg);z-index:500";
      document.body.append(root);
      Motion.patchRegion(root, Transcript.markdown(text), { animate: false });
    }, source);
    await demo.locator(".md-alert").last().waitFor();
    assert.equal(await demo.locator(".md-alert").count(), 5);
    assert.equal(await demo.locator("dd mark").textContent(), "highlighted");
    assert.ok(!requests.some(url => /^\/(katex|prism)\//.test(url)));
    await demo.locator(".md-details summary").click();
    await demo.locator("wl-render .katex-display .katex-html").waitFor();
    await demo.locator("wl-render .token.keyword").first().waitFor();
    assert.equal(await demo.locator(".katex").count(), 2);
    await demo.evaluate(() => document.fonts.ready);
    await demo.screenshot({ path: join(output, "markdown.png") });
    await demo.getByRole("button", { name: "Copy code" }).click();
    assert.equal(await demo.evaluate(() => window.copiedText), snippet);
    assert.ok(await demo.evaluate(text => {
      const root = document.querySelector("article.prose");
      const math = root.querySelector(".katex");
      const token = root.querySelector(".token");
      Motion.patchRegion(root, Transcript.markdown(text + "\n\nNext chunk"), { animate: false });
      return root.querySelector("details").open && math.isConnected && token.isConnected;
    }, source));
    await demo.evaluate(() => {
      Motion.patchRegion(document.querySelector("article.prose"), Transcript.markdown(
        "$x^2$\n\n```js\nconst next = 42;\n```\n\n$\\badCommand$\n\n$\\href{https://example.com}{no}$"
      ), { animate: false });
    });
    await demo.locator(".token.number").waitFor();
    assert.equal(await demo.locator("pre code").textContent(), "const next = 42;");
    assert.equal(await demo.locator("article.prose a").count(), 0);
    assert.equal(await demo.locator('wl-render[data-kind="inline"]').nth(1).textContent(), "\\badCommand");
    assert.equal(requests.filter(url => url === "/katex/katex.js").length, 1);
  } finally {
    await demo.close();
  }
}

async function checkLinkPreview() {
  const demo = await browser.newPage({
    storageState: await page.context().storageState(), viewport: { width: 1200, height: 740 }, colorScheme: "dark",
  });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const web = "https://webkit.example.org/blog/samesite-cookies";
  const requests = [];
  demo.on("request", request => requests.push(request.url()));
  try {
    const source = `import { serialize } from "cookie";

const DAY = 60 * 60 * 24;
const WEEK = 7 * DAY;
const SESSION = "wl_session";

type CookieSettings = {
  path: string;
  httpOnly: boolean;
  maxAge: number;
  sameSite: "none" | "lax";
};

const defaults: CookieSettings = {
  path: "/",
  httpOnly: true,
  maxAge: WEEK,
  sameSite: "none",
};

/**
 * Expire the previous session before redirecting.
 * Keep the path identical to the original cookie.
 */
export function clearSession(origin: URL) {
  return serialize(SESSION, "", {
    ...defaults,
    maxAge: 0,
    secure: origin.protocol === "https:",
  });
}

/** Issue the cookie after a successful sign-in. */
export function sessionCookie(token: string, origin: URL) {
  const { path, httpOnly, sameSite } = defaults;
  // Safari rejects SameSite=None without Secure.
  const secure = origin.protocol === "https:";

  return serialize(SESSION, token, {
    httpOnly,
    path,
    maxAge: WEEK,
    sameSite,
    secure,
  });
}`;
    await writeFile(join(site.home, "workspace/src/auth.ts"), source);
    await demo.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copiedText = text; } },
    }));
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      data.state.session.title = "Why does sign-in loop on Safari?";
      const parts = text => [{ type: "text", text }];
      data.messages = [
        { ...prompt, parts: parts("Sign-in keeps looping on Safari. Can you find out why?") },
        { ...prompt, id: "answer", seq: prompt.seq + 1, kind: "internal", role: "assistant",
          parts: parts("It’s the session cookie. Safari drops it because it’s set with `SameSite=None` but without `Secure` on the local origin, so every redirect lands back on the sign-in page.\n\n" +
            "- The cookie is written in [src/auth.ts:37](src/auth.ts:37).\n" +
            "- The loop is visible in ![signin.png](signin.png). The form comes back after submit.\n" +
            "- WebKit’s behaviour is covered in [the cookie policy notes](" + web + ").") },
      ];
      await route.fulfill({ response, json: data });
    });
    await demo.goto(page.url());
    await demo.locator('[data-act="collapse"]').click();
    const code = demo.locator('.prose [data-open-file="src/auth.ts"]');
    await code.waitFor();
    assert.ok(!requests.some(url => url.includes("/prism/")));
    await code.click();
    await demo.locator(".app > .viewer .hl .token.keyword").waitFor();
    assert.ok(requests.some(url => url.endsWith("/prism/components/typescript.js")));
    assert.equal(await demo.locator(".hl .n").textContent(), "37");
    assert.ok(await demo.locator(".v-body").evaluate(el => el.scrollTop > 0));
    await demo.locator('.prose [data-open-file="signin.png"]').click();
    await demo.locator(".v-body img").waitFor();
    assert.ok(await demo.locator(".v-body img").evaluate(img => {
      const pane = img.closest(".v-body");
      return img.src.startsWith("data:image/png;base64,") && img.width <= pane.clientWidth && img.height <= pane.clientHeight;
    }));
    assert.match(await demo.locator(".v-meta").innerText(), /1280 × 800 · PNG/);
    await demo.locator(".prose [data-open-url]").click();
    const external = demo.getByRole("link", { name: "Open in browser" });
    assert.equal(await external.getAttribute("href"), web);
    assert.equal(await external.getAttribute("rel"), "noopener noreferrer");
    assert.ok(!requests.includes(web));
    await demo.mouse.move(0, 0);
    await demo.waitForTimeout(350);
    await demo.screenshot({ path: join(output, "link-preview-web.png") });
    await code.click();
    assert.equal(await demo.locator(".v-tab").count(), 3);
    assert.equal(await demo.locator('.prose [aria-current="true"]').count(), 1);
    assert.equal(await code.getAttribute("aria-current"), "true");
    assert.equal(requests.filter(url => url.endsWith("/api/file")).length, 2);
    await demo.mouse.move(0, 0);
    await demo.waitForTimeout(450);
    await demo.screenshot({ path: join(output, "link-preview.png") });
    await demo.getByRole("button", { name: "Copy link" }).click();
    assert.equal(await demo.evaluate(() => window.copiedText), "src/auth.ts:37");
    const popup = demo.waitForEvent("popup");
    await demo.getByRole("button", { name: "Open in new window" }).click();
    const opened = await popup;
    assert.equal(await opened.locator("pre").textContent(), source);
    await opened.close();
    await demo.setViewportSize({ width: 980, height: 740 });
    await demo.getByRole("tab", { name: /signin.png/ }).click();
    assert.ok(await demo.locator(".viewer").evaluate(el => el.offsetWidth < innerWidth));
    await demo.setViewportSize({ width: 390, height: 844 });
    await demo.emulateMedia({ colorScheme: "light" });
    await demo.waitForTimeout(450);
    assert.equal(await demo.locator(".viewer").evaluate(el => el.offsetWidth), 390);
    await demo.screenshot({ path: join(output, "link-preview-mobile.png") });
    await demo.locator('.v-tab[aria-selected="true"] .x').click();
    await external.waitFor();
    await demo.getByRole("button", { name: "Close preview" }).click();
    assert.equal(await demo.locator('.prose [aria-current="true"]').count(), 0);
    await demo.locator(".files-btn").click();
    await demo.locator('.flist [data-open-file="src/auth.ts"]').click();
    await demo.locator(".v-body .token.keyword").first().waitFor();
    await demo.keyboard.press("Escape");
    await demo.locator(".viewer").waitFor({ state: "hidden" });
  } catch (error) {
    await demo.screenshot({ path: join(output, "link-failure.png") });
    throw error;
  } finally {
    await demo.close();
  }
}
async function checkToolGroups() {
  const demo = await browser.newPage({ storageState: await page.context().storageState(), colorScheme: "light" });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  let running = true;
  let sessionId;
  let runId;
  try {
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      if (running) {
        sessionId = prompt.sessionId;
        runId = prompt.runId;
        data.state.activeRunId = runId;
        data.runs = data.runs.map(run => ({ ...run, status: "running", endedAt: undefined }));
        data.messages = [prompt];
        data.live = { runId, seq: 3, deltas: [
          { type: "text_delta", text: "I’ll check the entry point." },
          { type: "reasoning_delta", text: "Find the main module." },
          { type: "tool_call_start", toolName: "read", callId: "read", mediation: "native", input: { path: "src/index.ts" } },
        ] };
        return route.fulfill({ response, json: data });
      }
      const command = (callId, command, output) => [
        { type: "tool_call", name: "shell", callId, input: { command } },
        { type: "tool_result", name: "shell", callId, content: [{ type: "text", text: output }] },
      ];
      data.messages = [prompt, {
        ...prompt, id: "work", seq: prompt.seq + 1, kind: "internal", role: "assistant",
        parts: [
          { type: "text", text: "I’ll check the entry point." },
          { type: "reasoning", text: "Find the main module." },
          { type: "tool_call", name: "read", callId: "read", input: { path: "src/index.ts" } },
          { type: "text", text: "I’ll run the tests and typecheck." },
          ...command("tests", "bun test", "12 tests passed"),
          ...command("types", "bun run typecheck", "Exit code: 0"),
          { type: "text", text: "All 12 tests passed and the types checked out." },
        ],
      }];
      await route.fulfill({ response, json: data });
    });
    await demo.goto(page.url());
    const trace = demo.locator("[data-act=trace]");
    const groups = demo.locator("[data-act=group]");
    await demo.locator(".activity[data-live]").waitFor();
    assert.equal(await trace.getAttribute("aria-expanded"), "true");
    await groups.first().click();
    await demo.evaluate(({ sessionId, runId }) => handleEvent({
      type: "delta", sessionId, runId, seq: 4, deltas: [
        { type: "tool_call_start", toolName: "shell", callId: "tests", mediation: "native", input: {} },
      ],
    }), { sessionId, runId });
    await demo.getByText("Thinking · 2 tool calls").waitFor();
    assert.equal(await groups.first().getAttribute("aria-expanded"), "true");
    await groups.first().click();
    running = false;
    await demo.evaluate(id => loadSession(id), sessionId);
    await demo.locator(".steps").waitFor({ state: "detached" });
    await demo.getByText("All 12 tests passed and the types checked out.").waitFor();
    assert.equal(await groups.count(), 0);
    await trace.press("Enter");
    assert.deepEqual(await groups.allTextContents().then(labels => labels.map(s => s.trim())),
      ["Thinking · 1 tool call", "2 tool calls"]);
    assert.equal(await demo.locator(".activity-body").count(), 0);
    await groups.last().press("Enter");
    await demo.locator(".activity-body [data-act=step]").first().click();
    await demo.locator(".activity-body pre").getByText(/12 tests passed/).waitFor();
    assert.equal(await groups.first().getAttribute("aria-expanded"), "false");
    await trace.click();
    await demo.locator(".steps").waitFor({ state: "detached" });
    await trace.click();
    await demo.locator(".activity-body pre").waitFor();
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "tool-groups.png") });
    await demo.setViewportSize({ width: 320, height: 720 });
    await groups.first().click();
    await demo.locator('.activity-body [data-open-file="src/index.ts"]').waitFor();
    assert.ok(await demo.locator(".trace").evaluate(el => el.scrollWidth <= el.clientWidth));
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "tool-groups-mobile.png") });
    const color = locator => locator.evaluate(el => getComputedStyle(el).color);
    const answer = demo.locator(".reply > .prose p");
    const update = demo.getByText("I’ll run the tests and typecheck.");
    assert.equal(await color(update), await color(answer));

    await demo.setViewportSize({ width: 1280, height: 800 });
    await demo.emulateMedia({ colorScheme: "dark" });
    await demo.locator('a[href="#/settings"]:visible').first().click();
    await demo.locator('label[for="local-setting-hideWork"]').click();
    assert.equal(await demo.locator("#local-setting-hideWork").isChecked(), false);
    await demo.goBack();
    await update.waitFor();
    assert.equal(await trace.count(), 0);
    assert.equal(await groups.count(), 2);
    assert.equal(await color(update), await color(answer));
    assert.notEqual(await color(demo.locator('[data-kind="think"] .lbl')), await color(answer));
    await groups.last().click();
    await demo.locator(".activity-body pre").waitFor({ state: "detached" });
    await demo.screenshot({ path: join(output, "tool-groups-inline.png") });

    running = true;
    await demo.reload();
    await demo.locator(".activity[data-live]").waitFor();
    assert.equal(await trace.count(), 0);
    await groups.first().click();
    await demo.locator('[data-kind="think"]').waitFor();
    running = false;
    await demo.evaluate(id => loadSession(id), sessionId);
    await update.waitFor();
    assert.equal(await trace.count(), 0);
    assert.equal(await groups.count(), 2);
  } finally {
    await demo.close();
  }
}
async function checkAutomationInterrupt() {
  const demo = await browser.newPage({
    storageState: await page.context().storageState(), colorScheme: "dark", viewport: { width: 390, height: 844 },
  });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const instruction = "Wake up and let the user know the 20-second timer has elapsed.";
  const answer = "The 20-second timer has elapsed.";
  try {
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      const run = data.runs.find(r => r.runId === prompt.runId);
      const part = text => [{ type: "text", text }];
      const at = seconds => new Date(Date.parse(prompt.createdAt) + seconds * 1000).toISOString();
      const internal = { ...prompt, kind: "internal", role: "assistant" };
      data.runs = [
        { ...run, startedAt: at(0), endedAt: at(5) },
        { ...run, runId: "timer", messageId: "wake", createdAt: at(25), startedAt: at(25), endedAt: at(26) },
      ];
      data.messages = [
        { ...prompt, parts: part("Set a timer for 20 seconds.") },
        { ...internal, id: "before", seq: prompt.seq + 1, createdAt: at(5), parts: part("Timer set.") },
        { ...internal, id: "wake", seq: prompt.seq + 2, createdAt: at(25), role: "user", untrusted: true,
          caller: "plugin:windline-automations", runId: "timer", parts: part(instruction) },
        { ...internal, id: "after", seq: prompt.seq + 3, createdAt: at(26), runId: "timer", parts: part(answer) },
      ];
      await route.fulfill({ response, json: data });
    });
    await demo.goto(page.url());
    const row = demo.locator(".job-event");
    await row.getByText("Automation", { exact: true }).waitFor();
    assert.equal(await demo.locator(".turn").count(), 2);
    assert.deepEqual(await demo.locator(".reply .prose").allTextContents(), ["Timer set.", answer]);
    assert.ok(await row.locator(".job-output").isHidden());
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth));
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "automation-interrupt-mobile.png") });
    await row.locator("summary").click();
    await row.getByText(instruction).waitFor();
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth));
  } finally {
    await demo.close();
  }
}
async function checkJobInterrupt() {
  const demo = await browser.newPage({ storageState: await page.context().storageState(), colorScheme: "dark" });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const id = "a232a5ed-6208-460d-af6d-847cdea28159";
  const before = "The command is still running in the background.";
  const after = "The job completed without polling.";
  try {
    await demo.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copiedText = text; } },
    }));
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const prompt = data.messages.find(m => m.kind === "user");
      const part = text => [{ type: "text", text }];
      const at = seconds => new Date(Date.parse(prompt.createdAt) + seconds * 1000).toISOString();
      const internal = { ...prompt, kind: "internal", role: "assistant" };
      const run = data.runs.find(r => r.runId === prompt.runId);
      data.runs = [
        { ...run, startedAt: at(0), endedAt: at(15) },
        { ...run, runId: "resume", messageId: "interrupt", createdAt: at(30), startedAt: at(30), endedAt: at(31) },
      ];
      data.messages = [
        { ...prompt, parts: part("Run a 30-second job and wait for the completion notification.") },
        { ...internal, id: "call", seq: prompt.seq + 1,
          parts: [{ type: "tool_call", name: "shell", callId: "job", input: { command: "sleep 30" } }] },
        { ...internal, id: "before", seq: prompt.seq + 2, createdAt: at(15), parts: part(before) },
        { ...internal, id: "interrupt", seq: prompt.seq + 3, role: "user", untrusted: true, runId: "resume",
          createdAt: at(30), parts: part(`Background shell job ${id} finished (exit code 0).`) },
        { ...internal, id: "check", seq: prompt.seq + 4, runId: "resume", createdAt: at(30),
          parts: [{ type: "tool_call", name: "shell", callId: "check", input: { command: "echo done" } }] },
        { ...internal, id: "after", seq: prompt.seq + 5, runId: "resume", createdAt: at(31), parts: part(after) },
      ];
      // A new prompt with work on either side of a pair of consecutive interrupts.
      const stopped = { ...run, status: "cancelled", outcome: "cancelled" };
      data.runs.push({ ...stopped, runId: "start", messageId: "start", createdAt: at(32), startedAt: at(32), endedAt: at(42) });
      data.messages.push(
        { ...prompt, id: "start", runId: "start", createdAt: at(32), seq: prompt.seq + 6, parts: part("Run the checks.") },
        { ...internal, id: "start-call", runId: "start", createdAt: at(32), seq: prompt.seq + 7,
          parts: [{ type: "tool_call", name: "shell", callId: "start", input: { command: "echo starting" } }] },
      );
      for (const [i, exit] of [1, 0, 0].entries()) {
        const runId = "job-" + i;
        const createdAt = at(42 + i * 10);
        data.runs.push({ ...stopped, runId, messageId: runId, createdAt, startedAt: createdAt, endedAt: at(52 + i * 10) });
        data.messages.push({ ...internal, id: runId, runId, createdAt, seq: prompt.seq + data.messages.length,
          role: "user", untrusted: true, parts: part(`Background shell job ${runId} finished (exit code ${exit}).`) });
        if (i !== 1) data.messages.push({ ...internal, id: "call-" + i, runId, createdAt, seq: prompt.seq + data.messages.length,
          parts: [{ type: "tool_call", name: "shell", callId: runId, input: { command: "echo checking" } }] });
      }
      await route.fulfill({ response, json: data });
    });
    await demo.goto(page.url());
    const row = demo.locator(".job-event").first();
    await row.getByText("Shell job finished").waitFor();
    await demo.getByText("Worked for 15s").waitFor();
    await demo.getByText("Worked for 1s", { exact: true }).waitFor();
    assert.equal(await demo.locator(".trace-sum").count(), 5);
    assert.equal(await demo.locator(".job-event + .reply .trace-sum").count(), 3);
    assert.equal(await demo.getByText("Stopped", { exact: true }).count(), 1);
    assert.ok(await demo.locator(".turn:last-child .reply-meta").getByText("Stopped").isVisible());
    const interrupted = demo.locator(".turn.interrupted");
    assert.equal(await interrupted.count(), 3);
    assert.equal(await interrupted.locator(".reply-meta:visible").count(), 0);
    assert.ok(await interrupted.nth(1).getByText("Shell job failed").isVisible());
    assert.equal(await demo.getByRole("button", { name: "Edit and resend" }).count(), 2);
    assert.equal(await row.locator(".job-exit").textContent(), "exit 0");
    assert.ok(await row.locator("code").isHidden());
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "job-interrupt.png") });
    const checkSpacing = async () => {
      const rows = await demo.locator(".trace-sum, .job-event summary").evaluateAll(elements => elements.slice(-6).map(el => {
        const { top, height } = el.getBoundingClientRect();
        const label = el.querySelector(".job-label, span");
        return { work: el.matches(".trace-sum"), center: top + height / 2, left: label.getBoundingClientRect().left };
      }));
      assert.deepEqual(rows.map(row => row.work), [true, false, true, false, false, true]);
      for (let i = 1; i < rows.length; i++) {
        assert.ok(Math.abs(rows[i].center - rows[i - 1].center - 32) < 1, JSON.stringify(rows));
        assert.ok(Math.abs(rows[i].left - rows[0].left) < 1, JSON.stringify(rows));
      }
    };
    await checkSpacing();
    const emptyJob = interrupted.last();
    await emptyJob.locator("summary").click();
    assert.ok(await emptyJob.getByRole("button", { name: "Fork from here" }).isVisible());
    await emptyJob.locator("summary").click();
    const work = interrupted.first();
    await work.locator(".trace-sum").click();
    await work.getByRole("button", { name: "Rewind to here" }).waitFor();
    await work.locator(".trace-sum").click();
    await row.locator("summary").press("Enter");
    await row.getByRole("button", { name: "Copy job ID" }).click();
    assert.equal(await demo.evaluate(() => window.copiedText), id);
    await demo.setViewportSize({ width: 320, height: 720 });
    await demo.emulateMedia({ colorScheme: "light" });
    await demo.waitForTimeout(400);
    await checkSpacing();
    assert.ok(await row.locator("code").isVisible());
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth));
    await demo.screenshot({ path: join(output, "job-interrupt-mobile.png") });
    const copies = demo.getByRole("button", { name: "Copy reply" });
    await copies.first().click();
    assert.equal(await demo.evaluate(() => window.copiedText), before);
    await copies.last().click();
    assert.equal(await demo.evaluate(() => window.copiedText), after);
  } finally {
    await demo.close();
  }
}
async function checkApprovalRequest() {
  const demo = await browser.newPage({ storageState: await page.context().storageState() });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  const input = { query: "latest news headlines today", category: "news", recency: "day", numResults: 5 };
  const target = "windline-search-exa/web_search";
  const tool = {
    caller: "plugin:windline-ui", operationRef: { kind: "tool_call", id: "search" },
    metadata: { toolProvider: "windline-search-exa", toolName: "web_search" },
  };
  const toolPrompt = `Allow ${target}?\n${JSON.stringify(input)}`;
  const longInput = { query: "<img src=x>" + "x".repeat(500), nested: { token: "[redacted]" } };
  const command = "/bin/bash -lc 'pwd; ls -la; find . -maxdepth 2 -type f | sort | head -80'";
  const cwd = "/workspace/windline";
  const prompt = [
    "Codex requests approval for command execution.", "Action kind: command",
    "Command: " + command, "Working directory: " + cwd,
    'Proposed execution policy amendment: ["pwd"]',
    "Approval applies to this request only, and any additional permission grant is limited to this turn.",
  ].join("\n");
  const requests = [
    { prompt, metadata: { nativeTool: "command", actionKind: "command", command, cwd, proposedExecpolicyAmendment: ["pwd"] } },
    { prompt: prompt.replace("Proposed", 'Codex reason: Check <img src=x>\nAdditional permissions: network\nProposed'),
      metadata: { nativeTool: "command", command, cwd, actionKind: "command" } },
    { prompt: "Check this request\n" + "long input\n".repeat(60), metadata: { nativeTool: "command", command, cwd } },
    { ...tool, prompt: toolPrompt },
    { ...tool, prompt: `Allow ${target}?\n${JSON.stringify(longInput)}` },
    { ...tool, prompt: toolPrompt + "\nReview the destination before approving." },
  ];
  const answers = [];
  try {
    await demo.route("**/api/history", async route => {
      const response = await route.fetch();
      const data = await response.json();
      const request = requests[answers.length];
      data.state.interactions = request ? [{
        caller: "plugin:windline-codex", ...request, sessionId: data.state.session.id,
        interactionId: "ask-" + answers.length, kind: "approval", expiresAt: new Date(Date.now() + 60000).toISOString(),
      }] : [];
      await route.fulfill({ response, json: data });
    });
    await demo.route("**/api/respondToInteraction", async route => {
      const { interactionId, approved, operationRef } = route.request().postDataJSON();
      assert.deepEqual(operationRef, requests[answers.length].operationRef);
      answers.push([interactionId, approved]);
      await route.fulfill({ json: { accepted: true } });
    });
    await demo.goto(page.url());
    const card = demo.locator(".approval-request:not(.fx-leaving)");
    await card.getByText("Run command?").waitFor();
    assert.equal(await card.locator("code").textContent(), command);
    assert.equal(await card.locator(".approval-cwd").textContent(), cwd);
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "approval-command.png") });
    await card.getByRole("button", { name: "Details" }).click();
    await card.getByText(/Proposed execution policy/).waitFor();
    await card.getByRole("button", { name: "Details" }).click();
    await demo.setViewportSize({ width: 360, height: 720 });
    await demo.emulateMedia({ colorScheme: "dark" });
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "approval-command-mobile.png") });
    await card.getByText("Deny").click();
    await card.getByText(/Additional permissions: network/).waitFor();
    assert.equal(await card.locator("img").count(), 0);
    await card.getByText("Allow once").click();
    await card.getByText(/Check this request/).waitFor();
    assert.equal(await card.locator("code").count(), 0);
    assert.ok(await card.locator(".ask").evaluate(el => el.scrollHeight > el.clientHeight));
    assert.ok(await card.locator(".ask-actions").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await card.getByText("Deny").click();
    await card.getByText(`Allow agent to call ${target}?`, { exact: true }).waitFor();
    assert.equal(await card.locator(".ask-h small").count(), 0);
    await card.getByText("Tool Data:", { exact: true }).waitFor();
    const code = card.locator(".tool-data code");
    assert.equal(await code.textContent(), JSON.stringify(input, null, 2));
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "approval-tool-mobile.png") });
    await demo.setViewportSize({ width: 1280, height: 800 });
    await demo.waitForTimeout(400);
    await demo.screenshot({ path: join(output, "approval-tool.png") });
    await card.getByText("Allow once").click();
    await code.filter({ hasText: "[redacted]" }).waitFor();
    assert.equal(await code.textContent(), JSON.stringify(longInput, null, 2));
    assert.equal(await card.locator("img").count(), 0);
    await demo.setViewportSize({ width: 320, height: 640 });
    assert.ok(await card.locator(".tool-data").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
    assert.ok(await card.locator(".ask-actions").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await card.getByText("Deny").click();
    await card.getByText(/Review the destination/).waitFor();
    assert.equal(await card.locator(".tool-data").count(), 0);
    await card.getByText("Deny").click();
    await card.waitFor({ state: "detached" });
    assert.deepEqual(answers, [
      ["ask-0", false], ["ask-1", true], ["ask-2", false], ["ask-3", true], ["ask-4", false], ["ask-5", false],
    ]);
  } finally {
    await demo.close();
  }
}
async function checkManualFolder() {
  const demo = await browser.newPage({ storageState: await page.context().storageState() });
  demo.setDefaultTimeout(5500);
  try {
    await demo.route("**/api/workspace", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), canBrowseProjects: false } });
    });
    let browsed = false;
    demo.on("request", req => { if (req.url().endsWith("/api/listProjectDirectories")) browsed = true; });
    await demo.goto(site.url + "/#/new");
    await demo.locator(".project-btn").click();
    await demo.locator("[data-add-project]").click();
    await demo.locator("[data-browse-folder]").click();
    const input = demo.getByRole("textbox", { name: "Folder path" });
    await input.fill("relative");
    await input.press("Enter");
    await demo.getByText("Enter an absolute folder path.").waitFor();
    await input.fill(site.home + "/workspace/src");
    await input.press("Enter");
    assert.equal(await demo.locator("[name=project]").inputValue(), "src");
    assert.equal(await demo.locator("[data-browse-folder]").innerText(), "src");
    assert.equal(browsed, false);
  } finally {
    await demo.close();
  }
}

async function checkModelCatalog() {
  // Supply a larger catalog without connecting the test install to real providers.
  const demo = await browser.newPage({ storageState: await page.context().storageState() });
  demo.setDefaultTimeout(5500);
  demo.on("pageerror", error => errors.push(error.message));
  try {
    const models = ["Atlas", "Atlas Mini", "Atlas Pro", "Atlas Nano", "Nova", "Nova Lite", "Nova Max", "Nova Pro", "Nova 2"].map((label, i) => ({
      provider: i < 4 ? "codex" : "claudecode", id: "model-" + i, label, contextWindow: 128000,
      efforts: i === 1 ? [] : ["low", "medium", "high", "xhigh"], supportsFast: i === 0,
    }));
    await demo.route("**/api/workspace", async route => {
      const response = await route.fetch();
      const workspace = await response.json();
      const plugins = [{
        name: "codex", displayName: "Codex",
        icon: { mimeType: "image/svg+xml", monochrome: true,
          data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="5" cx="5" cy="5"/></svg>').toString("base64") },
      }];
      await route.fulfill({ response, json: { ...workspace, models, plugins } });
    });
    await demo.goto(site.url + "/#/new");
    const open = demo.locator("[data-act=model]");
    const picker = demo.locator(".menu.mp:not(.is-leaving)");
    const row = key => picker.locator(`.mp-all .mp-row[data-key='${JSON.stringify(key)}'] .mi`);
    await open.click();
    await picker.waitFor();
    // A small menu on the chip; the composer and its draft stay in place.
    const menu = await picker.boundingBox();
    const chip = await open.boundingBox();
    assert.ok(menu.width <= 296 && menu.y + menu.height <= chip.y);
    assert.ok(await demo.locator("#message-form").isVisible());
    assert.equal(await picker.locator(".mp-model").innerText(), "Atlas");
    assert.ok(await picker.locator(".mp-model .logo.mono").evaluate(el => getComputedStyle(el).maskImage.includes("data:image/svg+xml;base64,")));
    assert.equal(await picker.locator(".mp-all").isVisible(), false);
    assert.doesNotMatch(await picker.innerText(), /Codex|Claude Code/);
    await demo.waitForTimeout(360);
    await demo.screenshot({ path: join(output, "model-catalog.png") });
    // Typing searches every model, in the same menu.
    await demo.keyboard.type("nova");
    const query = picker.locator("#mp-q");
    await query.waitFor();
    assert.equal(await query.inputValue(), "nova");
    assert.equal(await picker.locator(".mp-all .mi:visible").count(), 5);
    assert.ok((await picker.boundingBox()).height > menu.height);
    await query.fill("");
    await row(["claudecode", "model-6"]).locator("xpath=..").locator(".mp-star").click();
    await demo.waitForTimeout(360);
    await demo.screenshot({ path: join(output, "model-catalog-all.png") });
    await query.fill("mini atlas");
    assert.equal(await picker.locator(".mp-all .mi:visible").count(), 1);
    await picker.locator(".mp-all .mi:visible").click();
    await picker.locator(".mp-main").waitFor();
    assert.equal(await picker.locator(".mp-slider").count(), 0);
    assert.equal(await picker.locator(".mp-model").innerText(), "Atlas Mini");
    await demo.waitForFunction(() => document.querySelector("[data-act=model] .lbl").textContent === "Atlas Mini");
    // The current model's name opens the list.
    await picker.locator(".mp-model").click();
    await query.waitFor();
    await row(["codex", "model-0"]).focus();
    await demo.keyboard.press("Enter");
    await picker.waitFor({ state: "detached" });
    assert.equal(await demo.locator("[data-act=model] .eff").innerText(), "High");
    await demo.setViewportSize({ width: 320, height: 640 });
    await demo.emulateMedia({ colorScheme: "dark" });
    await open.click();
    await picker.locator(".mp-slider").waitFor();
    await demo.waitForTimeout(360);
    await demo.screenshot({ path: join(output, "model-catalog-mobile.png") });
    const fits = () => picker.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && el.scrollWidth <= el.clientWidth;
    });
    assert.ok(await fits());
    await picker.locator(".mp-model").click();
    await query.waitFor();
    assert.ok(await fits());
    // Favourites lead the list.
    assert.equal(await picker.locator(".mp-all .mp-row").first().getAttribute("data-key"), JSON.stringify(["claudecode", "model-6"]));
    await demo.keyboard.press("Escape");
    await picker.locator(".mp-main").waitFor();
    await demo.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    // A model with nothing to tune opens straight to the list.
    await open.click();
    await picker.locator(".mp-model").click();
    await row(["codex", "model-1"]).click();
    await picker.locator(".mp-main").waitFor();
    await demo.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    await open.click();
    await query.waitFor();
    await demo.keyboard.press("Escape");
    await demo.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });

    // Settings gets its own permitted options, with the same account's favorites.
    await demo.route("**/api/config", async route => {
      const response = await route.fetch();
      const data = await response.json();
      if (!data.options) return route.fulfill({ response });
      data.options.modelRefs = models.map(({ provider, id, label, efforts, supportsFast }) =>
        ({ value: { provider, model: id }, label, efforts, supportsFast }));
      // Older Core versions omitted tuning metadata even for models that support it.
      delete data.options.modelRefs[0].efforts;
      delete data.options.modelRefs[0].supportsFast;
      data.options.modelKeys = models.map(({ provider, id, label }) => ({ provider, value: provider + "/" + id, label }));
      data.options.toolNames = [
        { provider: "files", label: "read", value: "files/read" },
        { provider: "files", label: "write", value: "files/write", disabled: true },
        { provider: "shell", label: "run", value: "shell/run" },
      ];
      data.values.hiddenTools = ["missing/tool"];
      await route.fulfill({ response, json: data });
    });
    await demo.goto(site.url + "/#/settings");
    await demo.locator('.page.set-nav a[href*="provider-"]').click();
    const utility = demo.locator('[data-settings-picker="utilityModel"]');
    await utility.click();
    assert.ok(await fits());
    assert.equal(await picker.locator(".mi").count(), models.length);
    assert.match(await picker.locator(".mi").first().innerText(), /Nova Max/);
    const filter = picker.getByRole("textbox");
    await filter.fill("nothing");
    assert.ok(await picker.getByText("No matching models").isVisible());
    await filter.fill("codex model-1");
    await filter.press("Enter");
    assert.match(await utility.innerText(), /Atlas Mini/);
    assert.equal(await demo.locator('[data-setting-id="utilityModel"] .settings-tuning').count(), 0);
    await demo.setViewportSize({ width: 1280, height: 800 });
    await utility.click();
    await demo.waitForTimeout(300);
    await demo.screenshot({ path: join(output, "settings-models.png") });
    await filter.fill("codex atlas");
    await filter.press("ArrowDown");
    await demo.keyboard.press("Enter");
    const tuning = demo.locator('[data-setting-id="utilityModel"] .settings-tuning');
    await tuning.waitFor();
    assert.deepEqual(await tuning.locator("option").allTextContents(), ["Default", "Low", "Medium", "High", "Extra high"]);
    await demo.locator('[data-settings-picker="hiddenModels"]').click();
    await filter.fill("nova lite");
    await picker.getByRole("checkbox", { name: "Nova Lite" }).click();
    await picker.getByRole("button", { name: "Done" }).click();
    await demo.locator('[data-settings-picker="hiddenTools"]').click();
    assert.ok(await picker.getByRole("checkbox", { name: "missing/tool" }).isChecked());
    assert.ok(await picker.getByRole("checkbox", { name: "write" }).isDisabled());
    await filter.fill("files read");
    assert.equal(await picker.getByRole("checkbox").count(), 1);
    await picker.getByRole("checkbox", { name: "read" }).click();
    await filter.fill("");
    const preview = demo.waitForRequest(req => req.url().endsWith("/api/config") &&
      req.postDataJSON().draft?.hiddenTools?.includes("shell/run"));
    await picker.getByRole("checkbox", { name: "run" }).click();
    assert.deepEqual((await preview).postDataJSON().draft, {
      utilityModel: { provider: "codex", model: "model-0" },
      hiddenModels: ["claudecode/model-5"], hiddenTools: ["missing/tool", "files/read", "shell/run"],
    });
    await demo.screenshot({ path: join(output, "settings-tools.png") });
    await demo.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
  } finally {
    await demo.close();
  }
}
async function inspectLayout() {
  await page.waitForSelector("#composer");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  return page.evaluate(() =>
    ["#composer", ".tools", "#input", ".bar", ".main"].map((s) => {
      const { x, y, width, height } = document.querySelector(s).getBoundingClientRect();
      return [s, x, y, width, height];
    }),
  );
}
try {
  await checkRichMarkdown();
  await page.goto(site.url + "/?_wl_auth=legacy#/new");
  await page.locator("[autocomplete=username]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(site.home, "workspace/signin.png") });
  await page.locator("[autocomplete=username]").fill(site.username);
  assert.equal(new URL(page.url()).search, "");
  const navigations = [];
  page.on("request", request => {
    if (request.isNavigationRequest()) navigations.push(new URL(request.url()).search);
  });
  const sessionCookie = async () => (await page.context().cookies(site.url)).find(c => c.name === "wl_session");
  await page.locator("[autocomplete=current-password]").fill(site.password);
  await click(".auth-submit");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("[data-act=add-project]").waitFor();
  assert.equal(new URL(page.url()).hash, "#/new");
  assert.equal(new URL(page.url()).search, "");
  assert.equal((await sessionCookie())?.httpOnly, true);
  assert.equal(await page.evaluate(() => document.cookie.includes("wl_session=")), false);
  await click("[data-act=add-project]");
  // The landing's Add project opens the editor in place, without the sidebar drawer.
  assert.ok(await page.locator(".main .first-project-slot .project-form").isVisible());
  assert.equal(await page.locator(".project-menu").count(), 0);
  assert.equal(await page.locator("#app").getAttribute("data-drawer"), "closed");
  assert.ok(await page.locator(".main [data-browse-folder]").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Escape");
  await page.locator(".main [data-act=add-project]").waitFor();
  assert.ok(await page.locator("[data-act=add-project]").evaluate(el => el === document.activeElement));
  await click("[data-act=add-project]");
  await click(".main [data-cancel]");
  assert.ok(await page.locator("[data-act=add-project]").evaluate(el => el === document.activeElement));
  await click("[data-act=add-project]");
  assert.equal(await page.locator(".main .project-head button").getAttribute("aria-label"), "Back");
  // Add project from the palette or sidebar reuses the one landing editor, keeping typing and focus.
  await page.locator(".main [name=project]").fill("Draft");
  await page.keyboard.press("Control+K");
  await page.locator(".palette").waitFor();
  await page.locator(".palette").getByText("Add project").first().click();
  assert.equal(await page.locator(".project-editor").count(), 1);
  assert.equal(await page.locator(".project-menu").count(), 0);
  assert.equal(await page.locator(".main [name=project]").inputValue(), "Draft");
  await page.locator("[data-act=drawer]").click();
  await page.locator(".side-full .project-btn").click();
  assert.equal(await page.locator(".project-editor").count(), 1);
  assert.equal(await page.locator(".project-menu").count(), 0);
  assert.equal(await page.locator(".main [name=project]").inputValue(), "Draft");
  assert.equal(await page.locator("#app").getAttribute("data-drawer"), "closed");
  await page.locator(".main [name=project]").fill("");
  assert.equal(await page.locator(".project-browser").isVisible(), false);
  await page.getByRole("button", { name: "Choose folder" }).click();
  assert.equal(await page.locator(".project-form").isVisible(), false);
  await click('[aria-label="Open src"]');
  await page.waitForSelector('[data-folder-up]:enabled');
  assert.equal(await page.locator(".project-browser-head strong").innerText(), "src");
  assert.equal(await page.locator("[name=project]").inputValue(), "");
  await click("[data-folder-up]");
  await page.waitForSelector('[aria-label="Open src"]');
  await shot("folder-browser");
  await click("[data-use-folder]");
  assert.equal(await page.locator("[data-browse-folder]").innerText(), "workspace");
  assert.equal(await page.locator("[name=project]").inputValue(), "workspace");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), "reduce");
  await page.locator("[name=project]").fill("Windline");
  await click('[data-preset="star"]');
  await page.locator("[name=defaultModel]").click();
  await page.getByRole("listbox", { name: "Default model" }).waitFor();
  assert.equal(await page.locator(".choice-menu .mi").count(), 2);
  await page.keyboard.press("Escape");
  await click(".workspace-form .solid");
  await page.waitForSelector("#input");
  await page.locator("#input").blur();
  await page.waitForSelector(".project-btn .project-icon.mono");
  await click(".proj-link");
  await page.waitForSelector(".project-option .project-icon.mono");
  await click("[data-edit]");
  await page.waitForSelector('[data-preset="star"][aria-pressed=true]');
  await page.locator('.project-icons input[type=file]').setInputFiles({
    name: "test.svg", mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><circle cx="15" cy="15" r="15" fill="blue"/></svg>'),
  });
  await page.waitForSelector('[data-icon-upload][aria-pressed=true]');
  await click(".project-form .solid");
  await page.waitForSelector(".project-btn .project-icon:not(.mono)");
  await click(".project-btn");
  await click("[data-edit]");
  await page.waitForSelector('[data-icon-upload][aria-pressed=true]');
  await click('[data-preset="folder"]');
  await click(".project-form .solid");
  await page.waitForSelector('.project-btn use[href="#i-folder"]', { state: "attached" });
  await page.keyboard.press("Escape");
  await click(".proj-link");
  await shot("switch-project");
  assert.equal(await page.locator(".project-btn").isVisible(), false);
  assert.doesNotMatch(await page.locator(".project-slot").innerText(), /workspace/);
  await page.locator(".project-menu input").fill("absent");
  await page.waitForSelector(".project-menu .mp-empty");
  await page.locator(".project-menu input").fill("/workspace");
  await page.waitForSelector(".project-results .mi");
  const picker = await page.waitForSelector(".project-menu");
  await click('[data-add-project]');
  await page.locator("[name=project]").fill("My draft project");
  await click("[data-browse-folder]");
  await click('[aria-label="Open src"]');
  await page.waitForSelector('[data-folder-up]:enabled');
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("[data-browse-folder]").innerText(), "Choose folder");
  assert.equal(await page.locator("[name=project]").inputValue(), "My draft project");
  assert.ok(await picker.evaluate(el => el.isConnected && el.contains(document.querySelector(".workspace-form"))));
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.ok(await picker.evaluate(el => !!el.closest(".side-full")));
  await shot("project-expanded");
  assert.ok(await picker.evaluate(el => {
    const form = el.querySelector(".workspace-form").getBoundingClientRect();
    return form.left >= el.getBoundingClientRect().left && form.right <= el.getBoundingClientRect().right;
  }));
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".project-menu .mp-search input").inputValue(), "/workspace");
  assert.ok(await page.locator('[data-add-project]').evaluate(el => el === document.activeElement));
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const [width, height, colorScheme] of [
    [1280, 800, "light"],
    [390, 844, "dark"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    const layout = await inspectLayout();
    console.log("New session", layout);
    if (process.env.REFERENCE_URL) {
      const reference = await browser.newPage({ viewport: { width, height }, colorScheme });
      await reference.goto(process.env.REFERENCE_URL);
      await reference.waitForSelector("#composer");
      await reference.evaluate(() => document.fonts.ready);
      const geometry = await reference.evaluate(() =>
        ["#composer", ".tools", "#input", ".bar", ".main"].map((s) => {
          const { x, y, width, height } = document.querySelector(s).getBoundingClientRect();
          return [s, x, y, width, height];
        }),
      );
      await reference.screenshot({ path: join(output, "reference-" + width + ".png") });
      await reference.close();
      assert.deepEqual(layout, geometry);
    }
    await shot("new-" + width);
    if (width === 390) await checkMobileToolbar();
    else assert.ok(await page.locator(".approval-label").isVisible());
  }
  await click("[data-act=attach]");
  assert.equal(await page.getByRole("menu", { name: "Attach" }).innerText(), "Images\nFiles");
  await page.keyboard.press("Escape");
  await click("[data-act=approval]");
  const approvalMenu = page.getByRole("menu", { name: "Approval behavior" });
  assert.deepEqual(await approvalMenu.locator(".approval-name").allInnerTexts(), ["Manual", "Auto", "Bypass", "Restricted"]);
  assert.equal(await approvalMenu.locator('[data-mode="bypass"] .approval-hint').innerText(), "Approve every permitted tool without asking");
  assert.equal(await page.locator(".approval-option").count(), 4);
  await page.locator('.approval-option[data-mode="bypass"]').click();
  assert.equal(await page.getByRole("dialog", { name: "Confirm Bypass mode" }).count(), 0);
  assert.equal(await page.locator("[data-act=approval]").getAttribute("aria-label"), "Approval behavior: Bypass");
  await click("[data-act=approval]");
  await approvalMenu.getByRole("menuitemradio", { name: "Auto" }).click();
  assert.equal(await page.locator("[data-act=approval]").getAttribute("aria-label"), "Approval behavior: Auto");
  await page.setViewportSize({ width: 1280, height: 800 });
  await click("[data-act=approval]");
  await shot("approval-desktop");
  await page.keyboard.press("Escape");
  await checkManualFolder();
  await checkModelCatalog();
  await click(".proj-link");
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.locator(".project-results .mi").first().evaluate(el => el === document.activeElement));
  await click('[data-add-project]');
  await shot("project-expanded-desktop");
  await click('.project-editor [data-cancel]');
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await click("[data-act=approval]");
  await shot("approval-mobile");
  await page.keyboard.press("Escape");
  await click("[data-act=model]");
  await shot("model-picker");
  assert.equal(await page.locator(".menu-scrim").count(), 0);
  assert.ok(await page.locator(".menu.mp").isVisible());
  assert.ok(await page.locator("#message-form").isVisible());
  assert.equal(await page.locator(`.mp-row[data-key*='"auto-review"']`).count(), 0);
  assert.equal(await page.locator(`.mp-row[data-key*='"reserve"']`).count(), 0);
  assert.equal(await page.locator("[data-act=effort], [data-act=fast]").count(), 0);
  assert.doesNotMatch(await page.locator(".mp").innerText(), /reasoning/i);
  await setEffort(3);
  await effortIs("Extra high");
  assert.equal(await page.locator(".mp-effort").innerText(), "Extra high");
  const fastMode = page.getByRole("button", { name: "Fast mode" });
  assert.equal(await fastMode.getAttribute("aria-pressed"), "true");
  await fastMode.click();
  assert.equal(await fastMode.getAttribute("aria-pressed"), "false");
  await fastMode.click();
  assert.equal(await fastMode.getAttribute("aria-pressed"), "true");
  await page.locator(".mp-slider input").focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await effortIs("Medium");
  await page.keyboard.press("Escape");
  await page.locator("#input").fill("How should I inspect this TypeScript project?");
  await page.evaluate(() => {
    const files = new DataTransfer();
    for (const [name, data] of [
      ["notes.md", "Check the entry point"],
      ["main.ts", "export const ready = true;"],
    ])
      files.items.add(new File([data], name, { type: "text/plain" }));
    document
      .querySelector("#input")
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  });
  await page.waitForSelector(".att-open");
  const draft = await page.locator("#input").inputValue();
  await click("[data-act=model]");
  await page.keyboard.press("Escape");
  await page.locator(".menu.mp").waitFor({ state: "detached" });
  assert.equal(await page.locator("#input").inputValue(), draft);
  assert.equal(await page.locator(".att-open").count(), 2);
  await click(".send");
  await page.waitForSelector(".reply > .prose");
  assert.equal(createdSessions.at(-1)?.model.fast, true);
  assert.equal(createdSessions.at(-1)?.model.effort, "medium");
  assert.equal(createdSessions.at(-1)?.approvalMode, "auto");
  const createdHash = await page.evaluate(() => location.hash);
  const projectHeading = await page.locator(".bar h1 > .crumb").elementHandle();
  const projectSeparator = await page.locator(".bar h1 > .crumb-sep").elementHandle();
  await page.setViewportSize({ width: 1280, height: 800 });
  await click(".bar h1 > .crumb");
  await page.waitForURL("**/#/new");
  await page.waitForSelector(".landing #composer");
  assert.ok(await page.locator("#input").evaluate(el => el === document.activeElement));
  assert.equal(await page.locator("[data-act=approval]").getAttribute("aria-label"), "Approval behavior: Manual");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate((hash) => { location.hash = hash; }, createdHash);
  await page.locator("#scroll").waitFor();
  assert.equal(await page.locator(".empty .wind-mark").count(), 0);
  assert.ok(await projectHeading.evaluate(el => el.isConnected));
  assert.ok(await projectSeparator.evaluate(el => el.isConnected));
  await page.waitForSelector(".reply-meta");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.copiedText = text; } },
  }));
  const copyCode = page.getByRole("button", { name: "Copy code" });
  assert.equal(await copyCode.evaluate(el => getComputedStyle(el).opacity), "1");
  await copyCode.focus();
  await copyCode.press("Enter");
  await copyCode.locator('use[href="#i-check"]').waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => window.copiedText), "bun test\nbun run typecheck");
  await page.getByRole("button", { name: "Copy reply" }).click();
  assert.ok((await page.evaluate(() => window.copiedText)).includes("```sh\nbun test\nbun run typecheck\n```"));
  await page.reload();
  await page.waitForSelector(".reply-meta");
  await page.waitForSelector('[data-act=approval][data-approval="auto"]:enabled');
  await click("[data-act=model]");
  await setEffort(2);
  await effortIs("High");
  await shot("session-model-picker");
  const atLatest = () => page.locator("#scroll").evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2);
  assert.ok(await atLatest());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#composer").getAnimations().length);
  assert.ok(await atLatest());
  assert.ok(await page.locator("[data-act=model]").evaluate(el => el === document.activeElement));
  await page.reload();
  await click("[data-act=model]");
  await effortIs("High");
  await page.keyboard.press("Escape");
  await click("[data-act=approval]");
  await page.getByRole("menuitemradio", { name: /^Restricted/ }).click();
  await page.waitForSelector('[data-act=approval][data-approval="restricted"]:enabled');
  await page.reload();
  await page.waitForSelector('[data-act=approval][data-approval="restricted"]:enabled');
  await page.waitForSelector(".reply-meta");
  await shot("mobile-dark");
  await checkPrompt();
  await page.setViewportSize({ width: 320, height: 700 });
  await shot("approval-narrow");
  await checkMobileToolbar();
  const transcript = page.locator("#scroll");
  await transcript.evaluate(el => { el.scrollTop = 12; });
  const readingAt = await transcript.evaluate(el => el.scrollTop);
  await click("[data-act=model]");
  await page.waitForFunction(() => !document.querySelector("#composer").getAnimations().length);
  assert.equal(await transcript.evaluate(el => el.scrollTop), readingAt);
  await click(".bar h1");
  await page.waitForFunction(() => !document.querySelector("#composer").getAnimations().length);
  assert.equal(await transcript.evaluate(el => el.scrollTop), readingAt);
  await page.locator("#message-form").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("[data-act=att-peek]:last-child");
  await page.waitForSelector(".peek-text:not(.is-loading)");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(".peek-text:not(.is-loading)");
  await shot("preview");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".peek", { state: "detached" });
  await page.emulateMedia({ colorScheme: "light" });
  await shot("mobile-light");
  await checkPromptMarkdown();
  await checkReplyFiles();
  await checkLinkPreview();
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  try {
    const touch = await phone.newPage();
    touch.on("pageerror", (e) => errors.push(e.message));
    touch.setDefaultTimeout(5500);
    await touch.goto(page.url());
    await touch.locator("[data-act=model]").tap();
    await touch.locator(".menu.mp").waitFor();
    const resizes = await touch.locator("#composer").evaluate(el =>
      el.getAnimations().some(animation => animation.effect.getKeyframes().some(frame => "height" in frame)),
    );
    assert.equal(resizes, false);
    await touch.locator("[data-act=model]").tap();
    await touch.locator(".menu.mp").waitFor({ state: "detached" });
    await touch.locator("[data-act=att-peek]").last().tap();
    await touch.waitForSelector(".peek-text:not(.is-loading)");
    assert.equal(await touch.evaluate(() => document.documentElement.dataset.motion), "reduce");
    const first = await touch.locator(".peek-text").innerText();
    const cd = await phone.newCDPSession(touch);
    const swipe = async (x, y, dx, dy) => {
      await cd.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 5; i++)
        await cd.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + (dx * i) / 5, y: y + (dy * i) / 5 }],
        });
      await cd.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await swipe(55, 540, 180, 0);
    await touch.waitForFunction((before) => {
      const active = document.querySelector(".peek-text:not(.is-loading)");
      return active && active.innerText !== before;
    }, first);
    await swipe(160, 445, 0, 180);
    await touch.waitForSelector(".peek", { state: "detached" });
    await touch.goto(site.url + "/#/new");
    // This is a same-document route change. Let the landing transition finish after the swipe.
    await touch.locator(".landing").evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true })
      .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)));
    // Chromium can consume the first tap after a CDP swipe without sending a click.
    const projectLink = touch.locator(".proj-link");
    await projectLink.tap();
    if (await projectLink.getAttribute("aria-expanded") === "false") await projectLink.tap();
    await touch.locator('[data-edit]').tap();
    await touch.locator('[name="defaultModel"]').tap();
    const choices = touch.locator(".choice-menu");
    await choices.waitFor();
    const box = await choices.boundingBox();
    assert.ok(Math.abs(box.y + box.height / 2 - 422) < 2);
    await choices.getByRole("option", { name: /Project Inspector/ }).tap();
    assert.equal(await touch.locator('[name="defaultModel"]').inputValue(), "0");
    await touch.locator("[data-cancel]").tap();
    await touch.waitForSelector('.project-menu [data-edit]');
    await touch.locator("[data-close-projects]").tap();
    await touch.waitForSelector(".drawer-scrim", { state: "hidden" });
    await touch.waitForSelector(".dialog, .choice-menu", { state: "detached" });
    await touch.goto(site.url + "/#/settings");
    await touch.locator(".page.set-nav").waitFor();
    await touch.waitForTimeout(400);
    await touch.screenshot({ path: join(output, "mobile-settings.png") });
    const agentSettings = touch.locator('.page.set-nav a[href*="provider-"]');
    assert.equal((await agentSettings.innerText()).trim(), "Windline Agent");
    await agentSettings.tap();
    const heading = touch.getByRole("heading", { name: "Requests", exact: true });
    await heading.waitFor();
    assert.equal(await touch.locator(".bar h1").innerText(), "Windline Agent");
    assert.ok(await heading.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 16);
    await touch.locator('[data-settings-input="queueMode"]').tap();
    await touch.locator(".choice-menu").waitFor();
    await touch.waitForTimeout(400);
    await touch.screenshot({ path: join(output, "mobile-choices.png") });
    await touch.keyboard.press("Escape");
    await touch.waitForSelector(".choice-menu", { state: "detached" });
    const mobileModel = touch.locator('[data-setting-id="defaultModel"]');
    await mobileModel.locator("[data-settings-picker]").tap();
    const modelChoices = touch.locator(".settings-choices");
    assert.equal(await modelChoices.locator(".mp-row").count(), 1);
    await touch.waitForTimeout(300);
    await touch.screenshot({ path: join(output, "mobile-model-choices.png") });
    await modelChoices.locator(".mi").tap();
    const mobileEffort = mobileModel.getByLabel("Effort");
    await mobileEffort.tap();
    await touch.locator(".choice-menu").getByRole("option", { name: "High", exact: true }).tap();
    const mobileFast = mobileModel.getByRole("button", { name: "Fast mode" });
    await mobileFast.tap();
    assert.equal(await mobileFast.getAttribute("aria-pressed"), "false");
    const mobileBar = touch.locator(".settings-save-bar");
    await mobileBar.waitFor();
    assert.equal(await mobileBar.getByRole("status").innerText(), "1 unsaved change");
    const barBounds = await mobileBar.boundingBox();
    assert.ok(barBounds.y + barBounds.height <= 844 && barBounds.y > 740);
    const scroll = touch.locator(".settings-scroll");
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await touch.waitForTimeout(250);
    assert.deepEqual(await mobileBar.boundingBox(), barBounds);
    const lastField = await touch.locator('[data-setting-id="compactionThreshold"]').boundingBox();
    assert.ok(lastField.y + lastField.height <= barBounds.y);
    await touch.screenshot({ path: join(output, "mobile-unsaved.png") });
    const beforeDiscard = await scroll.evaluate(el => el.scrollTop);
    await mobileBar.getByRole("button", { name: "Discard" }).tap();
    await mobileBar.waitFor({ state: "detached" });
    assert.equal(await scroll.evaluate(el => el.scrollTop), beforeDiscard);
    assert.equal(JSON.parse(await mobileEffort.inputValue()), "medium");
    assert.equal(await mobileFast.getAttribute("aria-pressed"), "true");
  } finally {
    await phone.close();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.mouse.move(0, 0);
  await page.locator("#input").focus();
  await shot("desktop-light");
  const visibleSession = page.locator(".session-viewport .srow").first();
  const projectSlot = await page.locator(".project-slot").elementHandle();
  await click(".project-btn");
  await shot("projects-with-sessions");
  assert.ok(await visibleSession.isVisible());
  assert.ok(await projectSlot.evaluate(el => el.contains(document.querySelector(".project-menu"))));
  await click("[data-add-project]");
  await shot("add-with-sessions");
  assert.ok(await visibleSession.isVisible());
  const folders = "**/api/listProjectDirectories";
  await page.route(folders, async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.dirs = Array.from({ length: 45 }, (_, i) => ({ name: "Folder " + i, path: data.path + "/" + i }));
    await route.fulfill({ response, json: data });
  });
  await click("[data-browse-folder]");
  await page.locator(".project-browser-dir").last().waitFor();
  await shot("folders-full-sidebar");
  assert.ok(await visibleSession.isHidden());
  assert.ok(await page.locator(".project-browser-list").evaluate(el => el.scrollHeight > el.clientHeight));
  assert.ok(await page.locator("[data-use-folder]").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await page.unroute(folders);
  await page.keyboard.press("Escape");
  await visibleSession.waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".project-btn").waitFor();
  await checkApprovalRequest();
  await checkToolGroups();
  await checkJobInterrupt();
  await checkAutomationInterrupt();
  await checkPrompt();
  await click('[data-open-file="src/index.ts"]');
  await page.locator(".v-body").getByText("formatGreeting", { exact: false }).first().waitFor();
  await page.locator(".v-body .token.keyword").first().waitFor();
  await shot("viewer");
  await page.keyboard.press("Escape");
  await click("[data-act=context]");
  await page
    .locator(".ctx-txt")
    .getByText(/of 28K tokens/)
    .waitFor();
  await shot("context-usage");
  const usageRow = await page.locator(".ctx-row").boundingBox();
  const compactButton = await page.locator(".ctx-pop [data-act=compact]").boundingBox();
  assert.ok(compactButton.y >= usageRow.y + usageRow.height + 12);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".reply-usage").count(), 0);
  await click("[data-act=trace]");
  assert.doesNotMatch(await page.locator(".steps").innerText(), /Token usage/);
  await click("[data-act=step]");
  await click("[data-act=collapse]");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("desktop-dark");
  await click("[data-act=expand]");
  await page.locator("#input").fill("My draft");
  await page.keyboard.press("Control+k");
  await page.locator(".palette input").fill("inspect");
  await page.waitForSelector(".pal-item");
  await page.locator(".pal-filters [name=filter]").click();
  await page.locator(".choice-menu").getByRole("option", { name: "Active", exact: true }).click();
  assert.equal(await page.locator(".pal-filters [name=filter]").inputValue(), "active");
  await shot("search");
  await page.keyboard.press("Escape");
  await click('a[href="#/settings"]');
  const usageToggle = page.locator("#local-setting-showTokenUsage");
  await usageToggle.waitFor({ state: "attached" });
  assert.equal(await usageToggle.isChecked(), false);
  await page.locator('label[for="local-setting-showTokenUsage"]').click();
  assert.equal(await usageToggle.isChecked(), true);
  const follow = page.locator("#local-setting-autoScroll");
  assert.equal(await follow.isChecked(), true);
  await page.locator('label[for="local-setting-autoScroll"]').click();
  assert.equal(await follow.isChecked(), false);
  assert.equal(await page.locator("#local-setting-notificationSounds").isChecked(), false);
  assert.equal(await page.locator("#local-setting-desktopNotifications").isChecked(), false);
  await shot("chat-settings");
  await click('.set-nav a[href="#/settings/appearance"]');
  await page.waitForSelector("#local-setting-chatFontSize");
  assert.equal(await follow.count(), 0);
  for (const [key, value] of [["chatFontSize", "16px"], ["codeFontSize", "14px"], ["conversationWidth", "Wide"]]) {
    await page.locator("#local-setting-" + key).click();
    await page.locator(".choice-menu").getByRole("option", { name: value, exact: true }).click();
  }
  await page.goBack();
  await follow.waitFor({ state: "attached" });
  assert.equal(await follow.isChecked(), false);
  await click('.set-nav a[href*="provider-"]');
  await page.waitForSelector('[data-settings-input="queueMode"]');
  await shot("settings");
  assert.doesNotMatch(await page.locator(".page").innerText(), /Settings lifetime|Applies now|Save to apply/);
  const formLayout = () => page.locator(".settings-input").evaluateAll(rows => rows.map(row => [row.offsetTop, row.offsetHeight]));
  const cleanLayout = await formLayout();
  assert.equal(await page.locator(".settings-panel").count(), 4);
  assert.equal(await page.locator('[data-setting-id="autoApproveTools"]').count(), 0);
  for (const id of ["discovery", "modelCatalog", "hiddenModels", "summarizerModel", "hiddenTools"]) {
    assert.equal(await page.locator(`[data-setting-id="${id}"]`).count(), 1);
  }
  await page.locator('[data-settings-input="queueMode"]').click();
  await page.locator(".choice-menu").getByRole("option", { name: /^interrupt$/i }).click();
  await page.waitForSelector(".settings-save-bar");
  assert.equal(await page.locator(".settings-save-bar [role=status]").innerText(), "1 unsaved change");
  assert.deepEqual(await formLayout(), cleanLayout);
  const modelField = page.locator('[data-setting-id="defaultModel"]');
  const effort = modelField.getByLabel("Effort");
  await effort.press("Enter");
  await page.locator(".choice-menu").getByRole("option", { name: "High", exact: true }).click();
  const fast = modelField.getByRole("button", { name: "Fast mode" });
  assert.equal(await fast.getAttribute("aria-pressed"), "true");
  await fast.press("Space");
  assert.equal(await fast.getAttribute("aria-pressed"), "false");
  await fast.locator(".bolt").click();
  assert.equal(await fast.getAttribute("aria-pressed"), "true");
  await page.waitForSelector(".settings-save-bar");
  assert.equal(await page.locator(".settings-save-bar [role=status]").innerText(), "2 unsaved changes");
  const defaultApprovals = page.locator('[data-settings-input="defaultApprovalMode"]');
  assert.equal(JSON.parse(await defaultApprovals.inputValue()), "manual");
  await defaultApprovals.click();
  await page.locator(".choice-menu").getByRole("option", { name: /^auto$/i }).click();
  await shot("unsaved");
  assert.equal(await page.locator('[data-settings-clear],[data-settings-field-clear]').count(), 0);
  assert.deepEqual(await formLayout(), cleanLayout);
  const save = page.waitForRequest(req => req.url().endsWith("/api/config") && req.postDataJSON().method === "patch");
  await click('[data-settings-op="save"]');
  assert.deepEqual((await save).postDataJSON().patch.defaultModel,
    { provider: "windline-test-inference", model: "project-inspector", effort: "high", fast: true });
  await page.waitForSelector('[data-settings-op="save"]', { state: "hidden" });
  assert.deepEqual(await formLayout(), cleanLayout);
  assert.equal(JSON.parse(await effort.inputValue()), "high");
  assert.equal(await fast.getAttribute("aria-pressed"), "true");
  assert.equal(JSON.parse(await page.locator('[data-settings-input="queueMode"]').inputValue()), "interrupt");
  assert.equal(JSON.parse(await defaultApprovals.inputValue()), "auto");
  await page.goBack();
  await page.goBack();
  await page.waitForSelector("#input");
  assert.equal(await page.locator("#input").inputValue(), "My draft");
  await page.waitForFunction(() => newApprovalMode() === "auto");
  assert.equal(await page.locator("[data-act=approval]").getAttribute("data-approval"), "restricted");
  const usageLine = page.locator(".reply-meta + .reply-usage");
  await usageLine.waitFor();
  assert.doesNotMatch(await usageLine.innerText(), /\btokens\b/i);
  assert.match(await usageLine.innerText(), /[0-9] in/);
  assert.match(await usageLine.innerText(), /[0-9] out/);
  assert.equal(await page.locator(".prose").first().evaluate(el => getComputedStyle(el).fontSize), "16px");
  assert.equal(await page.locator(".column").first().evaluate(el => getComputedStyle(el).maxWidth), "960px");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--code-size")), "14px");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("wl:settings")).autoScroll), false);
  await shot("reply-usage");
  // Exercise the incremental text path with enough new lines to overflow the viewport.
  const held = await page.evaluate(async () => {
    const scroll = document.querySelector("#scroll");
    const current = session(state.route.id);
    const turns = state.turns[current.id];
    const turn = turns.at(-1);
    const update = async () => {
      scheduleStreamTurn(current, turns.length - 1);
      await new Promise(requestAnimationFrame);
    };
    scroll.scrollTop = scroll.scrollHeight;
    const before = scroll.scrollTop;
    turn.blocks.push({ p: "More text.\n\n".repeat(60) });
    await update();
    const stayed = scroll.scrollTop === before && scroll.scrollHeight - scroll.clientHeight > before + 200;
    turn.blocks.pop();
    await update();
    return stayed;
  });
  assert.equal(held, true);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.locator("#input").fill("Please check again");
  await click(".send");
  await page.waitForSelector(".stop");
  await checkMobileToolbar();
  await page.locator("#input").fill("Follow up");
  await click(".send:not(.stop)");
  await click("[data-act=cancel-queue]");
  await click("[data-act=stop]");
  await page.waitForSelector(".stop", { state: "hidden" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await click("[data-act=session-menu]");
  await click("[data-a=rename]");
  await page.locator("#rn").fill("Inspect service");
  await page.keyboard.press("Enter");
  await page.locator("h1").filter({ hasText: "Inspect service" }).waitFor();
  await click("[data-act=session-menu]");
  await click("[data-a=pin]");
  await page.getByText("Pinned", { exact: true }).first().waitFor();
  await click("[data-act=session-menu]");
  await click("[data-a=archive]");
  await click("[data-act=restore]");
  await page.waitForSelector("#input");
  await click("[data-act=fork]");
  await page.waitForSelector(".origin");
  await click(".origin");
  await page.locator("h1").filter({ hasText: "Inspect service" }).waitFor();
  const parentRow = page.locator(".srow").filter({ has: page.getByText("Inspect service", { exact: true }) });
  const childRow = page.locator(".srow").filter({ hasText: "(fork)" });
  await childRow.locator("a").dragTo(parentRow.locator("a"));
  await page.locator(".kids .srow").filter({ hasText: "(fork)" }).waitFor();
  await shot("nested");
  await page.reload();
  await page.locator(".kids .srow").filter({ hasText: "(fork)" }).waitFor();
  // The top-level drop zone only appears once the drag has started.
  const childBox = await childRow.locator("a").boundingBox();
  await page.mouse.move(childBox.x + 45, childBox.y + 14);
  await page.mouse.down();
  await page.mouse.move(childBox.x + 60, childBox.y + 14, { steps: 4 });
  await page.locator(".detach-session").waitFor();
  const dropBox = await page.locator(".detach-session").boundingBox();
  await page.mouse.move(dropBox.x + 40, dropBox.y + 14, { steps: 12 });
  await page.mouse.up();
  await page.locator(".list > .srow").filter({ hasText: "(fork)" }).waitFor();
  await page.getByRole("button", { name: "Actions for Inspect service (fork)" }).click();
  await page.getByRole("menuitem", { name: "Set parent" }).click();
  await page.getByRole("menuitem", { name: "Inspect service" }).click();
  await page.locator(".kids .srow").filter({ hasText: "(fork)" }).waitFor();
  await page.getByRole("button", { name: "Actions for Inspect service (fork)" }).click();
  await page.getByRole("menuitem", { name: "Remove parent" }).click();
  await page.locator(".list > .srow").filter({ hasText: "(fork)" }).waitFor();
  await click(".bar h1 > .crumb");
  await page.waitForSelector('.landing [data-act=approval][data-approval="auto"]');
  await page.locator("#input").fill("Use the configured approval mode");
  await click(".send");
  await page.waitForSelector(".reply > .prose");
  assert.equal(createdSessions.at(-1)?.approvalMode, "auto");
  await click("[data-act=account]");
  await click("[data-act=sign-out]");
  await page.waitForSelector("#signin-form");
  await shot("signin");
  assert.equal(await sessionCookie(), undefined);
  assert.equal(new URL(page.url()).search, "");
  assert.ok(navigations.length >= 2 && navigations.every(search => !search));
  assert.deepEqual(errors, []);
  console.log("Browser checks passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-650));
  await page.screenshot({ path: join(output, "failure.png") });
  throw e;
} finally {
  await browser.close();
}
