// services/support.js — Lightweight async support ticket threads for logged-in brokers (web + mobile),
// logged-out login-page visitors (phone-first, rate-limited, quietly matched to existing accounts for the owner),
// and the platform owner's support desk (search + autocomplete, labels, 4-hour overdue alerts, home widget, trends).
"use strict";

const Phone = require("../domain/phone");
const Stages = require("../domain/leadStages");
const { imageType } = require("../lib/supabase");
const Notifications = require("../lib/notifications");
const Telegram = require("../lib/telegram");
const OwnerAlerts = require("../lib/ownerAlerts");
const SystemAlerts = require("./systemAlerts");
const { withTransaction } = require("../lib/db");
const { L } = require("../lib/copy");

const CATEGORIES = ["bug", "suggestion", "billing", "login", "other"];
const STATUSES = ["open", "waiting_user", "snoozed", "resolved"];
const PLATFORMS = ["web", "android", "ios", "login"];
const SOURCES = ["in_app", "web", "login_page"];
const STARTER_LABELS = ["bug", "suggestion", "billing", "login", "urgent"];
const LATE_HOURS = 4;
const LATE_MS = LATE_HOURS * 3600 * 1000;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB max screenshot for logged-in brokers
const MAX_SUBJECT = 160;
const MAX_BODY = 4000;
const MAX_LABELS = 12;

const CATEGORY_LABELS = {
  bug: ["مشكلة تقنية", "Bug"],
  suggestion: ["اقتراح", "Suggestion"],
  billing: ["الحساب والاشتراك", "Billing"],
  login: ["مشكلة دخول", "Sign-in"],
  other: ["أخرى", "Other"]
};

const STATUS_LABELS_BROKER = {
  open: ["بانتظار الرد", "Waiting for reply"],
  waiting_user: ["تم الرد", "Replied"],
  snoozed: ["قيد المتابعة", "In progress"],
  resolved: ["محلولة", "Resolved"]
};

const STATUS_LABELS_OWNER = {
  open: ["مفتوحة", "Open"],
  waiting_user: ["بانتظار العميل", "Waiting on user"],
  snoozed: ["مؤجلة", "Snoozed"],
  resolved: ["محلولة", "Resolved"]
};

const LABEL_NAMES = {
  bug: ["مشكلة", "Bug"],
  suggestion: ["اقتراح", "Suggestion"],
  billing: ["اشتراك", "Billing"],
  login: ["دخول", "Login"],
  urgent: ["عاجل", "Urgent"]
};

const labelText = (lang, map, key) => {
  const pair = map[key];
  return pair ? L(lang, pair[0], pair[1]) : String(key || "");
};

const escTg = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const cleanText = (v, max) => String(v || "").replace(/\r\n/g, "\n").trim().slice(0, max);

const cleanEmail = (v) => {
  const s = String(v || "").trim().toLowerCase().slice(0, 160);
  if (!s) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : false;
};

/** Normalize a label slug: lowercase letters/digits/hyphens/underscores, or Arabic letters. */
function cleanLabel(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "-").slice(0, 32);
  if (!s) return null;
  return /^[a-z0-9_\u0621-\u064a\u064b-\u0652-]+$/.test(s) ? s : null;
}

function cleanLabels(input) {
  const arr = Array.isArray(input) ? input : String(input || "").split(",");
  const out = [];
  for (const item of arr) {
    const l = cleanLabel(item);
    if (l && !out.includes(l)) out.push(l);
    if (out.length >= MAX_LABELS) break;
  }
  return out;
}

/** Validate an optional screenshot buffer ({ bytes, mime }). Throws nothing; returns { bytes, mime, key } or { error }. */
function validateAttachment(attachment) {
  if (!attachment || !attachment.bytes || !attachment.bytes.length) return { attachment: null };
  const buf = Buffer.isBuffer(attachment.bytes) ? attachment.bytes : Buffer.from(attachment.bytes);
  if (buf.length > MAX_ATTACHMENT_BYTES) return { error: "attachment_too_large" };
  const detected = imageType(buf);
  if (!detected || !/^image\/(jpeg|png|webp)$/.test(detected)) return { error: "attachment_type" };
  const ext = detected === "image/png" ? "png" : detected === "image/webp" ? "webp" : "jpg";
  return { attachment: { bytes: buf, mime: detected, key: `support/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}` } };
}

/** Whether a ticket row is currently unanswered by the owner. */
function isUnanswered(row) {
  if (!row || row.status !== "open") return false;
  if (!row.last_owner_reply_at) return true;
  if (!row.last_user_message_at) return false;
  return new Date(row.last_user_message_at).getTime() > new Date(row.last_owner_reply_at).getTime();
}

/** Whether a ticket row is overdue (> LATE_HOURS unanswered). */
function isOverdue(row, now = Date.now()) {
  if (!isUnanswered(row)) return false;
  const since = new Date(row.last_user_message_at || row.created_at).getTime();
  return now - since >= LATE_MS;
}

/** Ping the platform owner(s) via Telegram (best-effort) and the owner's notification inbox. Never logs client PII. */
async function notifyOwners(pool, { ticket, kindLabel, agencyName = null, source = "web", keySuffix, title, body, now = new Date() }) {
  try {
    if (!(await OwnerAlerts.allowed(pool, "support"))) return;
    const owners = await SystemAlerts.recipients(pool);
    const url = `/app/owner?tab=support&ticket=${ticket.id}`;
    const tgText = [
      `<b>${escTg(kindLabel)} #${ticket.id}</b>`,
      agencyName ? `Agency: ${escTg(agencyName)}` : `Source: ${escTg(source)}`,
      `Category: ${escTg(ticket.category)}`,
      `Subject: ${escTg(String(ticket.subject || "").slice(0, 120))}`,
      `<a href="/app/owner?tab=support&ticket=${ticket.id}">Open in Support Desk</a>`
    ].join("\n");
    for (const owner of owners) {
      await Notifications.notifyBroker(pool, owner, {
        kind: "system_alert",
        dedupeKey: `support:${ticket.id}:${keySuffix}`,
        title,
        body,
        url,
        now
      }).catch(() => {});
      if (owner.telegram_chat_id && Telegram.configured()) {
        await Telegram.sendMessage(owner.telegram_chat_id, tgText).catch(() => {});
      }
    }
  } catch {
    // Support alerts must never fail ticket creation or replies.
  }
}

/** Strip attachment bytes and normalize ticket shape for JSON / views. */
function shapeTicket(row, { forOwner = false } = {}) {
  const unanswered = isUnanswered(row);
  const overdue = isOverdue(row);
  const base = {
    id: Number(row.id),
    subject: row.subject,
    category: row.category,
    status: row.status,
    labels: Array.isArray(row.labels) ? row.labels : [],
    platform: row.platform || null,
    appVersion: row.app_version || null,
    source: row.source,
    unanswered,
    overdue,
    hasUnreadReply: row.status === "waiting_user",
    lastMessageAt: row.last_message_at,
    lastUserMessageAt: row.last_user_message_at,
    lastOwnerReplyAt: row.last_owner_reply_at,
    firstOwnerReplyAt: row.first_owner_reply_at,
    snoozedUntil: row.snoozed_until || null,
    resolvedAt: row.resolved_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count !== undefined ? Number(row.message_count) : undefined,
    lastPreview: row.last_preview || null
  };
  if (forOwner) {
    base.agencyId = row.agency_id || null;
    base.agencyName = row.agency_name || null;
    base.agencyPlan = row.agency_plan || null;
    base.brokerId = row.broker_id || null;
    base.brokerName = row.broker_name || null;
    base.brokerRole = row.broker_role || null;
    base.brokerPhone = row.broker_phone || null;
    base.contactPhone = row.contact_phone || null;
    base.contactEmail = row.contact_email || null;
    base.isMatchedAccount = Boolean(row.broker_id && row.source === "login_page");
  }
  return base;
}

function shapeMessage(row, ticketId, { ownerView = false } = {}) {
  const id = Number(row.id);
  const hasAttachment = Boolean(row.has_attachment || row.attachment_mime);
  return {
    id,
    ticketId: Number(ticketId),
    senderRole: row.sender_role,
    senderName: row.sender_name || (row.sender_role === "owner" ? "Support" : null),
    body: row.body,
    hasAttachment,
    attachmentMime: row.attachment_mime || null,
    attachmentUrl: hasAttachment ? (ownerView ? `/app/owner/support/${ticketId}/attachments/${id}` : `/app/support/${ticketId}/attachments/${id}`) : null,
    attachmentApiUrl: hasAttachment ? `/api/v1/support/${ticketId}/attachments/${id}` : null,
    createdAt: row.created_at
  };
}

/** Create a support ticket from a signed-in broker (web or mobile). */
async function createTicket(pool, { broker, subject, category = "bug", body, platform = "web", appVersion = null, source = "web", attachment = null, now = new Date() }) {
  if (!broker?.id) return { error: "unauthorized" };
  const cleanCat = CATEGORIES.includes(category) ? category : "other";
  const cleanBody = cleanText(body, MAX_BODY);
  if (!cleanBody) return { error: "body_required", field: "body" };
  const cleanSubj = cleanText(subject, MAX_SUBJECT) || cleanBody.split("\n")[0].slice(0, 80);
  const cleanPlat = PLATFORMS.includes(platform) ? platform : "web";
  const cleanSrc = SOURCES.includes(source) ? source : "web";
  const cleanVer = appVersion ? cleanText(appVersion, 40) : null;
  const att = validateAttachment(attachment);
  if (att.error) return { error: att.error, field: "attachment" };
  const initialLabels = STARTER_LABELS.includes(cleanCat) ? [cleanCat] : [];

  const ticket = await withTransaction(pool, async (client) => {
    const ts = now.toISOString();
    const { rows: [t] } = await client.query(
      `INSERT INTO support_tickets
         (agency_id, broker_id, subject, category, status, labels, platform, app_version, source, last_message_at, last_user_message_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8, $9, $9, $9, $9)
       RETURNING *`,
      [broker.agency_id || null, broker.id, cleanSubj, cleanCat, initialLabels, cleanPlat, cleanVer, cleanSrc, ts]
    );
    await client.query(
      `INSERT INTO support_messages (ticket_id, sender_role, sender_broker_id, body, attachment_key, attachment_mime, attachment_bytes, created_at)
       VALUES ($1, 'user', $2, $3, $4, $5, $6, $7)`,
      [t.id, broker.id, cleanBody, att.attachment?.key || null, att.attachment?.mime || null, att.attachment?.bytes || null, ts]
    );
    return t;
  });

  await notifyOwners(pool, {
    ticket,
    kindLabel: "New Support Ticket",
    agencyName: broker.agency_name || null,
    source: cleanSrc,
    keySuffix: "new",
    title: `Support #${ticket.id}: ${cleanSubj.slice(0, 80)}`,
    body: `${cleanCat} · ${cleanPlat}`,
    now
  });

  return { ok: true, ticket: shapeTicket(ticket) };
}

/**
 * Create a support ticket from the public login page (no session, no file uploads).
 * Quietly links broker_id / agency_id if the phone matches an existing broker — never reveals match state to the caller.
 */
async function createPublicTicket(pool, { phone, email = null, subject = "", body, platform = "login", now = new Date() }) {
  const digits = Phone.normalizePhone(String(phone || ""));
  if (!digits || !/^20\d{10}$/.test(digits)) return { error: "phone", field: "phone" };
  const cleanEm = cleanEmail(email);
  if (cleanEm === false) return { error: "email", field: "email" };
  const cleanBody = cleanText(body, MAX_BODY);
  if (!cleanBody) return { error: "body_required", field: "body" };
  const cleanSubj = cleanText(subject, MAX_SUBJECT) || "Login help";
  const cleanPlat = PLATFORMS.includes(platform) ? platform : "login";

  const matched = (await pool.query("SELECT id, agency_id FROM brokers WHERE phone_normalized = $1 ORDER BY is_active DESC LIMIT 1", [digits])).rows[0] || null;
  const ticket = await withTransaction(pool, async (client) => {
    const ts = now.toISOString();
    const { rows: [t] } = await client.query(
      `INSERT INTO support_tickets
         (agency_id, broker_id, contact_phone, contact_phone_normalized, contact_email, subject, category, status, labels, platform, source, last_message_at, last_user_message_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'login', 'open', ARRAY['login']::text[], $7, 'login_page', $8, $8, $8, $8)
       RETURNING *`,
      [matched?.agency_id || null, matched?.id || null, String(phone || "").trim().slice(0, 30), digits, cleanEm, cleanSubj, cleanPlat, ts]
    );
    await client.query(
      `INSERT INTO support_messages (ticket_id, sender_role, sender_broker_id, body, created_at)
       VALUES ($1, 'user', $2, $3, $4)`,
      [t.id, matched?.id || null, cleanBody, ts]
    );
    return t;
  });

  await notifyOwners(pool, {
    ticket,
    kindLabel: "Login Help Request",
    source: "login_page",
    keySuffix: "new",
    title: `Login help #${ticket.id}: ${cleanSubj.slice(0, 80)}`,
    body: matched ? "Matched existing account" : "Logged-out visitor",
    now
  });

  // Always return the same privacy-safe shape (never leak ticket id matching or account existence).
  return { ok: true };
}

/** List tickets owned by the signed-in broker. */
async function listForBroker(pool, brokerId, { status = null, limit = 50, offset = 0 } = {}) {
  if (!brokerId) return { items: [], total: 0 };
  const params = [brokerId];
  let where = "t.broker_id = $1";
  if (status && STATUSES.includes(status)) {
    params.push(status);
    where += ` AND t.status = $${params.length}`;
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const off = Math.max(Number(offset) || 0, 0);
  const { rows: [c] } = await pool.query(`SELECT COUNT(*)::int AS total FROM support_tickets t WHERE ${where}`, params);
  params.push(lim, off);
  const { rows } = await pool.query(
    `SELECT t.*,
            (SELECT COUNT(*)::int FROM support_messages m WHERE m.ticket_id = t.id) AS message_count,
            (SELECT LEFT(m.body, 140) FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_preview
       FROM support_tickets t
      WHERE ${where}
      ORDER BY t.last_message_at DESC, t.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { items: rows.map((r) => shapeTicket(r)), total: c.total };
}

/** Fetch one ticket + thread strictly scoped to the broker who owns it. */
async function getForBroker(pool, brokerId, ticketId) {
  if (!brokerId || !/^\d{1,12}$/.test(String(ticketId))) return null;
  const { rows: [t] } = await pool.query("SELECT * FROM support_tickets WHERE id = $1 AND broker_id = $2", [Number(ticketId), brokerId]);
  if (!t) return null;
  const { rows: msgs } = await pool.query(
    `SELECT m.id, m.ticket_id, m.sender_role, m.body, m.attachment_mime, (m.attachment_bytes IS NOT NULL) AS has_attachment, m.created_at,
            CASE WHEN m.sender_role = 'owner' THEN NULL ELSE b.name END AS sender_name
       FROM support_messages m
       LEFT JOIN brokers b ON b.id = m.sender_broker_id
      WHERE m.ticket_id = $1
      ORDER BY m.created_at ASC, m.id ASC`,
    [t.id]
  );
  return { ticket: shapeTicket(t), messages: msgs.map((m) => shapeMessage(m, t.id)) };
}

/** Append a broker reply; reopens the ticket as 'open' and pings the owner. */
async function addBrokerReply(pool, broker, ticketId, { body, attachment = null, now = new Date() }) {
  if (!broker?.id || !/^\d{1,12}$/.test(String(ticketId))) return { error: "not_found" };
  const cleanBody = cleanText(body, MAX_BODY);
  if (!cleanBody) return { error: "body_required", field: "body" };
  const att = validateAttachment(attachment);
  if (att.error) return { error: att.error, field: "attachment" };

  const out = await withTransaction(pool, async (client) => {
    const { rows: [t] } = await client.query("SELECT * FROM support_tickets WHERE id = $1 AND broker_id = $2 FOR UPDATE", [Number(ticketId), broker.id]);
    if (!t) return { error: "not_found" };
    const ts = now.toISOString();
    const { rows: [msg] } = await client.query(
      `INSERT INTO support_messages (ticket_id, sender_role, sender_broker_id, body, attachment_key, attachment_mime, attachment_bytes, created_at)
       VALUES ($1, 'user', $2, $3, $4, $5, $6, $7)
       RETURNING id, ticket_id, sender_role, body, attachment_mime, (attachment_bytes IS NOT NULL) AS has_attachment, created_at`,
      [t.id, broker.id, cleanBody, att.attachment?.key || null, att.attachment?.mime || null, att.attachment?.bytes || null, ts]
    );
    const { rows: [updated] } = await client.query(
      `UPDATE support_tickets
          SET status = 'open',
              resolved_at = NULL,
              snoozed_until = NULL,
              overdue_notified_at = NULL,
              last_user_message_at = $2,
              last_message_at = $2,
              updated_at = $2
        WHERE id = $1
        RETURNING *`,
      [t.id, ts]
    );
    return { ticket: updated, msg };
  });
  if (out.error) return out;

  await notifyOwners(pool, {
    ticket: out.ticket,
    kindLabel: "Support Reply",
    agencyName: broker.agency_name || null,
    source: out.ticket.source,
    keySuffix: `u:${out.msg.id}`,
    title: `Reply on #${out.ticket.id}: ${out.ticket.subject.slice(0, 70)}`,
    body: cleanBody.slice(0, 140),
    now
  });

  return { ok: true, ticket: shapeTicket(out.ticket), message: shapeMessage(out.msg, out.ticket.id) };
}

/** Securely fetch an attachment's bytes (only for the ticket's broker or the platform owner). */
async function getAttachment(pool, { ticketId, messageId, brokerId = null, isOwner = false }) {
  if (!/^\d{1,12}$/.test(String(ticketId)) || !/^\d{1,12}$/.test(String(messageId))) return null;
  if (!isOwner && !brokerId) return null;
  const params = [Number(ticketId), Number(messageId)];
  let where = "m.ticket_id = $1 AND m.id = $2 AND m.attachment_bytes IS NOT NULL";
  if (!isOwner) {
    params.push(brokerId);
    where += ` AND t.broker_id = $${params.length}`;
  }
  const { rows: [row] } = await pool.query(
    `SELECT m.attachment_mime AS mime, m.attachment_bytes AS bytes
       FROM support_messages m
       JOIN support_tickets t ON t.id = m.ticket_id
      WHERE ${where}`,
    params
  );
  return row || null;
}

/** Build the SQL search clause for owner list / autocomplete (ticket #id, partial phone, broker/agency name, text). */
function buildSearchWhere(q, params) {
  const raw = String(q || "").trim().slice(0, 80);
  if (!raw) return "";
  const idMatch = raw.replace(/^#/, "");
  const digits = raw.replace(/[^\d]/g, "");
  const like = `%${raw}%`;
  params.push(like);
  const pLike = `$${params.length}`;
  const ors = [
    `t.subject ILIKE ${pLike}`,
    `COALESCE(b.name, '') ILIKE ${pLike}`,
    `COALESCE(a.name, '') ILIKE ${pLike}`,
    `COALESCE(t.contact_email, '') ILIKE ${pLike}`,
    `EXISTS (SELECT 1 FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.body ILIKE ${pLike})`
  ];
  if (/^\d{1,12}$/.test(idMatch)) {
    params.push(Number(idMatch));
    ors.push(`t.id = $${params.length}`);
  }
  if (digits.length >= 4) {
    // Match Egyptian numbers typed with or without leading 20 / 0.
    const core = digits.replace(/^(20|0020|0)/, "");
    params.push(`%${digits}%`);
    const pDig = `$${params.length}`;
    ors.push(`COALESCE(t.contact_phone_normalized, '') LIKE ${pDig}`);
    ors.push(`COALESCE(b.phone_normalized, '') LIKE ${pDig}`);
    if (core.length >= 4 && core !== digits) {
      params.push(`%${core}%`);
      const pCore = `$${params.length}`;
      ors.push(`COALESCE(t.contact_phone_normalized, '') LIKE ${pCore}`);
      ors.push(`COALESCE(b.phone_normalized, '') LIKE ${pCore}`);
    }
  }
  return `(${ors.join(" OR ")})`;
}

/** Owner ticket list with status tab, label filter, overdue-only toggle, and search. */
async function listForOwner(pool, { status = "open", label = "", q = "", overdueOnly = false, limit = 40, offset = 0 } = {}) {
  const params = [];
  const conds = [];
  if (status && status !== "all" && STATUSES.includes(status)) {
    params.push(status);
    conds.push(`t.status = $${params.length}`);
  }
  const cleanLbl = cleanLabel(label);
  if (cleanLbl) {
    params.push(cleanLbl);
    conds.push(`$${params.length} = ANY(t.labels)`);
  }
  if (overdueOnly) {
    conds.push(`t.status = 'open' AND (t.last_owner_reply_at IS NULL OR t.last_user_message_at > t.last_owner_reply_at) AND COALESCE(t.last_user_message_at, t.created_at) <= NOW() - INTERVAL '${LATE_HOURS} hours'`);
  }
  const searchSql = buildSearchWhere(q, params);
  if (searchSql) conds.push(searchSql);
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const lim = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const off = Math.max(Number(offset) || 0, 0);

  const { rows: [cnt] } = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM support_tickets t
       LEFT JOIN brokers b ON b.id = t.broker_id
       LEFT JOIN agencies a ON a.id = t.agency_id
      ${where}`,
    params
  );

  params.push(lim, off);
  const { rows } = await pool.query(
    `SELECT t.*,
            a.name AS agency_name,
            a.plan AS agency_plan,
            b.name AS broker_name,
            b.role AS broker_role,
            b.phone_number AS broker_phone,
            (SELECT COUNT(*)::int FROM support_messages m WHERE m.ticket_id = t.id) AS message_count,
            (SELECT LEFT(m.body, 140) FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_preview
       FROM support_tickets t
       LEFT JOIN brokers b ON b.id = t.broker_id
       LEFT JOIN agencies a ON a.id = t.agency_id
      ${where}
      ORDER BY t.last_message_at DESC, t.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  const { rows: [statusCounts] } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open,
            COUNT(*) FILTER (WHERE status = 'waiting_user')::int AS waiting_user,
            COUNT(*) FILTER (WHERE status = 'snoozed')::int AS snoozed,
            COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
            COUNT(*)::int AS all
       FROM support_tickets`
  );
  const { rows: lblRows } = await pool.query(
    `SELECT l AS label, COUNT(*)::int AS count
       FROM support_tickets, UNNEST(labels) AS l
      GROUP BY l
      ORDER BY count DESC, l ASC
      LIMIT 30`
  );
  const labelSet = new Set([...STARTER_LABELS, ...lblRows.map((r) => r.label)]);

  return {
    items: rows.map((r) => shapeTicket(r, { forOwner: true })),
    total: cnt.total,
    counts: statusCounts,
    labels: [...labelSet],
    labelCounts: Object.fromEntries(lblRows.map((r) => [r.label, r.count]))
  };
}

/** Fast autocomplete suggestions for owner search (top 8 by ticket ID, phone, name, or subject). */
async function autocomplete(pool, q) {
  const raw = String(q || "").trim().slice(0, 80);
  if (!raw) return [];
  const params = [];
  const searchSql = buildSearchWhere(raw, params);
  if (!searchSql) return [];
  const { rows } = await pool.query(
    `SELECT t.id, t.subject, t.status, t.category, t.source, t.last_user_message_at, t.last_owner_reply_at, t.created_at,
            a.name AS agency_name, b.name AS broker_name, COALESCE(b.phone_number, t.contact_phone) AS phone
       FROM support_tickets t
       LEFT JOIN brokers b ON b.id = t.broker_id
       LEFT JOIN agencies a ON a.id = t.agency_id
      WHERE ${searchSql}
      ORDER BY t.last_message_at DESC, t.id DESC
      LIMIT 8`,
    params
  );
  return rows.map((r) => ({
    id: Number(r.id),
    subject: r.subject,
    status: r.status,
    category: r.category,
    source: r.source,
    agencyName: r.agency_name || null,
    brokerName: r.broker_name || null,
    phone: r.phone || null,
    overdue: isOverdue(r)
  }));
}

/** Full owner detail view: ticket, messages, broker/agency context, and broker's other past tickets. */
async function getForOwner(pool, ticketId) {
  if (!/^\d{1,12}$/.test(String(ticketId))) return null;
  const { rows: [t] } = await pool.query(
    `SELECT t.*,
            a.name AS agency_name,
            a.plan AS agency_plan,
            b.name AS broker_name,
            b.role AS broker_role,
            b.phone_number AS broker_phone
       FROM support_tickets t
       LEFT JOIN brokers b ON b.id = t.broker_id
       LEFT JOIN agencies a ON a.id = t.agency_id
      WHERE t.id = $1`,
    [Number(ticketId)]
  );
  if (!t) return null;
  const { rows: msgs } = await pool.query(
    `SELECT m.id, m.ticket_id, m.sender_role, m.body, m.attachment_mime, (m.attachment_bytes IS NOT NULL) AS has_attachment, m.created_at,
            b.name AS sender_name
       FROM support_messages m
       LEFT JOIN brokers b ON b.id = m.sender_broker_id
      WHERE m.ticket_id = $1
      ORDER BY m.created_at ASC, m.id ASC`,
    [t.id]
  );
  let pastTickets = [];
  if (t.broker_id) {
    const { rows: others } = await pool.query(
      `SELECT id, subject, status, category, created_at, last_message_at
         FROM support_tickets
        WHERE broker_id = $1 AND id <> $2
        ORDER BY last_message_at DESC
        LIMIT 8`,
      [t.broker_id, t.id]
    );
    pastTickets = others.map((o) => ({ id: Number(o.id), subject: o.subject, status: o.status, category: o.category, createdAt: o.created_at, lastMessageAt: o.last_message_at }));
  }
  return {
    ticket: shapeTicket(t, { forOwner: true }),
    messages: msgs.map((m) => shapeMessage(m, t.id, { ownerView: true })),
    pastTickets
  };
}

/** Owner reply: saves message, stamps reply times, updates status (default waiting_user), and notifies the broker via app + web push. */
async function addOwnerReply(pool, owner, ticketId, { body, status = "waiting_user", now = new Date() }) {
  if (!/^\d{1,12}$/.test(String(ticketId))) return { error: "not_found" };
  const cleanBody = cleanText(body, MAX_BODY);
  if (!cleanBody) return { error: "body_required", field: "body" };
  const nextStatus = STATUSES.includes(status) ? status : "waiting_user";

  const out = await withTransaction(pool, async (client) => {
    const { rows: [t] } = await client.query("SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE", [Number(ticketId)]);
    if (!t) return { error: "not_found" };
    const ts = now.toISOString();
    const { rows: [msg] } = await client.query(
      `INSERT INTO support_messages (ticket_id, sender_role, sender_broker_id, body, created_at)
       VALUES ($1, 'owner', $2, $3, $4)
       RETURNING id, ticket_id, sender_role, body, attachment_mime, (attachment_bytes IS NOT NULL) AS has_attachment, created_at`,
      [t.id, owner?.id || null, cleanBody, ts]
    );
    const { rows: [updated] } = await client.query(
      `UPDATE support_tickets
          SET status = $2,
              resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, $3) ELSE NULL END,
              first_owner_reply_at = COALESCE(first_owner_reply_at, $3),
              last_owner_reply_at = $3,
              last_message_at = $3,
              overdue_notified_at = NULL,
              updated_at = $3
        WHERE id = $1
        RETURNING *`,
      [t.id, nextStatus, ts]
    );
    return { ticket: updated, msg };
  });
  if (out.error) return out;

  // Notify the broker via existing in-app + push notifications if linked to an account.
  if (out.ticket.broker_id) {
    const { rows: [broker] } = await pool.query(
      "SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1",
      [out.ticket.broker_id]
    );
    if (broker && broker.is_active !== false && broker.agency_id) {
      const lang = broker.preferred_lang === "en" ? "en" : "ar";
      await Notifications.notifyBroker(pool, broker, {
        kind: "support_reply",
        dedupeKey: `support_reply:${out.ticket.id}:${out.msg.id}`,
        title: L(lang, `رد جديد من الدعم على طلب #${out.ticket.id}`, `Support replied to ticket #${out.ticket.id}`),
        body: cleanBody.slice(0, 140),
        url: `/app/support/${out.ticket.id}`,
        push: { type: "support_ticket", ticketId: Number(out.ticket.id) },
        now
      }).catch(() => {});
    }
  }

  return { ok: true, ticket: shapeTicket(out.ticket, { forOwner: true }), message: shapeMessage(out.msg, out.ticket.id, { ownerView: true }) };
}

/** Update ticket status, labels, or snooze time (owner only). */
async function updateTicket(pool, _owner, ticketId, { status, labels, snoozedUntil, now = new Date() }) {
  if (!/^\d{1,12}$/.test(String(ticketId))) return { error: "not_found" };
  const sets = [];
  const params = [Number(ticketId)];
  if (status !== undefined) {
    if (!STATUSES.includes(status)) return { error: "invalid_status", field: "status" };
    params.push(status);
    const p = `$${params.length}`;
    sets.push(`status = ${p}`);
    sets.push(`resolved_at = CASE WHEN ${p} = 'resolved' THEN COALESCE(resolved_at, $${params.length + 1}) ELSE NULL END`);
    params.push(now.toISOString());
    if (status !== "snoozed") sets.push("snoozed_until = NULL");
  }
  if (labels !== undefined) {
    params.push(cleanLabels(labels));
    sets.push(`labels = $${params.length}`);
  }
  if (snoozedUntil !== undefined) {
    const dt = snoozedUntil ? new Date(snoozedUntil) : null;
    if (dt && Number.isNaN(dt.getTime())) return { error: "invalid_snooze", field: "snoozedUntil" };
    params.push(dt ? dt.toISOString() : null);
    sets.push(`snoozed_until = $${params.length}`);
  }
  if (!sets.length) return { error: "nothing_to_update" };
  params.push(now.toISOString());
  sets.push(`updated_at = $${params.length}`);

  const { rows: [t] } = await pool.query(`UPDATE support_tickets SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
  if (!t) return { error: "not_found" };
  return { ok: true, ticket: shapeTicket(t, { forOwner: true }) };
}

/** Summary for the Owner Home Widget and top KPI pills. */
async function summary(pool, { now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - LATE_MS).toISOString();
  const weekStart = Stages.cairoMidnight(Stages.cairoDay(new Date(now.getTime() - Stages.cairoWeekBackDays(now) * 86400000))) || new Date(now.getTime() - 7 * 86400000);
  const { rows: [k] } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'open' AND (last_owner_reply_at IS NULL OR last_user_message_at > last_owner_reply_at))::int AS unanswered,
       COUNT(*) FILTER (WHERE status = 'open' AND (last_owner_reply_at IS NULL OR last_user_message_at > last_owner_reply_at) AND COALESCE(last_user_message_at, created_at) <= $1)::int AS overdue,
       ROUND(AVG(EXTRACT(EPOCH FROM (first_owner_reply_at - created_at)) / 60.0) FILTER (WHERE first_owner_reply_at IS NOT NULL AND first_owner_reply_at >= $2))::int AS avg_first_reply_min,
       COUNT(*) FILTER (WHERE status = 'open')::int AS open_total
     FROM support_tickets`,
    [cutoff, weekStart.toISOString()]
  );
  const { rows: recent } = await pool.query(
    `SELECT t.*, a.name AS agency_name, b.name AS broker_name, b.role AS broker_role, b.phone_number AS broker_phone
       FROM support_tickets t
       LEFT JOIN brokers b ON b.id = t.broker_id
       LEFT JOIN agencies a ON a.id = t.agency_id
      WHERE t.status = 'open'
      ORDER BY t.last_message_at DESC, t.id DESC
      LIMIT 3`
  );
  return {
    unanswered: k.unanswered || 0,
    overdue: k.overdue || 0,
    avgFirstReplyMinutes: k.avg_first_reply_min ?? null,
    openTotal: k.open_total || 0,
    lateHours: LATE_HOURS,
    recentOpen: recent.map((r) => shapeTicket(r, { forOwner: true }))
  };
}

/** Add days to a YYYY-MM-DD date string in UTC calendar space. */
function addYmd(ymd, deltaDays) {
  const p = ymd.split("-").map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + deltaDays));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Ticket volume trends (opened vs resolved) using Africa/Cairo calendar boundaries.
 * Weekly weeks start on Saturday (Egypt standard via cairoWeekBackDays).
 */
async function trends(pool, period = "weekly", { now = new Date() } = {}) {
  const p = ["weekly", "monthly", "yearly"].includes(period) ? period : "weekly";
  const todayYmd = Stages.cairoDay(now);

  if (p === "weekly") {
    const back = Stages.cairoWeekBackDays(now);
    const thisSat = addYmd(todayYmd, -back);
    const buckets = [];
    for (let i = 7; i >= 0; i -= 1) {
      const startYmd = addYmd(thisSat, -i * 7);
      const endYmd = addYmd(startYmd, 7);
      buckets.push({ label: startYmd.slice(5), startYmd, endYmd, opened: 0, resolved: 0 });
    }
    const earliest = Stages.cairoMidnight(buckets[0].startYmd) || new Date(now.getTime() - 60 * 86400000);
    const { rows } = await pool.query(
      "SELECT created_at, resolved_at FROM support_tickets WHERE created_at >= $1 OR resolved_at >= $1",
      [earliest.toISOString()]
    );
    const place = (ts, field) => {
      if (!ts) return;
      const d = Stages.cairoDay(new Date(ts));
      const b = buckets.find((x) => d >= x.startYmd && d < x.endYmd);
      if (b) b[field] += 1;
    };
    for (const r of rows) { place(r.created_at, "opened"); place(r.resolved_at, "resolved"); }
    return { period: p, rows: buckets.map(({ label, opened, resolved }) => ({ label, opened, resolved })) };
  }

  if (p === "monthly") {
    const [cy, cm] = todayYmd.split("-").map(Number);
    const buckets = [];
    for (let i = 11; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(cy, cm - 1 - i, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      buckets.push({ label: key, key, opened: 0, resolved: 0 });
    }
    const earliest = Stages.cairoMidnight(`${buckets[0].key}-01`) || new Date(now.getTime() - 370 * 86400000);
    const { rows } = await pool.query(
      "SELECT created_at, resolved_at FROM support_tickets WHERE created_at >= $1 OR resolved_at >= $1",
      [earliest.toISOString()]
    );
    const byKey = new Map(buckets.map((b) => [b.key, b]));
    const place = (ts, field) => {
      if (!ts) return;
      const b = byKey.get(Stages.cairoDay(new Date(ts)).slice(0, 7));
      if (b) b[field] += 1;
    };
    for (const r of rows) { place(r.created_at, "opened"); place(r.resolved_at, "resolved"); }
    return { period: p, rows: buckets.map(({ label, opened, resolved }) => ({ label, opened, resolved })) };
  }

  // yearly (last 3 years including current)
  const cy = Number(todayYmd.slice(0, 4));
  const buckets = [cy - 2, cy - 1, cy].map((y) => ({ label: String(y), key: String(y), opened: 0, resolved: 0 }));
  const earliest = Stages.cairoMidnight(`${buckets[0].key}-01-01`) || new Date(now.getTime() - 1200 * 86400000);
  const { rows } = await pool.query(
    "SELECT created_at, resolved_at FROM support_tickets WHERE created_at >= $1 OR resolved_at >= $1",
    [earliest.toISOString()]
  );
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  const place = (ts, field) => {
    if (!ts) return;
    const b = byKey.get(Stages.cairoDay(new Date(ts)).slice(0, 4));
    if (b) b[field] += 1;
  };
  for (const r of rows) { place(r.created_at, "opened"); place(r.resolved_at, "resolved"); }
  return { period: p, rows: buckets.map(({ label, opened, resolved }) => ({ label, opened, resolved })) };
}

/** Scheduler job: wakes up due snoozed tickets, then alerts the owner once when any open ticket passes LATE_HOURS (4h) unanswered. */
async function checkOverdue(pool, { now = new Date() } = {}) {
  const ts = now.toISOString();
  const { rowCount: woke } = await pool.query(
    `UPDATE support_tickets
        SET status = 'open',
            snoozed_until = NULL,
            updated_at = $1
      WHERE status = 'snoozed'
        AND snoozed_until IS NOT NULL
        AND snoozed_until <= $1`,
    [ts]
  );
  const cutoff = new Date(now.getTime() - LATE_MS).toISOString();
  const { rows } = await pool.query(
    `UPDATE support_tickets
        SET overdue_notified_at = $2
      WHERE status = 'open'
        AND overdue_notified_at IS NULL
        AND (last_owner_reply_at IS NULL OR last_user_message_at > last_owner_reply_at)
        AND COALESCE(last_user_message_at, created_at) <= $1
      RETURNING id, subject, category, source`,
    [cutoff, ts]
  );
  if (!rows.length) return { woke: woke || 0, overdue: 0 };
  if (!(await OwnerAlerts.allowed(pool, "support"))) return { woke: woke || 0, overdue: rows.length, muted: true };
  const owners = await SystemAlerts.recipients(pool);
  const idsText = rows.map((r) => `#${r.id}`).join(", ");
  const title = rows.length === 1
    ? `Overdue support ticket ${idsText} (> ${LATE_HOURS}h)`
    : `${rows.length} overdue support tickets (${idsText})`;
  const body = rows.slice(0, 3).map((r) => `#${r.id}: ${String(r.subject || "").slice(0, 60)}`).join(" · ");
  const url = rows.length === 1 ? `/app/owner?tab=support&ticket=${rows[0].id}` : "/app/owner?tab=support&overdue=1";
  const tgText = `<b>${escTg(title)}</b>\n${escTg(body)}`;
  for (const owner of owners) {
    await Notifications.notifyBroker(pool, owner, {
      kind: "system_alert",
      dedupeKey: `support_overdue:${rows.map((r) => r.id).sort().join(",")}`,
      title,
      body,
      url,
      now
    }).catch(() => {});
    if (owner.telegram_chat_id && Telegram.configured()) {
      await Telegram.sendMessage(owner.telegram_chat_id, tgText).catch(() => {});
    }
  }
  return { woke: woke || 0, overdue: rows.length };
}

const overdueAlertJob = () => ({
  name: "support_overdue_alerts",
  everyMs: 15 * 60 * 1000,
  run: ({ pool, now }) => checkOverdue(pool, { now }).then((counts) => ({ counts }))
});

module.exports = {
  CATEGORIES,
  STATUSES,
  PLATFORMS,
  SOURCES,
  STARTER_LABELS,
  LATE_HOURS,
  MAX_ATTACHMENT_BYTES,
  CATEGORY_LABELS,
  STATUS_LABELS_BROKER,
  STATUS_LABELS_OWNER,
  LABEL_NAMES,
  labelText,
  cleanLabel,
  cleanLabels,
  isUnanswered,
  isOverdue,
  createTicket,
  createPublicTicket,
  listForBroker,
  getForBroker,
  addBrokerReply,
  getAttachment,
  listForOwner,
  autocomplete,
  getForOwner,
  addOwnerReply,
  updateTicket,
  summary,
  trends,
  checkOverdue,
  overdueAlertJob
};
