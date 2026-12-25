// services/helperCommands.js — Search Helper writes by client and broker NAME (codes optional). preview() only reads and
// returns a confirmPayload; execute() runs on confirm through the owning service with requestId = the helper action id,
// so a retry never writes or notifies twice. Client and broker are resolved separately; only an exact name or a code
// picks a target, anything fuzzy goes to a chooser. Delete and merge are refused upstream (assistantQuery).
"use strict";

const Stages = require("../domain/leadStages");
const { hidesAvatar } = require("../domain/avatars");
const Authz = require("../lib/authz");
const { normalize, closestNames, findMatchingBrokers, addCairoDaysYmd } = require("../domain/assistantRouter");
const LeadCommand = require("./leadCommand");
const Leads = require("./leads");
const Viewings = require("./viewings");

const UNIT_IN_TEXT = /(?:\s+(?:على|علي|في|لوحد[ةه]|للوحد[ةه]|الوحد[ةه]|وحد[ةه]|on|for|at|unit))*\s+#?(?!L-?\d)([A-Za-z]{2,5}-?\d{2,5})(?=\s|$)/i;
const KINDS = ["helper_call", "helper_followup_set", "helper_followup_done", "helper_viewing_set", "helper_viewing_move", "helper_viewing_done", "helper_viewing_cancel", "helper_assign", "helper_nudge"];
const DAY_MS = 86400000;
const DAYS = { today: 0, النهارده: 0, النهاردة: 0, انهارده: 0, اليوم: 0, tomorrow: 1, بكرة: 1, بكره: 1, بكرا: 1, "after tomorrow": 2, "بعد بكرة": 2, "بعد بكره": 2, "بعد بكرا": 2 };
// Weekday names (Egyptian and English): the first such day after today; the same weekday as today is ambiguous and is asked.
const WEEKDAYS = { sunday: 0, sun: 0, الأحد: 0, الاحد: 0, monday: 1, mon: 1, الاتنين: 1, الإتنين: 1, الاثنين: 1, tuesday: 2, tue: 2, التلات: 2, التلاتا: 2, الثلاثاء: 2, wednesday: 3, wed: 3, الأربع: 3, الاربع: 3, الأربعاء: 3, الاربعاء: 3, thursday: 4, thu: 4, الخميس: 4, friday: 5, fri: 5, الجمعه: 5, الجمعة: 5, saturday: 6, sat: 6, السبت: 6 };
const MONTHS = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12, يناير: 1, جانفي: 1, فبراير: 2, مارس: 3, أبريل: 4, ابريل: 4, إبريل: 4, مايو: 5, يونيو: 6, يوليو: 7, أغسطس: 8, اغسطس: 8, سبتمبر: 9, أكتوبر: 10, اكتوبر: 10, نوفمبر: 11, ديسمبر: 12, دسمبر: 12 };
const WORD = (keys) => keys.map((k) => k.replace(/\s+/g, "\\s+")).sort((a, b) => b.length - a.length).join("|");
// One day phrase at the end of a tail: a day word, a weekday (optionally "next" / "الجاي"), or "12 Dec" / "Dec 12" / "12 ديسمبر".
const DAY_PHRASE = `${WORD(Object.keys(DAYS))}|(?:next\\s+)?(?:${WORD(Object.keys(WEEKDAYS))})(?:\\s+(?:next|الجاي[ةه]))?|\\d{1,2}\\s+(?:${WORD(Object.keys(MONTHS))})|(?:${WORD(Object.keys(MONTHS))})\\s+\\d{1,2}`;
const TAIL = new RegExp(`^(.*?)\\s+(?:on\\s+|يوم\\s+)?(${DAY_PHRASE})(?:\\s+(?:at\\s+|الساعه\\s+|الساعة\\s+)?(.+))?$`, "i");

// Each rule: the wording, the command kind, and what the groups mean. Tail rules take "<client> <day> [at <time>]".
const RULES = [
  { re: /^(?:i\s+)?(?:called|call|log (?:a )?call (?:to|for|with))\s+(.+?),?\s+(?:(?:and|but)\s+)?((?:(?:he|she|they|got|nobody)\s+)?(?:no\s+one\s+answered|no\s+answer|did(?:n'?t|\s+not)\s+answer|answered|picked\s+up|didn'?t\s+pick\s+up))$/i, kind: "helper_call", client: 1, outcome: (m) => (/\b(?:no|not|nobody)\b|n't\b/i.test(m[2]) ? "no_answer" : "answered") },
  { re: /^(?:كلمت|اتصلت ب)\s+(.+?)\s+(?:بس\s+)?(?:و\s*)?(مردش|ماردش|ما ردش|مردتش|مرضيش(?: يرد)?|(?:مفيش|محدش)(?: حد)? رد(?: عليا)?)$/, kind: "helper_call", client: 1, outcome: () => "no_answer" },
  { re: /^(?:كلمت|اتصلت ب)\s+(.+?)\s+(?:و\s*)?(رد|ردّ|ورد|وردّ|اتكلمنا)$/, kind: "helper_call", client: 1, outcome: () => "answered" },
  // A plain call log, no outcome: contacted. The client is a short name (no digits), so "كلمت أحمد وعايز يعاين" stays with the AI reader.
  { re: /^(?:(?:سجل|سجلي)\s+مكالم[ةه]\s+(?:مع|ل|لـ)\s*|اتصلت\s+ب\s*)(\D+)$/, kind: "helper_call", client: 1, outcome: () => null },
  { re: /^log (?:a |the )?call (?:with|to|for)\s+(\D+)$/i, kind: "helper_call", client: 1, outcome: () => null },
  { re: /^(?:remind me to (?:call|follow up with)|schedule (?:a )?follow[- ]?up (?:for|with)|move (?:the )?follow[- ]?up (?:for|of))\s+(.+)$/i, kind: "helper_followup_set", tail: 1 },
  { re: /^(?:فكرني (?:اكلم|أكلم|اكلّم|أكلّم)|حط متابع[ةه]|خلي المتابع[ةه])\s+(?:لـ\s*|ل\s+)?(.+)$/, kind: "helper_followup_set", tail: 1 },
  { re: /^(?:schedule|book|set up) (?:a |the )?(?:viewing|showing) (?:for|with)\s+(.+)$/i, kind: "helper_viewing_set", tail: 1 },
  { re: /^(?:حدد|احجز|حجز|خلي|خلّي|سجل|حط) معاين[ةه]\s+(?:لـ\s*|ل\s+)?(.+)$/, kind: "helper_viewing_set", tail: 1 },
  { re: /^(?:reschedule|move) (?:a |the )?(?:viewing|showing) (?:for|with|of)\s+(.+)$/i, kind: "helper_viewing_move", tail: 1 },
  { re: /^(?:أجل|اجل|أجّل|غير|غيّر) (?:ال)?معاين[ةه]\s+(?:لـ\s*|ل\s+|بتاعت\s+)?(.+)$/, kind: "helper_viewing_move", tail: 1 },
  { re: /^mark (?:the )?(?:viewing|showing) (?:for|of)\s+(.+?)\s+(?:as )?(?:complete|completed|done)$/i, kind: "helper_viewing_done", client: 1 },
  { re: /^(?:ال)?معاين[ةه]\s+(?:بتاعت|بتاعة|لـ)\s*(.+?)\s+(?:تمت|خلصت)$/, kind: "helper_viewing_done", client: 1 },
  { re: /^cancel (?:the |a )?(?:viewing|showing) (?:for|of)\s+(.+)$/i, kind: "helper_viewing_cancel", client: 1 },
  { re: /^(?:الغي|الغى|الغِي)\s+(?:ال)?معاين[ةه]\s+(?:لـ\s*|ل\s+|بتاعت\s+|بتاعة\s+)?(.+)$/, kind: "helper_viewing_cancel", client: 1 },
  { re: /^(?:خلصت متابع[ةه]|خلص متابع[ةه])\s+(?:لـ\s*|ل\s+)?(.+)$/, kind: "helper_followup_done", client: 1 },
  { re: /^mark (?:the )?follow[- ]?up (?:for |of )?(.+?) (?:as )?done$/i, kind: "helper_followup_done", client: 1 },
  { re: /^(?:assign|reassign)\s+(.+?)\s+to\s+(.+)$/i, kind: "helper_assign", client: 1, broker: 2 },
  { re: /^move\s+(.+?)\s+to\s+(.+)$/i, kind: "helper_assign", client: 1, broker: 2 },
  { re: /^(?:عين|عيّن|عيِّن|حول|حوّل|انقل|أنقل|حرك|حرّك|حرِّك)\s+(.+?)\s+لـ?\s*(.+)$/, kind: "helper_assign", client: 1, broker: 2 },
  { re: /^(?:خلي|خلّي|انقل|أنقل)\s+(.+?)\s+(?:مع|عند)\s+(.+)$/, kind: "helper_assign", client: 1, broker: 2 },
  { re: /^nudge\s+(.+?)\s+(?:about|on|for)\s+(.+)$/i, kind: "helper_nudge", broker: 1, client: 2 },
  { re: /^(?:فكر|فكّر|نبه|نبّه)\s+(.+?)\s+تتابع\s+(.+)$/, kind: "helper_nudge", broker: 1, client: 2 },
  // Last on purpose: "<client> لـ<broker>" with no verb. preview() writes only when it is an exact, confirmable assign.
  { re: /^(.+?)\s+ل\s*(.+)$/, kind: "helper_assign", client: 1, broker: 2, verbless: true }
];

// Words of a unit search (type or sale/rent); a verbless "client ل broker" reading never contains them.
const UNIT_SEARCH_WORDS = /(?:^|\s)(?:شق[ةه]|فيلا|دوبلكس|وحد[ةه]|محل|مكتب|ارض|أرض|شاليه|للبيع|للايجار|للإيجار|ايجار|إيجار|apartment|villa|duplex|unit|flat|for\s+(?:sale|rent))(?=\s|$)/i;

const digits = (s) => s.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const PM_WORDS = ["pm", "مساء", "بالليل", "بليل", "العصر", "بعد الضهر", "بعد الظهر", "ظهرا", "ظهر", "الضهر", "الظهر", "ضهرا", "ضهر", "م"];
const AM_WORDS = ["am", "صباح", "صباحا", "الصبح", "ص"];
const NIGHT_WORDS = ["بالليل", "بليل"]; // "12 بالليل" is midnight, the start of the next day
const PERIOD = [...PM_WORDS, ...AM_WORDS].sort((a, b) => b.length - a.length).map((w) => w.replace(/\s+/g, "\\s+")).join("|");
// "3", "3:30", "3 العصر", "1 ظهرا", "3 م": hours, minutes and an optional period word; the rest of the text is the note.
const TIME_HEAD = new RegExp(`^(\\d{1,2})(?::(\\d{2}))?(?:\\s*(${PERIOD}))?(?=\\s|$)\\s*`, "i");

/** "3 العصر ملاحظة: عايز خصم" → { clock: "15:00", note: "عايز خصم" }. Null when the time is missing. With no am/pm word 1-7 is PM, 8-11 AM, 12 noon; an explicit word always wins. */
function timeOf(text) {
  const m = TIME_HEAD.exec(digits(String(text || "").trim()));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const period = (m[3] || "").toLowerCase();
  if (h > 23 || min > 59) return null;
  const nextDay = NIGHT_WORDS.includes(period) && h === 12;
  if (nextDay) h = 0;
  else if (PM_WORDS.includes(period) && h < 12) h += 12;
  else if (AM_WORDS.includes(period) && h === 12) h = 0;
  else if (!period) { if (h === 0) return null; if (h <= 7) h += 12; } // no am/pm word: 1-7 is afternoon, 8-11 morning, 12 noon (Egyptian working hours)
  const note = m.input.slice(m[0].length).replace(/^(?:(?:و|and|ملاحظ[ةه]|note)\s*[:：\-–]?\s*|[:：\-–]\s*)/i, "").trim();
  return { clock: `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`, note: note || null, nextDay };
}

/** "بكرة" | "Friday" | "12 Dec" → { ymd } | { ask: "day" | "past" | "weekday" } (Cairo dates). Never guesses: unknown, past or same-weekday asks. */
function dayOf(phrase, now) {
  const p = String(phrase || "").trim().toLowerCase().replace(/\s+/g, " ");
  const today = Stages.cairoDay(now);
  const shift = (n) => addCairoDaysYmd(today, n); // calendar days, so the clock change never moves the date
  if (Object.hasOwn(DAYS, p)) return { ymd: shift(DAYS[p]) };
  const md = /^(\d{1,2})\s+(\S+)$/.exec(p) || /^(\S+)\s+(\d{1,2})$/.exec(p);
  if (md) {
    const [dd, mm] = /^\d/.test(md[1]) ? [md[1], md[2]] : [md[2], md[1]];
    const month = MONTHS[mm];
    if (!month) return { ask: "day" };
    const year = today.slice(0, 4);
    const ymd = `${year}-${String(month).padStart(2, "0")}-${String(Number(dd)).padStart(2, "0")}`;
    if (new Date(`${ymd}T00:00:00Z`).getUTCDate() !== Number(dd)) return { ask: "day" };
    if (ymd >= today) return { ymd };
    // Already passed this year: a date within the next 6 months (3 Jan typed in December) means next year; a recent one is asked.
    const next = `${Number(year) + 1}${ymd.slice(4)}`;
    return new Date(`${next}T00:00:00Z`) - new Date(`${today}T00:00:00Z`) <= 180 * DAY_MS && new Date(`${next}T00:00:00Z`).getUTCDate() === Number(dd) ? { ymd: next } : { ask: "past" };
  }
  const weekday = p.replace(/^next\s+/, "").replace(/\s+(?:next|الجاي[ةه])$/, "");
  if (!Object.hasOwn(WEEKDAYS, weekday)) return { ask: "day" };
  const [y, m, d] = today.split("-").map(Number);
  const delta = (WEEKDAYS[weekday] - new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 7) % 7;
  return delta ? { ymd: shift(delta) } : { ask: "weekday" };
}

/** → { at: Date, note } | { ask: "day" | "time" | "past" | "weekday" }. Day words are Cairo days; the clock is Cairo local. */
function whenOf(tail, now) {
  const m = TAIL.exec(String(tail || "").trim());
  if (!m) return { ask: "day" };
  let day = dayOf(m[2], now);
  const time = timeOf(m[3]);
  if (day.ask === "weekday" && time && Stages.fromCairoLocal(`${Stages.cairoDay(now)}T${time.clock}`) <= now) day = { ymd: addCairoDaysYmd(Stages.cairoDay(now), 7) };
  if (day.ask) return { ask: day.ask };
  if (!time) return { ask: "time" };
  return { at: Stages.fromCairoLocal(`${time.nextDay ? addCairoDaysYmd(day.ymd, 1) : day.ymd}T${time.clock}`), note: time.note };
}

/** A tail rule's client text is the part before the day word. */
function clientOfTail(tail) {
  const m = TAIL.exec(String(tail || "").trim());
  return m ? m[1].trim() : String(tail || "").trim();
}

/** → { kind, client, broker?, outcome?, when? } | null (not a write this module handles). */
function readHelper(text, now) {
  // Arabic-Indic digits become ASCII; tatweel and harakat are dropped so «بـ» and «ردّ» match the rules.
  const s = digits(String(text || "").trim().replace(/[ـً-ْ]/g, "").replace(/[.!؟?]+$/, "").trim());
  for (const rule of RULES) {
    const m = rule.re.exec(s);
    if (!m) continue;
    // "شقة للبيع في التجمع" is a unit search, not "<client> ل<broker>": no lead lookup for it.
    if (rule.verbless && (s.split(/\s+/).length > 7 || UNIT_SEARCH_WORDS.test(s))) return null;
    if (rule.kind === "helper_assign" && /^(?:move|[اأ]نقل|خلّ?ي|حوّ?ل)\s/i.test(s) && LeadCommand.readCommand(s)?.stage) return null;
    const out = { kind: rule.kind, client: rule.tail ? clientOfTail(m[rule.tail]) : m[rule.client] || "" };
    if (rule.tail) out.when = whenOf(m[rule.tail], now);
    if (rule.broker) {
      out.broker = m[rule.broker].trim();
      // The ل may belong to the name (ليلى, لبنى): keep the word whole as a second reading; the broker list decides.
      if (/[ء-ي]/.test(s) && s.endsWith(`ل${out.broker}`)) out.brokerWithL = `ل${out.broker}`;
    }
    if (rule.outcome) out.outcome = rule.outcome(m);
    if (rule.verbless) out.verbless = true;
    if (!out.client.trim() || (out.broker !== undefined && !out.broker)) return null;
    return out;
  }
  return null;
}

/** "<leadId>" or "<leadId>|helper-broker:<brokerId>" → the picks this turn carries. */
function picksOf(selection) {
  const parts = String(selection || "").split("|");
  const broker = parts.find((p) => p.startsWith("helper-broker:"))?.slice("helper-broker:".length) || null;
  return { client: parts[0] && !parts[0].startsWith("helper-") ? parts[0] : null, broker };
}

/** Client rights and the lead's current state. One exact match, or a code, picks; anything else is a chooser. */
async function resolveClient(pool, actor, text, pickedId, en) {
  const reply = (headline, extra = {}) => ({ intent: "lead_command", headline, cards: [], aiUsed: false, ...extra });
  const target = text.replace(/^(?:the\s+)?(?:lead|client|(?:ال)?(?:عميل|ليد))\s+/i, "");
  const candidates = (raw, name) => LeadCommand.candidatesFor(pool, actor, raw, name, { details: true, closed: true });
  let found = await candidates(text, target);
  if (!found.length) {
    // Nobody by that name: offer the closest of the asker's own visible clients. Never picked without a tap.
    const near = closestNames(await Leads.visibleNames(pool, actor), target);
    found = (await Promise.all(near.map((n) => candidates(`L-${n.ref}`, `L-${n.ref}`)))).flat();
  }
  const hit = pickedId && found.find((c) => c.id === pickedId);
  if (hit) return { lead: hit };
  if (!found.length) return { reply: reply(en ? "No matching client is available for this update." : "ملقيناش عميل مطابق.") };
  const exact = found.length === 1 && (normalize(found[0].name) === normalize(target) || /^L-\d+$/i.test(target));
  if (exact) return { lead: found[0] };
  return {
    reply: reply(en ? "Which client do you mean?" : "تقصد أنهي عميل؟", {
      awaitingSelection: true,
      // Plain lead ids, as the existing chooser: helperActions re-checks every choice id as a lead on replay.
      choices: found.map((c) => ({ id: c.id, label: `${c.name} · ${Stages.stageLabel(c.stage, en ? "en" : "ar")} · ${c.ref}` }))
    })
  };
}

/** Brokers the actor may name: all of the agency for managers, self and own team for team leads. Exact name picks; similar names are a chooser. */
async function resolveBroker(pool, actor, text, pickedId, en, clientPart, nameWithL = null) {
  // Not "lead_command": its choice ids are re-checked as leads on replay, and a broker id is not a lead.
  const reply = (headline, extra = {}) => ({ intent: "helper_broker_choice", headline, cards: [], aiUsed: false, ...extra });
  const { rows } = await pool.query("SELECT id, name, role, team_lead_id, avatar_path FROM brokers WHERE agency_id = $1 AND is_active", [actor.agency_id]);
  const visible = Authz.isManager(actor) ? rows : rows.filter((b) => b.id === actor.id || b.team_lead_id === actor.id);
  const picked = pickedId && visible.find((b) => b.id === pickedId);
  if (picked) return { broker: picked, rows };
  if (nameWithL) {
    const whole = findMatchingBrokers(visible, nameWithL);
    if (whole.length === 1 && normalize(whole[0].name) === normalize(nameWithL)) text = nameWithL;
  }
  let similar = findMatchingBrokers(visible, text);
  if (similar.length === 1) return { broker: similar[0], rows };
  if (!similar.length) similar = closestNames(visible, text); // shown as buttons, never picked for them
  if (!similar.length) return { reply: reply(en ? "No matching broker is available." : "ملقيناش بروكر مطابق.") };
  return {
    reply: reply(en ? "Which broker do you mean?" : "تقصد أنهي بروكر؟", {
      awaitingSelection: true,
      choices: similar.map((b) => ({ id: `${clientPart}|helper-broker:${b.id}`,
        label: [b.name, (() => { const tl = rows.find((team) => team.id === b.team_lead_id)?.name; return tl ? (en ? `Team ${tl}` : `فريق ${tl}`) : b.role; })()].join(" · "),
        role: b.role, avatarUrl: b.avatar_path && !hidesAvatar(b.role) ? require("../lib/supabase").photoUrl(b.avatar_path) : null }))
    })
  };
}

/** The preview for one of the helper's writes, or null when the text is not one of them. Writes nothing. */
async function preview(pool, actor, text, { en, selection = null, now = new Date() } = {}) {
  let cmd = readHelper(text, now);
  if (!cmd) return null;
  // A unit code in a booking belongs to the showing, not to the client's name or a note.
  const coded = cmd.kind === "helper_viewing_set" ? UNIT_IN_TEXT.exec(digits(String(text))) : null;
  if (coded) {
    const unit = await require("../lib/listingStore").findByCode(pool, actor.agency_id, coded[1]);
    if (!unit) return { intent: "lead_command", headline: en ? `No unit with code ${coded[1]}.` : `مفيش وحدة بالكود ${coded[1]}.`, cards: [], aiUsed: false };
    cmd = readHelper(digits(String(text)).replace(coded[0], ""), now);
    if (!cmd) return null;
    cmd.unit = { id: unit.id, code: unit.code };
  }
  const out = await previewOf(pool, actor, cmd, { en, selection, now });
  // A verbless "<client> لـ<broker>" is only taken when it is a full, exact write to confirm; anything else goes to the other readers.
  return cmd.verbless && !out?.confirmPayload ? null : out;
}

async function previewOf(pool, actor, cmd, { en, selection, now }) {
  const reply = (headline, extra = {}) => ({ intent: "lead_command", headline, cards: [], aiUsed: false, ...extra });
  const lang = en ? "en" : "ar";
  if (cmd.kind === "helper_assign" && /\s(?:and|و)\s|[,،]/i.test(cmd.client)) {
    return reply(en ? "Send one client at a time to assign by name." : "عشان تنقل بالاسم، ابعت اسم عميل واحد كل مرة.");
  }
  const schedulable = ["helper_followup_set", "helper_viewing_set", "helper_viewing_move"].includes(cmd.kind);
  let askText = null;
  if (cmd.when && cmd.when.ask) {
    // The example is a day that can still be booked.
    const example = (days) => new Intl.DateTimeFormat(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "UTC", day: "numeric", month: en ? "short" : "long" })
      .format(new Date(`${addCairoDaysYmd(Stages.cairoDay(now), days)}T12:00:00Z`));
    const ask = {
      day: en ? "Today or tomorrow?" : "النهارده ولا بكرة؟",
      time: en ? "What time? For example 3 pm." : "الساعة كام؟ مثلاً 3 العصر.",
      past: en ? `That day has passed. Give an upcoming day, for example ${example(1)}.` : `اليوم ده عدّى. قولي يوم جاي، مثلاً ${example(1)}.`,
      weekday: en ? `Today or next week? Give the date, for example ${example(7)}.` : `النهارده ولا الأسبوع الجاي؟ قولي التاريخ، مثلاً ${example(7)}.`
    };
    askText = ask[cmd.when.ask];
    if (!schedulable) return reply(askText);
  }
  if ((cmd.kind === "helper_assign" || cmd.kind === "helper_nudge") && !Authz.isManager(actor) && !Authz.isTeamLead(actor)) {
    return reply(en ? "Only a manager or team lead can do this." : "ده للمدير أو قائد الفريق بس.");
  }
  const picks = picksOf(selection);
  const client = await resolveClient(pool, actor, cmd.client, picks.client, en);
  // With the day or time still missing, an unsure client is not asked about yet: the time question comes first.
  if (client.reply) return askText ? reply(askText) : client.reply;
  const lead = client.lead;
  // Day or time missing: ask, and offer the client's day-and-slot picker instead of retyping.
  if (askText) {
    return reply(askText, { links: [{ screen: "Lead", label: en ? "Pick a day and time" : "اختار اليوم والميعاد",
      params: { ref: `L-${String(lead.ref).replace(/^L-/i, "").padStart(4, "0")}`, schedule: cmd.kind === "helper_followup_set" ? "call" : "viewing" } }] });
  }
  const name = lead.name ? `${lead.name} (${lead.ref})` : lead.ref; // the number says which namesake will change
  const st = lead; // visibility-checked by candidatesFor (details: assignee and follow-up status)
  // The confirm card's own lines: what will change, and buttons named for the action.
  const t = (ar, english) => (en ? english : ar);
  const send = (headline, payload, card) => reply(headline, {
    preview: { kind: payload.kind, name: lead.name || lead.ref, ...(lead.name && { ref: lead.ref }), ...card }, confirmPayload: payload });
  const base = { leadId: lead.id, expectedVersion: lead.version };
  const when = (date) => Viewings.whenLabel(date, lang).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const stageName = (stage) => Stages.stageLabel(stage, lang);
  const row = (label, value) => ({ label, value });
  const move = (from, to) => `${from} ${en ? "→" : "←"} ${to}`;
  const card = (title, confirm, done, rows = []) => ({ title, confirm, done, rows });
  const at_ = (date) => row(t("الميعاد", "When"), when(date));

  if (cmd.kind === "helper_call") {
    const label = !cmd.outcome ? (en ? "call logged" : "مكالمة") : cmd.outcome === "answered" ? (en ? "answered" : "رد") : (en ? "no answer" : "مردش");
    const missed = cmd.outcome === "no_answer";
    const rows = cmd.outcome ? [row(t("النتيجة", "Result"), label)] : [];
    if (lead.stage === "new") rows.push(row(t("المرحلة", "Stage"), missed ? `${stageName("new")} ${t("(زي ما هي)", "(unchanged)")}` : move(stageName("new"), stageName("contacted"))));
    return send(`${name} · ${label}`, { kind: cmd.kind, ...base, outcome: cmd.outcome }, {
      ...card(t("تسجيل مكالمة", "Log a call"), t("سجّل المكالمة", "Log the call"), t("اتسجلت المكالمة", "Call logged"), rows),
      ...(missed && { next: { label: t("فكرني أكلمه بكرة", "Remind me tomorrow"), q: t(`فكرني أكلم ${lead.ref} بكرة الساعة 11 الصبح`, `remind me to call ${lead.ref} tomorrow at 11 am`) } })
    });
  }
  if (cmd.kind === "helper_followup_set" || cmd.kind === "helper_viewing_set" || cmd.kind === "helper_viewing_move") {
    const at = cmd.when.at;
    if (!at || at <= now) return reply(en ? "That time has passed. Pick a time ahead." : "الوقت ده عدّى. اختار وقت جاي.");
    if (cmd.when.note && cmd.kind !== "helper_followup_set") {
      return reply(en ? "Put the note on the client card, not on the showing." : "الملاحظة احطها في كارت العميل، مش في المعاينة.");
    }
    if (cmd.kind === "helper_viewing_move") {
      const { rows: [old] } = await pool.query(
        "SELECT id, starts_at, listing_id, place FROM viewings WHERE agency_id=$1 AND lead_id=$2 AND status=ANY($3) ORDER BY starts_at DESC LIMIT 1",
        [actor.agency_id, lead.id, Viewings.OPEN]
      );
      if (!old) return reply(en ? `${name} has no open showing.` : `${name} مفيش عليه معاينة مفتوحة.`);
      return send(`${name} · ${move(when(old.starts_at), when(at))}`,
        { kind: cmd.kind, ...base, at: at.toISOString(), listingId: old.listing_id, place: old.place },
        card(t("تأجيل معاينة", "Move the showing"), t("أجّل المعاينة", "Move the showing"), t("المعاينة اتأجلت", "Showing moved"),
          [row(t("من", "From"), when(old.starts_at)), row(t("إلى", "To"), when(at))]));
    }
    const showing = cmd.kind === "helper_viewing_set";
    return send(`${name} · ${when(at)}`, { kind: cmd.kind, ...base, at: at.toISOString(), note: cmd.when.note || null, ...(cmd.unit && { listingId: cmd.unit.id }) },
      showing ? card(t("حجز معاينة", "Book a showing"), t("احجز المعاينة", "Book the showing"), t("المعاينة اتحجزت", "Showing booked"), [at_(at), ...(cmd.unit ? [row(t("الوحدة", "Unit"), cmd.unit.code)] : [])])
        : card(t("تذكير بمكالمة", "Call reminder"), t("احفظ التذكير", "Save the reminder"), t("اتحفظ التذكير", "Reminder saved"),
          [at_(at), ...(cmd.when.note ? [row(t("ملاحظة", "Note"), cmd.when.note)] : [])]));
  }
  if (cmd.kind === "helper_followup_done") {
    if (st.follow_up_status !== "open") return reply(en ? `${name} has no open follow-up.` : `${name} مفيش عليه متابعة مفتوحة.`);
    return send(`${name} · ${en ? "follow-up done" : "خلصت المتابعة"}`, { kind: cmd.kind, ...base },
      card(t("قفل المتابعة", "Close the follow-up"), t("اقفل المتابعة", "Close it"), t("المتابعة اتقفلت", "Follow-up closed")));
  }
  if (cmd.kind === "helper_viewing_done") {
    if (st.follow_up_status !== "open" || st.follow_up_kind !== "viewing") {
      return reply(en ? `${name} has no open showing follow-up to complete.` : `${name} مفيش عليه متابعة معاينة مفتوحة.`);
    }
    return send(`${name} · ${en ? "Mark showing complete" : "سجّل إن المعاينة تمت"}`, { kind: cmd.kind, ...base },
      card(t("المعاينة تمت", "Showing done"), t("سجّل المعاينة", "Record the showing"), t("اتسجلت المعاينة", "Showing recorded")));
  }
  if (cmd.kind === "helper_viewing_cancel") {
    const { rows: [v] } = await pool.query(
      "SELECT id, starts_at FROM viewings WHERE agency_id = $1 AND lead_id = $2 AND status = ANY($3) ORDER BY starts_at DESC LIMIT 1",
      [actor.agency_id, lead.id, Viewings.OPEN]
    );
    if (!v) return reply(en ? `${name} has no open showing.` : `${name} مفيش عليه معاينة مفتوحة.`);
    return send(`${name} · ${when(v.starts_at)}`, { kind: cmd.kind, leadId: lead.id, expectedVersion: lead.version, viewingId: v.id },
      card(t("إلغاء معاينة", "Cancel the showing"), t("الغي المعاينة", "Cancel the showing"), t("المعاينة اتلغت", "Showing cancelled"), [at_(v.starts_at)]));
  }
  // Assign and nudge name a broker too; the client part is carried into the broker chooser.
  const clientPart = lead.id;
  const b = await resolveBroker(pool, actor, cmd.broker, picks.broker, en, clientPart, cmd.brokerWithL);
  if (b.reply) return b.reply;
  const target = b.broker;
  if (cmd.kind === "helper_nudge") {
    if (target.id === actor.id) return reply(en ? "That is you: there is no one else to ask." : "ده انت، مفيش حد تاني تطلب منه تحديث.");
    if (st.assigned_broker_id !== target.id) {
      const holder = b.rows.find((r) => r.id === st.assigned_broker_id)?.name;
      return reply(en ? `${name} is not with ${target.name}${holder ? `; ${holder} has them` : ""}.` : `${name} مش مع ${target.name}${holder ? `، ده مع ${holder}` : ""}.`);
    }
    return send(`${target.name} · ${name}`, { kind: cmd.kind, leadId: lead.id },
      card(t("تذكير بروكر", "Remind a broker"), t("ابعت التذكير", "Send the reminder"), t("التذكير اتبعت", "Reminder sent"), [row(t("البروكر", "Broker"), target.name)]));
  }
  if (st.assigned_broker_id === target.id) return reply(en ? `${name} is already with ${target.name}.` : `${name} معاه ${target.name} أصلاً.`);
  const old = b.rows.find((r) => r.id === st.assigned_broker_id)?.name || (en ? "unassigned" : "من غير بروكر");
  return send(`${name} · ${old} → ${target.name}`, { kind: "helper_assign", ...base, brokerId: target.id },
    card(t("نقل العميل", "Move the client"), t("حوّل العميل", "Move the client"), t("العميل اتحوّل", "Client moved"), [row(t("من", "From"), old), row(t("إلى", "To"), target.name)]));
}

/** Runs one confirmed write through its owning service. requestId = the helper action id: a retry writes nothing. */
async function execute(pool, actor, cp, actionId) {
  const requestId = actionId;
  switch (cp.kind) {
    case "helper_call":
      return Leads.markContacted(pool, actor, cp.leadId, { outcome: cp.outcome, version: cp.expectedVersion, requestId });
    case "helper_followup_set":
      return Leads.setFollowUp(pool, actor, cp.leadId, { at: new Date(cp.at), note: cp.note || null, version: cp.expectedVersion, requestId });
    case "helper_followup_done":
    case "helper_viewing_done":
      return Leads.completeFollowUp(pool, actor, cp.leadId, { version: cp.expectedVersion, requestId });
    case "helper_viewing_set":
      return Viewings.schedule(pool, actor, cp.leadId, { at: new Date(cp.at), listing: cp.listingId ? { id: cp.listingId, agency_id: actor.agency_id } : null, version: cp.expectedVersion, requestId });
    case "helper_viewing_move":
      return Viewings.schedule(pool, actor, cp.leadId, { at: new Date(cp.at),
        listing: cp.listingId ? { id: cp.listingId, agency_id: actor.agency_id } : null,
        place: cp.place, version: cp.expectedVersion, requestId });
    case "helper_viewing_cancel":
      return Viewings.cancel(pool, actor, cp.viewingId, { version: cp.expectedVersion, requestId });
    case "helper_assign":
      return Leads.assignLead(pool, actor, cp.leadId, cp.brokerId, { version: cp.expectedVersion, requestId });
    case "helper_nudge":
      return Leads.nudgeLead(pool, actor, cp.leadId, { requestId });
    default:
      return { error: "unsupported_command" };
  }
}

module.exports = { KINDS, readHelper, preview, execute, picksOf };
