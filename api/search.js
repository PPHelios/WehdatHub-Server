// api/search.js — Text search for the app: the same reading and the same query as the website's search
// (services/search.js, behind lib/visibility, the agency's AI switch and the broker's search rate limit).
"use strict";

const Search = require("../services/search");
const SearchLog = require("../services/searchLog");
const Charge = require("../services/aiCharge");
const AI = require("../lib/ai");
const RateLimit = require("../lib/rateLimit");
const UsageLog = require("../lib/usageLog");
const Q = require("../domain/searchQuery");
const Storage = require("../lib/supabase");
const AiBlock = require("../lib/aiBlock");
const { isAgencyOwner } = require("../lib/authz");
const ViewGuard = require("../lib/viewGuard");
const { uploads, VOICE } = require("../web/uploads");
const { unitView } = require("./units");
const SearchLink = require("../domain/searchLink");
const { formatInterpretation } = require("../lib/search");

const PAGE = 20;
const MAX_SPOKEN_SEARCH = 200;

function register(api, { pool }) {
  api.get("/search", async (req, res) => {
    const { broker } = req.session;
    const text = String(req.query.q || "").trim().slice(0, 500);
    if (!text) return res.status(400).json({ error: "empty" });
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;
    const t0 = Date.now();
    const forceAi = req.query.ai === "1";
    // "Search without them": the broker saw which words were not understood and chose to search anyway.
    const drop = req.query.drop === "1";
    const offset = Math.max(0, Math.min(parseInt(req.query.offset, 10) || 0, Search.SNAPSHOT_MAX));
    // Active is the default; Sold and Archived are the same search for those units, and the three counts come with it.
    const st = Search.SEARCH_STATUSES.includes(req.query.status) ? req.query.status : "active";
    const market = ["resale", "primary"].includes(req.query.market) ? req.query.market : null;
    const sort = Q.SORTS.includes(req.query.sort) ? req.query.sort : null;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const fToken = typeof req.query.f === "string" ? req.query.f.trim() : "";
    const decoded = fToken ? SearchLink.decodeFilters(fToken) : null;
    const parsedOverride = decoded
      ? { intent: "search", transcript: text, language: lang, filters: { ...decoded, ...(market ? { market } : {}), ...(sort ? { sort } : {}) }, meta: {} }
      : null;
    // The one search service, as the website and Telegram use it: same reading, same budget question, same "words not understood" ask.
    const found = await Search.search({ pool, AI, agencyId: broker.agency_id, text, ctx: { pool, AI, broker, agency: req.session.agency, lang, voicePaid: Charge.voicePaid(req.query.voiceToken, broker.id, text) }, pageSize: PAGE, offset, forceAi, allowDrop: drop, status: st, market, sort, parsedOverride });
    // What was understood, in the broker's language: the reading line, a spelling the quick reader guessed ("Couldn't find X, showing Y"),
    // and what the filters cannot say ("near the mall"). The app shows the same notes as the website.
    const base = {
      source: found.source,
      aiError: found.aiError || null,
      marketLock: found.parsed?.filters?.market || market || null,
      sort: found.parsed?.filters?.sort || null,
      f: found.parsed?.filters ? SearchLink.encodeFilters(found.parsed.filters) : null,
      reading: found.parsed?.filters ? String(formatInterpretation(found.parsed, lang) || "").replace(/\*/g, "") : "",
      guesses: (found.parsed?.meta?.guesses || []).map((g) => ({ typed: g.typed, as: g.as })),
      unapplied: found.parsed?.meta?.unapplied || []
    };
    if (!["results", "none", "ask"].includes(found.status)) return res.json({ ...base, status: found.status, total: 0, items: [] });
    // Only the first page of a search is logged ("more" pages are the same search).
    if (offset === 0) {
      await SearchLog.record(pool, { broker, channel: "app", text, parse: { ...found, timings: found.timings }, used: found.parsed.filters, total: found.status === "ask" ? 0 : found.total, ids: found.ids, relaxed: found.relaxed, startedAt: t0 });
    }
    if (found.status === "ask") return res.json({ ...base, status: "ask", total: 0, items: [], ask: found.ask });
    const out = found;
    const photos = out.rows.length
      ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [out.rows.map((r) => r.id), broker.agency_id])).rows
      : [];
    const photoOf = new Map(photos.map((p) => [p.listing_id, Storage.photoUrl(p.url)]));
    const thumbOf = new Map(photos.map((p) => [p.listing_id, Storage.thumbUrl(p.url)]));
    const counts = { active: 0, sold: 0, archived: 0, [st]: out.total };
    // "More" pages (offset > 0) only need the next units: the other two status counts were sent with the first page.
    const others = offset > 0 ? [] : Search.SEARCH_STATUSES.filter((x) => x !== st);
    (await Promise.all(others.map((other) => Search.countByStatus(pool, broker.agency_id, found.parsed, other, found.fx)))).forEach((n, i) => (counts[others[i]] = n));
    return res.json({
      ...base,
      status: out.rows.length ? "results" : "none",
      unitStatus: st,
      offset,
      limit: PAGE,
      counts,
      total: Math.min(out.total, Search.SNAPSHOT_MAX),
      relaxed: out.relaxed,
      ignoredTerms: out.ignoredTerms || [],
      items: out.rows.map((r) => ({ ...unitView(r), mine: r.broker_id === broker.id, photo: photoOf.get(r.id) || null, thumb: thumbOf.get(r.id) || null }))
    });
  });

  // Voice search: the app sends a note; the AI writes it down (counted against the agency's voice allowance) and the app then
  // searches that text as if it were typed. `fallback: true` tells the app to offer typing instead.
  api.post("/search/voice", (_req, res, next) => {
    res.locals.voiceUploadStarted = Date.now();
    next();
  }, uploads([VOICE]), async (req, res) => {
    const { broker } = req.session;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const voice = req.files && req.files.voice && req.files.voice[0];
    if (!voice) return res.status(400).json({ error: "no_audio" });
    const uploadMs = Date.now() - res.locals.voiceUploadStarted;
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;
    const actionId = typeof req.body?.actionId === "string" && req.body.actionId.trim() ? req.body.actionId.trim().slice(0, 80) : null;
    const HelperActions = require("../services/helperActions");
    if (actionId && !ViewGuard.active()) {
      // One actionId is one voice note: a second note under it would be free (the credits are held once), so it is refused.
      const used = await pool.query("SELECT billing_status FROM helper_actions WHERE agency_id = $1 AND action_id = $2", [broker.agency_id, actionId]);
      if (used.rows.length) return res.status(used.rows[0].billing_status === "released" ? 408 : 422).json({ error: used.rows[0].billing_status === "released" ? "action_released" : "action_id_mismatch" });
      try {
        // Held for 10 minutes: long enough to check the words and send them. Once the note is written down its credits are spent.
        const gate = await HelperActions.begin(pool, broker, { actionId, channel: "voice", requestHash: "voice_pending", ttlMs: 10 * 60 * 1000 });
        if (gate.status !== "reserved") return res.status(422).json({ error: "action_id_mismatch" }); // the same note sent twice at once
      } catch (err) {
        if (err.code === "PLAN_QUOTA_EXCEEDED" || err.code === "PLAN_EXPIRED") {
          return res.status(402).json({ error: "insufficient_credits", message: AiBlock.text(AiBlock.kindOf(err), lang, { owner: isAgencyOwner(broker), surface: "api" }), fallback: true });
        }
        if (err.code === "ACTION_ID_MISMATCH") return res.status(422).json({ error: "action_id_mismatch" });
        throw err;
      }
    }
    // Viewing another agency: no pool or broker in the AI context, so no usage is logged or charged there (same as Ask).
    const tctx = ViewGuard.active() ? { lang } : { pool, AI, broker, agency: req.session.agency, lang, ...(actionId ? { free: true } : {}) };
    const started = Date.now();
    res.once("finish", () => {
      UsageLog.record(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel: "server", events: [
        { event: "server_voice_upload", ok: true, ms: uploadMs },
        { event: "server_voice_transcription", ok: res.statusCode < 400, ms: Date.now() - started, meta: { result: res.statusCode } }
      ] }).catch(() => {});
    });
    try {
      if (actionId && !ViewGuard.active()) await HelperActions.markAiStarted(pool, { agencyId: broker.agency_id, actionId });
      const heard = String(await AI.transcribeAudio(voice.buffer, voice.mimetype.split(";")[0], { ...tctx, maxHeard: MAX_SPOKEN_SEARCH }) || "").trim();
      // A search is a few words. A long transcript from silence is the model making up speech, so it is not used.
      const q = heard.length > MAX_SPOKEN_SEARCH ? "" : heard.slice(0, 500);
      if (!q) {
        if (actionId) await HelperActions.release(pool, { agencyId: broker.agency_id, actionId }).catch(() => {});
        return res.status(422).json({ error: "not_heard" });
      }
      // A helper note is paid by its actionId; a voiceToken too would make other paid routes free.
      return res.json(actionId ? { q, actionId } : { q, voiceToken: Charge.voiceToken(broker.id, q) });
    } catch (err) {
      if (actionId) await HelperActions.release(pool, { agencyId: broker.agency_id, actionId }).catch(() => {});
      const why = AiBlock.kindOf(err);
      if (why !== "ai") return res.status(402).json({ error: "ai_blocked", message: AiBlock.text(why, lang, { owner: isAgencyOwner(broker), surface: "api" }), fallback: true });
      return res.status(503).json({ error: "ai_unavailable", fallback: true });
    }
  });
}

module.exports = { register };
