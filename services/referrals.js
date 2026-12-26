// services/referrals.js — Agency referral program (Release B, N9). Each agency has a short code (made on first view)
// and a sign-up link carrying it. An agency that signs up with a code, or that the owner links to one before it pays,
// records who invited it. On the invited agency's first confirmed plan payment (services/billing.js confirmPayment,
// same transaction) both get one free month: the invited agency on that payment, the inviter on its paid period when
// it is paying now, otherwise as a credit month added to its next confirmed plan payment. Once per invited agency. The inviter's month is worth at most what the invited agency
// paid (fewer days on a dearer plan), and an agency is rewarded for at most 6 invites in 12 months.
"use strict";
const { withTransaction } = require("../lib/db");

const crypto = require("crypto");
const Links = require("../lib/links");

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN = 6;
const BONUS_MONTHS = 1;
const MONTH_DAYS = 30;
const YEAR_LIMIT = 6; // rewarded invites of one agency in 12 months

const normalize = (code) => String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

function newCode() {
  const bytes = crypto.randomBytes(CODE_LEN);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

const linkOf = (code) => Links.appUrl("signup", { ref: code });

/** The agency's referral code, made the first time it is asked for. */
async function codeOf(db, agencyId) {
  const { rows } = await db.query("SELECT referral_code FROM agencies WHERE id = $1", [agencyId]);
  if (!rows[0]) return null;
  if (rows[0].referral_code) return rows[0].referral_code;
  for (let i = 0; i < 5; i++) {
    try {
      const { rows: set } = await db.query(
        "UPDATE agencies SET referral_code = COALESCE(referral_code, $2) WHERE id = $1 RETURNING referral_code",
        [agencyId, newCode()]
      );
      return set[0].referral_code;
    } catch (err) {
      if (err.code !== "23505") throw err;
    }
  }
  throw new Error("Could not allocate a referral code");
}

/** The approved agency that owns a code, or null. */
async function agencyByCode(db, code) {
  const c = normalize(code);
  if (!c) return null;
  const { rows } = await db.query("SELECT id, name, referred_by FROM agencies WHERE referral_code = $1 AND approval = 'approved'", [c]);
  return rows[0] || null;
}

/**
 * Records who invited an agency: { ok, referrer } or { error } — referral (unknown code), self (or circular), already (has a
 * referrer or was already rewarded), paid (it has paid before, so the program no longer applies).
 */
async function link(db, agencyId, code) {
  const referrer = await agencyByCode(db, code);
  if (!referrer) return { error: "referral" };
  if (referrer.id === agencyId || referrer.referred_by === agencyId) return { error: "self" };
  const { rows: paid } = await db.query("SELECT 1 FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' AND NOT gift LIMIT 1", [agencyId]);
  if (paid.length) return { error: "paid" };
  const { rows } = await db.query(
    `UPDATE agencies SET referred_by = $2, updated_at = NOW()
      WHERE id = $1 AND referred_by IS NULL AND referral_rewarded_at IS NULL RETURNING id`,
    [agencyId, referrer.id]
  );
  return rows[0] ? { ok: true, referrer } : { error: "already" };
}

/** What a free month is worth on a plan, never more than the invited agency paid: whole days out of 30. */
const rewardDays = (paidEgp, monthEgp) => (monthEgp > 0 ? Math.min(MONTH_DAYS, Math.floor((MONTH_DAYS * Math.max(0, Number(paidEgp) || 0)) / monthEgp)) : MONTH_DAYS);

const monthPrice = async (db, planId) => Number((await require("./credits").planById(db, planId))?.price_egp) || 0;

/** The inviter's side of an invited agency's first payment: its month (or the days the payment covers), at most 6 in 12 months. */
async function rewardReferrer(client, referrerId, invitedId, amount, now) {
  const { rows } = await client.query("SELECT id, name, plan, pilot, paid_until FROM agencies WHERE id = $1 FOR UPDATE", [referrerId]);
  const r = rows[0];
  if (!r) return { referrer: null, flag: null };
  const { rows: past } = await client.query(
    "SELECT count(*)::int AS n FROM referral_rewards WHERE referrer_id = $1 AND status NOT IN ('over_limit', 'declined') AND created_at > $2::timestamptz - interval '1 year'",
    [r.id, now.toISOString()]
  );
  const over = past[0].n >= YEAR_LIMIT;
  await client.query(
    "INSERT INTO referral_rewards (referrer_id, agency_id, amount_egp, status, days, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [r.id, invitedId, Math.round(amount), over ? "over_limit" : "waiting", 0, now.toISOString()]
  );
  const count = past[0].n + 1;
  return {
    referrer: null, // told when the owner approves (approveReward)
    // Several rewards in a year may be fine; the owner takes a look.
    flag: count > 1 ? { name: r.name, count, over } : null
  };
}

/**
 * The platform owner gives a waiting reward: on the inviter's paid period when it is paying (and not a free pilot),
 * else as a credit for its next plan payment. { ok, referrer: { id, name, credited, days? }, agencyName } or { error }.
 */
async function approveReward(pool, id, { now = new Date() } = {}) {
  const out = await withTransaction(pool, async (client) => {
    const { rows } = await client.query("SELECT * FROM referral_rewards WHERE id = $1 AND status = 'waiting' FOR UPDATE", [id]);
    const w = rows[0];
    if (!w) return { error: "not_waiting" };
    const { rows: found } = await client.query("SELECT id, name, plan, pilot, paid_until FROM agencies WHERE id = $1 FOR UPDATE", [w.referrer_id]);
    const r = found[0];
    if (!r) return { error: "not_waiting" };
    const paying = !r.pilot && r.paid_until && new Date(r.paid_until) > now;
    // Moving the end date would outdate a waiting upgrade's price: confirm or cancel that first.
    if (paying && (await client.query("SELECT 1 FROM payments WHERE agency_id = $1 AND kind = 'upgrade' AND status = 'pending' LIMIT 1", [r.id])).rows.length) return { error: "upgrade_first" };
    const days = paying ? rewardDays(w.amount_egp, await monthPrice(client, r.plan)) : 0;
    const full = days === MONTH_DAYS;
    await client.query(
      paying
        ? "UPDATE agencies SET paid_until = paid_until + make_interval(months => $2, days => $3), updated_at = NOW() WHERE id = $1"
        : "UPDATE agencies SET referral_credit_months = referral_credit_months + $2, updated_at = NOW() WHERE id = $1",
      paying ? [r.id, full ? BONUS_MONTHS : 0, full ? 0 : days] : [r.id, BONUS_MONTHS]
    );
    await client.query("UPDATE referral_rewards SET status = $2, days = $3 WHERE id = $1", [id, paying ? "applied" : "credit", days]);
    const { rows: invited } = await client.query("SELECT name FROM agencies WHERE id = $1", [w.agency_id]);
    return { ok: true, agencyId: w.agency_id, agencyName: invited[0]?.name || "", referrer: { id: r.id, name: r.name, credited: !paying, ...(paying && !full ? { days } : {}) } };
  });
  if (out.ok) require("../lib/planGuard").forget(out.referrer.id);
  return out;
}

async function declineReward(db, id) {
  const { rowCount } = await db.query("UPDATE referral_rewards SET status = 'declined' WHERE id = $1 AND status = 'waiting'", [id]);
  return rowCount ? { ok: true } : { error: "not_waiting" };
}

/**
 * Inside confirmPayment's transaction, after the payment is marked confirmed and before the paid period is extended: the
 * extra months and days this plan payment earns (the invited agency's first payment, plus credits it was holding, each
 * worth at most what that invited agency paid) and what happened to the inviter.
 * @returns {Promise<{ bonus: number, days: number, referrer: { id, name, credited: boolean, days?: number } | null, flag: Object | null }>}
 */
async function onPlanPayment(client, agencyId, { now = new Date() } = {}) {
  const { rows } = await client.query(
    "SELECT referred_by, referral_rewarded_at, referral_credit_months FROM agencies WHERE id = $1 FOR UPDATE",
    [agencyId]
  );
  const a = rows[0];
  if (!a) return { bonus: 0, days: 0, referrer: null, flag: null };
  const { rows: paid } = await client.query(
    "SELECT plan, COALESCE(received_egp, amount_egp) AS amount_egp FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' ORDER BY confirmed_at DESC NULLS LAST LIMIT 1",
    [agencyId]
  );
  let bonus = 0;
  let days = 0;
  if (a.referral_credit_months > 0) {
    const { rows: waiting } = await client.query(
      "UPDATE referral_rewards SET redeemed_at = $2 WHERE referrer_id = $1 AND status = 'credit' AND redeemed_at IS NULL RETURNING amount_egp",
      [agencyId, now.toISOString()]
    );
    // Credits given before amounts were kept count as whole months.
    bonus = Math.max(0, a.referral_credit_months - waiting.length);
    const month = waiting.length ? await monthPrice(client, paid[0]?.plan) : 0;
    for (const w of waiting) {
      const d = rewardDays(w.amount_egp, month);
      if (d === MONTH_DAYS) bonus += BONUS_MONTHS;
      else days += d;
    }
  }
  let reward = { referrer: null, flag: null };
  if (a.referred_by && !a.referral_rewarded_at) {
    bonus += BONUS_MONTHS;
    reward = await rewardReferrer(client, a.referred_by, agencyId, Number(paid[0]?.amount_egp) || 0, now);
  }
  await client.query(
    `UPDATE agencies SET referral_credit_months = 0,
            referral_rewarded_at = CASE WHEN referred_by IS NOT NULL THEN COALESCE(referral_rewarded_at, $2::timestamptz) ELSE referral_rewarded_at END
      WHERE id = $1`,
    [agencyId, now.toISOString()]
  );
  return { bonus, days, ...reward };
}

/** After the payment is saved: the owner hears about an agency with more than one referral reward in a year. */
function flagRepeat(pool, flag) {
  if (!flag) return;
  require("../lib/errorReports").alertOwner(
    [`🎁 Repeated referral rewards: ${flag.name}`, `${flag.count} in the last 12 months (limit ${YEAR_LIMIT}).${flag.over ? " This one was not rewarded." : ""}`].join("\n"),
    { category: "payments", pool }
  ).catch(() => {});
}

/** For /app/plan: the code and link, credit months waiting, who invited this agency, and the agencies it invited. */
async function summary(db, agencyId) {
  const code = await codeOf(db, agencyId);
  const { rows } = await db.query(
    `SELECT a.referral_credit_months AS credit, a.referral_rewarded_at, r.name AS referred_by_name
       FROM agencies a LEFT JOIN agencies r ON r.id = a.referred_by WHERE a.id = $1`,
    [agencyId]
  );
  const { rows: invited } = await db.query(
    "SELECT name, approval, referral_rewarded_at FROM agencies WHERE referred_by = $1 ORDER BY COALESCE(signed_up_at, created_at) DESC LIMIT 50",
    [agencyId]
  );
  const me = rows[0] || {};
  return { code, link: code ? linkOf(code) : null, credit: me.credit || 0, referredBy: me.referred_by_name || null, rewarded: Boolean(me.referral_rewarded_at), invited };
}

/** For /app/owner: every referral, newest first, and agencies that could still be linked to an inviter. */
async function overview(db) {
  const { rows: referrals } = await db.query(
    `SELECT a.id, a.name, a.approval, a.referral_rewarded_at, r.name AS referrer_name, r.referral_credit_months AS referrer_credit,
            (SELECT count(*)::int FROM referral_rewards w WHERE w.referrer_id = r.id AND w.created_at > NOW() - interval '1 year') AS referrer_year
       FROM agencies a JOIN agencies r ON r.id = a.referred_by
      ORDER BY COALESCE(a.signed_up_at, a.created_at) DESC LIMIT 100`
  );
  const { rows: linkable } = await db.query(
    `SELECT a.id, a.name FROM agencies a
      WHERE a.referred_by IS NULL AND a.referral_rewarded_at IS NULL AND a.approval <> 'rejected'
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND NOT p.gift)
      ORDER BY a.name LIMIT 200`
  );
  const { rows: waiting } = await db.query(
    `SELECT w.id, r.name AS referrer_name, a.name, w.amount_egp FROM referral_rewards w JOIN agencies r ON r.id = w.referrer_id LEFT JOIN agencies a ON a.id = w.agency_id
      WHERE w.status = 'waiting' ORDER BY w.created_at LIMIT 100`
  );
  return { referrals, linkable, waiting };
}

module.exports = { BONUS_MONTHS, YEAR_LIMIT, normalize, newCode, linkOf, codeOf, agencyByCode, link, rewardDays, onPlanPayment, flagRepeat, summary, overview, approveReward, declineReward };
