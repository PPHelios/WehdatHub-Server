// services/matchSweep.js — Match alerts (Release 3 step 7). A scheduler job reads the units changed since its
// watermark (listings.updated_at, which every write path moves: a trigger on UPDATE, the default on INSERT), runs
// each alerting request through the same SQL as search restricted to those units, records each new fit once in
// lead_matches and tells each broker once per sweep, grouped, at most 10 times a Cairo day on WhatsApp or the website
// (Telegram is free: up to 50, a safety ceiling only). A unit is a new match for a request once ever: a price that drops
// into range alerts, a rollback doesn't; sold units never do. A unit already matched whose price then drops 2% or more
// below the price the broker last heard (lead_matches.alerted_price) alerts again as a price drop (6.5), unless the
// broker dismissed it for that client.
"use strict";

const Search = require("./search");
const Fx = require("./fx");
const Notifications = require("../lib/notifications");
const Card = require("../domain/leadCard");
const Describe = require("../domain/describe");
const Stages = require("../domain/leadStages");
const SearchLink = require("../domain/searchLink");
const Vis = require("../lib/visibility");

const OVERLAP_MS = 2 * 60 * 1000; // a write committed just after the last sweep is still read
const FIRST_LOOKBACK_MS = 10 * 60 * 1000; // the first sweep never alerts on old inventory
const BATCH = 2000;
const DAILY_CAP = 10;
const TELEGRAM_DAILY_CAP = 50;
const DROP_MIN_PCT = 2;
const LINES = 5;
const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id, quiet_line";
const BUDGET_MS = 3 * 60 * 1000; // stops well inside the scheduler's 5-minute limit and carries on from there next time
const QUIET_DAYS = 60; // N3: "60 days since you spoke" on a client that fits

/** The broker's daily ceiling for match alerts (they go to the app and website push now, never Telegram). */
function capFor(broker, dailyCap) {
  return dailyCap;
}

const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);

/** Match alerts already sent to a broker since the start of the Cairo day. */
async function sentToday(pool, brokerId, now) {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE broker_id = $1 AND kind = 'match' AND created_at >= $2", [
    brokerId,
    Stages.cairoDayAt(now, 0, 0).toISOString()
  ]);
  return rows[0].n;
}

const money = (n, lang) => Describe.money(n, lang);

/** N3: days since the broker last spoke to the client (or since the lead came in), when 60 or more; else null. */
function quietDays(lead, now) {
  const since = lead.last_contact_at || lead.created_at;
  if (!since) return null;
  const days = Math.floor((now.getTime() - new Date(since).getTime()) / (24 * 3600 * 1000));
  return days >= QUIET_DAYS ? days : null;
}

/** One hit's line: a new unit, or "📉 9 مليون ← 8.5 مليون" for a price drop; with N3's line when the client is quiet. */
function hitLine(x, lang, { now = new Date(), quietLine = true } = {}) {
  if (!x.lead) return x.drop ? `• 📉 ${x.request} ← ${x.listing.code}: ${money(x.drop.from, lang)} ${lang === "en" ? "→" : "←"} ${money(x.drop.to, lang)}` : `• 🔔 ${x.request} ← ${Describe.searchResult(x.listing, lang)}`;
  const who = `${Card.refLabel(x.lead.ref)} ${Card.displayName(x.lead, lang)}`;
  const main = x.drop ? `• 📉 ${who} ← ${x.listing.code}: ${money(x.drop.from, lang)} ${lang === "en" ? "→" : "←"} ${money(x.drop.to, lang)}` : `• ${who} ← ${Describe.searchResult(x.listing, lang)}`;
  const days = quietLine ? quietDays(x.lead, now) : null;
  if (!days) return main;
  const never = !x.lead.last_contact_at;
  const line = lang === "en" ? `   ⏳ ${never ? `No call logged in ${days} days` : `${days} days since you spoke`}: a good reason to call.` : `   ⏳ ${never ? `مفيش مكالمة متسجلة من ${days} يوم` : `بقالك ${days} يوم مكلمتوش`}: فرصة تكلمه.`;
  return `${main}\n${line}`;
}

/** One grouped alert: "🏠 3 new units for your clients" with a line per lead and unit (price drops marked 📉). */
async function alertBroker(pool, broker, hits, { now, sweepKey }) {
  const lang = en(broker) ? "en" : "ar";
  const leads = new Set(hits.map((x) => x.lead?.id || x.request));
  const lines = hits.slice(0, LINES).map((x) => hitLine(x, lang, { now, quietLine: broker.quiet_line !== false }));
  if (hits.length > LINES) lines.push(L(broker, `…و${hits.length - LINES} كمان`, `…and ${hits.length - LINES} more`));
  const single = leads.size === 1 && hits[0].lead ? hits[0].lead : null;
  const standalone = hits.every((x) => !x.lead);
  const drops = hits.filter((x) => x.drop).length;
  let title;
  if (hits.length === 1 && drops) {
    title = L(broker, `📉 سعر ${hits[0].listing.code} نزل، وتناسب ${Card.displayName(single, "ar")} (${Card.refLabel(single.ref)})`, `📉 ${hits[0].listing.code} dropped its price and fits ${Card.displayName(single, "en")} (${Card.refLabel(single.ref)})`);
  } else if (standalone) {
    title = L(broker, `🏠 ${hits.length} وحدة جديدة تناسب طلباتك`, `🏠 ${hits.length} new units fit your requests`);
  } else if (hits.length === 1) {
    title = L(broker, `🏠 وحدة جديدة تناسب ${Card.displayName(single, "ar")} (${Card.refLabel(single.ref)})`, `🏠 A new unit fits ${Card.displayName(single, "en")} (${Card.refLabel(single.ref)})`);
  } else if (drops === hits.length) {
    title = L(broker, `📉 ${hits.length} وحدات سعرها نزل وتناسب ${leads.size} من الليدز بتوعك`, `📉 ${hits.length} units dropped their price for ${leads.size} of your clients`);
  } else {
    title = L(broker, `🏠 ${hits.length} وحدة جديدة تناسب ${leads.size} من الليدز بتوعك`, `🏠 ${hits.length} new units fit ${leads.size} of your clients`);
  }
  return Notifications.notifyBroker(pool, broker, {
    kind: "match",
    dedupeKey: `match:${sweepKey}`,
    title,
    body: lines.join("\n"),
    url: single ? `/app/leads/${Card.refLabel(single.ref)}#requests` : standalone ? "/app/searches" : "/app/leads",
    leadId: single?.id || null,
    listingId: hits.length === 1 ? hits[0].listing.id : null,
    now
  });
}

/**
 * One sweep, agency by agency. When the time budget runs out it alerts for what it has found and returns where it stopped,
 * so the next run carries on with the next request instead of starting the batch again.
 * @param {Object} watermark - { at, through?, cursor?, resume? } last completed window, optional batch position, and in an
 *   unfinished batch { end, full, agency, phase, after }: its last unit, whether more batches follow, and the last request read
 * @returns {Promise<{ watermark, counts: { units, requests, matches, alerts, capped } }>}
 */
async function sweep(pool, { now = new Date(), watermark = {}, dailyCap = DAILY_CAP, budgetMs = BUDGET_MS } = {}) {
  const started = Date.now();
  const outOfTime = () => Date.now() - started >= budgetMs;
  const resume = watermark.resume || null;
  const since = watermark.at ? new Date(new Date(watermark.at).getTime() - OVERLAP_MS) : new Date(now.getTime() - FIRST_LOOKBACK_MS);
  const through = watermark.through || now.toISOString();
  const { rows: changed } = await pool.query(
    `SELECT id, agency_id, updated_at::text AS cursor_at FROM listings
      WHERE ${Vis.units("listings")} AND status = 'active' AND updated_at > $1 AND updated_at <= $2
        AND ($4::timestamptz IS NULL OR (updated_at, id) > ($4::timestamptz, $5::uuid))
        AND ($6::timestamptz IS NULL OR (updated_at, id) <= ($6::timestamptz, $7::uuid))
      ORDER BY updated_at, id LIMIT $3`,
    [since.toISOString(), through, BATCH, watermark.cursor?.at ?? null, watermark.cursor?.id ?? null, resume?.end.at ?? null, resume?.end.id ?? null]
  );
  const counts = { units: changed.length, requests: 0, matches: 0, drops: 0, alerts: 0, capped: 0, errors: 0 };
  const last = changed.at(-1);
  const at = watermark.at || new Date(since.getTime() + OVERLAP_MS).toISOString();
  // A resumed batch keeps its first end: units saved since then belong to the next window.
  const end = resume?.end || (last ? { at: last.cursor_at, id: last.id } : null);
  const full = resume ? resume.full : changed.length === BATCH;
  const next = full ? { at, through, cursor: end } : { at: through };
  if (!changed.length) return { watermark: next, counts };

  const byAgency = new Map();
  for (const u of changed) {
    if (!byAgency.has(u.agency_id)) byAgency.set(u.agency_id, []);
    byAgency.get(u.agency_id).push(u.id);
  }

  const perBroker = new Map(); // broker id → { agencyId, hits, seen }
  const pushHit = (brokerId, agencyId, hit) => {
    if (!perBroker.has(brokerId)) perBroker.set(brokerId, { agencyId, hits: [], seen: new Set() });
    const entry = perBroker.get(brokerId);
    const key = hit.lead ? `${hit.lead.id}:${hit.listing.id}:${hit.drop ? "drop" : "new"}` : `standalone:${hit.request}:${hit.listing.id}`;
    if (entry.seen.has(key)) return;
    entry.seen.add(key);
    entry.hits.push(hit);
  };
  const { hasMandatorySpecs } = require("./leadRequests");
  /** The leads' requests of one agency after the given request id → the id it stopped at when time ran out, else null. */
  const leadRequests = async (agencyId, ids, after) => {
    const { rows: requests } = await pool.query(
      `SELECT s.id, s.filters, s.broker_id, l.id AS lead_id, l.ref, l.name, l.phone_e164, l.assigned_broker_id, l.stage, l.last_contact_at, l.created_at AS lead_created_at
         FROM saved_searches s JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id
        WHERE ${Vis.leads("l")} AND s.agency_id = $1 AND s.alerts_enabled AND s.fulfilled_at IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}
          AND ($2::uuid IS NULL OR s.id > $2::uuid) ORDER BY s.id`,
      [agencyId, after]
    );
    let done = null;
    const fx = requests.length ? await Fx.loadRates(pool, agencyId) : {};
    for (const r of requests) {
      if (done && outOfTime()) return done;
      done = r.id;
      counts.requests++;
      try {
        const filters = SearchLink.sanitizeFilters(r.filters);
        const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { onlyIds: ids, limit: BATCH, fx });
        const { rows: rawFits } = await pool.query(sql, params);
        const fits = rawFits.filter((u) => hasMandatorySpecs(filters, u));
        if (!fits.length) continue;
        // Only mark alerted when assigned to an active broker; unassigned matches stay 'new' with alerted_at NULL.
        const to = r.assigned_broker_id;
        const curOf = (f) => String(f.details?.currency || "EGP").toUpperCase();
        const periodOf = (f) => (f.listing_type === "rent" ? String(f.details?.rent_period || "monthly").toLowerCase() : null);
        const { rows: fresh } = await pool.query(
          `INSERT INTO lead_matches (agency_id, lead_id, search_id, listing_id, status, created_at, alerted_at, alerted_price, alerted_currency, alerted_rent_period)
           SELECT $1, $2, $3, f.id, $7, $5, CASE WHEN $7 = 'alerted' THEN $5::timestamptz ELSE NULL END, f.price, f.currency, f.rent_period
             FROM unnest($4::uuid[], $6::numeric[], $8::text[], $9::text[]) AS f(id, price, currency, rent_period)
           ON CONFLICT (search_id, listing_id) DO NOTHING RETURNING listing_id`,
          [agencyId, r.lead_id, r.id, fits.map((f) => f.id), now.toISOString(), fits.map((f) => f.price_value ?? null), to ? "alerted" : "new", fits.map(curOf), fits.map(periodOf)]
        );
        const freshIds = new Set(fresh.map((f) => f.listing_id));
        // Already matched: a price 2%+ below what the broker last heard in the same currency and rent period is a price drop.
        const known = fits.filter((f) => !freshIds.has(f.id) && Number(f.price_value) > 0);
        const drops = new Map();
        if (known.length) {
          const { rows: dropped } = await pool.query(
            `WITH prev AS (
               SELECT id, listing_id, alerted_price, alerted_currency, alerted_rent_period FROM lead_matches
                WHERE search_id = $1 AND listing_id = ANY($2::uuid[]) AND status <> 'dismissed' AND alerted_price > 0
                FOR UPDATE),
             next AS (
               SELECT * FROM unnest($2::uuid[], $3::numeric[], $6::text[], $7::text[]) AS f(id, price, currency, rent_period)),
             upd AS (
               UPDATE lead_matches m
                  SET alerted_price = n.price,
                      alerted_currency = n.currency,
                      alerted_rent_period = n.rent_period,
                      alerted_at = CASE
                        WHEN (COALESCE(p.alerted_currency, n.currency) = n.currency
                              AND COALESCE(p.alerted_rent_period, n.rent_period) IS NOT DISTINCT FROM n.rent_period
                              AND n.price <= p.alerted_price * (1 - $5::numeric / 100))
                        THEN $4::timestamptz ELSE m.alerted_at END
                 FROM prev p JOIN next n ON n.id = p.listing_id
                WHERE m.id = p.id
                  AND (
                    COALESCE(p.alerted_currency, n.currency) <> n.currency
                    OR p.alerted_rent_period IS DISTINCT FROM n.rent_period
                    OR (p.alerted_currency IS NULL AND n.currency IS NOT NULL)
                    OR n.price <= p.alerted_price * (1 - $5::numeric / 100)
                  )
                RETURNING m.listing_id, p.alerted_price AS was,
                  (COALESCE(p.alerted_currency, n.currency) = n.currency
                   AND COALESCE(p.alerted_rent_period, n.rent_period) IS NOT DISTINCT FROM n.rent_period
                   AND n.price <= p.alerted_price * (1 - $5::numeric / 100)) AS is_drop)
             SELECT listing_id, was FROM upd WHERE is_drop`,
            [r.id, known.map((f) => f.id), known.map((f) => f.price_value), now.toISOString(), DROP_MIN_PCT, known.map(curOf), known.map(periodOf)]
          );
          for (const d of dropped) drops.set(d.listing_id, Number(d.was));
        }
        if (!fresh.length && !drops.size) continue;
        counts.matches += fresh.length;
        counts.drops += drops.size;
        // Only the lead's current broker: an unassigned lead is the managers' (they see its matches on the lead page),
        // never the broker who saved the request before it was taken away.
        if (!to) continue;
        const lead = { id: r.lead_id, ref: r.ref, name: r.name, phone_e164: r.phone_e164, last_contact_at: r.last_contact_at, created_at: r.lead_created_at };
        for (const f of fits) {
          if (freshIds.has(f.id)) pushHit(to, agencyId, { lead, listing: f, searchId: r.id });
          else if (drops.has(f.id)) pushHit(to, agencyId, { lead, listing: f, searchId: r.id, drop: { from: drops.get(f.id), to: Number(f.price_value) } });
        }
      } catch (err) {
        counts.errors++; // one bad request must not block the watermark for every agency
        console.warn("Match sweep request failed:", r.id, err.message);
      }
    }
    return null;
  };

  /** The same for client requests that are not tied to a lead: only new units alert (no price-drop comparison runs for them). */
  const ownRequests = async (agencyId, ids, after) => {
    const { rows: own } = await pool.query("SELECT id, name, filters, broker_id FROM saved_searches WHERE agency_id = $1 AND alerts_enabled AND fulfilled_at IS NULL AND lead_id IS NULL AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id", [agencyId, after]);
    let done = null;
    const fx = own.length ? await Fx.loadRates(pool, agencyId) : {};
    for (const r of own) {
      if (done && outOfTime()) return done;
      done = r.id;
      counts.requests++;
      try {
        const filters = SearchLink.sanitizeFilters(r.filters);
        const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { onlyIds: ids, limit: BATCH, fx });
        const { rows: rawOwn } = await pool.query(sql, params);
        const fits = rawOwn.filter((u) => hasMandatorySpecs(filters, u));
        if (!fits.length) continue;
        const { rows: fresh } = await pool.query(
          `INSERT INTO lead_matches (agency_id, lead_id, search_id, listing_id, status, created_at, alerted_at, alerted_price)
           SELECT $1, NULL, $2, f.id, 'alerted', $4, $4, f.price FROM unnest($3::uuid[], $5::numeric[]) AS f(id, price)
           ON CONFLICT (search_id, listing_id) DO NOTHING RETURNING listing_id`,
          [agencyId, r.id, fits.map((f) => f.id), now.toISOString(), fits.map((f) => f.price_value ?? null)]
        );
        if (!fresh.length) continue;
        counts.matches += fresh.length;
        const freshIds = new Set(fresh.map((f) => f.listing_id));
        for (const f of fits) if (freshIds.has(f.id)) pushHit(r.broker_id, agencyId, { lead: null, request: r.name, listing: f, searchId: r.id });
      } catch (err) {
        counts.errors++;
        console.warn("Match sweep request failed:", r.id, err.message);
      }
    }
    return null;
  };

  const sweepKey = now.toISOString();
  const markUnalerted = async (agencyId, hits) => {
    const searchIds = hits.filter((x) => !x.drop && x.searchId).map((x) => x.searchId);
    const listingIds = hits.filter((x) => !x.drop && x.searchId).map((x) => x.listing.id);
    if (!searchIds.length) return;
    await pool.query(
      `UPDATE lead_matches m SET status = 'new', alerted_at = NULL
         FROM unnest($2::uuid[], $3::uuid[]) AS u(search_id, listing_id)
        WHERE m.agency_id = $1 AND m.search_id = u.search_id AND m.listing_id = u.listing_id AND m.status = 'alerted'`,
      [agencyId, searchIds, listingIds]
    );
  };
  const alertAll = async () => {
    for (const [brokerId, { agencyId, hits }] of perBroker) {
      const { rows } = await pool.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [brokerId, agencyId]);
      const broker = rows[0];
      if (!broker || !broker.is_active) {
        await markUnalerted(agencyId, hits);
        continue;
      }
      // The cap: the matches stay on the lead page as 'new' (not alerted); only the message is skipped.
      if ((await sentToday(pool, broker.id, now)) >= capFor(broker, dailyCap)) {
        await markUnalerted(agencyId, hits);
        counts.capped++;
        continue;
      }
      try {
        await alertBroker(pool, broker, hits, { now, sweepKey });
        counts.alerts++;
      } catch (err) {
        await markUnalerted(agencyId, hits);
        counts.errors++; // the saved row stays pending and deliverDue resends it
        console.warn("Match alert failed:", broker.id, err.message);
      }
    }
  };

  const PHASES = [["lead", leadRequests], ["own", ownRequests]];
  let worked = false;
  for (const agencyId of [...byAgency.keys()].sort()) {
    if (resume && agencyId < resume.agency) continue; // finished in an earlier run of this batch
    const pausedAt = (phase, after) => ({ watermark: { at, through, ...(watermark.cursor ? { cursor: watermark.cursor } : {}), resume: { end, full, agency: agencyId, phase, after } }, counts });
    const back = resume?.agency === agencyId ? resume : null;
    if (worked && outOfTime()) return pausedAt(back?.phase || "lead", back?.after || null);
    worked = true;
    perBroker.clear();
    for (const [phase, read] of PHASES) {
      if (back?.phase === "own" && phase === "lead") continue;
      const stopped = await read(agencyId, byAgency.get(agencyId), back?.phase === phase ? back.after : null);
      if (!stopped) continue;
      await alertAll();
      return pausedAt(phase, stopped);
    }
    // A broker belongs to one agency, so this is still one grouped alert per broker.
    await alertAll();
  }
  return { watermark: next, counts };
}

/** The scheduler job entry (lib/jobs.js). */
const sweepJob = () => ({
  name: "match_sweep",
  everyMs: 5 * 60 * 1000,
  run: ({ pool, now, watermark }) => sweep(pool, { now, watermark })
});

module.exports = { DAILY_CAP, TELEGRAM_DAILY_CAP, DROP_MIN_PCT, sweep, sweepJob };
