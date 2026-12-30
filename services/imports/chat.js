// services/imports/chat.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";

const L = require("../../lib/listing");
const Store = require("../../lib/listingStore");
const AiBlock = require("../../lib/aiBlock");
const U = require("../../lib/util");
const Rules = require("../../domain/fieldRules");
const SheetImport = require("../../domain/sheetImport");
const ChatListing = require("../../domain/chatListing");
const Mixed = require("../../domain/sheetMixed");
const Dup = require("../../domain/unitDuplicate");
const Supabase = require("../../lib/supabase");
const PhotoHash = require("../photoHash");
const Decisions = require("../chatDecisions");
const { loadImport, savePlan, claim, insertOne } = require("./store");
const { reasonOf } = require("./shared");
const { rememberRows } = require("./apply");

/* ---------------------------------------------------------------------- */
/* Group import: forwarded posts and chat exports                           */
/* ---------------------------------------------------------------------- */

const jobs = new Map(); // import id → promise (tests and graceful shutdown can wait for it)

/** An active unit that looks like this one (the shared P13 rule). */
const findDuplicate = (pool, agencyId, l) => Store.findDuplicate(pool, agencyId, l);

/**
 * Extracts every post with the WhatsApp listing extraction (two at a time) and stores the results
 * progressively in the import's payload; status becomes ready (or failed).
 */
async function processGroup(pool, broker, id, { AI, ctx, lang = "ar" }) {
  const imp = await loadImport(pool, broker, id);
  const posts = imp.payload.posts || [];
  const results = new Array(posts.length).fill(null);
  const limit = U.createLimiter(2);
  let stopped = null;
  const places = await require("../chatPlan").loadPlaces(pool).catch(() => null);
  const defaults = imp.payload.defaults || {};
  const save = (status = "processing") =>
    pool.query("UPDATE web_imports SET payload = jsonb_set(payload, '{results}', $2::jsonb), status = $3 WHERE id = $1", [id, JSON.stringify(results), status]);

  await Promise.all(
    posts.map((post, i) =>
      limit(async () => {
        if (stopped) {
          results[i] = { i, error: stopped };
          return;
        }
        try {
          // Rules only (Parser consolidation, Phase 6): the same post reader the chat import uses; what it cannot read stays empty and shows as missing.
          const read = ChatListing.parsePost(post.text, places, post);
          // The price the same way an Excel cell is read: several prices pick the long-term or monthly one, dollars stay dollars.
          const price = Mixed.installmentOf(read.cells.price_value) ? { value: read.cells.price_value, usd: false } : Mixed.cellPrice(read.cells.price_value);
          const ex = { fields: SheetImport.rowToDraft(price.value === read.cells.price_value ? read.cells : { ...read.cells, price_value: price.value }).draft || {} };
          if (price.usd) ex.fields.details = { ...(ex.fields.details || {}), currency: "USD" };
          if (price.eur) ex.fields.details = { ...(ex.fields.details || {}), currency: "EUR" };
          // "All rent" / "All sale" from the review page fills only posts that did not say.
          if (!ex.fields.listing_type && defaults.listing_type) ex.fields.listing_type = defaults.listing_type;
          // The compound's English name too, so the duplicate check matches "هايد بارك" with "Hyde Park".
          const place = read.cells.compound && places?.rows.find((p) => p.name_ar === read.cells.compound || p.name_en === read.cells.compound);
          if (place?.name_en) ex.fields.details = { ...(ex.fields.details || {}), compound_en: place.name_en };
          const composed = L.composeFields({ draft: ex.fields, lang });
          // A phone in the post is the owner's contact: every unit needs one before it is saved.
          const ownerPhone = (String(post.text).match(/(?<!\d)(?:\+?20)?0?1[0125]\d{8}(?!\d)/) || [])[0] || null;
          composed.details = { ...composed.details, source: "group_import", ...(ownerPhone ? { owner_phone: ownerPhone } : {}), ...(post.sender ? { co_broker: post.sender } : {}), ...(ex.fields.code ? { source_ref: ex.fields.code } : {}) };
          const ev = Rules.evaluate(composed, { lang });
          results[i] = {
            i,
            ok: ev.ok,
            fields: ev.listing,
            blockers: ev.blockers.map((b) => reasonOf(b, lang)),
            warnings: ev.warnings.map((w) => Rules.warningLine(w, lang)),
            duplicate: ev.ok ? await findDuplicate(pool, broker.agency_id, ev.listing) : null
          };
        } catch (err) {
          const why = AiBlock.kindOf(err);
          if (why !== "ai") stopped = why;
          results[i] = { i, error: stopped || "ai" };
        }
        await save().catch(() => {});
      })
    )
  );
  // Posts inside one paste that describe the same unit (the same rule): the later one points at the first.
  results.forEach((r, i) => {
    if (!r?.ok || r.duplicate) return;
    const j = results.findIndex((o, k) => k < i && o?.ok && o.same_as === undefined && Dup.sameUnit(r.fields, o.fields));
    if (j >= 0) r.same_as = j;
  });
  await save("ready");
}

/**
 * Saves the posts and starts extracting them in the background. Returns the import id.
 * Posts may carry photos [{ url, hash }]; the match page adds them one by one after the import starts.
 */
async function startGroupImport(pool, broker, posts, { AI, ctx, lang = "ar", filename = null }) {
  const id = await savePlan(pool, broker, "group", { posts, results: [] }, { filename, status: "processing" });
  const job = new Promise((resolve) => setImmediate(resolve))
    .then(async () => {
      await processGroup(pool, broker, id, { AI, ctx, lang });
    })
    .catch(async (err) => {
      console.error("Group import failed:", err.message);
      await pool.query("UPDATE web_imports SET status = 'failed' WHERE id = $1", [id]).catch(() => {});
    })
    .finally(() => {
      jobs.delete(id);
    });
  jobs.set(id, job);
  return id;
}

/** The review page's "all rent" / "all sale": posts that did not say get it, and every post is read again (photos stay). */
async function setGroupListingType(pool, broker, id, value, { AI, ctx, lang = "ar" } = {}) {
  if (!["rent", "sale"].includes(value)) return null;
  const { rows } = await pool.query(
    "UPDATE web_imports SET payload = jsonb_set(payload, '{defaults}', $4::jsonb), status = 'processing' WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND kind = 'group' AND status = 'ready' AND expires_at > NOW() RETURNING id",
    [id, broker.agency_id, broker.id, JSON.stringify({ listing_type: value })]
  );
  if (!rows[0]) return null;
  const job = processGroup(pool, broker, id, { AI, ctx, lang })
    .catch(async () => { await pool.query("UPDATE web_imports SET status = 'failed' WHERE id = $1", [id]).catch(() => {}); })
    .finally(() => jobs.delete(id));
  jobs.set(id, job);
  return id;
}

/** Resolves when a running group import finishes (immediately if none). */
function waitForGroupImport(id) {
  return jobs.get(id) || Promise.resolve();
}

/** Creates the selected, complete posts as new units (generated codes; the poster stays internal). */
async function applyGroup(pool, broker, id, { rows = [], lang = "ar" } = {}) {
  const imp = await claim(pool, broker, id, "group");
  if (!imp) return null;
  const wanted = new Set(rows.map(Number));
  const result = { created: [], failed: [] };
  const posts = imp.payload.posts || [];
  const used = new Set();
  for (const r of imp.payload.results || []) {
    if (!r || !wanted.has(r.i) || !r.ok) continue;
    const res = await insertOne(pool, broker, r.fields, null, lang, `import:${id}`);
    if (!res.listing) {
      result.failed.push(r.i);
      if (res.limit) result.limit = res.limit;
      continue;
    }
    result.created.push(res.listing.code);
    // Photos from a chat export zip go on the new unit, with their hashes for the duplicate-photo flag.
    const photos = (posts[r.i]?.photos || []).filter((p) => p.url);
    if (photos.length) {
      await Store.addPhotos(pool, res.listing, photos.map((p) => p.url));
      await PhotoHash.saveHashes(pool, broker.agency_id, new Map(photos.map((p) => [p.url, p.hash])));
      photos.forEach((p) => used.add(p.url));
    }
  }
  const unused = posts.flatMap((p) => (p.photos || []).map((x) => x.url)).filter((u) => u && !used.has(u));
  if (unused.length) await Supabase.deleteStorageFiles(unused);
  await pool.query("UPDATE web_imports SET result = $2::jsonb WHERE id = $1", [id, JSON.stringify(result)]);
  return result;
}

/**
 * The photo choices the person made on a chat plan's row (which uploaded photos to keep, in which order, which of the unit's
 * own to remove), kept in the plan so editing the row's fields does not reset them. Only a ready plan of this broker.
 */
async function setPhotoChoice(pool, broker, id, row, { order = [], keep = [], drop = [] } = {}) {
  const ints = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 100))];
  const choice = { order: ints(order), keep: ints(keep), drop: (Array.isArray(drop) ? drop : []).map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x)) };
  const { rowCount } = await pool.query(
    `UPDATE web_imports SET payload = jsonb_set(jsonb_set(payload, '{choices}', COALESCE(payload->'choices', '{}'::jsonb), true), ARRAY['choices', $2::text], $3::jsonb, true)
      WHERE id = $1 AND agency_id = $4 AND broker_id = $5 AND status = 'ready' AND kind = 'excel'`,
    [id, String(Number(row)), JSON.stringify(choice), broker.agency_id, broker.id]
  );
  return rowCount > 0;
}

/**
 * Moves one uploaded photo of a chat plan to the unit before or after it in the chat (the neighbouring row that is still
 * to be saved or fixed). The photo choices of both rows follow it: the moved photo is added last and ticked on the new unit.
 * @returns {Promise<boolean>} false when there is nothing to move to or the plan is not a ready chat plan
 */
async function movePhoto(pool, broker, id, { row, index, dir } = {}) {
  const imp = await loadImport(pool, broker, id);
  if (!imp || imp.kind !== "excel" || imp.status !== "ready" || imp.payload?.source !== "chat") return false;
  const p = imp.payload;
  const thrown = new Set((p.discarded || []).map(Number));
  const rows = (p.items || []).filter((i) => ["new", "changed", "review", "invalid"].includes(i.kind) && !thrown.has(i.row)).map((i) => i.row).sort((a, b) => a - b);
  const at = rows.indexOf(Number(row));
  const to = at < 0 ? undefined : rows[at + (dir === "prev" ? -1 : 1)];
  const photos = { ...(p.photos || {}) };
  const from = [...(photos[String(row)] || [])];
  if (to === undefined || !Number.isInteger(index) || index < 0 || index >= from.length) return false;
  const [moved] = from.splice(index, 1);
  const dest = [...(photos[String(to)] || []), moved];
  photos[String(row)] = from;
  photos[String(to)] = dest;
  const choices = { ...(p.choices || {}) };
  const shift = (list) => (list || []).filter((x) => x !== index).map((x) => (x > index ? x - 1 : x));
  const a = choices[String(row)];
  if (a) choices[String(row)] = { ...a, order: shift(a.order), keep: shift(a.keep) };
  const b = choices[String(to)];
  if (b) choices[String(to)] = { ...b, order: [...(b.order || []), dest.length - 1], keep: [...(b.keep || []), dest.length - 1] };
  const { rowCount } = await pool.query(
    `UPDATE web_imports SET payload = jsonb_set(jsonb_set(payload, '{photos}', $2::jsonb, true), '{choices}', $3::jsonb, true)
      WHERE id = $1 AND agency_id = $4 AND broker_id = $5 AND status = 'ready' AND kind = 'excel'`,
    [id, JSON.stringify(photos), JSON.stringify(choices), broker.agency_id, broker.id]
  );
  return rowCount > 0;
}

/**
 * Throws rows of a ready chat plan away (or brings them back), kept in the plan: a discarded row is hidden in the review and never
 * written or given photos by apply, whatever the page sends. scope "errors" (rows with errors), "unchanged" (existing units with no
 * change) or rows: [row numbers]; on=false restores (rows, or scope "all").
 * @returns {Promise<number|null>} how many rows changed state, null when the plan is not a ready plan of this broker
 */
async function setDiscarded(pool, broker, id, { rows = [], scope = null, on = true } = {}) {
  const imp = await loadImport(pool, broker, id);
  if (!imp || imp.kind !== "excel" || imp.status !== "ready") return null;
  const items = imp.payload.items || [];
  const have = new Set((imp.payload.discarded || []).map(Number));
  const known = new Set(items.map((i) => i.row));
  let target;
  if (scope === "errors") target = items.filter((i) => i.kind === "invalid" || i.kind === "forbidden").map((i) => i.row);
  else if (scope === "unchanged") target = items.filter((i) => i.kind === "unchanged").map((i) => i.row);
  else if (scope === "all" && !on) target = [...have];
  else target = (Array.isArray(rows) ? rows : []).map(Number).filter((n) => Number.isInteger(n) && known.has(n));
  const next = new Set(have);
  for (const n of target) (on ? next.add(n) : next.delete(n));
  const changed = [...next].filter((n) => !have.has(n)).length + [...have].filter((n) => !next.has(n)).length;
  // The same choice is remembered for the chat (Restore forgets it), so another import of this chat starts the same way.
  const pfpsOf = (rowsList) => rowsList.map((n) => imp.payload.posts?.[n - 1]?.pfp).filter(Boolean);
  if (imp.payload.chat_fp) {
    await rememberRows(pool, broker, imp.payload, [...next].filter((n) => !have.has(n)).map((n) => [n, "discarded"]));
    const back = pfpsOf([...have].filter((n) => !next.has(n)));
    if (back.length) await Decisions.forget(pool, broker.agency_id, imp.payload.chat_fp, back).catch(() => {});
  }
  await pool.query(
    "UPDATE web_imports SET payload = jsonb_set(payload, '{discarded}', $2::jsonb, true) WHERE id = $1 AND agency_id = $3 AND broker_id = $4 AND status = 'ready' AND kind = 'excel'",
    [id, JSON.stringify([...next].sort((a, b) => a - b)), broker.agency_id, broker.id]
  );
  return changed;
}

/**
 * "Forget remembered decisions for this chat": every remembered decision of the chat is removed (for the whole agency), and this plan
 * goes back to a plain one: posts that started discarded because of a memory are restored, nothing is hidden or unticked.
 * @returns {Promise<number|null>} decisions removed, null when the plan is not a ready chat plan
 */
async function forgetChatDecisions(pool, broker, id) {
  const imp = await loadImport(pool, broker, id);
  if (!imp || imp.kind !== "excel" || imp.status !== "ready" || imp.payload?.source !== "chat") return null;
  const removed = imp.payload.chat_fp ? await Decisions.forget(pool, broker.agency_id, imp.payload.chat_fp) : 0;
  const was = imp.payload.remembered || {};
  const discarded = (imp.payload.discarded || []).map(Number).filter((n) => was[n] !== "discarded");
  await pool.query(
    "UPDATE web_imports SET payload = jsonb_set(jsonb_set(payload, '{remembered}', '{}'::jsonb, true), '{discarded}', $2::jsonb, true) WHERE id = $1 AND agency_id = $3 AND broker_id = $4 AND status = 'ready' AND kind = 'excel'",
    [id, JSON.stringify(discarded), broker.agency_id, broker.id]
  );
  return removed;
}

/** The Arabic name and map link asked for a new compound on a chat plan's row, kept in the plan until the unit is saved. */
async function setNewPlace(pool, broker, id, row, { nameAr = "", pin = "" } = {}) {
  const { rowCount } = await pool.query(
    `UPDATE web_imports SET payload = jsonb_set(jsonb_set(payload, '{newPlaces}', COALESCE(payload->'newPlaces', '{}'::jsonb), true), ARRAY['newPlaces', $2::text], $3::jsonb, true)
      WHERE id = $1 AND agency_id = $4 AND broker_id = $5 AND status = 'ready' AND kind = 'excel'`,
    [id, String(Number(row)), JSON.stringify({ nameAr: String(nameAr).slice(0, 120), pin: String(pin).slice(0, 500) }), broker.agency_id, broker.id]
  );
  return rowCount > 0;
}

module.exports = { findDuplicate, startGroupImport, setGroupListingType, waitForGroupImport, applyGroup, setPhotoChoice, movePhoto, setDiscarded, forgetChatDecisions, setNewPlace };
