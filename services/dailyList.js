// services/dailyList.js — "Start here" on Home: who needs this person now, in order, each with one reason and one button. The website
// (web/routes/home.js) and the app (GET /today/home `start`) draw the same rows. It only reads: the lists are the ones behind the Home
// tiles (services/leads.js), so a row here is always in the list its tile opens.
//   A person's own work: late calls and showings, then new leads, then clients who reopened an offer, then the rest of today, then new
//   matches; one row per lead. A manager or team lead on their agency or team: late leads by broker. Data entry: items to review, then
//   units to confirm.
"use strict";

const Leads = require("./leads");
const Today = require("./today");
const ReviewList = require("./reviewList");
const Stages = require("../domain/leadStages");
const Authz = require("../lib/authz");
const Segments = require("../domain/segments");
const Vis = require("../lib/visibility");
const { L } = require("../lib/copy");
const { arCount, waited } = require("../domain/arabicCount");
const { refLabel, displayName } = require("../domain/leadCard");

const MAX = 5; // Haytham's choice (Dec 23): a summary and five numbered rows; the tiles below hold the full lists
// When there is more than fits, each kind keeps this many places, so a long late list never hides a lead that just came in.
const KEEP = { late: 3, new: 1, hot: 1 };
const FETCH = 10; // read a few more than shown, so one lead in several lists still leaves five rows
const digits = (p) => String(p || "").replace(/[^0-9]/g, "") || null;
const iso = (d) => (d ? new Date(d).toISOString() : null);

const clock = (d, lang) => new Date(d).toLocaleTimeString(lang === "en" ? "en-GB" : "ar-EG", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
const day = (d, lang) => new Date(d).toLocaleDateString(lang === "en" ? "en-GB" : "ar-EG", { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short" });
const ago = (d, now, lang) => waited((now.getTime() - new Date(d).getTime()) / 60000, lang === "en");

/** The words and the one button of each kind. action: call | result | matches. done: what "finished" records (null: it leaves by itself). */
const KINDS = {
  late_call: { group: "late", tone: "bad", action: "call", done: "follow_up", reason: (r, now, lang) => L(lang, `مكالمة متأخرة من ${day(r.at, lang)}`, `Late call, due ${day(r.at, lang)}`) },
  late_showing: { group: "late", tone: "bad", action: "result", done: null, reason: (r, now, lang) => L(lang, `معاينة ${day(r.at, lang)} من غير نتيجة`, `Showing on ${day(r.at, lang)} has no result`) },
  new: { group: "new", tone: "warn", action: "call", done: "contacted", reason: (r, now, lang) => L(lang, `ليد جديد مستني من ${ago(r.at, now, lang)}`, `New lead, waiting ${ago(r.at, now, lang)}`) },
  hot: { group: "hot", tone: "warn", action: "call", done: "contacted", reason: (r, now, lang) => L(lang, "فتح العرض اللي بعته كذا مرة", "Opened your offer several times") },
  showing: { group: "today", tone: "ok", action: "call", done: null, reason: (r, now, lang) => L(lang, `معاينة النهارده ${clock(r.at, lang)}`, `Showing today at ${clock(r.at, lang)}`) },
  call: { group: "today", tone: "info", action: "call", done: "follow_up", reason: (r, now, lang) => L(lang, `مكالمة النهارده ${clock(r.at, lang)}`, `Call today at ${clock(r.at, lang)}`) },
  matches: { group: "matches", tone: "info", action: "matches", done: null, reason: (r, now, lang) => L(lang, `${arCount(r.n, "وحدة جديدة مناسبة", "وحدتين جداد مناسبين", "وحدات جديدة مناسبة")}`, r.n === 1 ? "1 new unit fits" : `${r.n} new units fit`) }
};
const ACTION = { call: ["اتصل", "Call"], result: ["سجّل النتيجة", "Record result"], matches: ["شوف الوحدات", "See units"], open: ["افتح", "Open"] };

/** Keeps the order; when the list is too long, takes each kind's kept places first and fills the rest from the top. Pure. */
function trim(rows, max = MAX) {
  if (rows.length <= max) return rows;
  const used = {};
  const chosen = new Set();
  for (const r of rows) {
    const group = KINDS[r.kind].group;
    used[group] = (used[group] || 0) + 1;
    if (used[group] <= (KEEP[group] || 0)) chosen.add(r);
  }
  for (const r of rows) {
    if (chosen.size >= max) break;
    chosen.add(r);
  }
  return rows.filter((r) => chosen.has(r)).slice(0, max);
}

/** New matches of the last day, per lead of this person. */
async function freshMatches(pool, viewer, now) {
  const { rows } = await pool.query(
    `SELECT l.ref, l.name, l.phone_e164, l.version, count(*)::int AS n
       FROM lead_matches m JOIN leads l ON l.id = m.lead_id AND l.agency_id = m.agency_id
      WHERE ${Vis.leads("l")} AND m.agency_id = $1 AND l.assigned_broker_id = $2 AND m.status IN ('new', 'alerted') AND m.created_at > $3 AND l.stage NOT IN ${Stages.CLOSED_SQL}
      GROUP BY l.ref, l.name, l.phone_e164, l.version ORDER BY n DESC, l.ref LIMIT $4`,
    [viewer.agency_id, viewer.id, new Date(now.getTime() - 24 * 3600 * 1000).toISOString(), FETCH]
  );
  return rows;
}

async function own(pool, viewer, now, lang) {
  const T = Leads.HOME_CALL_TABS;
  const list = (f) => Leads.listLeads(pool, viewer, { brokerId: viewer.id, limit: FETCH, ...f }, { now });
  const showings = (viewingTab) => Leads.listLeads(pool, viewer, { brokerId: viewer.id, viewingTab, showingRows: "agenda", limit: FETCH }, { now });
  const byTime = { oldestFirst: "next_follow_up_at" };
  const [lateCalls, afterShowing, lateShowings, fresh, hot, showingsToday, callsToday, matches] = await Promise.all([
    list({ ...T.overdue_calls, ...byTime }), list({ afterViewing: true, ...byTime }), showings("overdue"),
    list({ queue: "uncontacted", oldestFirst: true }), list(T.hot), showings("today"), list({ ...T.calls_today, ...byTime }), freshMatches(pool, viewer, now)
  ]);
  const rows = [];
  const seen = new Set();
  const add = (found, kind, at) => found.forEach((r) => rows.push({ ...r, kind, at: at(r) }));
  const due = (r) => r.next_follow_up_at;
  const noResult = new Set(lateShowings.rows.map((r) => r.ref)); // a showing with no result needs its result, not a call
  add([...lateCalls.rows, ...afterShowing.rows].filter((r) => !noResult.has(r.ref)), "late_call", due);
  add(lateShowings.rows, "late_showing", (r) => r.at);
  rows.sort((a, b) => new Date(a.at) - new Date(b.at));
  add(fresh.rows, "new", (r) => r.assigned_at || r.created_at);
  add(hot.rows, "hot", (r) => r.hot_at);
  const today = [];
  showingsToday.rows.forEach((r) => today.push({ ...r, kind: "showing" }));
  callsToday.rows.forEach((r) => today.push({ ...r, kind: "call", at: due(r) }));
  rows.push(...today.sort((a, b) => new Date(a.at) - new Date(b.at)));
  add(matches, "matches", () => null);
  const people = rows.filter((r) => !seen.has(r.ref) && seen.add(r.ref));
  const others = (r) => rows.filter((x) => x.ref === r.ref && x.kind !== r.kind).map((x) => KINDS[x.kind].reason(x, now, lang));
  const items = people.map((r) => {
    const k = KINDS[r.kind];
    const code = r.viewing_unit_code || null;
    const phone = digits(r.phone_e164);
    // No number to dial: the button opens the lead instead.
    const action = k.action === "call" && !phone ? "open" : k.action;
    const note = String(r.follow_up_note || "").trim();
    return {
      id: `${r.kind}:${r.ref}`, kind: r.kind, ref: refLabel(r.ref), version: Number(r.version || 1), name: displayName(r, lang), phone, code, at: iso(r.at), tone: k.tone,
      reason: [k.reason(r, now, lang), code, ["late_call", "call"].includes(r.kind) && note ? note.slice(0, 80) : null].filter(Boolean).join(" · "),
      details: [...new Set(others(r)), r.last_contact_at ? L(lang, `آخر تواصل من ${ago(r.last_contact_at, now, lang)}`, `Last contact ${ago(r.last_contact_at, now, lang)} ago`) : L(lang, "لسه محدش كلمه", "Not contacted yet")],
      action, actionLabel: L(lang, ...ACTION[action]), done: k.done
    };
  });
  const n = (group) => people.filter((r) => KINDS[r.kind].group === group).length;
  // A list that was cut at the read limit says "10+", never a smaller number as if it were the whole.
  const many = (group, cut) => `${n(group)}${cut ? "+" : ""}`;
  const summary = [
    n("late") && L(lang, `${many("late", lateCalls.more || lateShowings.more || afterShowing.more)} متأخر`, `${many("late", lateCalls.more || lateShowings.more || afterShowing.more)} late`),
    n("new") && L(lang, `${many("new", fresh.more)} جديد`, `${many("new", fresh.more)} new`),
    n("hot") && L(lang, `${many("hot", hot.more)} مهتم`, `${many("hot", hot.more)} interested`),
    n("today") && L(lang, `${many("today", showingsToday.more || callsToday.more)} النهارده`, `${many("today", showingsToday.more || callsToday.more)} today`)
  ].filter(Boolean).join(" · ") || null;
  return { kind: "people", summary, items, more: lateCalls.more || lateShowings.more || fresh.more ? 1 : 0 };
}

/** Late calls by broker, the most first; the button opens that broker's late leads, where they are moved. */
async function byBroker(pool, viewer, now, scope, lang) {
  const { byBroker: rows, total } = await Leads.queueByBroker(pool, viewer, { ...(scope === "team" ? { teamLeadId: "members" } : {}), ...Leads.HOME_CALL_TABS.overdue_calls }, { now });
  const canAssign = !viewer.workspace || Segments.allows(viewer.workspace, "assignLeads");
  const people = rows.filter((r) => r.id !== "none" && r.id !== viewer.id);
  return {
    kind: "brokers", total,
    items: people.slice(0, MAX).map((r) => ({
      id: `broker:${r.id}`, kind: "broker", broker: r.id, name: r.name, count: r.count, tone: "bad",
      reason: L(lang, arCount(r.count, "مكالمة متأخرة", "مكالمتين متأخرين", "مكالمات متأخرة"), r.count === 1 ? "1 late call" : `${r.count} late calls`),
      action: "reassign", actionLabel: canAssign ? L(lang, "وزّعهم", "Reassign") : L(lang, "شوفهم", "See them"), done: null
    })),
    more: Math.max(0, people.length - MAX)
  };
}

async function entry(pool, viewer, now, lang) {
  const [waiting, old] = await Promise.all([ReviewList.count(pool, viewer), Today.oldUnitsFor(pool, viewer, now)]);
  const items = (old?.items || []).filter((u) => !u.hidden).map((u) => ({
    id: `unit:${u.code}`, kind: "unit", code: u.code, name: u.code, tone: "warn", at: null,
    reason: [L(lang, `محدش أكدها من ${arCount(u.days, "يوم", "يومين", "أيام")}`, `Not confirmed for ${u.days} days`), u.line].join(" · "),
    action: "confirm", actionLabel: L(lang, "راجعها", "Check it"), done: null
  }));
  if (waiting) items.unshift({
    id: "review", kind: "review", name: L(lang, "مستني المراجعة", "To review"), count: waiting, tone: "info", at: null,
    reason: L(lang, arCount(waiting, "عنصر مستني تحفظه", "عنصرين مستنيين تحفظهم", "عناصر مستنية تحفظها"), waiting === 1 ? "1 item waits to be saved" : `${waiting} items wait to be saved`),
    action: "review", actionLabel: L(lang, "راجع", "Review"), done: null
  });
  return { kind: "entry", items: items.slice(0, MAX), more: Math.max(0, (old?.total || 0) - (old?.items.length || 0)) };
}

/** → { kind: "people" | "brokers" | "entry", summary, items, more }, or null for the product owner. Home passes it through shown(). */
async function forHome(pool, viewer, now = new Date(), asked = null) {
  if (Authz.isCrmOwner(viewer)) return null;
  const lang = viewer.preferred_lang === "en" ? "en" : "ar";
  if (Authz.isDataEntry(viewer)) return entry(pool, viewer, now, lang);
  const scope = Today.homeScope(viewer, asked);
  return scope === "me" ? own(pool, viewer, now, lang) : byBroker(pool, viewer, now, scope, lang);
}

/** What Home shows: the first five, without the new leads the live card above already shows with their timer. Pure. */
function shown(start, live) {
  if (start?.kind !== "people") return start;
  const onCard = new Set(live?.kind === "countdown" ? (live.items || []).map((i) => i.ref) : []);
  const people = start.items.filter((i) => i.kind !== "new" || !onCard.has(i.ref));
  const items = trim(people);
  return { ...start, items, more: Math.max(0, people.length - items.length) + start.more };
}

module.exports = { forHome, shown, trim, MAX };
