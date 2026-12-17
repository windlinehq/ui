import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
const site = JSON.parse(readFileSync(0, "utf8"));
const output = process.env.SCREENSHOTS || "screenshots";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const errors = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
page.setDefaultTimeout(5500);
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().endsWith("auth/session")) console.error(r.status(), r.url().split("?")[0]);
});
const click = (selector) => page.locator(selector).first().click();
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(520);
  await page.screenshot({ path: join(output, name + ".png") });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
};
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
  await page.goto(site.url);
  await page.locator("[autocomplete=username]").fill(site.username);
  await page.locator("[autocomplete=current-password]").fill(site.password);
  await click(".auth-submit");
  await click("[data-act=add-project]");
  await page.locator("[name=project]").fill("Windline");
  await page.locator("[name=folder]").fill(site.home + "/workspace");
  await click(".workspace-form .solid");
  await page.waitForSelector("#input");
  await page.locator("#input").blur();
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
  }
  await click("[data-act=model]");
  await click(".mp-m .mi");
  await click("[data-act=effort]");
  await click('[data-e="Medium"]');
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
  await click(".send");
  await page.waitForSelector(".prose");
  await page.reload();
  await page.waitForSelector(".reply-meta");
  await shot("mobile-dark");
  await click("[data-act=att-peek]:last-child");
  await page.waitForSelector(".peek-text:not(.is-loading)");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(".peek-text:not(.is-loading)");
  await shot("preview");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".peek", { state: "detached" });
  await page.emulateMedia({ colorScheme: "light" });
  await shot("mobile-light");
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
  } finally {
    await phone.close();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.mouse.move(0, 0);
  await page.locator("#input").focus();
  await shot("desktop-light");
  await click('[data-open-file="src/index.ts"]');
  await page.locator(".v-body").getByText("formatGreeting", { exact: false }).first().waitFor();
  await shot("viewer");
  await page.keyboard.press("Escape");
  await click("[data-act=context]");
  await page
    .locator(".ctx-txt")
    .getByText(/of 32K tokens/)
    .waitFor();
  await page.keyboard.press("Escape");
  await click("[data-act=trace]");
  await click("[data-act=step]");
  await click("[data-act=collapse]");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("desktop-dark");
  await click("[data-act=expand]");
  await page.locator("#input").fill("My draft");
  await page.keyboard.press("Control+k");
  await page.locator(".palette input").fill("inspect");
  await page.waitForSelector(".pal-item");
  await shot("search");
  await page.keyboard.press("Escape");
  await click('a[href="#/settings"]');
  await click('.set-nav a[href*="provider-"]');
  await page.waitForSelector('[data-settings-input="queueMode"]');
  await shot("settings");
  await page.locator('[data-settings-input="queueMode"]').selectOption("interrupt");
  await page.waitForTimeout(300);
  const effort = page
    .locator('[data-setting-id="defaultModel"] select')
    .filter({ has: page.locator('option[value="xhigh"]') });
  await effort.selectOption("high");
  await click('[data-settings-op="save"]');
  await page.waitForSelector('[data-settings-op="save"]', { state: "hidden" });
  await page.goBack();
  await page.goBack();
  await page.waitForSelector("#input");
  assert.equal(await page.locator("#input").inputValue(), "My draft");
  await page.locator("#input").fill("Please check again");
  await click(".send");
  await page.waitForSelector(".stop");
  await page.locator("#input").fill("Follow up");
  await click(".send:not(.stop)");
  await click("[data-act=cancel-queue]");
  await click("[data-act=stop]");
  await page.waitForSelector(".stop", { state: "hidden" });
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
  await click("[data-act=account]");
  await click("[data-act=sign-out]");
  await page.waitForSelector("#signin-form");
  await shot("signin");
  assert.deepEqual(errors, []);
  console.log("Browser checks passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-650));
  await page.screenshot({ path: join(output, "failure.png") });
  throw e;
} finally {
  await browser.close();
}
