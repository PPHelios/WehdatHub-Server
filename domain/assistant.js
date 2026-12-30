// domain/assistant.js — The assistant's rules (Release B, C10 + N1), pure: the "ask" command, which parts of the
// agency's data a question needs (projects named in it, the broker's clients, follow-ups, units), the grounded prompt
// (answer only from the data given, with its date; otherwise say it is not in our data), reading the answer, and the
// label every web answer carries. Nothing here guesses: data the question did not need is simply not sent.
"use strict";

const { normalizeSearch } = require("./searchText");
const { fuzzyMatch } = require("./projectNames");

const MAX_QUESTION = 500;
const ASK = /^(?:اسأل|إسأل|اسال|سؤال|سوال|يا مساعد|ask|question)\s*[:：\-,،]?\s+(.+)$/is;
const CLIENT_WORDS = /(عميل|عملا|عملائ|زبون|زباين|كلاينت|ليد|client|lead|customer|بيدور|عايز|طالب|طلب)/i;
const FOLLOW_WORDS = /(متابع|معاين|النهارد|انهارد|بكر|النهاردة|مواعيد|ميعاد|المطلوب مني|ورايا|اعمل ايه|today|tomorrow|due|follow|viewing|task)/i;
const UNIT_WORDS = /(وحد|شق|فيل|دوبلكس|تاون|توين|شاليه|بنتهاوس|استوديو|محل|مكتب|متاح|عندنا|unit|apartment|villa|duplex|townhouse|chalet|penthouse|studio|available|listing)/i;

const NOT_FOUND = {
  ar: "مش موجود في بياناتنا.",
  en: "That's not in our data."
};

/** "اسأل امتى استلام بادية؟" → the question | null. */
function matchAsk(text) {
  const m = String(text || "").trim().match(ASK);
  return m ? m[1].trim().slice(0, MAX_QUESTION) : null;
}

const langOf = (q) => (/[؀-ۿ]/.test(q) ? "ar" : "en");

/** Words of a name worth matching (2+ letters, normalized). */
const tokens = (s) => normalizeSearch(s).split(/\s+/).filter((w) => w.length >= 3);

/**
 * Projects whose name (Arabic or English) or developer appears in the question. When none does, spelling variants and
 * partial names (domain/projectNames.js): "جزيل ريزيدنس" finds "جزيل ريزدنس".
 */
function matchProjects(question, projects) {
  const q = ` ${normalizeSearch(question)} `;
  const exact = projects.filter((p) => [p.name, p.name_en].filter(Boolean).some((n) => {
    const t = normalizeSearch(n).trim();
    return t.length >= 3 && q.includes(t);
  }) || (p.developer_name && tokens(p.developer_name).some((w) => q.includes(` ${w} `))));
  return exact.length ? exact : fuzzyMatch(question, projects);
}

/** Leads whose name appears in the question. */
function matchLeads(question, leads) {
  const q = ` ${normalizeSearch(question)} `;
  return leads.filter((l) => l.name && tokens(l.name).some((w) => q.includes(` ${w} `) || q.includes(` ${w}`)));
}

/** What the question needs besides named projects: { clients, followups, units }. */
function scopesOf(question) {
  const q = normalizeSearch(question);
  return { clients: CLIENT_WORDS.test(q), followups: FOLLOW_WORDS.test(q), units: UNIT_WORDS.test(q) };
}

/** The grounded prompt. blocks = [{ title, as_of, text }]. */
function prompt(question, blocks, { lang, today, solo = false }) {
  const data = blocks.length ? blocks.map((b) => `### ${b.title}${b.as_of ? ` (data as of ${b.as_of})` : ""}\n${b.text}`).join("\n\n") : "(no data)";
  const persona = solo
    ? "You are the personal assistant of an independent solo Egyptian real-estate broker. Today is " + today + ".\nAnswer the broker's question using ONLY the DATA below, which is their own records. Speak directly to them in singular phrasing (never say \"our agency\", \"we have\", \"team\", or list \"assigned employee\" / \"الموظف المسؤول\")."
    : "You are the assistant of an Egyptian real-estate agency. Today is " + today + ".\nAnswer the broker's question using ONLY the DATA below, which is the agency's own records.";
  return `${persona}
Rules:
- Never assume or use outside knowledge. You may calculate from numbers in the DATA (down payment, monthly installment, totals) and say it is a calculation.
- If the DATA gives two different values for the same fact, show both, each with its date; never pick one silently.
- Offers written in project notes ARE the agency's data. If any offer in the DATA fits the question, open with those offers and never say "not in our data" or that nothing exists; say "not in our data" only when no offer or record fits at all.
- If a fact comes only from a project's "Agency notes" or "Offers written in project notes", end the answer with one line saying it is from notes and should be checked before quoting.
- Never assume or use outside knowledge. If the DATA does not contain the answer, set "found": false and write only: "${NOT_FOUND[lang]}" plus, if useful, what related information the DATA does have.
- Do not write the data dates in the answer: the app shows each data block's date under the answer by itself.
- Keep it short and ready to forward to a client when the question is about a project or unit; never include internal notes, developer contacts or commissions in client-ready text unless the broker asks about them directly.
- Format it for a chat message, plain text only (no Markdown, no asterisks, no tables): open with the direct answer in one short line; then, when there are several facts, put each on its own line starting with "• " and a fitting emoji or label (for example "• 📍 New Cairo"); leave a blank line between groups. One fact per line, no long paragraphs.
- Reply in ${lang === "en" ? "English" : "Egyptian Arabic"}.
Return JSON only: {"answer":"...","found":true|false}

DATA:
${data}

QUESTION: ${question}`;
}

/** The model's text → { answer, found } (unreadable answers count as not found). */
function parseAnswer(text, lang = "ar") {
  try {
    const d = JSON.parse(String(text || "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
    const answer = String(d.answer || "").trim().slice(0, 2000);
    if (!answer) return { answer: NOT_FOUND[lang], found: false };
    return { answer, found: d.found !== false };
  } catch {
    return { answer: NOT_FOUND[lang], found: false };
  }
}

module.exports = { MAX_QUESTION, NOT_FOUND, matchAsk, langOf, matchProjects, matchLeads, scopesOf, prompt, parseAnswer };
