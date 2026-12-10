// tests/fixtures/aqar-prime/crm.js — Aqar Prime leads, calls, showings, viewings and deals. Fixed "now": Wed 2026-12-09 12:00 Cairo.
// Days are counted back from today (ago 0 = today, 1 = yesterday...). A follow-up with ago < 0 is in the future.
// Expected numbers are computed from THIS table by the small functions at the bottom (never by the code under test).
"use strict";

const NOW_ISO = "2026-12-09T10:00:00Z"; // 12:00 Africa/Cairo
const CAIRO = "+02:00"; // December: no DST in Egypt since 2023

// ref, name, stage (final, after the deals below), owner key (null = unassigned), created (days ago, 09:00),
// follow-up {kind, ago, hour} or null, source, lost reason
const LEADS = [
  { ref: 1, name: "Ahmed Samir", stage: "new", who: "b1", ago: 0, source: "Facebook" },
  { ref: 2, name: "منى الشافعي", stage: "new", who: "b2", ago: 0, source: "Instagram" },
  { ref: 3, name: "Youssef Hany", stage: "contacted", who: "b5", ago: 1, fu: { kind: "call", ago: 2, hour: 11 }, source: "WhatsApp" },
  { ref: 4, name: "سلمى رضا", stage: "interested", who: "b3", ago: 3, fu: { kind: "call", ago: -1, hour: 11 }, source: "Referral" },
  { ref: 5, name: "Karim Nabil", stage: "negotiation", who: "b4", ago: 3, fu: { kind: "viewing", ago: 1, hour: 14 }, source: "Property Finder" },
  { ref: 6, name: "Laila Fouad", stage: "viewing", who: "b6", ago: 6, fu: { kind: "viewing", ago: 0, hour: 15 }, source: "Facebook" },
  { ref: 7, name: "Tamer Fathy", stage: "lost", who: "b1", ago: 6, source: "Google", lost: "price" },
  { ref: 8, name: "نور الهدى سعيد", stage: "new", who: null, ago: 0, source: "Walk-in" },
  { ref: 9, name: "Omar Lotfy", stage: "new", who: "b3", ago: 1, source: "Call" },
  { ref: 10, name: "Hala Wael", stage: "won", who: "b2", ago: 10, source: "Referral" },
  { ref: 11, name: "رنا حسين", stage: "contacted", who: "b5", ago: 10, fu: { kind: "call", ago: 0, hour: 18 }, source: "Facebook" },
  { ref: 12, name: "Sami Reda", stage: "interested", who: "tl1", ago: 20, source: "Walk-in" },
  { ref: 13, name: "Mazen Wael", stage: "new", who: "b6", ago: 3, source: "TikTok" },
  { ref: 14, name: "Ola Mahdy", stage: "lost", who: "b4", ago: 20, source: "WhatsApp", lost: "budget" },
  { ref: 15, name: "Dalia Fouad", stage: "contacted", who: "b1", ago: 6, fu: { kind: "call", ago: 0, hour: 9 }, source: "WhatsApp" },
  { ref: 16, name: "Basma Gamal", stage: "new", who: "b5", ago: 0, source: "Facebook" },
  { ref: 17, name: "Khaled Nabil", stage: "won", who: "b2", ago: 20, source: "Facebook" },
  { ref: 18, name: "Hesham Anwar", stage: "viewing", who: "b1", ago: 1, source: "Instagram" },
  { ref: 19, name: "Marwa Helal", stage: "interested", who: "owner", ago: 3, source: "Referral" },
  { ref: 20, name: "أحمد سمير", stage: "new", who: "b1", ago: 0, source: "Facebook" }
];

// Viewings booked in the calendar: lead ref, broker, day (ago), hour, status.
const VIEWINGS = [
  { ref: 18, who: "b1", ago: 0, hour: 17, status: "proposed", place: "Hyde Park, gate 1" }
];

// Calls made (a 'contacted' event) and showings done (a 'follow_up_done' event) per broker and day.
const CALLS = { b1: { 0: 2, 1: 1 }, b2: { 0: 1 }, b5: { 0: 1, 1: 2 }, b3: { 0: 1 } };
const SHOWINGS = { b1: { 0: 1 }, b6: { 0: 1 }, b4: { 1: 1 } };

// Deals, through services/deals createDeal (the app's own path): lead ref, unit code, price, status, closing broker key.
// Only the lead's final stage is in LEADS above; a signed deal moves its lead to won.
// Counted (deal-counted-rule): primary AND signed, or resale/rent AND fully collected (paid). Pending/cancelled never count.
const DEALS = [
  { ref: 10, unit: "AQP-021", price: 7400000, status: "paid", closer: "b2", pct: 2 },
  { ref: 17, unit: "AQP-023", price: 5400000, status: "signed", closer: "b2", pct: 2, market: "primary" }
];

// ---- expected numbers, counted from the tables above -------------------------------------------------------------
const byDay = (ago) => ago; // readability: a day offset is already "days ago"
const inDays = (ago, from, to) => ago >= from && ago <= to;
/** Calendar windows as day offsets: today 0..0, yesterday 1..1, this week = Mon 7 Dec..today (0..2), this month = 1..9 Dec (0..8). */
const WIN = { today: [0, 0], yesterday: [1, 1], this_week: [0, 2], this_month: [0, 8], last3: [0, 2], last14: [0, 13] };
const OPEN_STAGES = ["new", "contacted", "interested", "viewing", "negotiation", "reservation", "future_opportunity"];
const scoped = (who) => LEADS.filter((l) => !who || l.who === who);

const expect_ = {
  /** Leads per stage, for one owner key (or the whole agency). */
  stageCounts(who = null) {
    return scoped(who).reduce((m, l) => ({ ...m, [l.stage]: (m[l.stage] || 0) + 1 }), {});
  },
  /** Leads created in a window (all stages), for one owner key or the agency. */
  createdIn(window, who = null) {
    return scoped(who).filter((l) => inDays(l.ago, ...WIN[window])).length;
  },
  /** Leads still "new" and created in a window: the "uncontacted" queue of the home. */
  uncontactedIn(window, who = null) {
    return scoped(who).filter((l) => l.stage === "new" && inDays(l.ago, ...WIN[window])).length;
  },
  unassigned() {
    return LEADS.filter((l) => !l.who && OPEN_STAGES.includes(l.stage)).length;
  },
  /** Assigned, still new, never called, created before one hour ago (every lead here is created at 09:00 or earlier, so before 11:00). */
  waitingOver1h(who = null) {
    return scoped(who).filter((l) => l.who && l.stage === "new").length; // all created at 09:00 or earlier
  },
  /** Open call follow-ups due before now (any day). */
  overdueCalls(who = null) {
    return scoped(who).filter((l) => l.fu && l.fu.kind === "call" && OPEN_STAGES.includes(l.stage) && (l.fu.ago > 0 || (l.fu.ago === 0 && l.fu.hour < 12))).length;
  },
  /** Open call follow-ups still ahead today. */
  callsAheadToday(who = null) {
    return scoped(who).filter((l) => l.fu && l.fu.kind === "call" && OPEN_STAGES.includes(l.stage) && l.fu.ago === 0 && l.fu.hour >= 12).length;
  },
  /** Viewings: a calendar booking, or a viewing follow-up on a lead without one. */
  viewingsToday(who = null) {
    const booked = VIEWINGS.filter((v) => v.ago === 0 && (!who || v.who === who)).map((v) => v.ref);
    const fu = scoped(who).filter((l) => l.fu && l.fu.kind === "viewing" && l.fu.ago === 0 && !booked.includes(l.ref)).map((l) => l.ref);
    return booked.length + fu.length;
  },
  overdueViewings(who = null) {
    return scoped(who).filter((l) => l.fu && l.fu.kind === "viewing" && l.fu.ago > 0 && OPEN_STAGES.includes(l.stage)).length;
  },
  /** Calls made (contacted events) on a day, for one broker key or all brokers. */
  callsMadeOn(ago, who = null) {
    return Object.entries(CALLS).filter(([k]) => !who || k === who).reduce((n, [, s]) => n + (s[ago] || 0), 0);
  },
  showingsDoneOn(ago, who = null) {
    return Object.entries(SHOWINGS).filter(([k]) => !who || k === who).reduce((n, [, s]) => n + (s[ago] || 0), 0);
  },
  /** Counted deals: only paid or primary-signed ones. */
  countedDeals() {
    const counted = DEALS.filter((d) => d.status === "paid" || (d.status === "signed" && d.market === "primary"));
    return { n: counted.length, value: counted.reduce((s, d) => s + d.price, 0) };
  }
};

module.exports = { NOW_ISO, CAIRO, LEADS, VIEWINGS, CALLS, SHOWINGS, DEALS, WIN, OPEN_STAGES, expect_, byDay };
