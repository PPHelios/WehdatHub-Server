// tests/unit/channels.test.js — lib/channels/*: one interface; push payloads carry nothing personal
"use strict";

const Text = require("../../lib/channels/text");
const WebPush = require("../../lib/channels/webpush");
const Telegram = require("../../lib/channels/telegram");

test("every channel has the same interface: name + send(broker, message, deps) → { ok }", async () => {
  for (const ch of [WebPush, Telegram]) {
    expect(typeof ch.name).toBe("string");
    expect(typeof ch.send).toBe("function");
    expect(ch.send.length).toBe(3);
  }
  expect(await Telegram.send({ id: "b" }, { title: "x" }, {})).toEqual({ ok: false, error: "not_linked" }); // bot off in unit tests
});

test("push payload: exactly title, body and an /app/ URL; phone numbers scrubbed; lengths capped", () => {
  const p = JSON.parse(
    WebPush.payloadOf({
      title: "عميل جديد 01012345678",
      url: "/app/leads/L-0001",
      push: { title: "New lead +20 101 234 5678", body: "call ٠١٠١٢٣٤٥٦٧٨ now " + "x".repeat(300) }
    })
  );
  expect(Object.keys(p).sort()).toEqual(["body", "title", "url"]);
  expect(p.title).toBe("New lead ••");
  expect(p.body).not.toMatch(/\d{6,}|[٠-٩]{6,}/);
  expect(p.body.length).toBeLessThanOrEqual(140);
  expect(p.url).toBe("/app/leads/L-0001");
  expect(JSON.parse(WebPush.payloadOf({ title: "x", url: "https://evil.example/" })).url).toBe("/app/notifications");
  expect(JSON.parse(WebPush.payloadOf({ title: "x", url: "//evil.example/app/" })).url).toBe("/app/notifications");
});

test("app push: a lead alert for its holder is data only, with the lead ref and the button words, nothing personal", () => {
  const AppPush = require("../../lib/channels/apppush");
  const p = AppPush.payloadOf({ title: "New lead for you: Sara 01012345678", url: "/app/leads/L-0001", push: { title: "🔔 New lead", body: "", buttons: { kind: "lead", ref: "L-0001", call: "Call", reached: "I reached them" } } });
  expect(p.dataOnly).toBe(true);
  expect(p.data).toEqual({ url: "/app/leads/L-0001", kind: "lead_alert", ref: "L-0001", title: "🔔 New lead", body: "", call: "Call", reached: "I reached them" });
  expect(JSON.stringify(p)).not.toMatch(/Sara|01012345678/);
  // Without buttons, or with a ref that is not a ref, it stays a plain alert.
  expect(AppPush.payloadOf({ title: "x", push: { title: "y", buttons: { kind: "lead", ref: "../x y" } } }).dataOnly).toBeUndefined();
  expect(AppPush.payloadOf({ title: "x", url: "/app/leads" }).data).toEqual({ url: "/app/leads" });
});

test("Text of a notification: title, body, the website link", () => {
  expect(Text.textOf({ title: "🔔 T", body: "B", url: "/app/notifications" })).toBe("🔔 T\nB\n🌐 http://localhost:3000/app/notifications");
  expect(Text.textOf({ title: "only" })).toBe("only");
});
