// services/leadImports.js — Importing clients from a CSV or Excel file (Release 3 step 6): plan → preview → apply once.
// The plan reads every row against the agency's leads and erasures (nothing is written); the apply runs in the
// background through services/leads.js captureLead, so every row gets the same duplicate, colleague and erasure
// rules as WhatsApp and the web form. A merge only fills blanks; a colleague's client is never reassigned.
// Managers hear once per import, and each assignee once, never once per row. Names and phones stay out of logs.
"use strict";

const Rules = require("../domain/leadRules");

const Leads = require("./leads");
const Imports = require("./imports");
const SearchLink = require("../domain/searchLink");
const { randomUUID } = require("node:crypto");
const Notifications = require("../lib/notifications");
const Authz = require("../lib/authz");
const LeadImport = require("../domain/leadImport");
const Stages = require("../domain/leadStages");
const { logOperation, withTransaction } = require("../lib/db");
const Vis = require("../lib/visibility");

const STALE_MS = 2 * 60_000;
const jobs = new Map(); // import id → promise (tests and graceful shutdown can wait for it)

const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);

async function activeBrokers(pool, agencyId) {
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.role, b.phone_number, b.phone_normalized, b.away_until,
            (SELECT count(*)::int FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = b.agency_id
              AND l.assigned_broker_id = b.id AND l.stage NOT IN ${Stages.CLOSED_SQL}) AS open_leads
       FROM brokers b WHERE b.agency_id = $1 AND b.is_active ORDER BY b.name, b.id`,
    [agencyId]
  );
  return rows;
}

/**
 * Plans a lead import (nothing is written).
 * @param {Object} table - lib/sheets.js readTable output (LeadImport.columnFor)
 * @param {Object} opts - { basis (the lawful basis ticked for the file), roundRobin (managers: share unassigned rows) }
 * @returns {Promise<{ items, counts, basis, roundRobin }>}
 *   item kinds: new | merge | colleague | erased_before | repeated | invalid
 */
async function planLeads(pool, broker, table, { basis = "client_request", roundRobin = false } = {}) {
  if (!Stages.LAWFUL_BASES.includes(basis)) throw Object.assign(new Error("Unknown lawful basis"), { code: "BASIS" });
  const manager = Authz.isManager(broker);
  const parsed = table.rows.map((r) => ({ row: r.rowNumber, ...LeadImport.rowToLead(r.cells) }));

  const allPhones = [...new Set(parsed.flatMap((p) => p.phones))];
  const { rows: found } = allPhones.length
    ? await pool.query("SELECT id, ref, name, phones, assigned_broker_id, source, notes FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND phones && $2::text[]", [broker.agency_id, allPhones])
    : { rows: [] };
  const byPhone = new Map(found.flatMap((l) => l.phones.map((p) => [p, l])));
  const hashes = allPhones.map((p) => [p, Leads.phoneHash(p)]);
  const { rows: erased } = hashes.length
    ? await pool.query("SELECT phone_hash FROM lead_erasures WHERE agency_id = $1 AND phone_hash = ANY($2::text[])", [broker.agency_id, hashes.map(([, h]) => h)])
    : { rows: [] };
  const erasedSet = new Set(erased.map((r) => r.phone_hash));
  const erasedPhones = new Set(hashes.filter(([, h]) => erasedSet.has(h)).map(([p]) => p));

  const brokers = manager ? await activeBrokers(pool, broker.agency_id) : [];
  // Round-robin goes to the brokers (role broker); an agency of managers only shares among them.
  // Brokers away (R3) take no new leads and are skipped.
  const available = brokers.filter((b) => !Rules.awayNow(b));
  const pool_ = available.filter((b) => b.role === "broker");
  const rotation = pool_.length ? pool_ : available;
  let turn = 0;

  const seen = new Map(); // phone → first row
  const items = [];
  for (const p of parsed) {
    const base = { row: p.row, name: p.name, phones: p.phones };
    if (p.errors.length) {
      items.push({ ...base, kind: "invalid", reasons: p.errors });
      continue;
    }
    const first = p.phones.map((ph) => seen.get(ph)).find(Boolean);
    if (first) {
      items.push({ ...base, kind: "repeated", first });
      continue;
    }
    p.phones.forEach((ph) => seen.set(ph, p.row));
    const warnings = [...p.warnings];
    const fields = {
      kind: p.kind || "buyer",
      source: p.source,
      notes: p.notes,
      stage: p.stage,
      basis: p.lawfulBasis || basis,
      request: p.request
    };
    const existing = p.phones.map((ph) => byPhone.get(ph)).find(Boolean);
    if (existing) {
      if (!manager && existing.assigned_broker_id && existing.assigned_broker_id !== broker.id) {
        items.push({ ...base, kind: "colleague" });
        continue;
      }
      const fills = [
        !existing.name && p.name ? "name" : null,
        !existing.source && p.source ? "source" : null,
        !existing.notes && p.notes ? "notes" : null,
        p.phones.some((ph) => !existing.phones.includes(ph)) ? "phones" : null,
        p.request ? "request" : null
      ].filter(Boolean);
      items.push({ ...base, kind: "merge", ref: existing.ref, fills, fields, warnings });
      continue;
    }
    if (p.phones.some((ph) => erasedPhones.has(ph))) {
      items.push({ ...base, kind: "erased_before" });
      continue;
    }
    let assignee = null;
    if (manager) {
      if (p.assigned) {
        assignee = LeadImport.matchBroker(p.assigned, brokers);
        if (!assignee) warnings.push("assigned");
        else if (Rules.awayNow(assignee)) {
          warnings.push("assigned_away");
          assignee = null;
        }
      }
      if (!assignee && roundRobin && rotation.length) {
        const leastOpen = rotation.reduce((min, b) => Math.min(min, b.open_leads), Infinity);
        while (rotation[turn].open_leads !== leastOpen) turn = (turn + 1) % rotation.length;
        assignee = rotation[turn];
        turn = (turn + 1) % rotation.length;
      }
      if (assignee && roundRobin && !Stages.isClosed(fields.stage)) assignee.open_leads += 1;
    }
    items.push({ ...base, kind: "new", fields, warnings, assignee_id: assignee?.id || null, assignee_name: assignee?.name || null });
  }
  const counts = items.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {});
  return {
    items,
    counts,
    basis,
    roundRobin: Boolean(roundRobin && manager),
    ...(Array.isArray(table.tabs) ? { tabs: table.tabs } : {})
  };
}

/** Saves a plan (and drops this broker's expired lead plans: they hold clients' names and phones). */
async function savePlan(pool, broker, plan, { filename = null } = {}) {
  await pool.query("DELETE FROM web_imports WHERE agency_id = $1 AND broker_id = $2 AND kind = 'leads' AND expires_at < NOW()", [broker.agency_id, broker.id]);
  return Imports.savePlan(pool, broker, "leads", plan, { filename });
}

/** Replaces a ready lead plan's payload (used after interactive column re-mapping). */
async function updatePlan(pool, broker, id, payload) {
  const { rowCount } = await pool.query(
    "UPDATE web_imports SET payload = $3::jsonb WHERE id = $1 AND agency_id = $2 AND broker_id = $4 AND kind = 'leads' AND status = 'ready'",
    [id, broker.agency_id, JSON.stringify(payload), broker.id]
  );
  return rowCount > 0;
}

/** Claims a ready plan, or takes over an interrupted worker with durable progress. */
async function claim(pool, broker, id, total, { staleMs = STALE_MS } = {}) {
  const worker = randomUUID();
  const checkpoint = { worker, done: 0, total, created: 0, merged: 0, colleague: 0, erased_before: 0, failed: 0, refs: [], requestFailures: [], requestFailed: 0, assigned: {} };
  const { rows } = await pool.query(
    `UPDATE web_imports SET status = 'processing', applied_at = NOW(),
       result = CASE WHEN status = 'ready' THEN $4::jsonb ELSE jsonb_set(result, '{worker}', $5::jsonb) END
     WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND kind = 'leads' AND expires_at > NOW()
       AND (status = 'ready' OR (result ? 'worker' AND (status = 'failed' OR
         (status = 'processing' AND applied_at < NOW() - ($6::int * interval '1 millisecond')))))
     RETURNING *`,
    [id, broker.agency_id, broker.id, JSON.stringify(checkpoint), JSON.stringify(worker), staleMs]
  );
  return rows[0] || null;
}

const importable = (items) => items.filter((i) => i.kind === "new" || i.kind === "merge");

/** One summary to the managers and one to each assignee (never one per row). */
async function notifyOnce(pool, broker, id, result, assigned, now) {
  for (const m of await Notifications.managersOf(pool, broker.agency_id)) {
    if (m.id === broker.id) continue;
    await Notifications.notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `lead_import:${id}`,
      title: L(m, `📥 ${broker.name || "—"} حمّل ${result.created} ليد جديد`, `📥 ${broker.name || "—"} imported ${result.created} new leads`),
      body: L(m, `اتحدّث: ${result.merged} · مع زملاء: ${result.colleague}`, `Updated: ${result.merged} · With colleagues: ${result.colleague}`),
      url: "/app/leads",
      now
    });
  }
  for (const [brokerId, n] of assigned) {
    if (brokerId === broker.id) continue;
    const b = (await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, broker.agency_id])).rows[0];
    if (!b) continue;
    await Notifications.notifyBroker(pool, b, {
      kind: "assignment",
      dedupeKey: `lead_import:${id}:${b.id}`,
      title: L(b, `🧑‍💼 اتسلملك ${n} ليد جديد من ملف`, `🧑‍💼 ${n} new leads assigned to you from a file`),
      body: L(b, "افتح الليدز بتوعك عشان تبدأ تكلمهم.", "Open your leads to start calling them."),
      url: "/app/leads",
      now
    });
  }
}

async function runApply(pool, broker, imp, { now = () => new Date() } = {}) {
  const t0 = Date.now();
  const rows = importable(imp.payload.items);
  const result = imp.result;
  const key = [imp.id, broker.agency_id, broker.id, result.worker];

  for (const item of rows.slice(result.done)) {
    const f = item.fields;
    const committed = await withTransaction(pool, async (client) => {
      const owner = await client.query(
        "SELECT id FROM web_imports WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND result->>'worker' = $4 AND status = 'processing' FOR UPDATE",
        key
      );
      if (!owner.rows.length) return false;
      const res = await Leads.captureLead(
        pool,
        broker,
        { phones: item.phones, name: item.name, kind: f.kind, source: f.source, notes: f.notes, stage: f.stage, lawfulBasis: f.basis,
          assignTo: item.assignee_id, requestToken: f.request ? SearchLink.encodeFilters(f.request) : undefined },
        { now: now(), quiet: true, client, keepLeadOnRequestError: true }
      );
      if (res.outcome === "created" || res.outcome === "merged") {
        result[res.outcome]++;
        if (result.refs.length < 500) result.refs.push(res.lead.ref);
        if (res.outcome === "created" && res.lead.assigned_broker_id) {
          const id = res.lead.assigned_broker_id;
          result.assigned[id] = (result.assigned[id] || 0) + 1;
        }
        if (res.requestError || (f.request && !Stages.WANTS_UNIT.includes(f.kind))) {
          result.requestFailed++;
          if (result.requestFailures.length < 100) result.requestFailures.push(res.lead.ref);
        }
      } else if (res.outcome === "colleague") result.colleague++;
      else if (res.outcome === "erased_before") result.erased_before++;
      else result.failed++;
      result.done++;
      await client.query(
        "UPDATE web_imports SET result = $5::jsonb, applied_at = NOW() WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND result->>'worker' = $4",
        [...key, JSON.stringify(result)]
      );
      return true;
    });
    if (!committed) return;
  }
  await notifyOnce(pool, broker, imp.id, result, Object.entries(result.assigned), now());
  const finalized = await pool.query(
    `UPDATE web_imports SET payload = jsonb_build_object('counts', payload->'counts', 'basis', payload->'basis'),
       result = result - 'worker' - 'assigned', status = 'applied'
     WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND result->>'worker' = $4 AND status = 'processing'`,
    key
  );
  if (!finalized.rowCount) return;
  await logOperation(pool, {
    agency_id: broker.agency_id,
    broker_id: broker.id,
    operation_type: "lead_import",
    metadata: { created: result.created, merged: result.merged, colleague: result.colleague, erased_before: result.erased_before, failed: result.failed }
  });
  await logOperation(pool, {
    agency_id: broker.agency_id,
    broker_id: broker.id,
    operation_type: "lead_import_apply",
    total_duration_ms: Date.now() - t0,
    metadata: { total: result.total, created: result.created, merged: result.merged, colleague: result.colleague, erased_before: result.erased_before, failed: result.failed }
  });
  return result;
}

/**
 * Starts applying a plan in the background (each row its own transaction, progress committed with every row).
 * @returns {Promise<boolean>} false when the plan was already applied, has expired or is not this broker's
 */
async function startApply(pool, broker, id, opts = {}) {
  if (jobs.has(id)) return false;
  const imp = await Imports.loadImport(pool, broker, id);
  if (!imp || imp.kind !== "leads") return false;
  if (imp.status === "processing" && Date.now() - new Date(imp.applied_at).getTime() < (opts.staleMs ?? STALE_MS)) return false;
  const claimed = await claim(pool, broker, id, importable(imp.payload.items || []).length, opts);
  if (!claimed) return false;
  const job = new Promise((resolve) => setImmediate(resolve))
    .then(() => runApply(pool, broker, claimed, opts))
    .catch(async (err) => {
      console.error("Lead import failed:", err.code || err.name);
      // Leave the last committed checkpoint available for a retry.
      await pool.query("UPDATE web_imports SET status = 'failed' WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND result->>'worker' = $4", [id, broker.agency_id, broker.id, claimed.result.worker]).catch(() => {});
    })
    .finally(() => jobs.delete(id));
  jobs.set(id, job);
  return true;
}

/** Resolves when a running apply finishes (immediately if none). */
function waitForApply(id) {
  return jobs.get(id) || Promise.resolve();
}

/** Resolves when every running apply finishes (immediately if none). */
async function drain() {
  await Promise.allSettled([...jobs.values()]);
}

module.exports = { planLeads, savePlan, updatePlan, startApply, waitForApply, drain };
