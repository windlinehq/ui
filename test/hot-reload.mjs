import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const site = JSON.parse(readFileSync(0, "utf8"));
const root = join(site.home, "plugins/windline-ui");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(site.url);
  await page.locator("[autocomplete=username]").fill(site.username);
  const css = join(root, "web/style.css");
  await writeFile(css + ".tmp", await readFile(css, "utf8") + "\n:root { --test-save: one; }");
  await rename(css + ".tmp", css);
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--test-save").trim() === "one");
  assert.equal(await page.locator("[autocomplete=username]").inputValue(), site.username);
  await page.locator("[autocomplete=current-password]").fill(site.password);
  await page.locator(".auth-submit").click();
  await page.locator("[data-act=add-project]").first().click();
  await page.getByRole("button", { name: "Choose folder" }).click();
  await page.locator("[data-use-folder]").click();
  await page.locator("[name=project]").fill("Test");
  await page.locator(".workspace-form .solid").first().click();
  await page.locator("#input").fill("Keep my draft");
  await page.evaluate(() => { window.samePage = true; });

  await appendFile(css, "\n:root { --test-save: two; }");
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--test-save").trim() === "two");
  await appendFile(join(root, "themes/mono/theme.css"), "\n:root { --test-theme: edited; }");
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--test-theme").trim() === "edited");
  assert.equal(await page.evaluate(() => window.samePage), true);

  const js = join(root, "web/app.js");
  const original = await readFile(js, "utf8");
  const version = async () => (await fetch(site.url + "/ui-version.json")).json();
  const before = await version();
  await appendFile(js, "\nconst broken = ;");
  await page.getByText(/UI rebuild failed/).waitFor();
  assert.deepEqual(await version(), before);
  await writeFile(js, original + "\nwindow.newUi = true;");
  await page.waitForFunction(() => window.newUi);
  assert.equal(await page.locator("#input").inputValue(), "Keep my draft");
  assert.equal(await page.evaluate(() => window.samePage), undefined);

  await page.evaluate(() => WindlineAttach.add("other", [new File(["test"], "test.txt")]));
  await appendFile(join(root, "web/markdown/md-render.ts"), "\nglobalThis.nestedEdit = true;");
  await page.getByText(/UI update waiting/).waitFor();
  assert.equal(await page.evaluate(() => WindlineAttach.hasDrafts()), true);
  await page.evaluate(() => WindlineAttach.drop("other"));
  await page.waitForFunction(() => window.nestedEdit);
  assert.equal(await page.locator("#input").inputValue(), "Keep my draft");
  await page.locator("#input").press("Enter");
  await page.locator("[data-act=stop]").waitFor();
  const session = page.url();
  await appendFile(js, "\nwindow.duringRun = true;");
  await page.waitForFunction(() => window.duringRun);
  await page.getByText(/confirm the expected behavior/).first().waitFor();
  assert.equal(page.url(), session);
  assert.deepEqual(errors, []);
  console.log("Hot reload browser checks passed.");
} finally {
  await browser.close();
}
