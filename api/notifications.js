// api/notifications.js — The app's notification inbox: the same list, read and delete the website's inbox uses
// (lib/notifications.js), so a notification deleted or read in one place is gone or read in the other.
"use strict";

const { forIphone } = require("../lib/channels/apppush");
const Notifications = require("../lib/notifications");
const Authz = require("../lib/authz");
const RateLimit = require("../lib/rateLimit");
const AppPush = require("../lib/channels/apppush");
const { refLabel } = require("../domain/leadCard");
const { addCairoDaysYmd, cairoMidnight } = require("../domain/assistantRouter");

const PAGE = 20;
const AR_RE = /[\u0600-\u06FF]/;
const LABELS = { ...Notifications.KIND_LABELS, ...Notifications.DAILY_LABELS };
function localizeTitle(kind, stored, lang) {
  const pair = LABELS[kind];
  if (!pair) return stored;
  const wantEn = lang === "en";
  const hasAr = AR_RE.test(String(stored || ""));
  if ((wantEn && hasAr) || (!wantEn && !hasAr)) return pair[wantEn ? 1 : 0];
  return stored;
}

function register(api, { pool }) {
  // The broker's inbox, newest first. ?page=1.. ; `unread` is the badge number. followUpRef: the lead of an open
  // follow-up reminder (the website's Done / Postpone a day buttons), else null.
  api.get("/notifications", async (req, res) => {
    const { broker } = req.session;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const { rows, more } = await Notifications.listInbox(pool, broker, { limit: PAGE, offset: (page - 1) * PAGE, unread: req.query.unread === "1" });
    const unread = await Notifications.unreadCount(pool, broker);
    res.set("Cache-Control", "no-store");
    // Managers: "mine" when the related lead is theirs, the related unit is theirs, or nothing related; else "agency".
    const manager = Authz.isManager(broker);
    return res.json({
      items: rows.map((r) => ({
        id: r.id, kind: r.kind, title: localizeTitle(r.kind, r.title, broker.preferred_lang), body: req.get("x-app-platform") === "ios" ? forIphone(r.body) : r.body, url: r.url, created_at: r.created_at, read: Boolean(r.read_at),
        followUpRef: r.follow_up_ref ? refLabel(r.follow_up_ref) : null,
        targetViewingId: r.target_viewing_id || null,
        targetEventId: r.target_event_id || null,
        targetAt: r.target_at ? new Date(r.target_at).toISOString() : null,
        targetKind: r.target_kind || null,
        phone: r.follow_up_ref && r.target_phone ? r.target_phone : null,
        ...(manager ? { scope: Notifications.scopeOf(r, broker) } : {})
      })),
      page,
      more,
      unread
    });
  });
  // Managers: who got which alert, on which channel, why, and whether it went out (the website's notification log). Filters: from, to (YYYY-MM-DD, Cairo days), person.
  api.get("/notifications/log", async (req, res) => {
    const { broker } = req.session;
    if (!Authz.isManager(broker)) return res.status(403).json({ error: "forbidden" });
    const page = Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1));
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const midnight = (v, next = false) => (DAY.test(String(v || "")) && !Number.isNaN(Date.parse(String(v) + "T00:00:00Z")) ? cairoMidnight(next ? addCairoDaysYmd(v, 1) : v) : null);
    const from = midnight(req.query.from);
    const to = midnight(req.query.to, true);
    const person = UUID.test(String(req.query.person || "")) ? String(req.query.person) : null;
    const log = await Notifications.agencyLog(pool, broker, { limit: 50, offset: (page - 1) * 50, brokerId: person, from, to });
    const people = page === 1 ? await Notifications.people(pool, broker) : undefined;
    res.set("Cache-Control", "no-store");
    return res.json({
      items: log.rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, brokerName: r.broker_name, channel: r.channel || "inbox", reason: r.reason || null, status: r.status || null, createdAt: r.created_at, deliveredAt: r.delivered_at || null })),
      page, more: log.more, ...(people ? { people } : {})
    });
  });
  api.get("/notifications/unread-count", async (req, res) => {
    res.set("Cache-Control", "no-store");
    return res.json({ unread: await Notifications.unreadCount(pool, req.session.broker) });
  });
  // A test alert to this person's phones; nothing is written to the inbox.
  api.post("/notifications/test", async (req, res) => {
    const { broker } = req.session;
    const gate = await RateLimit.hit(pool, `push_test:${broker.id}`, { limit: 5, windowSec: 600 });
    if (!gate.allowed) return res.status(429).json({ error: "rate_limited" });
    const en = broker.preferred_lang === "en";
    const r = await AppPush.send(broker, { title: en ? "🔔 Wehdat Hub test" : "🔔 تجربة وحدات هب", url: "/app/notifications", push: { body: en ? "Notifications work on this phone." : "الإشعارات شغالة على التليفون ده." } }, { pool });
    const reason = r.ok ? null : ["no_device", "not_configured"].includes(r.error) ? r.error : "failed";
    return res.json({ ok: Boolean(r.ok), ...(reason ? { reason } : {}) });
  });
  // The "all" routes first: ":id" would otherwise swallow them.
  api.post("/notifications/read-all", async (req, res) => {
    await Notifications.markRead(pool, req.session.broker, "all");
    return res.json({ ok: true, unread: 0 });
  });
  api.post("/notifications/delete-all", async (req, res) => {
    await Notifications.dismiss(pool, req.session.broker, "all");
    return res.json({ ok: true, unread: 0 });
  });
  api.post("/notifications/:id/read", async (req, res) => {
    const hit = await Notifications.markRead(pool, req.session.broker, req.params.id);
    if (!hit) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true, unread: await Notifications.unreadCount(pool, req.session.broker) });
  });
  api.post("/notifications/:id/delete", async (req, res) => {
    const ok = await Notifications.dismiss(pool, req.session.broker, Number(req.params.id) || 0);
    if (!ok) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true, unread: await Notifications.unreadCount(pool, req.session.broker) });
  });
}

module.exports = { register };
