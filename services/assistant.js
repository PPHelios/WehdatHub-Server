// services/assistant.js — The assistant (Release B, C10 project assistant + N1 own-data assistant). A broker asks in
// words or by voice ("اسأل امتى استلام بادية؟", "which of my clients want 3 bedrooms in Zayed?", "what's due today?").
// Only the data the question needs is gathered: the stored context of projects named in it (services/
// projectContext.js), the broker's own clients (all of them for managers), their follow-ups, the agency's units. One
// text call answers from that data only, with its date, or says it is not in our data. When it isn't, and the app
// owner switched web search on for the agency (and its monthly web answers are not used up), a second call searches
// the web; that answer is always labelled unverified with its source links. Every question is logged.
"use strict";
const { roomsOf } = require("../domain/fieldRules");

const AI = require("../lib/ai");
const AiBlock = require("../lib/aiBlock");
const ViewGuard = require("../lib/viewGuard");
const A = require("../domain/assistant");
const Card = require("../domain/leadCard");
const Describe = require("../domain/describe");
const ProjectContext = require("./projectContext");
const ProjectNotes = require("../domain/projectNotes");
const ProjectAnswer = require("./projectAnswer");
const Q = require("../domain/searchQuery");
const { isManager } = require("../lib/authz");
const Vis = require("../lib/visibility");
const Stages = require("../domain/leadStages");
const HelperActions = require("./helperActions");
const Credits = require("./credits");

// Limits on what is sent to the model, not on what is searched: every active project is scanned for offers.
const MAX_PROJECTS = 20;
const MAX_NAMES = 200;
const MAX_OFFER_LINES = 15;
const MAX_LEADS = 60;
const MAX_UNITS = 60;
const MAX_FOLLOW_UPS = 30;

const cairoDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const monthStart = (now) => {
  const [y, m] = cairoDay(now).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - 3 * 3600 * 1000); // a few hours early is fine for a monthly count
};
const typeLabel = (t) => (Describe.TYPE_LABELS?.[t] ? Describe.TYPE_LABELS[t][1] : t || "unit");

/* ---------------------------------------------------------------------- */
/* The data blocks                                                         */
/* ---------------------------------------------------------------------- */

async function projectBlocks(pool, broker, question, scopes) {
  const { rows: projects } = await pool.query(
    `SELECT p.id, p.name, p.name_en, p.district, p.city, p.notes, p.updated_at, COALESCE(d.name, p.developer_name) AS developer_name FROM projects p LEFT JOIN developers d ON d.id = p.developer_id
      WHERE p.agency_id = $1 AND p.archived_at IS NULL ORDER BY p.name`,
    [broker.agency_id]
  );
  const named = A.matchProjects(question, projects).slice(0, MAX_PROJECTS);
  const blocks = [];
  const dates = [];
  for (const p of named) {
    const ctx = await ProjectContext.contextFor(pool, broker.agency_id, p.id);
    if (!ctx) continue;
    const f = ctx.facts;
    const lines = [ctx.summary];
    if (f.brochure?.facts?.length) lines.push(`Brochure (read ${f.brochure.as_of}): ${f.brochure.facts.join(" | ")}`);
    blocks.push({ title: `Project ${p.name}`, as_of: f.prices?.as_of || cairoDay(new Date(ctx.built_at)), text: lines.join("\n") });
    dates.push({ project: p.name, prices: f.prices?.as_of || null, brochure: f.brochure?.as_of || null, plans: f.sources?.plans?.as_of || null });
  }
  // Nothing named and nothing personal asked: the list of projects we have, so "not in our data" is accurate.
  if (!named.length && !scopes.clients && !scopes.followups && projects.length) {
    blocks.push({ title: "Projects in our catalogue (names only)", as_of: cairoDay(), text: projects.slice(0, MAX_NAMES).map((p) => `${p.name}${p.name_en ? ` (${p.name_en})` : ""}${p.developer_name ? ` by ${p.developer_name}` : ""}`).join("; ") });
  }
  return { blocks, dates, named };
}

/** For a client named in the question: the written offers (project notes) that fit what the client asked for. Same visibility as leadBlock. */
async function clientFit(pool, broker, question) {
  const { rows } = await pool.query(
    `SELECT l.id, l.name, (SELECT array_agg(s.filters) FROM saved_searches s WHERE s.lead_id = l.id AND s.agency_id = l.agency_id) AS requests
       FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ($2 OR l.assigned_broker_id = $3) AND l.stage NOT IN ${Stages.CLOSED_SQL} LIMIT 400`,
    [broker.agency_id, isManager(broker), broker.id]
  );
  const lead = A.matchLeads(question, rows).find((l) => (l.requests || []).some(Boolean));
  if (!lead) return null;
  const parsed = await require("./projectOffers").projectsWithOffers(pool, broker.agency_id);
  const hits = [];
  for (const f of lead.requests.filter(Boolean)) for (const h of ProjectNotes.matchUnits(parsed, f)) if (!hits.some((x) => x.unit === h.unit)) hits.push(h);
  if (!hits.length) return null;
  const top = hits.slice(0, 5);
  return { title: `Written offers that fit ${lead.name || "the client"}'s request (from project notes; check before quoting)`, as_of: cairoDay(), text: ProjectAnswer.clientText(top, "en") + `\n(notes updated ${top.map((h) => `${h.project.name} ${cairoDay(new Date(h.project.updated_at || Date.now()))}`).join(", ")})` };
}

async function leadBlock(pool, broker, question, scopes) {
  const manager = isManager(broker);
  const { rows } = await pool.query(
    `SELECT l.id, l.ref, l.name, l.stage, l.kind, l.notes, l.next_follow_up_at, l.follow_up_status, l.last_contact_at, l.last_call_outcome, l.source, b.name AS broker_name,
            (SELECT array_agg(s.filters) FROM saved_searches s WHERE s.lead_id = l.id AND s.agency_id = l.agency_id) AS requests
       FROM leads l LEFT JOIN brokers b ON b.id = l.assigned_broker_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ($2 OR l.assigned_broker_id = $3) AND l.stage NOT IN ${Stages.CLOSED_SQL}
      ORDER BY l.last_activity_at DESC LIMIT 400`,
    [broker.agency_id, manager, broker.id]
  );
  const named = A.matchLeads(question, rows);
  if (!scopes.clients && !named.length) return null;
  const pick = [...named, ...rows.filter((l) => !named.includes(l))].slice(0, MAX_LEADS);
  const lang = "en";
  const text = pick
    .map((l) => {
      const req = (l.requests || []).filter(Boolean).map((f) => Card.requestSummary(f, lang)).filter(Boolean).join(" / ");
      return [
        `${Card.refLabel(l.ref)} ${l.name || "(no name)"}`,
        `stage ${l.stage}`,
        manager && l.broker_name ? `broker ${l.broker_name}` : null,
        req ? `wants: ${req}` : null,
        l.follow_up_status === "open" && l.next_follow_up_at ? `next follow-up ${new Date(l.next_follow_up_at).toISOString().slice(0, 16).replace("T", " ")} UTC` : null,
        l.last_contact_at ? `last contact ${cairoDay(new Date(l.last_contact_at))}` : l.last_call_outcome ? "tried, no answer" : "never contacted",
        named.includes(l) && l.notes ? `notes: ${String(l.notes).slice(0, 400)}` : null
      ]
        .filter(Boolean)
        .join("; ");
    })
    .join("\n");
  return { title: manager ? "The agency's open clients" : "Your open clients", as_of: cairoDay(), text: text || "(none)" };
}

async function followUpBlock(pool, broker, now) {
  const { rows } = await pool.query(
    `SELECT l.ref, l.name, l.next_follow_up_at, l.follow_up_kind, l.follow_up_note FROM leads l
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = $2 AND l.follow_up_status = 'open' AND l.next_follow_up_at <= $3
      ORDER BY l.next_follow_up_at LIMIT $4`,
    [broker.agency_id, broker.id, new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString(), MAX_FOLLOW_UPS]
  );
  const fmt = (d) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(d));
  return {
    title: "Your follow-ups and showings (overdue and the next 7 days, Cairo time)",
    as_of: cairoDay(now),
    text: rows.map((r) => `${fmt(r.next_follow_up_at)}: ${r.follow_up_kind || "call"} ${Card.refLabel(r.ref)} ${r.name || ""}${r.follow_up_note ? ` (${String(r.follow_up_note).slice(0, 120)})` : ""}`).join("\n") || "(none)"
  };
}

async function unitBlock(pool, broker, projectIds) {
  const { rows } = await pool.query(
    `SELECT l.code, l.property_type, l.listing_type, l.price_value, l.area_value, l.bedrooms, l.compound, l.district, l.city, l.finishing, l.delivery_year, l.is_ready, l.details->>'notes' AS note, p.name AS project
       FROM listings l LEFT JOIN projects p ON p.id = l.project_id
      WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.status = 'active' AND (cardinality($2::uuid[]) = 0 OR l.project_id = ANY($2::uuid[]))
      ORDER BY l.updated_at DESC LIMIT $3`,
    [broker.agency_id, projectIds, MAX_UNITS]
  );
  return {
    title: projectIds.length ? "Available units in those projects" : "The agency's available units (latest 60)",
    as_of: cairoDay(),
    text:
      rows
        .map((u) =>
          [
            u.code,
            typeLabel(u.property_type),
            u.listing_type === "rent" ? "rent" : "sale",
            u.price_value ? `${Math.round(Number(u.price_value))} EGP` : null,
            u.area_value ? `${Number(u.area_value)} m²` : null,
            roomsOf(u) !== null ? `${roomsOf(u)} bd` : null,
            [u.project || u.compound, u.district, u.city].filter(Boolean).join(", ") || null,
            u.finishing || null,
            u.is_ready ? "ready" : u.delivery_year ? `delivery ${u.delivery_year}` : null,
            u.note ? `note: ${String(u.note).slice(0, 200)}` : null
          ]
            .filter(Boolean)
            .join(" · ")
        )
        .join("\n") || "(none)"
  };
}

/* ---------------------------------------------------------------------- */
/* Asking                                                                  */
/* ---------------------------------------------------------------------- */

/**
 * @returns {Promise<{ answer, found, lang, dates } | { error }>}
 *   dates: [{ project, prices, brochure, plans }] for the projects the answer could use (shown under the answer).
 */
async function ask(pool, broker, question, { channel = "web", now = new Date(), results = null, voicePaid = false, freeAi = false } = {}) {
  const q = String(question || "").trim().slice(0, A.MAX_QUESTION);
  if (!q) return { error: "empty" };
  const lang = A.langOf(q);
  const scopes = A.scopesOf(q);
  const { blocks, dates, named } = await projectBlocks(pool, broker, q, scopes);
  // Offers written in any project's notes that fit the question (every active project is scanned, so 100+ projects work).
  const parsedFilters = Q.fallbackParse(q).filters;
  // A question that names projects is answered from those projects only: another project's offers are not mixed in.
  const only = new Set(named.map((p) => p.id));
  const own = only.size ? (await require("./projectOffers").projectsWithOffers(pool, broker.agency_id)).filter((p) => only.has(p.id)) : null;
  const offers = await ProjectAnswer.offersFor(pool, broker.agency_id, parsedFilters, { limit: MAX_OFFER_LINES, projects: own });
  let offerReply = offers.total ? ProjectAnswer.notesReply(offers.hits, lang) : null;
  let incompleteOffers = null;
  if (!offers.total && Array.isArray(parsedFilters.property_types) && parsedFilters.property_types.length) {
    // Keep exact matching strict, but surface offers that fit every other condition and only lack a recorded unit type (e.g. "يونت").
    const untyped = await ProjectAnswer.offersFor(pool, broker.agency_id, { ...parsedFilters, property_types: [] }, { limit: Infinity, projects: offers.projects });
    // Keep the untyped ones before cutting, or cheaper typed offers push them off the list.
    const all = untyped.hits.filter(({ unit: u }) => !(u.type ?? u.property_type));
    const hits = all.slice(0, MAX_OFFER_LINES);
    if (hits.length) {
      incompleteOffers = { total: all.length, hits };
      const lead = lang === "en"
        ? "No exact match — the unit type isn't specified on these offers, but they fit the rest of your criteria:"
        : "مفيش تطابق كامل لأن نوع الوحدة مش متحدد في العروض دي، لكن دي عروض مطابقة لباقي الشروط:";
      offerReply = `${lead}\n${ProjectAnswer.notesReply(hits, lang)}`;
    }
  }
  if (offers.total) {
    blocks.push({ title: `Offers written in project notes, ${offers.total} fit (agency data; check before quoting)`, as_of: cairoDay(now), text: offers.hits.map(({ project: p, unit: u }) => `- ${p.name}${p.name_en ? ` (${p.name_en})` : ""}, ${[p.district, p.city].filter(Boolean).join(" ")}: ${u.raw} [notes updated ${cairoDay(new Date(p.updated_at || now))}]`).join("\n") });
    for (const { project: p } of offers.hits) if (!dates.some((d) => d.project === p.name)) dates.push({ project: p.name, prices: null, brochure: null, plans: null, notes: cairoDay(new Date(p.updated_at || now)) });
  } else if (incompleteOffers) {
    blocks.push({ title: `Offers written in project notes matching other criteria with unit type not specified (${incompleteOffers.total}; check before quoting)`, as_of: cairoDay(now), text: incompleteOffers.hits.map(({ project: p, unit: u }) => `- ${p.name}${p.name_en ? ` (${p.name_en})` : ""}, ${[p.district, p.city].filter(Boolean).join(" ")}: ${u.raw} [type not specified; notes updated ${cairoDay(new Date(p.updated_at || now))}]`).join("\n") });
    for (const { project: p } of incompleteOffers.hits) if (!dates.some((d) => d.project === p.name)) dates.push({ project: p.name, prices: null, brochure: null, plans: null, notes: cairoDay(new Date(p.updated_at || now)) });
  }
  // The projects that fit the question by their details (place, bedrooms, price from, down payment, offers): the same grouped search the results list
  // shows (services/projectSearch.js; the caller passes it so the question is read and logged once). The model answers from them, and a "not found" can
  // never contradict a list that has projects.
  const found = results && results.total_projects && (!only.size || results.projects.every((p) => only.has(p.id))) ? results : null;
  const resultsLine = found ? require("../domain/projectAnswerLine").line(found, lang) : null;
  if (found) {
    const money = (n) => (n == null ? "" : Number(n).toLocaleString("en-US"));
    blocks.push({
      title: `Projects in the catalogue that fit the question (${found.total_projects} in all; first ${found.projects.length}; details as recorded, check before quoting)`,
      as_of: cairoDay(now),
      text: "(The broker also sees a card for each of these projects right under your answer, so do NOT list or describe them one by one. Answer in one or two short sentences: how many fit, the price range, and what stands out. Say plainly when some have no unit details.)\n" + found.projects.map((p) => {
        const bits = [p.name_en || p.name, [p.developer, p.place, p.governorate].filter(Boolean).join(", ") || null, p.price_from != null ? `from ${money(p.price_from)} EGP` : null,
          ...p.facts.map((f) => `${f.label}: ${f.value}`), p.delivery ? `delivery ${p.delivery}` : null,
          p.offers.length ? `units: ${p.offers.map((o) => [o.type, o.area != null ? `${o.area} m²` : null, o.bedrooms != null ? `${o.bedrooms} bed` : null, `${money(o.price)} EGP`, o.down != null ? `down ${money(o.down)}` : null].filter(Boolean).join(" ")).join("; ")}` : "no unit details recorded"];
        return `- ${bits.filter(Boolean).join(" · ")}`;
      }).join("\n")
    });
  }
  const leads = await leadBlock(pool, broker, q, scopes);
  if (leads) blocks.push(leads);
  if (leads) {
    const fit = await clientFit(pool, broker, q);
    if (fit) blocks.push(fit);
  }
  if (scopes.followups) blocks.push(await followUpBlock(pool, broker, now));
  // Ask answers from projects, clients and follow-ups only: resale units are searched on the Search page, never here.

  // A paid ask holds its credits before the AI call and captures them on the answer, so concurrent asks cannot overspend. The AI
  // calls behind a held ask are free. Asks from the helper (freeAi) and voice notes are charged by their own paths.
  const ws = await require("../lib/workspace").stateOf(pool, broker.agency_id, { role: broker.role }).catch(() => ({ solo: false }));
  const paid = !freeAi && !voicePaid && !ViewGuard.active();
  let hold = null;
  let res;
  try {
    if (paid) hold = await HelperActions.hold(pool, broker, { credits: await Credits.creditsFor(pool, "assistant"), kind: "legacy_ai", now });
    const r = await AI.generateWithCascade({
      contents: A.prompt(q, blocks, { lang, today: cairoDay(now), solo: Boolean(ws?.solo) }),
      config: { responseMimeType: "application/json", temperature: 0 },
      operationType: "assistant",
      // Viewing another agency: no pool or broker in the AI context, so no usage log and no credit is charged there.
      ctx: ViewGuard.active() ? {} : { pool, broker, voicePaid, free: freeAi || Boolean(hold) }
    });
    res = A.parseAnswer(r.text, lang);
    // The model said "not found" but the agency's own offers fit: the code's answer is shown, so the reply never contradicts the data.
    if (!res.found && offerReply) res = { answer: offerReply, found: true };
    else if (!res.found && resultsLine) res = { answer: resultsLine, found: true };
  } catch (err) {
    if (hold) await HelperActions.releaseHold(pool, hold);
    // The AI is off or out of credit: matching offers or a named project are still answered by code from the data.
    if (offerReply) return { answer: offerReply, found: true, lang, dates };
    if (resultsLine) return { answer: resultsLine, found: true, lang, dates };
    const plain = named.length ? await ProjectAnswer.answer(pool, broker.agency_id, q, lang, {}).catch(() => null) : null;
    if (plain) return { answer: plain, found: true, lang, dates: [] };
    return { error: AiBlock.kindOf(err) };
  }

  // Expired during the AI call: not charged and not answered (the AI call behind it is logged free with its real cost).
  if (hold && !(await HelperActions.captureHold(pool, hold, { now }))) return { error: "ai" };
  // This answer is paid, so the project list the app then reads for the same words adds nothing.
  await require("./aiCharge").recordSearch(pool, broker, q, { free: true });

  // Viewing another agency writes nothing: the question is not recorded there.
  let questionId = null;
  if (!ViewGuard.active()) questionId = (await pool.query("INSERT INTO assistant_questions (agency_id, broker_id, question, channel, found, web, scopes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id", [
    broker.agency_id,
    broker.id,
    q,
    channel,
    res.found,
    false,
    [named.length ? "projects" : null, leads ? "clients" : null, scopes.followups ? "followups" : null].filter(Boolean),
    now.toISOString()
  ])).rows[0].id;
  return { answer: res.answer, found: res.found, lang, dates, question_id: questionId };
}

/**
 * Keeps the two answer lines of a question for the later comparison: the AI's (when it answered) and the one written by code from the results.
 * With an AI answer the question row exists already (question_id); without one the row is made here, found = the results had projects.
 * source: "ai" | "local" = which line the broker saw. Never throws.
 */
async function noteAnswers(pool, broker, { questionId = null, question = "", ai = null, local = "", source = "ai", logId = null, found = false, channel = "web" } = {}) {
  try {
    if (ViewGuard.active()) return;
    if (questionId) {
      await pool.query("UPDATE assistant_questions SET local_answer = $2, ai_answer = $3, answer_source = $4, search_log_id = $5 WHERE id = $1 AND agency_id = $6", [questionId, local || null, ai || null, source, logId, broker.agency_id]);
      return;
    }
    await pool.query(
      "INSERT INTO assistant_questions (agency_id, broker_id, question, channel, found, web, scopes, created_at, local_answer, ai_answer, answer_source, search_log_id) VALUES ($1, $2, $3, $4, $5, false, '{projects}', now(), $6, $7, $8, $9)",
      [broker.agency_id, broker.id, String(question).slice(0, 500), channel, Boolean(found), local || null, ai || null, source, logId]
    );
  } catch (err) {
    console.warn("Ask answer log failed:", err.message);
  }
}

/** The data dates under an answer, one line. */
function datesLine(dates, lang) {
  const en = lang === "en";
  const parts = dates.map((d) => {
    const bits = [d.notes ? (en ? `notes ${d.notes}` : `الملاحظات ${d.notes}`) : null, d.prices ? (en ? `prices ${d.prices}` : `الأسعار ${d.prices}`) : null, d.brochure ? (en ? `brochure ${d.brochure}` : `البروشور ${d.brochure}`) : null, d.plans ? (en ? `plans file ${d.plans}` : `ملف الأنظمة ${d.plans}`) : null].filter(Boolean);
    return bits.length ? `${d.project}: ${bits.join(en ? ", " : "، ")}` : null;
  });
  const list = parts.filter(Boolean);
  return list.length ? `📅 ${en ? "Data" : "البيانات"}: ${list.join(" · ")}` : "";
}

/** The managers' list of recent questions the data could not answer (what brokers need). */
async function unanswered(pool, manager, { limit = 30 } = {}) {
  if (!isManager(manager)) return null;
  const { rows } = await pool.query(
    `SELECT q.id, q.question, q.created_at, q.web, b.name AS broker_name FROM assistant_questions q LEFT JOIN brokers b ON b.id = q.broker_id
      WHERE q.agency_id = $1 AND NOT q.found AND q.resolved_at IS NULL ORDER BY q.created_at DESC LIMIT $2`,
    [manager.agency_id, limit]
  );
  return rows;
}

/**
 * A manager adds the information a question needed: to a project's notes (the assistant's project context is rebuilt)
 * or to a unit's internal notes. → { ok, target } | { error: forbidden|empty|not_found }
 */
async function addInfo(pool, manager, { questionId = null, project = null, unit = null, text }) {
  if (!isManager(manager)) return { error: "forbidden" };
  const note = String(text || "").trim().slice(0, 500);
  if (!note) return { error: "empty" };
  let target = null;
  if (String(unit || "").trim()) {
    const Store = require("../lib/listingStore");
    const listing = await Store.findByCode(pool, manager.agency_id, String(unit).trim());
    if (!listing) return { error: "not_found" };
    const { rowCount } = await pool.query(
      `UPDATE listings SET details = jsonb_set(details, '{notes}', to_jsonb(concat_ws(E'\n', NULLIF(details->>'notes', ''), $3::text))), updated_at = now() WHERE id = $1 AND agency_id = $2 AND char_length(concat_ws(E'\n', NULLIF(details->>'notes', ''), $3::text)) <= 1000`,
      [listing.id, manager.agency_id, note]
    );
    if (!rowCount) return { error: "notes_full" };
    target = { kind: "unit", name: listing.code };
  } else if (/^[0-9a-f-]{36}$/i.test(String(project || ""))) {
    const { rows } = await pool.query(
      "UPDATE projects SET notes = concat_ws(E'\n', NULLIF(notes, ''), $3::text), updated_at = now() WHERE id = $1 AND agency_id = $2 AND char_length(concat_ws(E'\n', NULLIF(notes, ''), $3::text)) <= 4000 RETURNING name",
      [project, manager.agency_id, note]
    );
    if (!rows[0]) {
      const { rows: exists } = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND agency_id = $2", [project, manager.agency_id]);
      return { error: exists.length ? "notes_full" : "not_found" };
    }
    target = { kind: "project", name: rows[0].name };
  } else {
    return { error: "not_found" };
  }
  if (/^\d{1,12}$/.test(String(questionId || ""))) {
    await pool.query("UPDATE assistant_questions SET resolved_at = now() WHERE id = $1 AND agency_id = $2", [questionId, manager.agency_id]);
  }
  return { ok: true, target };
}

module.exports = { addInfo, ask, noteAnswers, datesLine, unanswered };
