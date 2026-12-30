// api/coldCalls.js — JSON API (/api/v1/cold-calls) for Cold Calling sheets, rows, outcomes, and lead conversion.
"use strict";

const ColdCalls = require("../services/coldCalls");
const ColdCallRuns = require("../services/coldCallRuns");
const Removals = require("../services/coldCallRemovals");
const Results = require("../services/coldCallResults");
/** "2026-11-29" → the start of that day (plus `plusDays`) in Cairo, daylight saving included; null if not a date. */
function dateParam(v, plusDays = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ""));
  if (!m) return null;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plusDays)).toISOString().slice(0, 10);
  return require("../domain/leadStages").fromCairoLocal(`${day}T00:00`).toISOString();
}
const Authz = require("../lib/authz");
const ErrorText = require("../lib/errorText");
const Segments = require("../domain/segments");
const Sheets = require("../lib/sheets");
const ColdCallImport = require("../domain/coldCallImport");
const RateLimit = require("../lib/rateLimit");
const { uploads } = require("../web/uploads");
const sheetUpload = uploads([{ name: "file", maxCount: 1, accept: /^(text\/(csv|plain|comma-separated-values)|application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|csv|octet-stream|zip))$/ }], { maxMb: 5 });

const ERRORS = {
  forbidden: 403,
  cold_call_campaign_name: 422,
  cold_call_run_open: 409,
  cold_call_sheet_archived: 409,
  cold_call_row_forbidden: 403,
  plan_feature: 403,
  not_found: 404,
  version_required: 422,
  status: 422,
  assignee: 422,
  erased_before: 422,
  cold_call_no_phones: 422,
  cold_call_invalid_callback: 422,
  cold_call_already_converted: 409,
  cold_call_existing_lead: 409,
  cold_call_not_callable: 409,
  cold_call_import_changed: 409,
  cold_call_do_not_contact: 409
};

function register(api, { pool }) {
  api.get("/cold-calls/sheets/:id/runs", async (req, res) => {
    const out = await ColdCallRuns.listRuns(pool, req.session.broker, req.params.id);
    return out.error ? res.status(ERRORS[out.error]).json({ ...out, message: ErrorText.ofOrGeneric(out.error, req.session.broker.preferred_lang) }) : res.status(200).json(out);
  });

  api.post("/cold-calls/sheets/:id/runs", async (req, res) => {
    const out = await ColdCallRuns.startRun(pool, req.session.broker, req.params.id, req.body?.campaignName);
    return out.error ? res.status(ERRORS[out.error]).json({ ...out, message: ErrorText.ofOrGeneric(out.error, req.session.broker.preferred_lang) }) : res.status(201).json(out);
  });

  api.post("/cold-calls/sheets/:id/runs/:runId/close", async (req, res) => {
    const out = await ColdCallRuns.closeRun(pool, req.session.broker, req.params.id, req.params.runId);
    return out.error ? res.status(ERRORS[out.error]).json({ ...out, message: ErrorText.ofOrGeneric(out.error, req.session.broker.preferred_lang) }) : res.status(200).json(out);
  });


  api.post("/cold-calls/import", sheetUpload, async (req, res) => {
    const { broker } = req.session;
    if (!await ColdCalls.canManageImport(pool, broker)) return res.status(403).json({ error: "forbidden" });
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return res.status(429).json({ error: "too_many" });
    const file = req.files?.file?.[0];
    let table;
    try {
      table = await Sheets.readTable(file?.buffer, { matcher: ColdCallImport.columnFor, minColumns: 1, noHeader: "No phone column", align: Sheets.contentAligner({ owner_phone: "phone", owner_name: "name" }, ["property_type", "area_value", "price_value", "bedrooms"]) });
      if (!table.mapped.includes("phone") && !table.mapped.includes("phone2")) throw Object.assign(new Error("No phone column"), { code: "NO_PHONE_COLUMN" });
    } catch (err) {
      const error = ColdCalls.importErrorCode(err);
      return res.status(422).json({ error, message: ErrorText.ofOrGeneric(error, broker.preferred_lang) });
    }
    const plan = await ColdCalls.planSheet(pool, broker, table, { title: req.body?.title, sourceLabel: req.body?.sourceLabel });
    if (plan.error) return res.status(403).json({ error: plan.error });
    const id = await ColdCalls.savePlan(pool, broker, plan);
    const assigned = plan.items.filter((item) => item.assigned_broker_id).length;
    return res.json({ id, counts: plan.counts, assigned });
  });

  api.post("/cold-calls/import/:id/apply", async (req, res) => {
    const { broker } = req.session;
    const out = await ColdCalls.createSheet(pool, broker, null, { importId: req.params.id, unassigned: req.body?.unassigned === true, acceptChanges: req.body?.acceptChanges === true });
    return out.error
      ? res.status(ERRORS[out.error] || 422).json({ error: out.error, message: ErrorText.ofOrGeneric(out.error, broker.preferred_lang), ...(out.excluded ? { excluded: out.excluded } : {}) })
      : res.json({ sheet: out.sheet });
  });

  api.get("/cold-calls/sheets", async (req, res) => {
    const { broker } = req.session;
    const status = req.query.status === "all" ? "all" : req.query.status === "archived" ? "archived" : "active";
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { sheets, manageEnabled } = await ColdCalls.listSheets(pool, broker, { status, offset, limit: 30 });
    return res.json({ sheets, manageEnabled, canUpload: await ColdCalls.canManageImport(pool, broker) });
  });

  api.get("/cold-calls/outputs", async (req, res) => {
    const { scope, kind, from, to } = req.query;
    if (!["lead_created", "unit_created"].includes(kind) || !from || !to) return res.status(422).json({ error: "invalid_range" });
    const range = require("../domain/assistantRouter").resolveInterval({ from, to, maxDays: require("../domain/assistantRouter").MAX_FILTER_DAYS });
    if (range.error) return res.status(422).json({ error: range.error });
    const offset = Math.max(0, Math.min(10000, parseInt(req.query.offset, 10) || 0));
    const data = await require("../services/homePerformance").coldOutputs(pool, req.session.broker, scope,
      { from: range.from.toISOString(), to: range.to.toISOString() }, { kind, offset });
    return data ? res.json(data) : res.status(403).json({ error: "forbidden" });
  });

  api.get("/cold-calls/next", async (req, res) => res.json(await ColdCalls.nextRow(pool, req.session.broker, null)));

  api.get("/cold-calls/sheets/:id/next", async (req, res) => {
    const out = await ColdCalls.nextRow(pool, req.session.broker, req.params.id);
    return res.json(out);
  });

  api.get("/cold-calls/sheets/:id/rows", async (req, res) => {
    const { broker } = req.session;
    const status = req.query.status ? String(req.query.status) : null;
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const data = await ColdCalls.getSheet(pool, broker, req.params.id, { status, offset, limit: 50 });
    if (!data) return res.status(404).json({ error: "not_found" });
    const brokers = data.sheet.canManage ? await ColdCalls.assignableBrokers(pool, broker) : [];
    const canRoundRobin = !broker.workspace || Segments.allows(broker.workspace, "assignLeads");
    return res.json({
      ...data,
      brokers: brokers.map((b) => ({ id: b.id, name: b.name, role: b.role })),
      canRoundRobin,
      isDataEntry: Authz.isDataEntry(broker)
    });
  });

  api.post("/cold-calls/sheets/:id/assign", async (req, res) => {
    const out = await ColdCalls.assignSheet(pool, req.session.broker, req.params.id, req.body?.assigneeId ?? req.body?.assignee_id ?? null, req.body?.version ?? null);
    if (out.conflict) return res.status(409).json({ error: "conflict", sheet: out.sheet });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/sheets/:id/archive", async (req, res) => {
    const out = await ColdCalls.setSheetArchived(pool, req.session.broker, req.params.id, req.body?.archived !== false, req.body?.version ?? null);
    if (out.conflict) return res.status(409).json({ error: "conflict", sheet: out.sheet });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/assign", async (req, res) => {
    const out = await ColdCalls.assignRow(pool, req.session.broker, req.params.id, req.body?.assigneeId ?? req.body?.assignee_id ?? null, req.body?.version);
    if (out.conflict) return res.status(409).json({ error: "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/status", async (req, res) => {
    const out = await ColdCalls.updateRowStatus(pool, req.session.broker, req.params.id, {
      status: req.body?.status,
      notes: req.body?.notes,
      callbackAt: req.body?.callbackAt,
      phoneSlot: req.body?.phoneSlot,
      version: req.body?.version
    });
    if (out.conflict) return res.status(409).json({ error: out.error || "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/undo", async (req, res) => {
    const out = await ColdCalls.undoLastMark(pool, req.session.broker, req.params.id, { version: req.body?.version });
    if (out.conflict) return res.status(409).json({ error: "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/removal", async (req, res) => {
    const out = await Removals.requestRemoval(pool, req.session.broker, req.params.id, { phoneSlot: req.body?.phoneSlot, reason: req.body?.reason, version: req.body?.version });
    if (out.error === "conflict") return res.status(409).json({ error: out.error, row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/sheets/:id/results", async (req, res) => {
    const out = await Results.results(pool, req.session.broker, req.params.id, { runId: req.query.runId || null, from: dateParam(req.query.from), to: dateParam(req.query.to, 1) });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/sheets/:id/results/compare", async (req, res) => {
    const out = await Results.compareRuns(pool, req.session.broker, req.params.id);
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/sheets/:id/results/rows", async (req, res) => {
    const out = await Results.outcomeRows(pool, req.session.broker, req.params.id, { kind: String(req.query.kind || ""), runId: req.query.runId || null, from: dateParam(req.query.from), to: dateParam(req.query.to, 1) });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/sheets/:id/removals", async (req, res) => {
    const out = await Removals.listRemovals(pool, req.session.broker, req.params.id, { runId: req.query.runId || null });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/removals/:id/:decision", async (req, res) => {
    if (!["approve", "reject"].includes(req.params.decision)) return res.status(404).json({ error: "not_found" });
    const out = await Removals.decideRemoval(pool, req.session.broker, req.params.id, req.params.decision === "approve");
    if (out.conflict) return res.status(409).json({ error: "conflict" });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/do-not-contact", async (req, res) => {
    const out = await ColdCalls.listDoNotContact(pool, req.session.broker, { q: String(req.query.q || "").slice(0, 20), offset: req.query.offset });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/do-not-contact/remove", async (req, res) => {
    const out = await ColdCalls.unblockNumbers(pool, req.session.broker, null, { phone: String(req.body?.phone || "") });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json({ ok: true });
  });

  api.post("/cold-calls/rows/:id/unblock", async (req, res) => {
    const out = await ColdCalls.unblockNumbers(pool, req.session.broker, req.params.id);
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/convert", async (req, res) => {
    const out = await ColdCalls.convertRowToLead(pool, req.session.broker, req.params.id, {
      name: req.body?.name,
      notes: req.body?.notes,
      kind: req.body?.kind,
      requestCriteria: req.body?.requestCriteria,
      route: req.body?.route,
      version: req.body?.version
    });
    if (out.conflict) return res.status(409).json({ error: out.error || "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/convert-owner", async (req, res) => {
    const out = await ColdCalls.convertRowToOwner(pool, req.session.broker, req.params.id, {
      name: req.body?.name,
      notes: req.body?.notes,
      version: req.body?.version
    });
    if (out.conflict) return res.status(409).json({ error: out.error || "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/notes", async (req, res) => {
    const out = await ColdCalls.updateRowNotes(pool, req.session.broker, req.params.id, {
      notes: req.body?.notes,
      version: req.body?.version
    });
    if (out.conflict) return res.status(409).json({ error: out.error || "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.get("/cold-calls/rows/:id/unit-prefill", async (req, res) => {
    const includeNotes = req.query.includeNotes !== "0";
    const data = await ColdCalls.unitPrefillForRow(pool, req.session.broker, req.params.id, { includeNotes });
    if (!data) return res.status(404).json({ error: "not_found" });
    return res.json(data);
  });
}

module.exports = { register };
