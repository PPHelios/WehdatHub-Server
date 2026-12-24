// services/imports/apply.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";

const Store = require("../../lib/listingStore");
const { normalizeCode } = require("../../domain/searchQuery");
const Supabase = require("../../lib/supabase");
const PhotoHash = require("../photoHash");
const ParseLog = require("../chatParseLog");
const Decisions = require("../chatDecisions");
const { MAX_PHOTOS } = require("../../lib/images");
const { appliedRows, rowSet, applyJobs, APPLY_STALE_MS } = require("./shared");
const { loadImport, patchOne } = require("./store");

const APPLY_BATCH = 25; // rows per transaction, and how often the result is written (a crash leaves a record)

/** The new and changed rows no Apply wrote yet (a thrown-away row does not count). The plan closes when there are none. */
function remainingRows(imp) {
  const done = appliedRows(imp);
  const thrown = rowSet(imp?.payload?.discarded);
  return (imp?.payload?.items || []).filter((i) => ["new", "changed"].includes(i.kind) && !done.has(i.row) && !thrown.has(i.row)).map((i) => i.row);
}

/** Moves a ready plan to 'applying' once (a second press, a stale tab or an expired plan gets null). */
async function claimApply(pool, broker, id, req) {
  const { rows } = await pool.query(
    `UPDATE web_imports SET status = 'applying', applied_at = NOW(), result = coalesce(result, '{}'::jsonb) || $4::jsonb
     WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND kind = 'excel' AND status = 'ready' AND expires_at > NOW()
     RETURNING *`,
    [id, broker.agency_id, broker.id, JSON.stringify({ apply_req: req, heartbeat: new Date().toISOString(), progress: { done: 0, total: 0 } })]
  );
  return rows[0] || null;
}

function launchApply(pool, broker, imp, req, fresh) {
  const run = new Promise((resolve) => setImmediate(resolve)).then(() => runApply(pool, broker, imp, req, fresh));
  // Kept apart so a failure in the background is logged (the plan stays 'applying': Resume or Undo), never an unhandled rejection.
  run.catch((err) => console.error("Excel apply failed:", err.message)).finally(() => applyJobs.delete(imp.id));
  applyJobs.set(imp.id, run);
  return run;
}

/**
 * Starts applying the ticked rows in the background and returns at once: { id, status: "applying" }, or null when the plan
 * cannot be applied (not ready, already running, expired, not this broker's). Poll applyStatus.
 */
async function startApplyExcel(pool, broker, id, { rows = [], lang = "ar", resolutions = {}, photoChoices = {} } = {}) {
  const req = { rows: [...new Set(rows.map(Number))].filter(Number.isInteger), lang, resolutions, photoChoices };
  const imp = await claimApply(pool, broker, id, req);
  if (!imp) return null;
  launchApply(pool, broker, imp, req, true);
  return { id, status: "applying" };
}

/** Applies the ticked rows and waits for the end (what the page did before Apply ran in the background). Null when the plan cannot be applied. */
async function applyExcel(pool, broker, id, opts = {}) {
  const started = await startApplyExcel(pool, broker, id, opts);
  if (!started) return null;
  return applyJobs.get(id);
}

/**
 * Where an Apply is: { status, done, total, created, updated, failed, resumed }. An 'applying' plan whose process died (no
 * running job here, no heartbeat for a while) is taken up again from the rows it already wrote.
 */
async function applyStatus(pool, broker, id, { staleMs = APPLY_STALE_MS } = {}) {
  // Only the status, the progress and the list sizes: the payload and the lists themselves are not read on every poll.
  const light = async () => {
    if (!/^[0-9a-f-]{36}$/.test(String(id))) return null;
    const { rows } = await pool.query(
      `SELECT id, kind, status, result->'progress' AS progress, result->'apply_req' IS NOT NULL AS has_req,
         jsonb_array_length(COALESCE(result->'created', '[]'::jsonb)) AS created_n,
         jsonb_array_length(COALESCE(result->'updated', '[]'::jsonb)) AS updated_n,
         jsonb_array_length(COALESCE(result->'failed', '[]'::jsonb)) AS failed_n
       FROM web_imports WHERE id = $1 AND agency_id = $2 AND broker_id = $3`,
      [id, broker.agency_id, broker.id]
    );
    return rows[0] || null;
  };
  let imp = await light();
  if (!imp || imp.kind !== "excel") return null;
  let resumed = false;
  if (imp.status === "applying" && !applyJobs.has(id) && imp.has_req) {
    const { rows } = await pool.query(
      `UPDATE web_imports SET result = jsonb_set(result, '{heartbeat}', to_jsonb(now()::text))
       WHERE id = $1 AND status = 'applying' AND (result->>'heartbeat')::timestamptz < now() - ($2::int * interval '1 millisecond') RETURNING *`,
      [id, staleMs]
    );
    if (rows[0]) {
      launchApply(pool, broker, rows[0], rows[0].result.apply_req, false);
      resumed = true;
      imp = await light();
    }
  }
  return {
    status: imp.status,
    done: imp.progress?.done || 0,
    total: imp.progress?.total || 0,
    created: imp.created_n,
    updated: imp.updated_n,
    failed: imp.failed_n,
    remaining: imp.status === "ready" ? remainingRows(await loadImport(pool, broker, id)).length : 0,
    resumed
  };
}

async function runApply(pool, broker, imp, req, fresh) {
  const id = imp.id;
  const lang = req.lang || "ar";
  const resolutions = req.resolutions || {};
  const photoChoices = req.photoChoices || {};
  const payload = imp.payload;
  const chat = payload.source === "chat";
  const started = Date.now();
  const prev = imp.result || {};
  // unchanged: an existing unit the post says nothing new about (never written, never given photos); blocked: a row with errors or one
  // the person may not change; discarded: rows the person threw away in the review. None of these is written, even when ticked.
  // What was written (created, updated, undo, applied_rows) adds up over the Applys of a plan; the other lists are the last one's.
  const keep = (k) => (fresh ? [] : [...(prev[k] || [])]);
  const result = {
    created: [...(prev.created || [])],
    updated: [...(prev.updated || [])],
    conflicts: keep("conflicts"),
    failed: keep("failed"),
    unchanged: keep("unchanged"),
    blocked: keep("blocked"),
    discarded: keep("discarded"),
    limit_skipped: keep("limit_skipped"),
    undo: { made: [...(prev.undo?.made || [])], changed: [...(prev.undo?.changed || [])], photos: [...(prev.undo?.photos || [])] },
    applied_rows: [...(prev.applied_rows || [])]
  };
  if (prev.photos) result.photos = prev.photos;
  if (!fresh && prev.limit) result.limit = prev.limit;
  const done = new Set(result.applied_rows.map(Number));
  const wanted = new Set((req.rows || []).map(Number));
  const thrown = rowSet(payload.discarded);
  const savedRows = new Set();
  const photoMap = payload.photos || {};
  const used = new Set();
  const label = (item) => item.code || `row ${item.row}`;
  const markDone = (row) => {
    if (!done.has(row)) {
      done.add(row);
      result.applied_rows.push(row);
    }
  };

  const queue = (payload.items || []).filter((i) => wanted.has(i.row) && !done.has(i.row));
  const steps = queue.map((item) => {
    if (thrown.has(item.row)) return { item, type: "discarded" };
    if (item.kind === "unchanged") return { item, type: "unchanged" };
    if (item.kind === "invalid" || item.kind === "forbidden") return { item, type: "blocked" };
    if (item.kind === "new") return { item, type: "insert", code: item.code };
    if (item.kind === "changed") return { item, type: "merge" };
    if (item.kind === "review") {
      const pick = resolutions[item.row] || {};
      if (pick.mode === "merge" && item.merge && !(item.merge.changes || []).length) return { item, type: "unchanged", code: item.merge.code || item.code };
      if (pick.mode === "merge" && item.merge) return { item, type: "merge" };
      // A new unit: the code typed in the review, else the message's own code when it is free, else a generated one.
      const typed = pick.code ? normalizeCode(pick.code) : null;
      return { item, type: "insert", code: typed || (item.code_taken ? null : item.code || null) };
    }
    return { item, type: "skip" };
  });

  let processed = 0;
  let sinceWrite = 0;
  const writeResult = async (db) => {
    result.heartbeat = new Date().toISOString();
    result.progress = { done: processed, total: steps.length };
    result.apply_req = req;
    await db.query("UPDATE web_imports SET result = $2::jsonb WHERE id = $1", [id, JSON.stringify(result)]);
    sinceWrite = 0;
  };

  const withPhotos = async (item, listing) => {
    if (!listing) return;
    const list = photoMap[String(item.row)] || [];
    try {
      const urls = await attachChatPhotos(pool, broker, listing, list, photoChoices[item.row] || {}, result);
      urls.forEach((u) => used.add(u));
      result.photos = (result.photos || 0) + urls.length;
    } catch (err) {
      result.failed.push({ row: item.row, code: listing.code, reason: "photos" });
      console.warn("Chat import photos failed:", err.message);
    }
  };
  const merge = async (item) => {
    const patch = item.merge?.patch || item.patch || {};
    const res = await patchOne(pool, broker, item.merge?.code || item.code, patch, item.merge?.version ?? item.version);
    if (res.outcome === "updated") {
      markDone(item.row);
      savedRows.add(item.row);
      result.updated.push(res.listing.code);
      // after + updated_at: undo only puts a unit back when it still holds exactly these values (see undoPreview).
      const after = Object.fromEntries(Object.keys(patch).map((k) => [k, res.listing[k] === undefined ? null : res.listing[k]]));
      result.undo.changed.push({ code: res.listing.code, before: item.merge?.before || item.before || {}, after, version: res.listing.version, updated_at: res.listing.updated_at });
      await withPhotos(item, res.listing);
    } else if (res.outcome === "conflict") result.conflicts.push(item.merge?.code || item.code);
    else result.failed.push({ row: item.row, code: item.merge?.code || item.code, reason: res.outcome === "forbidden" ? "forbidden" : "missing" });
  };

  let shared = null;
  /**
   * One transaction for up to APPLY_BATCH consecutive new units; a SAVEPOINT per row, so a bad row never rolls back the others.
   * The result (with the undo log) is written in the same transaction: a crash leaves either all of these rows and their record, or none.
   * @returns {Promise<number>} how many of the chunk's steps were handled (fewer when the unit limit stopped it)
   */
  const insertChunk = async (chunk) => {
    shared = shared || (await Store.batchContext(pool, broker));
    const client = await pool.connect();
    const made = [];
    let handled = 0;
    try {
      await client.query("BEGIN");
      shared.codes = Store.codeSequence(client, broker.agency_id);
      for (const s of chunk) {
        const { item } = s;
        const fields = item.fields;
        // A file has no one to ask: a row with an owner phone and no name uses the phone as the name.
        if (fields?.details?.owner_phone && !fields.details.owner_name) fields.details.owner_name = require("../../domain/phone").displayPhone(fields.details.owner_phone);
        const left = shared.left;
        const usedCount = shared.used;
        await client.query("SAVEPOINT apply_row");
        let res;
        try {
          res = await Store.createListing(client, broker, { fields, code: s.code, lang, batch: `import:${id}`, shared });
          if (res.listing && fields.status && fields.status !== "active") {
            await client.query("UPDATE listings SET status = $1 WHERE id = $2 AND agency_id = $3", [fields.status, res.listing.id, broker.agency_id]);
          }
          await client.query(res.listing ? "RELEASE SAVEPOINT apply_row" : "ROLLBACK TO SAVEPOINT apply_row");
          if (!res.listing) await client.query("RELEASE SAVEPOINT apply_row");
        } catch (err) {
          await client.query("ROLLBACK TO SAVEPOINT apply_row");
          await client.query("RELEASE SAVEPOINT apply_row");
          shared.left = left;
          shared.used = usedCount;
          console.warn("Excel apply row failed:", err.message);
          result.failed.push({ row: item.row, code: label(item), reason: "error" });
          handled++;
          processed++;
          continue;
        }
        handled++;
        processed++;
        if (res.listing) {
          markDone(item.row);
          savedRows.add(item.row);
          result.created.push(res.listing.code);
          result.undo.made.push({ id: res.listing.id, code: res.listing.code, version: res.listing.version });
          made.push(s);
          made[made.length - 1].listing = res.listing;
        } else if (res.limit) {
          result.limit = res.limit;
          handled--;
          processed--;
          break;
        } else if (res.owner_required || res.owner_name_required) result.failed.push({ row: item.row, code: label(item), reason: res.owner_required ? "owner_required" : "owner_name_required" });
        else if (res.forbidden) result.failed.push({ row: item.row, code: label(item), reason: "forbidden" });
        else result.conflicts.push(res.code);
      }
      await shared.codes.finish();
      // A chat plan is small and its rows carry photos: its record is written every APPLY_BATCH rows instead.
      if (!chat) await writeResult(client);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (chat) sinceWrite += handled;
    for (const s of made) {
      const np = (payload.newPlaces || {})[String(s.item.row)];
      if (np && s.item.fields?.compound) await require("../../lib/placeNames").addDetails(pool, s.item.fields.compound, np).catch(() => {});
      await withPhotos(s.item, s.listing);
    }
    return handled;
  };

  let k = 0;
  while (k < steps.length) {
    const s = steps[k];
    if (s.type === "insert") {
      const size = chat ? 1 : APPLY_BATCH;
      const chunk = [];
      for (let j = k; j < steps.length && steps[j].type === "insert" && chunk.length < size; j++) chunk.push(steps[j]);
      const handled = await insertChunk(chunk);
      k += handled;
      if (handled < chunk.length) {
        // The plan's unit limit stopped the run: every other ticked row that was still to be written is listed, not lost.
        for (const rest of steps.slice(k)) if (rest.type === "insert" || rest.type === "merge") result.limit_skipped.push(label(rest.item));
        break;
      }
    } else {
      if (s.type === "discarded") result.discarded.push(label(s.item));
      else if (s.type === "unchanged") result.unchanged.push(s.code || label(s.item));
      else if (s.type === "blocked") result.blocked.push(label(s.item));
      else if (s.type === "merge") await merge(s.item);
      processed++;
      k++;
      sinceWrite++;
    }
    if (sinceWrite >= APPLY_BATCH) await writeResult(pool);
  }
  if (!fresh) for (const key of ["conflicts", "unchanged", "blocked", "discarded", "limit_skipped"]) result[key] = [...new Set(result[key])];
  const unused = Object.values(photoMap).flat().map((x) => x?.url).filter((u) => u && !used.has(u));
  if (unused.length) await Supabase.deleteStorageFiles(unused).catch(() => {});
  result.applied_rows.sort((a, b) => a - b);
  result.progress = { done: steps.length, total: steps.length };
  result.heartbeat = new Date().toISOString();
  // The plan stays open while new or changed rows are left (the next page, a fixed row); a chat plan is closed by its first Apply.
  const left = chat ? [] : remainingRows({ payload, result });
  await pool.query(
    "UPDATE web_imports SET result = $2::jsonb, status = $3, payload = jsonb_set(payload, '{applied_rows}', $4::jsonb, true) WHERE id = $1 AND status = 'applying'",
    [id, JSON.stringify(result), left.length ? "ready" : "applied", JSON.stringify(result.applied_rows)]
  );
  if (chat) {
    ParseLog.applied(pool, broker, id, payload, wanted, Date.now() - started);
    // Remembered for the next import of this chat (website and app): what was saved, and what the chat said nothing new about.
    const unchanged = payload.items.filter((i) => i.kind === "unchanged" && !thrown.has(i.row)).map((i) => i.row);
    await rememberRows(pool, broker, payload, [...[...savedRows].map((r) => [r, "saved"]), ...unchanged.filter((r) => !savedRows.has(r)).map((r) => [r, "unchanged"])]);
  }
  return result;
}

/** Writes the outcome of chat plan rows ([[row, outcome]]) to the agency's remembered decisions, by the posts' fingerprints. Never breaks an import. */
async function rememberRows(pool, broker, payload, pairs) {
  if (!payload?.chat_fp || !pairs.length) return;
  const items = pairs.map(([row, outcome]) => ({ post_fp: payload.posts?.[row - 1]?.pfp, outcome })).filter((x) => x.post_fp);
  for (let i = 0; i < items.length; i += Decisions.MAX_PER_REQUEST) await Decisions.record(pool, broker.agency_id, broker.id, payload.chat_fp, items.slice(i, i + Decisions.MAX_PER_REQUEST)).catch(() => {});
}

/**
 * Photos of a chat post onto a unit. choice.keep: indexes of the uploaded photos to keep (default all), choice.drop: ids
 * of the unit's existing photos to remove. The unit never goes over 15 photos; a picture the unit already has is skipped.
 * What was added and removed is written to result.undo so the import can be undone.
 */
async function attachChatPhotos(pool, broker, listing, photos, choice, result) {
  const dropIds = Array.isArray(choice.drop) ? choice.drop : [];
  if (!photos.length && !dropIds.length) return [];
  const { rows: have } = await pool.query("SELECT id, url, position, role, phash::text AS phash FROM listing_images WHERE listing_id = $1 AND agency_id = $2 ORDER BY position, id", [listing.id, broker.agency_id]);
  const dropped = have.filter((h) => dropIds.includes(h.id));
  const left = have.filter((h) => !dropIds.includes(h.id));
  const keep = Array.isArray(choice.keep) ? choice.keep : photos.map((_, i) => i);
  const chosen = [];
  for (const i of keep) {
    const ph = photos[Number(i)];
    if (!ph?.url || left.length + chosen.length >= MAX_PHOTOS) continue;
    const dup = ph.hash && [...left.map((h) => h.phash), ...chosen.map((c) => c.hash)].some((x) => x && PhotoHash.distance(x, ph.hash) <= PhotoHash.MAX_DISTANCE);
    if (!dup) chosen.push(ph);
  }
  if (dropped.length) await Store.removePhotos(pool, listing, dropped.map((d) => d.id));
  if (chosen.length) {
    await Store.addPhotos(pool, listing, chosen.map((c) => c.url));
    await PhotoHash.saveHashes(pool, broker.agency_id, new Map(chosen.map((c) => [c.url, c.hash])));
  }
  result.undo.photos.push({ id: listing.id, code: listing.code, added: chosen.map((c) => c.url), dropped: dropped.map((d) => ({ url: d.url, position: d.position, role: d.role, phash: d.phash })) });
  return chosen.map((c) => c.url);
}

module.exports = { remainingRows, startApplyExcel, applyExcel, applyStatus, rememberRows };
