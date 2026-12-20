import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const site = JSON.parse(readFileSync(0, "utf8"));
const output = process.env.SCREENSHOTS || "screenshots";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: "light", reducedMotion: "reduce" });
page.setDefaultTimeout(6500);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const scope = page.locator("[data-settings-scope]");
const effort = page.locator('[data-setting-id="defaultModel"]').getByLabel("Effort");
const toggle = page.locator('[data-settings-input="utilityModelEnabled"]');
const saveBar = page.locator(".settings-save-bar");
// The hash changes before the new scope renders, and the previous scope's page already has a
// defaultModel field, so wait for the settings page keyed to the selected scope instead.
async function selectScope(id) {
  await scope.click();
  await page.getByRole("menuitemradio").and(page.locator(`[data-scope-id="${id}"]`)).click();
  await page.waitForFunction(id => new URLSearchParams(location.hash.split("?")[1]).get("project") === (id || null), id);
  await page.locator(`#scroll[data-k^="scroll:settings:${id}:"] [data-setting-id="defaultModel"]`).waitFor();
}
const unsaved = () => saveBar.locator(".settings-save-status").innerText();
async function save() {
  const request = page.waitForRequest(req => req.url().endsWith("/api/config") && req.postDataJSON().method === "patch");
  await saveBar.getByRole("button", { name: "Save changes" }).click();
  await saveBar.waitFor({ state: "hidden" });
  return (await request).postDataJSON();
}
async function shot(name) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(output, name + ".png") });
  assert.ok(await page.locator(".settings-scroll").evaluate(el => el.scrollWidth <= el.clientWidth));
}
try {
  await page.goto(site.url);
  await page.locator("[autocomplete=username]").fill(site.username);
  await page.locator("[autocomplete=current-password]").fill(site.password);
  await page.locator(".auth-submit").click();
  await page.waitForSelector("[data-act=add-project]");
  const [first, second] = await page.evaluate(async dir => {
    const results = [];
    for (const name of ["Windline", "Research"]) results.push(await api("createProject", { name, workspaceDir: dir }));
    return results;
  }, join(site.home, "workspace"));
  await page.reload();
  await page.locator(".project-btn").click();
  await page.getByRole("button", { name: "Settings for Windline" }).click();
  await page.locator(".settings-input-meta.scoped").first().waitFor();
  assert.equal(await scope.innerText(), "Windline");
  assert.equal(await page.locator('[data-setting-id="queueMode"]').count(), 0);
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  await effort.click();
  await page.getByRole("listbox", { name: "Effort" }).getByRole("option", { name: "High", exact: true }).click();
  await saveBar.waitFor();
  await selectScope(second.id);
  assert.equal(await scope.innerText(), "Research");
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  assert.ok(await saveBar.isHidden());
  // Each project keeps its own draft while the other scope is open.
  await effort.click();
  await page.getByRole("listbox", { name: "Effort" }).getByRole("option", { name: "Low", exact: true }).click();
  assert.equal(await unsaved(), "1 unsaved change");
  await selectScope(first.id);
  assert.equal(await scope.innerText(), "Windline");
  assert.equal(JSON.parse(await effort.inputValue()), "high");
  assert.equal(await unsaved(), "1 unsaved change");
  await selectScope(second.id);
  assert.equal(JSON.parse(await effort.inputValue()), "low");
  await page.locator('[data-settings-reset="defaultModel"]').click();
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  await saveBar.waitFor({ state: "hidden" });
  await selectScope(first.id);
  assert.equal(JSON.parse(await effort.inputValue()), "high");
  const request = await save();
  assert.equal(request.projectId, first.id);
  assert.equal(request.projectRevision, null);
  assert.equal(request.patch.defaultModel.effort, "high");
  assert.equal(request.patch.defaultModel.fast, true);
  await page.reload();
  await page.locator('[data-settings-reset="defaultModel"]').waitFor();
  assert.equal(JSON.parse(await effort.inputValue()), "high");
  const defaults = await page.evaluate(() => api("workspace", {}));
  assert.equal(defaults.projects.find(p => p.id === first.id).configDefaultModel.effort, "high");
  assert.equal(defaults.projects.find(p => p.id === second.id).configDefaultModel, undefined);
  await shot("project-settings");
  await scope.click();
  await shot("project-settings-menu");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("project-settings-mobile");
  const preview = page.waitForResponse(res => res.url().endsWith("/api/config") &&
    res.request().postDataJSON().draft?.utilityModelEnabled === true);
  await toggle.locator("..").click();
  const described = await (await preview).json();
  assert.equal(described.values.utilityModelEnabled, undefined);
  await saveBar.waitFor();
  await page.locator('[data-settings-reset="utilityModelEnabled"]').click();
  await saveBar.waitFor({ state: "hidden" });
  await selectScope("");
  await page.waitForSelector('[data-setting-id="queueMode"]');
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  await selectScope(first.id);
  await page.locator('[data-settings-reset="defaultModel"]').click();
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  assert.deepEqual((await save()).patch, { defaultModel: null });
  await page.reload();
  await effort.waitFor();
  assert.equal(JSON.parse(await effort.inputValue()), "medium");
  assert.deepEqual(errors, []);
} catch (error) {
  await page.screenshot({ path: join(output, "project-settings-failure.png") });
  console.error(errors);
  throw error;
} finally {
  await browser.close();
}
