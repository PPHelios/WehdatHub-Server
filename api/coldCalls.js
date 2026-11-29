// api/coldCalls.js — JSON API (/api/v1/cold-calls) for Cold Calling sheets, rows, outcomes, and lead conversion.
"use strict";

const ColdCalls = require("../services/coldCalls");
const Authz = require("../lib/authz");
const Segments = require("../domain/segments");

const ERRORS = {
  forbidden: 403,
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
  cold_call_existing_lead: 409
};

function register(api, { pool }) {
  api.get("/cold-calls/sheets", async (req, res) => {
    const { broker } = req.session;
    const status = req.query.status === "all" ? "all" : req.query.status === "archived" ? "archived" : "active";
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { sheets, manageEnabled } = await ColdCalls.listSheets(pool, broker, { status, offset, limit: 30 });
    return res.json({ sheets, manageEnabled });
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
      version: req.body?.version
    });
    if (out.conflict) return res.status(409).json({ error: out.error || "conflict", row: out.row });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/cold-calls/rows/:id/convert", async (req, res) => {
    const out = await ColdCalls.convertRowToLead(pool, req.session.broker, req.params.id, {
      name: req.body?.name,
      notes: req.body?.notes,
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
