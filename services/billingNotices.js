// services/billingNotices.js — What billing tells people (phase 2 step 4): the owner hears about a new payment or
// sign-up (Telegram owner alert), an agency's managers hear when a payment is confirmed, before their trial or paid period ends (trial 3 and 1 days
// before; monthly plans 7, 3, 1; 6 and 12 month plans 30, 14, 7, 3, 1) and when units reach 85% and 100% of the cap (hourly job). Kept apart from services/billing.js, which lib/ai.js loads.
"use strict";

const Notifications = require("../lib/notifications");
const ErrorReports = require("../lib/errorReports");
const Email = require("../lib/email");
const TG = require("../lib/telegram");
const Billing = require("./billing");
const Plans = require("../domain/plans");
const { MANAGER_ROLES } = require("../lib/authz");

const L = (b, ar, en) => (b.preferred_lang === "en" ? en : ar);
// The date as people in Egypt see it.
const day = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });

async function toManagers(pool, agencyId, { dedupeKey, title, body, url = "/app/usage#plan", now = new Date() }) {
  const ch = await Billing.billingNotifyChannels(pool).catch(() => ({ app: true, email: false, telegram: false }));
  let n = 0;
  for (const m of await Notifications.managersOf(pool, agencyId)) {
    const t = title(m);
    const b = body ? body(m) : "";
    if (ch.app) {
      await Notifications.notifyBroker(pool, m, { kind: "manager_alert", dedupeKey, title: t, body: b, url, now });
    }
    if (ch.email && m.email) {
      const fullUrl = url ? require("../config").publicUrl(url) : require("../config").publicUrl("/app/billing");
      const text = [t, b, fullUrl].filter(Boolean).join("\n\n");
      Email.send({ to: m.email, subject: t, text }).catch(() => {});
    }
    if (ch.telegram && m.telegram_chat_id) {
      const text = [t, b].filter(Boolean).join("\n");
      TG.call("sendMessage", { chat_id: m.telegram_chat_id, text }).catch(() => {});
    }
    n++;
  }
  return n;
}

/** The owner's confirm and cancel buttons under a payment message (handled in routes/telegramIngress.js). */
const paymentKeyboard = (payment) => [
  [
    { text: "✅ تأكيد واستعادة", callback_data: `pay_ok:${payment.id}` },
    { text: "❌ إلغاء", callback_data: `pay_cancel:${payment.id}` }
  ]
];

async function paymentRequested(payment, agency, manager, pool = null) {
  const channels = pool ? await require("./billing").paymentChannels(pool).catch(() => null) : null;
  const what = payment.kind === "credit_bundle" ? `credit bundle (${Plans.bundleById(payment.bundle_id)?.credits ?? "?"} credits)` : payment.kind === "voice_pack" ? "voice pack (old)" : payment.kind === "upgrade" ? `upgrade ${payment.detail?.from || ""} to ${payment.plan} (${payment.detail?.remainingDays ?? "?"} days left)` : `${payment.plan} × ${payment.months} month(s)`;
  return ErrorReports.alertOwner([`💳 Payment announced ${payment.reference}`, `${agency.name} · ${manager.name || ""}`, `${what} · ${payment.amount_egp} EGP`, "Confirm once the money arrives."].join("\n"), { category: "payments", pool, url: "/app/owner?tab=money", keyboard: channels?.telegram ? paymentKeyboard(payment) : null }).catch(() => {});
}

function signupRequested(agency, broker, referrer = null, pool = null) {
  const lines = [`🆕 Sign-up waiting: ${agency.name}`, `${broker.name} · +${broker.phone_number}`];
  if (referrer) lines.push(`🎁 Invited by ${referrer.name}`);
  lines.push("Approve or reject on /app/owner.");
  return ErrorReports.alertOwner(lines.join("\n"), { category: "new_trial", pool }).catch(() => {});
}

/** The payer says the money left their account: tell the owner to look. */
function paymentReported(payment, agency, pool = null) {
  return ErrorReports.alertOwner([`💸 Transfer reported ${payment.reference}`, `${agency.name} · ${payment.amount_egp} EGP${payment.proof_ref ? ` · ref ${payment.proof_ref}` : ""}`, "Check the account, then confirm or reject on /app/owner."].join("\n"), { category: "payments", pool }).catch(() => {});
}

/** The payer cancelled a request after reporting a transfer: tell the owner so they don't chase it. */
function paymentCancelled(payment, agency, pool = null) {
  return ErrorReports.alertOwner([`🚫 Payment cancelled after proof ${payment.reference}`, `${agency.name} · ${payment.amount_egp} EGP${payment.proof_ref ? ` · ref ${payment.proof_ref}` : ""}`, "The agency cancelled this pending request after sending proof."].join("\n"), { category: "payments", pool }).catch(() => {});
}

function paymentRejected(pool, payment, { now = new Date() } = {}) {
  return toManagers(pool, payment.agency_id, {
    dedupeKey: `payment_rejected:${payment.id}`,
    title: (m) => L(m, `❌ الدفع ${payment.reference} ما اتأكدش.`, `❌ Payment ${payment.reference} was not confirmed.`),
    body: () => payment.reject_reason,
    now
  });
}

function creditRequestDecided(pool, request, { now = new Date() } = {}) {
  const approved = request.status === "approved";
  const amount = Number(request.granted_credits || request.credits || 0);
  return toManagers(pool, request.agency_id, {
    dedupeKey: `credit_req:${request.id}:${request.status}`,
    url: "/app/billing#credits",
    title: (m) =>
      approved
        ? L(m, `✅ اتوافق على طلب الرصيد: اتضافلك ${amount} رصيد ذكاء اصطناعي الشهر ده.`, `✅ Your credit request was approved: ${amount} AI credits were added this month.`)
        : L(m, `❌ طلب الرصيد الإضافي (${Number(request.credits || 0)}) اترفض.`, `❌ Your extra credit request (${Number(request.credits || 0)}) was declined.`),
    now
  });
}

/** The inviting agency hears that its free month landed (on its paid period, or held for its next payment). */
function referralApproved(pool, { agencyId, agencyName, referrer: r }, { now = new Date() } = {}) {
  const gift = r.days === undefined ? ["شهر مجاني", "a free month"] : [`${r.days} يوم مجاني`, `${r.days} free day(s)`];
  return toManagers(pool, r.id, {
    dedupeKey: `referral_ok:${agencyId}`,
    title: (m) =>
      r.credited
        ? L(m, `🎁 ${agencyName} اشتركت بدعوتك: لحد شهر مجاني هيتضاف لأول دفعة جاية ليك`, `🎁 ${agencyName} joined on your invite: up to a free month will be added to your next payment`)
        : L(m, `🎁 ${agencyName} اشتركت بدعوتك: اتضافلك ${gift[0]}`, `🎁 ${agencyName} joined on your invite: ${gift[1]} was added to your plan`),
    now
  });
}

async function paymentConfirmed(pool, { payment, agency, referral = null, restored: back = null }, { now = new Date() } = {}) {
  const until = agency.paid_until ? day(agency.paid_until) : null;
  const bonus = referral ? referral.bonus : 0;
  if (back) await restored(pool, { payment, agency }, { now }).catch((e) => console.warn("Restore notice failed:", e.message));
  return toManagers(pool, payment.agency_id, {
    dedupeKey: `payment_ok:${payment.id}`,
    title: (m) =>
      payment.kind === "credit_bundle" || payment.kind === "voice_pack"
        ? L(m, `✅ وصل الدفع ${payment.reference}: ${Plans.bundleById(payment.bundle_id)?.credits ?? ""} رصيد زيادة الشهر الحالي`, `✅ Payment ${payment.reference} received: ${Plans.bundleById(payment.bundle_id)?.credits ?? ""} extra credits this month`)
        : payment.kind === "upgrade"
        ? L(m, `✅ وصل الدفع ${payment.reference}: الباقة اترقّت لـ ${Plans.planName(Plans.planById(payment.plan), "ar")} ولسه شغالة لحد ${until}`, `✅ Payment ${payment.reference} received: your plan is now ${Plans.planName(Plans.planById(payment.plan), "en")}, still running until ${until}`)
        : L(m, `✅ وصل الدفع ${payment.reference}: الباقة شغالة لحد ${until}`, `✅ Payment ${payment.reference} received: your plan runs until ${until}`) +
          (bonus ? L(m, ` (منهم ${bonus} شهر مجاني من الدعوات 🎁)`, ` (including ${bonus} free month(s) from invites 🎁)`) : ""),
    now
  });
}

/**
 * Hourly: the agency owner and managers of agencies whose trial or paid period is ending hear at the reminder days (once per
 * day count and end date): the trial 3 and 1 days before (day 11 and day 13 of 14), a monthly plan 7, 3 and 1, a plan paid for
 * 6 or 12 months 30, 14, 7, 3 and 1. The words after the end are never a threat: the data is never deleted.
 */
async function remindEnding(pool, { now = new Date() } = {}) {
  let sent = 0;
  await Billing.applyPlanChanges(pool, { now });
  await Billing.expirePayments(pool, { now });
  const { rows: ran } = await pool.query("SELECT id, agency_id, reference FROM payments WHERE status = 'cancelled' AND cancel_reason = 'expired' AND created_at > $1", [new Date(now.getTime() - 14 * 86400000).toISOString()]);
  for (const p of ran) {
    sent += await toManagers(pool, p.agency_id, {
      url: null,
      dedupeKey: `payment_expired:${p.id}`,
      title: (m) => L(m, `طلب الدفع ${p.reference} انتهت مدته.`, `Payment request ${p.reference} expired.`),
      body: (m) => L(m, "لو حوّلت فعلاً، كلّمنا.", "If you already transferred, contact us."),
      now
    });
  }
  for (const a of await Billing.endingSoon(pool, { now, days: Math.max(...Billing.REMINDER_DAYS.long) })) {
    if (a.store_auto_renew === true && a.store_status === "active" && a.store_expires_at && new Date(a.store_expires_at) > now) continue;
    const paid = a.paid_until && new Date(a.paid_until) > now;
    const end = paid ? a.paid_until : a.trial_ends_at;
    const kind = paid ? (Number(a.last_months) >= 6 ? "long" : "monthly") : "trial";
    // A new price is told as soon as the renewal is 30 days away (or at once for a shorter period), once per period.
    const change = paid ? await Billing.priceChange(pool, a.id, { now }) : null;
    if (change) {
      sent += await toManagers(pool, a.id, {
        url: "/app/usage#plan",
        dedupeKey: `price_change:${a.id}:${day(end)}`,
        title: (m) => L(m, `💳 سعر تجديد باقتك بيتغير من ${change.from} لـ ${change.to} ج.م.`, `💳 Your renewal price changes from ${change.from} to ${change.to} EGP.`),
        body: (m) => L(m, `الباقة الحالية بتخلص ${day(end)}.`, `Your current period ends on ${day(end)}.`),
        now
      });
    }
    const trialToday = kind === "trial" && day(end) === day(now);
    const due = trialToday ? { days: 0 } : Billing.reminderDue(kind, new Date(end) - now);
    if (!due) continue;
    const agency = await Billing.agencyRow(pool, a.id);
    if (agency.pending_plan_at) continue; // a payment is waiting: no reminders while we check it
    const left = (m) => (due.days === 0 ? L(m, "النهارده", "today") : due.days === 1 ? L(m, "فاضل يوم", "1 day left") : L(m, `فاضل ${due.days} أيام`, `${due.days} days left`));
    sent += await toManagers(pool, a.id, {
      url: null,
      dedupeKey: `plan_end:${a.id}:${day(end)}:${due.days}`,
      title: (m) =>
        paid
          ? L(m, `⏳ باقتك بتخلص ${day(end)} (${left(m)}).`, `⏳ Your plan ends on ${day(end)} (${left(m)}).`)
          : L(m, `⏳ التجربة المجانية بتخلص ${day(end)} (${left(m)}).`, `⏳ Your free trial ends on ${day(end)} (${left(m)}).`),
      body: (m) => L(m, "بياناتك محفوظة ومش بتتمسح أبداً.", "Your data is safe and never deleted."),
      now
    });
  }
  return { sent };
}

/** The agency's brokers who are not managers (and not data entry's lead work): they hear only when read-only starts, when blocked starts and when access is restored. */
async function toBrokers(pool, agencyId, { dedupeKey, title, now = new Date() }) {
  const { rows } = await pool.query(
    "SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) <> ALL($2::text[])",
    [agencyId, MANAGER_ROLES]
  );
  let n = 0;
  for (const b of rows) {
    await Notifications.notifyBroker(pool, b, { kind: "system_alert", dedupeKey, title: title(b), now });
    n++;
  }
  return n;
}

// Status copy is shared by web and mobile notifications.
function ladderText(id, kind, l, m) {
  const ro = day(l.graceEnd);
  const block = day(l.readonlyEnd);
  const graceDays = Math.round((l.graceEnd - l.end) / 86400000);
  const safe = (b) => L(b, "بياناتك محفوظة ومش بتتمسح، وتقدر تصدّرها.", "Your data is safe, never deleted, and you can export it.");
  switch (id) {
    case "grace":
      return L(m, `⏳ باقتك خلصت. عندك ${graceDays} أيام سماح لحد ${ro}: كل حاجة شغالة.`, `⏳ Your plan ended. You have ${graceDays} days of grace until ${ro}: everything still works.`);
    case "ro_eve":
      return L(m, `⏳ بكرة (${ro}) الحساب هيبقى للقراءة بس: مفيش إضافة ولا تعديل ولا ذكاء اصطناعي.`, `⏳ Tomorrow (${ro}) the account becomes read-only: no adding, editing or AI.`);
    case "ro_start":
      return L(m, `🔒 الحساب بقى للقراءة بس: تقدر تشوف وتبحث وتصدّر. هيتوقف يوم ${block}.`, `🔒 The account is now read-only: you can view, search and export. It stops on ${block}.`);
    case "ro_notice":
      return L(m, `🔒 التجربة خلصت والحساب بقى للقراءة بس لحد ${block}.`, `🔒 The trial ended and the account is read-only until ${block}.`);
    case "block_3":
      return L(m, `⛔ الحساب هيتوقف بعد 3 أيام (${block}).`, `⛔ The account stops in 3 days (${block}).`);
    case "block_1":
      return L(m, `⛔ آخر يوم: الحساب هيتوقف بكرة (${block}).`, `⛔ Last day: the account stops tomorrow (${block}).`);
    default:
      return L(m, `⛔ الحساب اتوقف. ${safe(m)}`, `⛔ Access to the account is paused. ${safe(m)}`);
  }
}

/**
 * Hourly: agencies past their period end hear the next step of the ladder (services/billing.js ladderNotices): owner and managers at
 * every step, brokers only when read-only starts and when blocked starts. Once per step and period end (the key carries the period end
 * and the grace end, so a grace the owner extended is announced again). A job that ran late sends only the tightest step due.
 */
async function remindLapsed(pool, { now = new Date() } = {}) {
  let sent = 0;
  for (const a of await Billing.lapsedForNotices(pool, { now })) {
    const due = Billing.ladderNoticeDue(a, now);
    if (!due) continue;
    const { notice, ladder: l } = due;
    const key = `plan_ladder:${a.id}:${day(l.end)}:${day(l.graceEnd)}:${notice.id}`;
    sent += await toManagers(pool, a.id, { dedupeKey: key, url: null, title: (m) => ladderText(notice.id, l.kind, l, m), body: (m) => L(m, "بياناتك محفوظة ومش بتتمسح أبداً.", "Your data is safe and never deleted."), now });
    if (notice.brokers) sent += await toBrokers(pool, a.id, { dedupeKey: key, title: (b) => ladderText(notice.id, l.kind, l, b), now });
  }
  return { sent };
}

/** Access is back after a payment in grace, read-only or blocked: owner, managers and brokers are told once per payment. */
async function restored(pool, { payment, agency }, { now = new Date() } = {}) {
  const until = agency.paid_until ? day(agency.paid_until) : "";
  const key = `plan_restored:${payment.id}`;
  const text = (b) => L(b, `✅ الباقة اتجدّدت: كل حاجة رجعت شغالة لحد ${until}.`, `✅ The plan is renewed: everything works again until ${until}.`);
  return (await toManagers(pool, payment.agency_id, { dedupeKey: key, title: text, now })) + (await toBrokers(pool, payment.agency_id, { dedupeKey: key, title: text, now }));
}

/**
 * Soft warning before the unit cap: when the agency's units (available, archived and sold) reach 85% of its plan's cap, and
 * again at 100%, the owner and managers hear once per level and plan. Plans with no unit cap are skipped.
 */
async function warnUnits(pool, { now = new Date() } = {}) {
  let sent = 0;
  const { rows } = await pool.query("SELECT id FROM agencies WHERE approval = 'approved'");
  for (const { id } of rows) {
    const st = await Billing.unitStatus(pool, id, { now });
    if (!st.level) continue;
    sent += await toManagers(pool, id, {
      url: null,
      dedupeKey: `units_warn:${st.plan.id}:${st.level}`,
      title: (m) =>
        st.level >= 100
          ? L(m, `📦 وصلت للحد الأقصى للوحدات: ${st.used} من ${st.limit}`, `📦 Unit limit reached: ${st.used} of ${st.limit}`)
          : L(m, `📦 الوحدات قربت تخلص: ${st.used} من ${st.limit} (${st.level}%)`, `📦 Units are almost full: ${st.used} of ${st.limit} (${st.level}%)`),
      body: (m) => L(m, "بتتحسب المتاحة والمؤرشفة والمباعة.", "Available, archived and sold units all count."),
      now
    });
  }
  return { sent };
}

/** The scheduler job entry (lib/jobs.js): hourly; the dedupe keys keep it to one notice per level and period end. */
const reminderJob = () => ({
  name: "plan_reminders",
  everyMs: 60 * 60 * 1000,
  run: async ({ pool, now }) => ({ counts: { upgrades_expired: await Billing.expireUpgrades(pool, { now }), ...(await remindEnding(pool, { now })), lapsed: (await remindLapsed(pool, { now })).sent, units: (await warnUnits(pool, { now })).sent } })
});

module.exports = { referralApproved, paymentReported, paymentCancelled, paymentRejected, creditRequestDecided, paymentKeyboard, paymentRequested, signupRequested, paymentConfirmed, remindEnding, remindLapsed, restored, ladderText, warnUnits, reminderJob };
