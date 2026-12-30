// web/routes/coldCalls.js — Web routes for Cold Calling sheets, browser-grid import, outcomes, conversion, and SSE stream.
"use strict";

const express = require("express");
const RateLimit = require("../../lib/rateLimit");
const Sheets = require("../../lib/sheets");
const ImportFailed = require("../../lib/importFailed");
const PeopleGrid = require("../../lib/peopleGrid");
const ColdCallImport = require("../../domain/coldCallImport");
const ColdCalls = require("../../services/coldCalls");
const ColdCallRuns = require("../../services/coldCallRuns");
const Removals = require("../../services/coldCallRemovals");
const Results = require("../../services/coldCallResults");
const ColdCallScope = require("../../services/coldCallScope");
const Segments = require("../../domain/segments");
const Authz = require("../../lib/authz");
const ErrorText = require("../../lib/errorText");
const LiveEvents = require("../../lib/liveEvents");
const { logOperation } = require("../../lib/db");
const Session = require("../session");
const { uploads } = require("../uploads");
const V = require("../views/coldCalls");
const { L } = require("../../lib/copy");

const FILE = { name: "file", maxCount: 1, accept: /^(text\/(csv|plain|comma-separated-values)|application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|csv|octet-stream|zip))$/ };
const upload = uploads([FILE], { maxMb: 5 });
Session.allowMultipart(/^\/cold-calls\/import$/);

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");

function register(web, { pool, page, assets = null }) {
  const ccPage = (req, res, title, body, status = 200) => page(req, res, { title, nav: "coldcalls", body }, status);
  const jsonErr = (res, status, code, lang, extra = {}) => res.status(status).json({ error: code, message: ErrorText.ofOrGeneric(code, lang), ...extra });

  web.get("/cold-calls", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const status = req.query.status === "archived" ? "archived" : "active";
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const [{ sheets }, canUpload] = await Promise.all([
      ColdCalls.listSheets(pool, broker, { status, offset, limit: 30 }),
      ColdCalls.canManageImport(pool, broker)
    ]);
    const next = await ColdCalls.nextRow(pool, broker, null);
    return ccPage(req, res, L(lang, "قوائم المكالمات", "Cold calls"), V.sheetsPage({ sheets, personal: Authz.isBroker(broker) || broker.workspace?.mode === "solo", canUpload, canManageList: Authz.isManager(broker), next, lang, status, offset }));
  });

  web.get("/cold-calls/do-not-contact", async (req, res, next) => {
    const lang = langOf(req);
    const q = String(req.query.q || "").slice(0, 20);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const out = await ColdCalls.listDoNotContact(pool, req.session.broker, { q, offset });
    if (out.error) return next();
    return ccPage(req, res, L(lang, "أرقام ما تتكلمش", "Do not contact"), V.doNotContactPage({ ...out, q, offset, error: String(req.query.error || ""), saved: req.query.saved === "1", lang, csrf: req.session.csrf }));
  });


  web.get("/cold-calls/import", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!(await ColdCalls.canManageImport(pool, broker))) return res.status(403).type("text/plain").send(ErrorText.of("forbidden", lang));
    const canAssign = Authz.isManager(broker) || (await ColdCallScope.permissions(pool, broker.agency_id)).assign;
    const brokers = canAssign ? await ColdCalls.assignableBrokers(pool, broker) : [];
    return ccPage(req, res, L(lang, "رفع شيت لقائمة مكالمات", "Upload Cold Call sheet"), V.importForm({ brokers, lang, csrf: req.session.csrf, assets }));
  });

  web.post("/cold-calls/import", upload, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!(await ColdCalls.canManageImport(pool, broker))) return res.status(403).type("text/plain").send(ErrorText.of("forbidden", lang));
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    const canAssign = Authz.isManager(broker) || (await ColdCallScope.permissions(pool, broker.agency_id)).assign;
    const brokers = canAssign ? await ColdCalls.assignableBrokers(pool, broker) : [];
    if (!gate.allowed) {
      return ccPage(req, res, L(lang, "رفع شيت", "Upload sheet"), V.importForm({ brokers, lang, csrf: req.session.csrf, error: ErrorText.of("too_many", lang), assets }), 429);
    }
    const file = (req.files?.file || [])[0];
    let table;
    try {
      table = await Sheets.readTable(file?.buffer, { matcher: ColdCallImport.columnFor, minColumns: 1, noHeader: "No phone column", align: Sheets.contentAligner({ owner_phone: "phone", owner_name: "name" }, ["property_type", "area_value", "price_value", "bedrooms"]) });
      if (!table.mapped.includes("phone") && !table.mapped.includes("phone2")) throw Object.assign(new Error("No phone column"), { code: "NO_HEADER" });
    } catch (err) {
      return ccPage(req, res, L(lang, "رفع شيت", "Upload sheet"), V.importForm({ brokers, lang, csrf: req.session.csrf, error: ErrorText.of(ColdCalls.importErrorCode(err), lang), assets }), 422);
    }
    const plan = await ColdCalls.planSheet(pool, broker, table, {
      title: req.body.title,
      sourceLabel: req.body.source_label,
      sheetKind: req.body.sheet_kind,
      defaultAssigneeId: req.body.default_assignee_id || null,
      skipExistingLeads: req.body.skip_existing_leads === "1",
      skipCrossSheetDupes: req.body.skip_cross_sheet_dupes === "1"
    });
    if (plan.error) return res.status(403).type("text/plain").send(ErrorText.ofOrGeneric(plan.error, lang));
    const id = await ColdCalls.savePlan(pool, broker, plan, { filename: String(file?.originalname || "").slice(0, 120) });
    return res.redirect(303, `/app/cold-calls/import/${id}`);
  });

  web.post("/cold-calls/import/grid", express.json({ limit: "6mb" }), async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!(await ColdCalls.canManageImport(pool, broker))) return jsonErr(res, 403, "forbidden", lang);
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return jsonErr(res, 429, "too_many", lang);
    let tabs;
    let sheet;
    try {
      tabs = PeopleGrid.validateTabsPayload(req.body?.tabs);
      sheet = PeopleGrid.buildSheet(tabs, { mode: "cold_calls", filename: String(req.body?.filename || "").slice(0, 120) });
    } catch (err) {
      const code = err.code === "NO_HEADER" ? "cold_call_no_phones" : ColdCalls.importErrorCode(err);
      return jsonErr(res, 422, code, lang);
    }
    const plan = await ColdCalls.planSheet(pool, broker, sheet, {
      title: req.body?.title,
      sourceLabel: req.body?.source_label,
      sheetKind: req.body?.sheet_kind,
      defaultAssigneeId: req.body?.default_assignee_id || null,
      skipExistingLeads: req.body?.skip_existing_leads !== false && req.body?.skip_existing_leads !== "0",
      skipCrossSheetDupes: req.body?.skip_cross_sheet_dupes === true || req.body?.skip_cross_sheet_dupes === "1"
    });
    if (plan.error) return jsonErr(res, 403, plan.error, lang);
    const id = await ColdCalls.savePlan(pool, broker, { ...plan, grid: { tabs }, overrides: null }, { filename: String(req.body?.filename || "").slice(0, 120) });
    return res.json({ url: `/app/cold-calls/import/${id}` });
  });

  web.get("/cold-calls/import/:id/failed.xlsx", async (req, res, next) => {
    const lang = langOf(req);
    const imp = await ColdCalls.loadPlan(pool, req.session.broker, req.params.id);
    if (!imp) return next();
    const rows = (imp.payload?.items || [])
      .filter((i) => i.kind === "invalid")
      .map((i) => ({
        row: i.row,
        name: i.name || "",
        phone: (i.phones || []).join(", "),
        reason: (i.reasons || []).map((r) => ErrorText.ofOrGeneric(r, lang)).join(" · ")
      }));
    if (!rows.length) return res.status(404).type("text/plain").send(L(lang, "مفيش صفوف فيها مشكلة.", "No problem rows."));
    const { buffer } = await ImportFailed.simpleFailedWorkbook(rows, [
      { key: "row", ar: "صف", en: "Row", width: 10 },
      { key: "name", ar: "الاسم", en: "Name", width: 24 },
      { key: "phone", ar: "الموبايل", en: "Phone", width: 22 },
      { key: "reason", ar: "السبب", en: "Reason", width: 42 }
    ], { lang });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", 'attachment; filename="cold-calls-failed.xlsx"');
    return res.send(buffer);
  });

  web.get("/cold-calls/import/:id", async (req, res, next) => {
    const lang = langOf(req);
    const imp = await ColdCalls.loadPlan(pool, req.session.broker, req.params.id);
    if (!imp) return next();
    return ccPage(req, res, L(lang, "مراجعة الشيت", "Review sheet"), V.planPage({ imp, lang, csrf: req.session.csrf }));
  });

  web.post("/cold-calls/import/:id/mapping", async (req, res, next) => {
    const { broker } = req.session;
    const imp = await ColdCalls.loadPlan(pool, broker, req.params.id);
    const grid = imp?.payload?.grid;
    if (!imp || imp.status !== "ready" || !Array.isArray(grid?.tabs)) return next();
    const info = (imp.payload.tabs || []).find((t) => t.name === String(req.body?.tab ?? ""));
    if (!info) return next();
    const allowed = new Set([...ColdCallImport.KEYS, ...ColdCallImport.UNIT_KEYS]);
    const overrides = { ...(imp.payload.overrides || {}) };
    const mine = { ...(overrides[info.name] || {}) };
    for (const c of info.cols || []) {
      const v = req.body?.[`map_${c.c}`];
      if (typeof v !== "string" || (v !== "" && !allowed.has(v))) continue;
      mine[c.c] = v;
    }
    overrides[info.name] = mine;
    try {
      const sheet = PeopleGrid.buildSheet(grid.tabs, { mode: "cold_calls", filename: String(imp.filename || ""), overrides });
      const plan = await ColdCalls.planSheet(pool, broker, sheet, {
        title: imp.payload.title,
        sourceLabel: imp.payload.sourceLabel,
        sheetKind: imp.payload.sheetKind,
        defaultAssigneeId: imp.payload.defaultAssigneeId,
        skipExistingLeads: imp.payload.skipExistingLeads,
        skipCrossSheetDupes: imp.payload.skipCrossSheetDupes
      });
      await ColdCalls.updatePlan(pool, broker, imp.id, { ...plan, grid: { tabs: grid.tabs }, overrides });
    } catch {
      // keep existing mapping if invalid
    }
    return res.redirect(303, `/app/cold-calls/import/${imp.id}`);
  });

  web.post("/cold-calls/import/:id/apply", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const unassigned = req.body?.unassigned === "1";
    const created = await ColdCalls.createSheet(pool, broker, null, { importId: req.params.id, unassigned, acceptChanges: req.body?.acceptChanges === "1" });
    if (created.error === "not_found") return next();
    if (created.error === "cold_call_import_changed") {
      return ccPage(req, res, L(lang, "الشيت اتغير", "Sheet changed"), V.importChanged({ id: req.params.id, excluded: created.excluded, unassigned, lang, csrf: req.session.csrf }), 409);
    }
    if (created.error) return res.status(422).type("text/plain").send(ErrorText.ofOrGeneric(created.error, lang));
    return res.redirect(303, `/app/cold-calls/${created.sheet.id}`);
  });

  web.get("/cold-calls/stream", (req, res) => {
    const { broker } = req.session;
    const sheetId = req.query.sheetId ? String(req.query.sheetId) : null;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    });
    res.write("event: connected\ndata: {}\n\n");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    const unsub = LiveEvents.subscribe(pool, broker.agency_id, "cold_call", async (evt) => {
      if (sheetId && evt.sheetId && evt.sheetId !== sheetId) return;
      try {
        const row = evt.id && evt.id !== evt.sheetId ? await ColdCalls.getRow(pool, broker, evt.id) : null;
        if (evt.id && evt.id !== evt.sheetId && !row) return;
        const payload = row ? { row: { ...row, statusLabel: V.statusLabel(row.status, broker.preferred_lang === "en" ? "en" : "ar") } } : { sheetId: evt.sheetId };
        res.write(`event: cold_call\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch (err) {
        logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "cold_call_stream_error", status: "failed", error_code: String(err?.code || "stream_error").slice(0, 40) });
      }
    });
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(": keepalive\n\n");
    }, 25000);
    if (typeof ping.unref === "function") ping.unref();
    const forget = LiveEvents.trackStream(res);
    req.on("close", () => {
      clearInterval(ping);
      unsub();
      forget();
    });
  });

  const withStatusLabel = (row, lang) => (row ? { ...row, statusLabel: V.statusLabel(row.status, lang) } : row);

  web.get("/cold-calls/:id", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const status = req.query.status ? String(req.query.status) : null;
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const data = await ColdCalls.getSheet(pool, broker, req.params.id, { status, offset, limit: 50 });
    if (!data) return next();
    const queue = req.query.calling === "1" ? await ColdCalls.nextRow(pool, broker, data.sheet.id) : null;
    // "Save and stay" and "Has a unit" keep the caller on the row they just saved instead of the next one.
    const stayId = /^[0-9a-f-]{36}$/i.test(String(req.query.stay || "")) ? String(req.query.stay) : null;
    if (queue && stayId) {
      const stayRow = await ColdCalls.getRow(pool, broker, stayId);
      if (stayRow && stayRow.sheet_id === data.sheet.id && stayRow.canWork) queue.row = stayRow;
    }
    const unitPrompt = Boolean(queue?.row && stayId && queue.row.id === stayId && req.query.unit === "1");
    const brokers = (data.sheet.canManage || data.rows.some((r) => r.canAssign)) ? await ColdCalls.assignableBrokers(pool, broker) : [];
    const canRoundRobin = !broker.workspace || Segments.allows(broker.workspace, "assignLeads");
    return ccPage(
      req,
      res,
      data.sheet.title,
      V.sheetPage({ ...data, solo: broker.workspace?.mode === "solo", queue, next: queue ? null : await ColdCalls.nextRow(pool, broker, data.sheet.id), runs: Authz.isManager(broker) ? (await ColdCallRuns.listRuns(pool, broker, req.params.id)).runs : null, runError: req.query.runError, status, offset, brokers, canRoundRobin, isDataEntry: Authz.isDataEntry(broker), requestWarning: req.query.requestWarning === "1", undo: /^[0-9a-f-]{36}$/i.test(String(req.query.undo || "")) && /^\d+$/.test(String(req.query.v || "")) ? { rowId: req.query.undo, version: Number(req.query.v), callbackCancelled: req.query.cbCancelled === "1", otherSheets: Number(req.query.other) || 0, dnc: req.query.kind === "dnc" } : null, canUnblock: Authz.isManager(broker), unitPrompt, lang, csrf: req.session.csrf, assets })
    );
  });

  web.post("/cold-calls/:id/runs", async (req, res) => {
    const out = await ColdCallRuns.startRun(pool, req.session.broker, req.params.id, req.body?.campaignName);
    if (out.error === "forbidden") return res.sendStatus(403);
    if (out.error === "not_found") return res.sendStatus(404);
    const query = out.error ? `?runError=${encodeURIComponent(out.error)}` : "";
    return res.redirect(303, `/app/cold-calls/${req.params.id}${query}`);
  });

  web.post("/cold-calls/:id/runs/:runId/close", async (req, res) => {
    const out = await ColdCallRuns.closeRun(pool, req.session.broker, req.params.id, req.params.runId);
    if (out.error) return res.sendStatus(out.error === "forbidden" ? 403 : 404);
    return res.redirect(303, `/app/cold-calls/${req.params.id}`);
  });

  const jsonBody = express.json({ limit: "256kb" });

  web.post("/cold-calls/:id/assign", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.assignSheet(pool, broker, req.params.id, req.body?.assignee_id || null, req.body?.version ?? null);
    if (req.is("json") || req.accepts("json") === "json") {
      if (out.conflict) return jsonErr(res, 409, "conflict", lang, { sheet: out.sheet });
      if (out.error) {
        const code = out.error === "forbidden" || out.error === "plan_feature" ? 403 : out.error === "not_found" ? 404 : 422;
        return jsonErr(res, code, out.error, lang);
      }
      return res.json(out);
    }
    return res.redirect(303, `/app/cold-calls/${req.params.id}`);
  });

  web.post("/cold-calls/:id/archive", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const archived = !["0", "false"].includes(String(req.body?.archived));
    const out = await ColdCalls.setSheetArchived(pool, req.session.broker, req.params.id, archived, req.body?.version ?? null);
    if (out.conflict || out.error) {
      const code = out.conflict ? 409 : out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422;
      return req.is("json") ? jsonErr(res, code, out.error || "conflict", lang) : res.redirect(303, `/app/cold-calls/${req.params.id}`);
    }
    return req.is("json") ? res.json(out) : res.redirect(303, archived ? "/app/cold-calls" : `/app/cold-calls/${req.params.id}`);
  });

  web.post("/cold-calls/rows/:id/assign", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.assignRow(pool, broker, req.params.id, req.body?.assignee_id || null, req.body?.version);
    if (out.conflict) return jsonErr(res, 409, "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) {
      const code = out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : (out.error === "cold_call_already_converted" || out.error === "cold_call_existing_lead") ? 409 : 422;
      return jsonErr(res, code, out.error, lang);
    }
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });

  web.post("/cold-calls/rows/:id/status", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.updateRowStatus(pool, broker, req.params.id, {
      status: req.body?.status,
      notes: req.body?.notes,
      callbackAt: req.body?.callbackAt || req.body?.callback_at,
      phoneSlot: req.body?.phoneSlot || req.body?.phone_slot,
      version: req.body?.version
    });
    if (out.conflict) return jsonErr(res, 409, out.error || "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) {
      const code = out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422;
      return jsonErr(res, code, out.error, lang);
    }
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });


  web.post("/cold-calls/rows/:id/undo", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const out = await ColdCalls.undoLastMark(pool, req.session.broker, req.params.id, { version: req.body?.version });
    if (out.conflict && !req.is("json")) return res.redirect(303, `/app/cold-calls/${out.row?.sheet_id || ""}${req.body?.calling === "1" ? "?calling=1" : ""}`);
    if (out.conflict) return jsonErr(res, 409, "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) return jsonErr(res, out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422, out.error, lang);
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}${req.body?.calling === "1" ? "?calling=1" : ""}`);
  });

  web.post("/cold-calls/do-not-contact/add", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const out = await ColdCalls.blockNumber(pool, req.session.broker, { phone: String(req.body?.phone || "") });
    if (out.error) return req.is("json") ? jsonErr(res, out.error === "forbidden" ? 403 : 422, out.error, lang) : res.redirect(303, `/app/cold-calls/do-not-contact?error=${out.error}`);
    return req.is("json") ? res.json({ ok: true, phone: out.phone_e164 }) : res.redirect(303, "/app/cold-calls/do-not-contact?saved=1");
  });

  web.post("/cold-calls/do-not-contact/remove", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const out = await ColdCalls.unblockNumbers(pool, req.session.broker, null, { phone: String(req.body?.phone || "") });
    if (out.error) return jsonErr(res, out.error === "forbidden" ? 403 : 404, out.error, lang);
    return req.is("json") ? res.json({ ok: true }) : res.redirect(303, "/app/cold-calls/do-not-contact");
  });

  web.post("/cold-calls/rows/:id/removal", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const out = await Removals.requestRemoval(pool, req.session.broker, req.params.id, { phoneSlot: req.body?.phoneSlot, reason: req.body?.reason, version: req.body?.version });
    if (out.error === "conflict") return jsonErr(res, 409, out.error, lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) return jsonErr(res, out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422, out.error, lang);
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });

  web.get("/cold-calls/:id/results", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const runId = /^[0-9a-f-]{36}$/i.test(String(req.query.run || "")) ? String(req.query.run) : null;
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
    const from = day(req.query.from);
    const to = day(req.query.to);
    const kind = Results.OUTCOME_KINDS.includes(String(req.query.kind || "")) ? String(req.query.kind) : null;
    const cairo = (d, plus = 0) => {
      if (!d) return null;
      const [y, m, n] = d.split("-").map(Number);
      return require("../../domain/leadStages").fromCairoLocal(`${new Date(Date.UTC(y, m - 1, n + plus)).toISOString().slice(0, 10)}T00:00`).toISOString();
    };
    // "To" includes that whole day.
    const range = { runId, from: cairo(from), to: cairo(to, 1) };
    const out = await Results.results(pool, broker, req.params.id, range);
    if (out.error) return next();
    const [compare, drill] = await Promise.all([
      runId ? null : Results.compareRuns(pool, broker, req.params.id),
      kind ? Results.outcomeRows(pool, broker, req.params.id, { kind, ...range }) : null
    ]);
    return ccPage(req, res, L(lang, "النتايج", "Results"), V.resultsPage({ out, compare, drill, runId, from, to, lang }));
  });

  web.get("/cold-calls/:id/review", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!Authz.isManager(broker)) return next();
    const data = await ColdCalls.getSheet(pool, broker, req.params.id, { limit: 1 });
    if (!data) return next();
    const runId = /^[0-9a-f-]{36}$/i.test(String(req.query.run || "")) ? req.query.run : null;
    const [{ requests }, { runs }] = await Promise.all([
      Removals.listRemovals(pool, broker, req.params.id, { runId }),
      ColdCallRuns.listRuns(pool, broker, req.params.id)
    ]);
    return ccPage(req, res, L(lang, "مراجعة الأرقام", "Review numbers"), V.reviewPage({ sheet: data.sheet, requests, runs: runs || [], runId, lang, csrf: req.session.csrf }));
  });

  web.post("/cold-calls/removals/:id/:decision", jsonBody, async (req, res, next) => {
    if (!["approve", "reject"].includes(req.params.decision)) return next();
    const lang = langOf(req);
    const out = await Removals.decideRemoval(pool, req.session.broker, req.params.id, req.params.decision === "approve");
    // A form post that lost a race (someone decided first) goes back to the review list, not to raw JSON.
    if (out.conflict) return req.is("json") ? jsonErr(res, 409, "conflict", lang) : res.redirect(303, `/app/cold-calls/${out.sheetId}/review`);
    if (out.error) return jsonErr(res, out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422, out.error, lang);
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}/review`);
  });

  web.post("/cold-calls/rows/:id/unblock", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const out = await ColdCalls.unblockNumbers(pool, req.session.broker, req.params.id);
    if (out.error) return jsonErr(res, out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422, out.error, lang);
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });

  web.post("/cold-calls/rows/:id/convert", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.convertRowToLead(pool, broker, req.params.id, {
      name: req.body?.name,
      notes: req.body?.notes,
      kind: req.body?.kind,
      requestCriteria: { place: req.body?.request_place, type: req.body?.request_type, budget: req.body?.request_budget, currency: req.body?.request_currency, bedrooms_min: req.body?.request_bedrooms_min, bedrooms_max: req.body?.request_bedrooms_max },
      route: req.body?.route,
      version: req.body?.version
    });
    if (out.conflict) return jsonErr(res, 409, out.error || "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) {
      const code = out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422;
      return jsonErr(res, code, out.error, lang);
    }
    const payload = { ...out, row: withStatusLabel(out.row, lang), ...(out.outcome === "existing_lead" ? { message: ErrorText.of("cold_call_existing_lead", lang) } : {}) };
    return req.is("json") ? res.json(payload) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}${out.requestError ? "?requestWarning=1" : ""}`);
  });

  web.post("/cold-calls/rows/:id/convert-owner", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.convertRowToOwner(pool, broker, req.params.id, {
      name: req.body?.name,
      notes: req.body?.notes,
      version: req.body?.version
    });
    if (out.conflict) return jsonErr(res, 409, out.error || "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) {
      const code = out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422;
      return jsonErr(res, code, out.error, lang);
    }
    const payload = { ...out, row: withStatusLabel(out.row, lang) };
    return req.is("json") ? res.json(payload) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });

  web.post("/cold-calls/rows/:id/notes", jsonBody, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const out = await ColdCalls.updateRowNotes(pool, broker, req.params.id, {
      notes: req.body?.notes,
      version: req.body?.version
    });
    if (out.conflict) return jsonErr(res, 409, out.error || "conflict", lang, { row: withStatusLabel(out.row, lang) });
    if (out.error) {
      const code = out.error === "cold_call_row_forbidden" ? 403 : out.error === "not_found" ? 404 : 422;
      return jsonErr(res, code, out.error, lang);
    }
    return req.is("json") ? res.json({ ...out, row: withStatusLabel(out.row, lang) }) : res.redirect(303, `/app/cold-calls/${out.row.sheet_id}`);
  });
}

module.exports = { register };
