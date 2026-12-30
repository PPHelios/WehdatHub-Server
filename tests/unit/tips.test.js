"use strict";

const Tips = require("../../domain/tips");
const Checklist = require("../../domain/checklist");

describe("domain/tips", () => {
  test("hides tips while checklist is open or paused", () => {
    expect(Tips.buildTips({ kind: "solo", checklistOpen: true, ready: {} }, "ar").open).toBe(false);
    expect(Tips.buildTips({ kind: "solo", checklistOpen: false, state: { paused: true } }, "ar").open).toBe(false);
  });

  test("applies user wording edits and role/ready gating", () => {
    const solo = Tips.buildTips({ kind: "solo", ready: { has_unit: false, no_logo: true } }, "ar");
    const ids = solo.items.map((i) => i.id);
    expect(ids).toContain("import_excel_wa");
    expect(ids).toContain("safe_data_edits");
    expect(ids).toContain("agency_logo");
    expect(ids).not.toContain("unit_link_flyer");
    expect(ids).not.toContain("ask_manager");
    expect(ids).not.toContain("vip_owners");

    const safe = solo.items.find((i) => i.id === "safe_data_edits");
    expect(safe.title).toBe("تعديل البيانات بأمان");
    expect(safe.body).not.toMatch(/ذكاء|AI/i);

    const voice = solo.items.find((i) => i.id === "voice_search_add");
    expect(voice.body).not.toMatch(/واتساب|WhatsApp/i);

    const de = Tips.buildTips({ kind: "data_entry", ready: { has_unit: true } }, "ar");
    expect(de.items.map((i) => i.id)).toContain("owner_confirm");
    expect(de.items.map((i) => i.id)).toContain("import_excel_wa");
  });

  test("deep-links unit_link_flyer directly to share highlight when unit exists", () => {
    const broker = Tips.buildTips({ kind: "broker", ready: { has_unit: true }, firstUnitCode: "NH-V12" }, "en");
    const share = broker.items.find((i) => i.id === "unit_link_flyer");
    expect(share.href).toBe("/app/units/NH-V12?highlight=share");
    expect(share.unitCode).toBe("NH-V12");
  });

  test("got_it retires a tip; 3 consecutive dismissals auto-pause; reopen resets", () => {
    let r = Tips.applyTipAction({}, "got_it", "safe_data_edits", "2026-12-29");
    expect(r.next.seen).toContain("safe_data_edits");
    expect(r.event).toBe("daily_tip_got_it");

    r = Tips.applyTipAction(r.next, "dismiss", "search_shortcuts", "2026-12-29");
    expect(r.next.paused).toBe(false);
    r = Tips.applyTipAction(r.next, "try", "resale_primary", "2026-12-29");
    expect(r.next.skips).toBe(0);

    r = Tips.applyTipAction(r.next, "dismiss", "a", "2026-12-29");
    r = Tips.applyTipAction(r.next, "dismiss", "b", "2026-12-29");
    r = Tips.applyTipAction(r.next, "dismiss", "c", "2026-12-29");
    expect(r.next.paused).toBe(true);
    expect(r.pausedNow).toBe(true);

    r = Tips.applyTipAction(r.next, "reopen", "", "2026-12-30");
    expect(r.next.paused).toBe(false);
    expect(r.next.skips).toBe(0);
  });

  test("all tip href targets exist", () => {
    for (const t of Tips.TIPS) {
      if (t.target) expect(Tips.TIP_HREFS[t.target]).toBeTruthy();
    }
    const noUnit = Tips.buildTips({ kind: "solo", ready: { has_unit: false } }, "ar").items.map((i) => i.id);
    expect(noUnit).not.toContain("use_map");
    expect(noUnit).toContain("support_suggestions");
    const withUnit = Tips.buildTips({ kind: "solo", ready: { has_unit: true } }, "ar").items.map((i) => i.id);
    expect(withUnit).toContain("use_map");
    expect(withUnit).not.toContain("fx_rates");

    const missingFx = Tips.buildTips({ kind: "solo", ready: { no_fx_rates: true } }, "en").items.map((i) => i.id);
    expect(missingFx).toContain("fx_rates");
    expect(Tips.buildTips({ kind: "broker", ready: { no_fx_rates: true } }, "en").items.map((i) => i.id)).not.toContain("fx_rates");
  });
});

describe("domain/checklist updates", () => {
  test("owner list includes fx_rates; solo and manager include import and fx_rates", () => {
    const owner = Checklist.build({ kind: "owner", mode: "agency", done: {} }, "en");
    expect(owner.steps.map((s) => s.id)).toEqual(["invite", "permissions", "unit", "lead", "assign", "fx_rates", "notifications"]);
    const teamOwner = Checklist.build({ kind: "owner", mode: "team", done: {} }, "en");
    expect(teamOwner.steps.map((s) => s.id)).toEqual(["invite", "team_style", "unit", "lead", "assign", "fx_rates", "notifications"]);

    const solo = Checklist.build({ kind: "solo", done: { unit: true }, firstUnitCode: "U-7" }, "en");
    expect(solo.steps.map((s) => s.id)).toContain("import");
    expect(solo.steps.map((s) => s.id)).toContain("fx_rates");
    const share = solo.steps.find((s) => s.id === "share");
    expect(share.href).toBe("/app/units/U-7?highlight=share");
    expect(share.unitCode).toBe("U-7");

    const mgr = Checklist.build({ kind: "manager", done: { lead: true }, ready: { overdue: false } }, "en");
    expect(mgr.steps.map((s) => s.id)).toContain("import");
    expect(mgr.steps.map((s) => s.id)).toContain("fx_rates");
    expect(mgr.steps.map((s) => s.id)).not.toContain("late");
    expect(mgr.steps.find((s) => s.id === "assign").target).toBe("leads_unassigned");
  });
});
