import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

function fixture() {
  const notices: Notification[] = [];
  let prompts = 0, sounds = 0, opened = "", closed = 0;
  class FakeNotification {
    static permission = "default";
    static async requestPermission() { prompts++; return "granted"; }
    constructor(public title: string, options: NotificationOptions) {
      Object.assign(this, options);
      notices.push(this as unknown as Notification);
    }
    close() { closed++; }
  }
  class AudioContext {
    state = "running";
    createOscillator() {
      return { frequency: {}, start() { sounds++; }, stop() {}, connect: (node: unknown) => node };
    }
    createGain() {
      return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } };
    }
  }
  const settings = { desktopNotifications: false, notificationSounds: false };
  const auth = { signedIn: true, userId: "alice" };
  const context = createContext({
    window: { Notification: FakeNotification, focus() {} }, Notification: FakeNotification, AudioContext,
    state: { settings, route: { id: "s" } }, WindlineAuth: auth,
    document: { hidden: false, hasFocus: () => true, addEventListener() {} },
    go(hash: string) { opened = hash; }, toast() {},
  });
  const source = readFileSync(new URL("../web/notifications.js", import.meta.url), "utf8");
  const alerts = runInContext(source + "\nChatNotifications", context);
  return { alerts, notices, settings, auth, FakeNotification, counts: () => ({ prompts, sounds, opened, closed }) };
}

test("notifications are opt-in, and only an explicit request may ask for permission", async () => {
  const { alerts, FakeNotification, notices, counts } = fixture();
  alerts.show("s", "completed");
  expect(notices).toHaveLength(0);
  expect(counts().sounds).toBe(0);
  expect(counts().prompts).toBe(0);
  expect(await alerts.enableDesktop()).toBe(true);
  FakeNotification.permission = "denied";
  expect(await alerts.enableDesktop()).toBe(false);
  expect(counts().prompts).toBe(1);
});

test("sounds work independently, desktop alerts skip the active chat and respect sign-out", () => {
  const { alerts, notices, auth, settings, FakeNotification, counts } = fixture();
  FakeNotification.permission = "granted";
  settings.desktopNotifications = settings.notificationSounds = true;
  alerts.unlockSound();
  alerts.show("s", "completed");
  expect(counts().sounds).toBe(1);
  expect(notices).toHaveLength(0);
  settings.notificationSounds = false;
  alerts.show("other", "input");
  expect(counts().sounds).toBe(1);
  expect(notices[0]?.body).toBe("Your input is needed");
  expect(notices[0]?.silent).toBe(true);
  notices[0]!.onclick!(new Event("click"));
  expect(counts().opened).toBe("#/s/other");
  alerts.show("second", "failed");
  auth.signedIn = false;
  notices[1]!.onclick!(new Event("click"));
  expect(counts().opened).toBe("#/s/other");
  alerts.close();
  expect(counts().closed).toBeGreaterThan(0);
});
