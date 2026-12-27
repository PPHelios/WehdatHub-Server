// api/assistant.js — Structured executive & operational assistant endpoint (POST /api/v1/assistant/query).
// Keeps Live Web / Telegram / Closed Testing default search (services/search.js) completely untouched.
"use strict";

const crypto = require("crypto");
const AssistantQuery = require("../services/assistantQuery");
const HelperActions = require("../services/helperActions");
const Router = require("../domain/assistantRouter");
const RateLimit = require("../lib/rateLimit");
const AI = require("../lib/ai");
const ViewGuard = require("../lib/viewGuard");
const Leads = require("../services/leads");
const { scrubQuestion } = require("../domain/assistantFeedback");

const REASONS = ["wrong", "not_asked", "other"];

/** Stores a scrubbed miss. Fire-and-forget: a failure is swallowed and nothing (no question text) is logged. */
function saveMiss(pool, broker, { q, lang, intent, route, verdict, reason }) {
  const l = lang === "en" ? "en" : lang === "ar" ? "ar" : broker.preferred_lang === "en" ? "en" : "ar";
  return pool.query(
    "INSERT INTO assistant_feedback (agency_id, broker_id, role, lang, intent, route, verdict, reason, question) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [broker.agency_id, broker.id, broker.role || null, l, String(intent || "").slice(0, 40) || null, route ? String(route).slice(0, 40) : null, verdict, reason || null, scrubQuestion(q)]
  );
}

/** Refused, not understood, name not found or a question back: nothing was answered. */
const noAnswer = (out) => Boolean(out.notForRole) || ["clarify", "disambiguate", "helper_broker_choice"].includes(out.intent) || (out.intent === "lead_command" && !out.preview);

function register(api, { pool }) {
  api.get("/assistant/shortcuts", async (req, res) => {
    res.json(await require("../services/searchShortcuts").forActor(pool, req.session.broker, {
      lang: req.query.lang === "en" ? "en" : "ar",
      app: true,
      fromApp: true,
      scope: req.query.scope === "me" ? "me" : undefined
    }));
  });

  api.post("/assistant/query", async (req, res) => {
    const { broker } = req.session;
    const body = req.body || {};
    const q = String(body.q || "").trim();
    if (!q) return res.status(400).json({ error: "empty" });
    const mode = body.mode === undefined ? "auto" : String(body.mode);
    if (!Router.MODES.includes(mode)) return res.status(422).json({ error: "invalid_scope" });
    const previousContext = body.previousContext && typeof body.previousContext === "object" ? body.previousContext : null;
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;

    const actionId = typeof body.actionId === "string" && body.actionId.trim() ? body.actionId.trim().slice(0, 80) : crypto.randomUUID();
    const correlationId = typeof body.correlationId === "string" && body.correlationId.trim() ? body.correlationId.trim().slice(0, 80) : crypto.randomUUID();
    const voicePaid = require("../services/aiCharge").voicePaid(body.voiceToken, broker.id, q);
    const channel = voicePaid || body.channel === "voice" ? "voice" : "text";
    const homeContext = body.homeContext && typeof body.homeContext === "object" ? body.homeContext : null;
    const requestHash = HelperActions.hashRequest({ q, mode, channel, previousContext, homeContext });
    let billingActive = !ViewGuard.active();
    let noAi = false;
    let selection = null;

    if (billingActive) {
      let gate;
      try {
        gate = await HelperActions.begin(pool, broker, {
          actionId,
          channel,
          requestHash,
          correlationId,
          selection: body.selection ?? null,
          prepaid: voicePaid
        });
        if (gate.status === "in_progress") {
          // The same request is already being answered (a double tap, a retry after a lost connection): share its answer, never run the AI twice.
          const response = await HelperActions.waitForAnswer(pool, broker, { actionId, channel, requestHash, selection: body.selection ?? null });
          gate = response ? { status: "replay", response } : gate;
        }
      } catch (err) {
        if (err.code === "PLAN_QUOTA_EXCEEDED" || err.code === "PLAN_EXPIRED") {
          // No credits (or read-only): the fixed answers (units, CRM numbers) still work. Nothing is reserved, charged or saved, and no AI runs.
          billingActive = false;
          noAi = true;
          gate = { status: "free" };
        } else if (err.code === "ACTION_ID_MISMATCH") return res.status(422).json({ error: "action_id_mismatch", actionId, correlationId });
        else if (err.code === "REPLAY_FORBIDDEN") return res.status(403).json({ error: "replay_forbidden", actionId, correlationId });
        else if (err.code === "ACTION_EXPIRED") return res.status(408).json({ error: "action_expired", actionId, correlationId });
        else if (err.code === "ACTION_RELEASED") return res.status(408).json({ error: "action_released", actionId, correlationId });
        else if (err.code === "INVALID_SELECTION") return res.status(422).json({ error: "invalid_selection", actionId, correlationId });
        else throw err;
      }
      if (gate.status === "in_progress") return res.status(409).set("Retry-After", "3").json({ error: "action_in_progress", actionId, correlationId });
      if (gate.status === "replay") {
        return res.json({ ...gate.response, actionId, correlationId, replay: true });
      }
      if (gate.status === "awaiting_selection") selection = body.selection;
    }

    let out;
    // Did the model actually run? A refusal before the provider (switched off, capped, no credits) costs nothing.
    let usedAi = false;
    const ai = {
      ...AI,
      generateWithCascade: async (params) => {
        if (billingActive) await HelperActions.markAiStarted(pool, { agencyId: broker.agency_id, actionId });
        try {
          const result = await AI.generateWithCascade(params);
          usedAi = true;
          return result;
        } catch (err) {
          if (!/AI_OFF|AI_CAPPED|QUOTA/.test(String(err.code))) usedAi = true;
          throw err;
        }
      }
    };
    try {
      out = await AssistantQuery.query(pool, {
        AI: ai,
        actor: broker,
        agency: req.session.agency || null,
        text: q,
        mode,
        previousContext,
        homeContext,
        lang: body.lang,
        selection,
        voicePaid,
        freeAi: true,
        noAi,
        actionId
      });
    } catch (err) {
      if (billingActive) await HelperActions.release(pool, { agencyId: broker.agency_id, actionId }).catch(() => {});
      throw err;
    }

    if (out.error) {
      if (billingActive) await HelperActions.release(pool, { agencyId: broker.agency_id, actionId }).catch(() => {});
      return res.status(400).json({ error: out.error, actionId, correlationId });
    }

    const { confirmPayload, ...answer } = out;
    const payload = { ...answer, actionId, correlationId, ...(noAi ? { aiBlocked: "credits" } : {}) };
    if (billingActive) {
      const cap = await HelperActions.capture(pool, broker, {
        actionId,
        responseJson: payload,
        previewJson: out.preview || null,
        confirmPayload: confirmPayload || null,
        selection,
        free: !usedAi && noAnswer(out)
      });
      if (!cap.ok && cap.expired) {
        return res.status(408).json({ error: "action_expired", actionId, correlationId });
      }
      if (cap.alreadyCaptured) return res.json({ ...cap.row.response_json, replay: true });
    }

    // Generic "didn't get that" only (not market/mode/context choices): kept so the owner can teach the assistant.
    if (out.intent === "clarify" && out.understood?.job === "clarify_question") {
      const safe = require("../domain/helperQuestions").safeSignals(Router.normalize(q)).join(" ");
      saveMiss(pool, broker, { q: safe || "[unrecognized]", intent: "clarify", route: "clarify", verdict: "clarify" }).catch(() => {});
    }
    return res.json(payload);
  });

  api.post("/assistant/confirm", async (req, res) => {
    const { broker } = req.session;
    const actionId = typeof req.body?.actionId === "string" ? req.body.actionId.trim() : "";
    if (!actionId) return res.status(422).json({ error: "invalid_action_id" });
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;
    try {
      const out = await HelperActions.confirm(pool, broker, {
        actionId,
        executor: async (cp) => {
          if (cp.kind === "lead_update") {
            return Leads.applyUpdate(pool, broker, cp.leadId, { ...cp.changes, version: cp.expectedVersion, requestId: actionId, via: "app_search" });
          }
          if (require("../services/helperCommands").KINDS.includes(cp.kind)) {
            return require("../services/helperCommands").execute(pool, broker, cp, actionId);
          }
          return { error: "unsupported_command" };
        }
      });
      if (!out.ok && out.status === "not_found") return res.status(404).json({ error: "not_found", actionId });
      if (!out.ok && out.status === "stale_rejected") return res.status(409).json({ error: "stale_preview", actionId, result: out.result });
      if (!out.ok && (out.status === "cancelled" || out.status === "not_confirmable")) return res.status(409).json({ error: out.status, actionId });
      return res.json({ ok: out.ok, replay: Boolean(out.replay), status: out.status, result: out.result, actionId });
    } catch (err) {
      if (err.code === "REPLAY_FORBIDDEN") return res.status(403).json({ error: "forbidden", actionId });
      throw err;
    }
  });

  api.post("/assistant/cancel", async (req, res) => {
    const { broker } = req.session;
    const actionId = typeof req.body?.actionId === "string" ? req.body.actionId.trim() : "";
    if (!actionId) return res.status(422).json({ error: "invalid_action_id" });
    try {
      const out = await HelperActions.cancel(pool, broker, { actionId });
      if (!out.ok) return res.status(404).json({ error: "not_found", actionId });
      return res.json({ ok: true, confirmStatus: out.confirmStatus, actionId });
    } catch (err) {
      if (err.code === "REPLAY_FORBIDDEN") return res.status(403).json({ error: "forbidden", actionId });
      throw err;
    }
  });

  api.post("/assistant/evidence", async (req, res) => {
    const { broker } = req.session;
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;
    const result = await require("../services/assistantEvidence").page(pool, broker, req.body?.filter, req.body?.offset ?? 0);
    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.json(result);
  });

  api.post("/assistant/feedback", async (req, res) => {
    const { broker } = req.session;
    const body = req.body || {};
    const q = typeof body.q === "string" ? body.q.trim() : "";
    if (!q || q.length > 1000 || body.verdict !== "down") return res.status(422).json({ error: "invalid_feedback" });
    if (body.reason != null && !REASONS.includes(body.reason)) return res.status(422).json({ error: "invalid_feedback" });
    if (!(await RateLimit.apiGate(pool, res, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker))) return;
    await saveMiss(pool, broker, { q, lang: body.lang, intent: body.intent, route: body.route, verdict: "down", reason: body.reason });
    return res.status(204).end();
  });
}

module.exports = { register, saveMiss, REASONS };
