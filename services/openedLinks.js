// services/openedLinks.js — "Opened links" (/app/links): every unit link sent to a client, with who sent it, when, to whom (the
// lead, when it was sent to one) and how often it was opened. Scope by role: a broker sees their own links; a team lead
// sees theirs and their team's; a manager and the owner see every link of the agency. Data entry sees none. Private units
// follow the unit rule (lib/visibility.js); a lead's name and number show only to whoever may see that lead.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Phone = require("../domain/phone");
const LeadScope = require("./leadScope");

const PAGE = 20;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const STATUSES = ["all", "never", "opened", "repeat", "recent"];
const UNIFIED_STATUSES = [...STATUSES, "stopped", "expired", "active"];
const CHANNELS = ["all", "whatsapp", "web"];
const SOURCES = ["all", "bot", "web", "lead"];

/** Builds the WHERE list and its parameters. Each condition takes its own values, so placeholders stay in step. */
function conditions(viewer, f, now, { history = false } = {}) {
  const args = [viewer.agency_id];
  const where = ["s.agency_id = $1"];
  const put = (sql, values) => {
    where.push(sql.replace(/\?/g, () => `$${args.push(values.shift())}`));
  };
  if (!history) {
    where.push("s.revoked_at IS NULL");
    put("s.expires_at > ?", [now.toISOString()]);
  }

  if (Authz.isDataEntry(viewer)) return { where: ["FALSE"], args };
  if (Authz.isTeamLead(viewer) && !Authz.isManager(viewer)) {
    put("(s.broker_id = ? OR sb.team_lead_id = ?)", [viewer.id, viewer.id]);
  } else if (!Authz.isManager(viewer)) {
    put("s.broker_id = ?", [viewer.id]);
  } else {
    if (f.broker && UUID.test(f.broker)) put("s.broker_id = ?", [f.broker]);
    if (f.team && UUID.test(f.team)) put("(sb.team_lead_id = ? OR s.broker_id = ?)", [f.team, f.team]);
  }

  if (f.leadId) put("s.lead_id = ?", [f.leadId]);
  if (f.mine) put("s.broker_id = ?", [viewer.id]);
  if (f.channel === "whatsapp" || f.channel === "web") put("s.channel = ?", [f.channel]);
  if (f.source === "bot" || f.source === "web" || f.source === "lead") put("s.source = ?", [f.source]);
  if (f.status === "never") where.push("s.open_count = 0");
  if (f.status === "opened") where.push("s.open_count > 0");
  if (f.status === "repeat") where.push("s.open_count >= 2");
  if (f.status === "recent") put("s.last_opened_at > ?", [new Date(now.getTime() - 48 * 3600 * 1000).toISOString()]);

  // Sent in the last N days (7, 30 or 90); no value means all.
  const days = [7, 30, 90].includes(Number(f.days)) ? Number(f.days) : 0;
  if (days) put("s.created_at > ?", [new Date(now.getTime() - days * 86400000).toISOString()]);

  const q = String(f.q || "").trim().slice(0, 60);
  if (q) {
    const digits = Phone.toAsciiDigits(q).replace(/\D/g, "").replace(/^0+/, "");
    if (digits.length >= 4 && /^[\d\s+\-().٠-٩]+$/.test(q)) {
      put("(((s.lead_id IS NULL OR ld.id IS NOT NULL) AND s.recipient_phone LIKE '%' || ? || '%') OR EXISTS (SELECT 1 FROM unnest(ld.phones) p WHERE p LIKE '%' || ? || '%'))", [digits, digits]);
    } else {
      const ref = /^l-?(\d{1,8})$/i.exec(q);
      const like = q.replace(/[%_\\]/g, (c) => `\\${c}`);
      if (ref) put("(ld.ref = ? OR l.code ILIKE '%' || ? || '%')", [Number(ref[1]), like]);
      else put("(l.code ILIKE '%' || ? || '%' OR ld.name ILIKE '%' || ? || '%')", [like, like]);
    }
  }
  return { where, args };
}

const leadHeld = (actor, me) => `COALESCE((ld.assigned_broker_id = ${me}${Authz.isTeamLead(actor) ? ` OR la.team_lead_id = ${me}` : ""}), FALSE)`;

function withLead({ lead_hidden, ...r }) {
  return { ...r, lead: lead_hidden || r.lead_id ? { ref: r.lead_ref, name: r.lead_name, phone: r.lead_phone, hidden: lead_hidden } : null };
}

/**
 * One page of links for the viewer, with the filters applied.
 * f: { q, status, channel, broker, team, page } — broker and team are broker ids (managers and the owner only).
 * @returns {Promise<{ rows, total, pages, page }>}
 */
async function list(pool, viewer, f = {}, { now = new Date() } = {}) {
  if (Authz.isDataEntry(viewer)) return { rows: [], total: 0, pages: 1, page: 0 };
  const { where, args } = conditions(viewer, f, now);
  const maySeeLead = Authz.isManager(viewer) || await LeadScope.open(pool, viewer)
    ? "TRUE" : leadHeld(viewer, `$${args.push(viewer.id)}`);
  const recipientVisible = `(s.lead_id IS NULL OR ld.id IS NOT NULL)`;
  const from = `FROM share_links s
    JOIN listings l ON l.id = s.listing_id AND l.agency_id = s.agency_id
    LEFT JOIN brokers sb ON sb.id = s.broker_id AND sb.agency_id = s.agency_id
    LEFT JOIN (leads ld LEFT JOIN brokers la ON la.id = ld.assigned_broker_id AND la.agency_id = ld.agency_id)
      ON ld.id = s.lead_id AND ld.agency_id = s.agency_id AND ${Vis.leads("ld")} AND ${maySeeLead}`;
  const cond = `${Vis.units("l")} AND ${where.join(" AND ")}`;
  const { rows: count } = await pool.query(`SELECT count(*)::int AS n ${from} WHERE ${cond}`, args);
  const total = count[0].n;
  const pageNo = Math.max(0, Math.min(parseInt(f.page, 10) || 0, 10000));
  const { rows } = await pool.query(
    `SELECT s.token_hash, s.channel, s.created_at, s.open_count, s.first_opened_at, s.last_opened_at, ld.id AS lead_id,
            NOT ${recipientVisible} AS lead_hidden, s.source,
            CASE WHEN ${recipientVisible} THEN s.recipient_phone END AS recipient_phone,
            CASE WHEN ${recipientVisible} THEN s.note END AS note,
            (SELECT count(DISTINCT o.visitor)::int FROM share_link_opens o WHERE o.token_hash = s.token_hash) AS devices,
            l.code AS unit_code, l.property_type, l.compound, sb.name AS sent_by, sb.team_lead_id AS sent_by_team_lead,
            ld.ref AS lead_ref, ld.name AS lead_name, ld.phone_e164 AS lead_phone, ld.assigned_broker_id
       ${from} WHERE ${cond}
       ORDER BY s.last_opened_at DESC NULLS LAST, s.created_at DESC
       LIMIT ${PAGE} OFFSET ${pageNo * PAGE}`,
    args
  );
  return { rows: rows.map(withLead), total, pages: Math.max(1, Math.ceil(total / PAGE)), page: pageNo };
}

// Offer links expire from creation, while their place in the history starts on the first share.
const SENT_LINKS = `
  SELECT 'unit' AS kind, token_hash AS id, agency_id, broker_id, lead_id, ARRAY[listing_id] AS listing_ids,
         channel, source, note, recipient_phone, created_at, expires_at, revoked_at,
         open_count, first_opened_at, last_opened_at, NULL::text AS offer_title,
         NULL::int AS pdf_count, NULL::int AS showing_count
    FROM share_links WHERE agency_id = $1
  UNION ALL
  SELECT 'compare', token_hash, agency_id, broker_id, lead_id, listing_ids,
         NULL, NULL, NULL, NULL, created_at, expires_at, revoked_at,
         open_count, NULL, last_opened_at, NULL, NULL, NULL
    FROM compare_links WHERE agency_id = $1
  UNION ALL
  SELECT 'offer', id::text, agency_id, broker_id, lead_id, array_remove(ARRAY[listing_id], NULL),
         NULL, NULL, NULL, recipient_phone, sent_at, created_at + interval '4320 hours',
         CASE WHEN status = 'revoked' THEN updated_at END,
         open_count, first_opened_at, last_opened_at, snapshot->>'title', pdf_count, showing_count
    FROM payment_offers WHERE agency_id = $1 AND sent_at IS NOT NULL AND token_hash IS NOT NULL`;

function sentFocus(value) {
  const parts = /^(unit|compare|offer):(.+)$/.exec(String(value || ""));
  if (!parts || !(parts[1] === "offer" ? UUID : HASH).test(parts[2])) return null;
  return { kind: parts[1], id: parts[2].toLowerCase() };
}

/** The history shared by Sent Links and the exact lead/unit history in a share flow. */
async function unified(pool, viewer, f = {}, { now = new Date() } = {}) {
  const empty = { rows: [], total: 0, pages: 1, page: 0, summary: { total: 0, opened: 0, never: 0, stopped: 0, sent7: 0, opened48: 0, repeat: 0 } };
  if (Authz.isDataEntry(viewer)) return empty;
  const focus = sentFocus(f.focus);
  if (f.focus && !focus) return empty;
  if (focus) f = { kind: focus.kind };
  if (f.leadRef !== undefined && f.leadRef !== "") {
    const lead = await require("./leads").getLead(pool, viewer, String(f.leadRef));
    if (!lead) return empty;
    f = { ...f, leadId: lead.id };
  }
  const { where, args } = conditions(viewer, { ...f, q: "", status: "", leadId: null }, now, { history: true });
  const param = (value) => `$${args.push(value)}`;
  const me = param(viewer.id);
  const time = `${param(now.toISOString())}::timestamptz`;
  const manager = Authz.isManager(viewer);
  const holds = leadHeld(viewer, me);
  const maySeeLead = manager || await LeadScope.open(pool, viewer) ? "TRUE" : holds;
  const state = `CASE WHEN s.revoked_at IS NOT NULL THEN 'stopped' WHEN s.expires_at <= ${time} THEN 'expired' ELSE 'active' END`;
  if (["unit", "compare", "offer"].includes(f.kind)) where.push(`s.kind = ${param(f.kind)}`);
  if (focus) where.push(`s.id = ${param(focus.id)}`);
  if (f.leadId) where.push(`ld.id = ${param(f.leadId)} AND ${maySeeLead}`);
  if (f.unit) where.push(`lower(${param(String(f.unit).trim())}) = ANY(u.lower_codes)`);

  const maySeeRecipient = `(s.lead_id IS NULL OR (ld.id IS NOT NULL AND ${maySeeLead}))`;
  const recipient = `CASE WHEN ${maySeeRecipient} THEN s.recipient_phone END`;
  const q = String(f.q || "").trim().slice(0, 60);
  if (q) {
    const like = param(q.replace(/[%_\\]/g, (c) => `\\${c}`));
    const search = [`EXISTS (SELECT 1 FROM unnest(u.codes || u.compounds) v WHERE v ILIKE '%' || ${like} || '%')`,
      `(${maySeeLead} AND ld.name ILIKE '%' || ${like} || '%')`, `s.offer_title ILIKE '%' || ${like} || '%'`,
      `sb.name ILIKE '%' || ${like} || '%'`];
    const ref = /^l-?(\d{1,8})$/i.exec(q);
    if (ref) search.push(`(${maySeeLead} AND ld.ref = ${param(Number(ref[1]))})`);
    const ascii = Phone.toAsciiDigits(q);
    const digits = ascii.replace(/\D/g, "").replace(/^0+/, "");
    if (digits.length >= 4 && /^[\d\s+\-().]+$/.test(ascii)) {
      const phone = param(digits);
      search.push(`(${recipient}) LIKE '%' || ${phone} || '%'`,
        `(${maySeeLead} AND EXISTS (SELECT 1 FROM unnest(ld.phones) p WHERE p LIKE '%' || ${phone} || '%'))`);
    }
    where.push(`(${search.join(" OR ")})`);
  }

  const cte = `WITH sent AS (${SENT_LINKS}), scoped AS (
    SELECT s.kind, s.id, CASE WHEN s.kind <> 'offer' THEN s.id END AS token_hash,
           u.codes, u.codes[1] AS unit_code, u.property_type, u.compound, s.offer_title,
           sb.name AS sent_by, sb.name AS sender, sb.team_lead_id AS sent_by_team_lead,
           s.channel, s.source, CASE WHEN ${maySeeRecipient} THEN s.note END AS note, ${recipient} AS recipient_phone,
           s.created_at, s.expires_at, s.revoked_at, ${state} AS state,
           s.open_count, s.first_opened_at, s.last_opened_at, s.pdf_count, s.showing_count,
           s.lead_id IS NOT NULL AND (ld.id IS NULL OR NOT ${maySeeLead}) AS lead_hidden,
           CASE WHEN ${maySeeLead} THEN ld.id END AS lead_id,
           CASE WHEN ${maySeeLead} THEN ld.ref END AS lead_ref,
           CASE WHEN ${maySeeLead} THEN ld.name END AS lead_name,
           CASE WHEN ${maySeeLead} THEN ld.phone_e164 END AS lead_phone,
           (${state} = 'active' AND (s.kind <> 'offer' OR ${manager} OR s.broker_id = ${me})) IS TRUE AS can_stop,
           (s.kind = 'offer' AND (${manager} OR s.broker_id = ${me} OR ${holds})) IS TRUE AS can_view_offer
      FROM sent s
      LEFT JOIN brokers sb ON sb.id = s.broker_id AND sb.agency_id = s.agency_id
      LEFT JOIN leads ld ON ld.id = s.lead_id AND ld.agency_id = s.agency_id AND ${Vis.leads("ld")}
      LEFT JOIN brokers la ON la.id = ld.assigned_broker_id AND la.agency_id = s.agency_id
      CROSS JOIN LATERAL (
        SELECT COALESCE(array_agg(l.code ORDER BY ids.pos) FILTER (WHERE l.id IS NOT NULL), '{}') AS codes,
               array_agg(lower(l.code) ORDER BY ids.pos) AS lower_codes,
               COALESCE(array_agg(l.compound), '{}') AS compounds,
               (array_agg(l.property_type ORDER BY ids.pos))[1] AS property_type,
               (array_agg(l.compound ORDER BY ids.pos))[1] AS compound,
               bool_and(${Vis.units("l")}) AS visible
          FROM unnest(s.listing_ids) WITH ORDINALITY ids(id, pos)
          LEFT JOIN listings l ON l.id = ids.id AND l.agency_id = s.agency_id
      ) u
     WHERE u.visible IS NOT FALSE AND ${where.join(" AND ")}
  )`;
  const status = {
    never: "open_count = 0", opened: "open_count > 0", repeat: "open_count >= 2",
    recent: `last_opened_at > ${time} - interval '48 hours'`,
    stopped: "state = 'stopped'", expired: "state = 'expired'", active: "state = 'active'"
  };
  const filter = Object.hasOwn(status, f.status) ? status[f.status] : "TRUE";
  const { rows: [counts] } = await pool.query(`${cte}
    SELECT count(*) FILTER (WHERE ${filter})::int AS filtered,
           count(*)::int AS total,
           count(*) FILTER (WHERE open_count > 0)::int AS opened,
           count(*) FILTER (WHERE open_count = 0)::int AS never,
           count(*) FILTER (WHERE state = 'stopped')::int AS stopped,
           count(*) FILTER (WHERE created_at > ${time} - interval '168 hours')::int AS sent7,
           count(*) FILTER (WHERE last_opened_at > ${time} - interval '48 hours')::int AS opened48,
           count(*) FILTER (WHERE open_count >= 2)::int AS repeat
      FROM scoped`, args);
  const { filtered: total, ...summary } = counts;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.max(0, Math.min(parseInt(f.page, 10) || 0, pages - 1));
  if (!total) return { rows: [], total, page, pages, summary };
  const sorts = { sent: "", opened: "last_opened_at DESC NULLS LAST, ", "most-opened": "open_count DESC, " };
  const order = Object.hasOwn(sorts, f.sort) ? sorts[f.sort] : "GREATEST(created_at, last_opened_at) DESC, ";
  const { rows } = await pool.query(`${cte}
    SELECT scoped.*,
           CASE WHEN kind = 'unit' THEN (SELECT count(DISTINCT o.visitor)::int FROM share_link_opens o WHERE o.token_hash = scoped.id) ELSE 0 END AS devices
      FROM scoped WHERE ${filter}
     ORDER BY ${order}created_at DESC, kind, id
     LIMIT ${PAGE} OFFSET ${page * PAGE}`, args);
  return { rows: rows.map(withLead), total, page, pages, summary };
}

/**
 * Every counted open of one link the viewer may see (same scope as the list), newest first: time and device class. The
 * visitor hash never leaves the server; repeat opens by one phone share a small device number (1 = first phone seen).
 * @returns {Promise<{ opens: { at, device, visitor }[] } | null>} null when the link is not visible to the viewer.
 */
async function opens(pool, viewer, tokenHash, { now = new Date(), history = false } = {}) {
  if (Authz.isDataEntry(viewer) || !HASH.test(String(tokenHash))) return null;
  const { where, args } = conditions(viewer, {}, now, { history });
  where.push(`s.token_hash = $${args.push(tokenHash)}`);
  const { rows: seen } = await pool.query(
    `SELECT 1 FROM share_links s
       JOIN listings l ON l.id = s.listing_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers sb ON sb.id = s.broker_id
       LEFT JOIN leads ld ON ld.id = s.lead_id AND ${Vis.leads("ld")}
      WHERE ${Vis.units("l")} AND ${where.join(" AND ")}`,
    args
  );
  if (!seen.length) return null;
  // shortcut: newest 200 opens only, enough for one client link; page it if a link ever passes that.
  const { rows } = await pool.query("SELECT opened_at, device, visitor FROM share_link_opens WHERE token_hash = $1 ORDER BY opened_at DESC LIMIT 200", [tokenHash]);
  const order = [...new Set([...rows].reverse().map((r) => r.visitor))];
  return { opens: rows.map((r) => ({ at: new Date(r.opened_at).toISOString(), device: r.device, visitor: order.indexOf(r.visitor) + 1 })) };
}

/**
 * Stops a client link (a unit link, or a comparison link the viewer made): the client's page answers "not found" from now on.
 * Same scope as the list: a broker stops their own, a team lead their team's, a manager any in the agency; anything else is not_found.
 * @returns {Promise<{ ok: true, kind: 'unit' | 'compare' } | { error: 'not_found' }>}
 */
async function revoke(pool, viewer, tokenHash, { now = new Date() } = {}) {
  if (Authz.isDataEntry(viewer) || !HASH.test(String(tokenHash))) return { error: "not_found" };
  const { where, args } = conditions(viewer, {}, now);
  where.push(`s.token_hash = $${args.push(tokenHash)}`);
  const { rows } = await pool.query(
    `UPDATE share_links SET revoked_at = now() WHERE revoked_at IS NULL AND token_hash IN (
       SELECT s.token_hash FROM share_links s JOIN listings l ON l.id = s.listing_id AND l.agency_id = s.agency_id
         LEFT JOIN brokers sb ON sb.id = s.broker_id AND sb.agency_id = s.agency_id
        WHERE ${Vis.allUnits()} AND ${where.join(" AND ")}) RETURNING listing_id`,
    args
  );
  let kind = "unit";
  if (!rows.length) {
    const c = await pool.query(
      `UPDATE compare_links SET revoked_at = now() WHERE revoked_at IS NULL AND token_hash IN (
        SELECT s.token_hash FROM compare_links s
          LEFT JOIN brokers sb ON sb.id = s.broker_id AND sb.agency_id = s.agency_id
         WHERE ${where.join(" AND ")}
      ) RETURNING token_hash`, args
    );
    if (!c.rows.length) return { error: "not_found" };
    kind = "compare";
  }
  await require("./audit").record(pool, { agencyId: viewer.agency_id, brokerId: viewer.id, action: "link_revoked", targetType: kind === "unit" ? "share_link" : "compare_link", targetId: tokenHash.slice(0, 16), payload: { kind } });
  return { ok: true, kind };
}

/**
 * The short summary the bot's "links" command shows: how many of the viewer's links (same scope as the page) were sent in
 * the last 7 days, opened in the last 48 hours, never opened after 2 days, and opened more than once.
 */
async function summary(pool, viewer, { now = new Date() } = {}) {
  if (Authz.isDataEntry(viewer)) return { sent7: 0, opened48: 0, never: 0, repeat: 0, total: 0 };
  const { where, args } = conditions(viewer, {}, now);
  const t7 = args.push(new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString());
  const t48 = args.push(new Date(now.getTime() - 48 * 3600 * 1000).toISOString());
  const t2d = args.push(new Date(now.getTime() - 2 * 24 * 3600 * 1000).toISOString());
  const { rows } = await pool.query(
    `SELECT count(*) FILTER (WHERE s.created_at > $${t7})::int AS sent7,
            count(*) FILTER (WHERE s.last_opened_at > $${t48})::int AS opened48,
            count(*) FILTER (WHERE s.open_count = 0 AND s.created_at < $${t2d})::int AS never,
            count(*) FILTER (WHERE s.open_count >= 2)::int AS repeat,
            count(*)::int AS total
       FROM share_links s
       JOIN listings l ON l.id = s.listing_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers sb ON sb.id = s.broker_id
       LEFT JOIN leads ld ON ld.id = s.lead_id AND ${Vis.leads("ld")}
      WHERE ${Vis.units("l")} AND ${where.join(" AND ")}`,
    args
  );
  return rows[0];
}

module.exports = { PAGE, STATUSES, UNIFIED_STATUSES, CHANNELS, SOURCES, conditions, list, unified, opens, revoke, summary };
