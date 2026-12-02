// tests/qa/assistant-golden.test.js — §4.5 A1..A17 Ask/Assistant question matrix across roles (no AI cost).
"use strict";

const { FIXED_NOW, bootGolden } = require("./_goldenHarness");
const AssistantQuery = require("../../services/assistantQuery");

jest.setTimeout(90000);

let ctx;
beforeAll(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
});
afterAll(async () => {
  if (ctx) await ctx.close();
});

const QUESTIONS = [
  ["A1", "العملاء اللي محدش ماسكهم"],
  ["A2", "مين اتأخر في المتابعة"],
  ["A3", "عملاء مستنيين أكتر من ساعة"],
  ["A4", "معاينات النهارده"],
  ["A5", "معاينات بكرة"],
  ["A6", "عملاء جداد النهارده"],
  ["A7", "احصائيات منى"],
  ["A8", "فريق أحمد"],
  ["A9", "صفقات الأسبوع ده"],
  ["A10", "صفقات النهارده"],
  ["A11", "عمولة الأسبوع ده"],
  ["A12", "صفقات الشهر ده"],
  ["A13", "عمولة نوفمبر"],
  ["A14", "صفقات من 1 لـ 15 الشهر ده"],
  ["A15", "ربح الشركة الشهر ده"],
  ["A16", "وحدات من غير صور"],
  ["A17", "وحدات محتاجة تأكيد"],
  ["C1", "أداء آخر 3 شهور", true],
  ["C2", "ترتيب البروكرز الشهر ده", true],
  ["C3", "مصادر الليدز الشهر ده", true],
  ["C4", "أسباب خسارة الليدز", true],
  ["Q16", "قارن GH-A1 و GH-A12", true],
  ["Q18", "متوسط سعر المتر في هايد بارك", true],
  ["Q19", "كام وحدة متاحة في التجمع", true],
];

test("§4.5 Ask matrix A1..A17 + chart-usage audit runs deterministically across O, M, TL1, B1, DE", async () => {
  const fs = require("fs");
  const path = require("path");
  const roles = ["O", "M", "TL1", "B1", "DE"];
  const report = [];
  const csv = ["qid,role,route,intent,card_kind,has_report,chart_candidate,missed_chart"];
  const CHART_CANDIDATES = new Set(["A2", "A7", "A8", "A9", "A11", "A12", "A13", "A14", "A15", "C1", "C2", "C3", "C4", "Q16", "Q18", "Q19"]);
  for (const [qid, q] of QUESTIONS) {
    for (const rk of roles) {
      const actor = ctx.seeded.actors[rk];
      const out = await AssistantQuery.query(ctx.h.pool, {
        AI: require("../harness/fake-ai"),
        actor,
        agency: null,
        text: q,
        mode: "auto",
        lang: "ar",
      });
      expect(out).toBeTruthy();
      expect(out.error).toBeUndefined();
      const kinds = Array.isArray(out.cards) ? out.cards.map((c) => c.kind).filter(Boolean) : [];
      const cardKind = kinds.join('+') || (out.units?.length ? 'units' : 'text_only');
      const hasReport = Boolean(out.report);
      const isCandidate = CHART_CANDIDATES.has(qid) && rk === 'O';
      const hasChart = kinds.some((k) => ['bar_breakdown', 'share', 'trend', 'compare', 'price_range'].includes(k)) || hasReport;
      const missed = isCandidate && !hasChart && out.intent !== "clarify";
      csv.push(`${qid},${rk},${out.route || ""},${out.intent || ""},${cardKind},${hasReport},${isCandidate},${missed}`);
      report.push({ qid, role: rk, intent: out.intent, cardKind });
    }
  }
  const outPath = path.resolve(__dirname, "..", "..", "..", "qa", "results", "phase5-charts.csv");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, csv.join("\n"));
  expect(report.length).toBe(QUESTIONS.length * roles.length);
});
