// Retakes the manual's phone screenshots (docs/manual/_assets) from the large made-up Aqar Prime set.
// Run: npm run manual-shots. Writes manual-shots/*.webp and problems.txt.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../../tests/harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../../tests/harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../../tests/harness/fake-supabase"));

const fs = require("fs");
const crypto = require("crypto");
const { createHarness, closeHarness } = require("../../tests/harness/app");
const WebAuth = require("../../lib/webAuth");

const PORT = 4592;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = "manual-shots";
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(900000);

// [name, who, path, [Arabic, English] label to scroll to (or "tap:" first), ...] in the order of the manual's steps.
const S = (name, who, path, ...goals) => ({ name, who, path, goals });
const SHOTS = [
  S("prepare-ad--step-1", "manager", "ads"),
  S("prepare-ad--step-3", "manager", "ads", ["tap:شكل الإعلان", "tap:Ad style"]),
  S("prepare-ad--step-4", "manager", "ads", ["tap:اللوجو على الصور", "tap:Logo on photos"]),
  S("prepare-ad--step-5", "manager", "units/{unit}/ad"),
  S("browse-catalogue--step-1", "manager", "catalogue"),
  S("browse-catalogue--step-2", "manager", "catalogue/projects/{project}"),
  S("payment-plans--step-1", "manager", "catalogue/projects/{project}", ["أنظمة السداد", "Payment plans"]),
  S("payment-plans--step-2", "manager", "payment?project={project}"),
  S("work-cold-calls--step-1", "manager", "cold-calls"),
  S("work-cold-calls--step-2", "manager", "cold-calls/import"),
  S("work-cold-calls--step-3", "manager", "cold-calls/{sheet}"),
  S("work-cold-calls--step-4", "manager", "cold-calls/{sheet}/review"),
  S("work-cold-calls--step-6", "manager", "cold-calls/{sheet}/results"),
  S("track-commissions--step-1", "manager", "commissions"),
  S("track-commissions--step-3", "manager", "commissions/developers/{developer}", ["شروط عمولة المطور", "Developer commission terms"]),
  S("track-commissions--step-4", "manager", "commissions/{commission}"),
  S("record-deal--step-1", "manager", "deals"),
  S("record-deal--step-2", "manager", "deals/new"),
  S("record-deal--step-3", "manager", "deals/{deal}"),
  S("record-deal--step-4", "manager", "deals/{deal}", ["تصحيح (للمدير)", "Correct (managers)"]),
  S("record-deal--step-5", "manager", "deals/cash?metric=received&from=2026-12-01&to=2026-12-26"),
  S("today-follow-ups--step-1", "broker", ""),
  S("today-follow-ups--step-2", "broker", "", ["ليدز جديدة تكلمها", "New leads to contact"]),
  S("today-follow-ups--step-3", "broker", "leads/{lead}"),
  S("today-follow-ups--step-4", "manager", "", ["ليدز مستنية بروكر", "Leads waiting for a broker"]),
  S("today-follow-ups--step-5", "broker", "", ["مواعيدي النهارده", "My agenda today"]),
  S("today-follow-ups--step-6", "manager", "", ["محتاج متابعة", "What needs attention"]),
  S("client-shortlist--step-1", "broker", "leads/{lead}", ["الطلبات", "Requests"]),
  S("client-shortlist--step-3", "broker", "compare?codes={codes}&lead={lead}"),
  S("client-shortlist--step-4", "broker", "compare?codes={codes}"),
  S("portal-enquiries--step-1", "manager", "leads?tab=portal"),
  S("portal-enquiries--step-2", "manager", "leads?tab=portal", ["البروكر (اختياري)", "Broker (optional)"]),
  S("manage-leases--step-1", "manager", "leases"),
  S("manage-leases--step-2", "manager", "leases?unassigned=1"),
  S("manage-leases--step-3", "manager", "leases?unassigned=1", ["المسؤول", "Assign the selected to"]),
  S("manage-leases--step-4", "manager", "units/{lease}", ["tap:عقد الإيجار والتذكير بالتجديد", "tap:Lease and renewal reminders"]),
  S("manage-leases--step-5", "manager", "units/{lease}", ["tap:عقد الإيجار والتذكير بالتجديد", "tap:Lease and renewal reminders"], ["جدّد العقد", "Extend the lease"]),
  S("use-map--step-1", "broker", "map"),
  S("use-map--step-2", "broker", "units"),
  S("manage-owners--step-1", "manager", "owners"),
  S("manage-owners--step-2", "manager", "owners?q=a"),
  S("manage-owners--step-3", "manager", "owners", ["tap:Ramy Ibrahim Darwish", "tap:Ramy Ibrahim Darwish"]),
  S("manage-owners--step-4", "manager", "units/{unit}", ["غيّر المالك", "Change owner"]),
  S("manage-owners--step-5", "manager", "units/{unit}", ["tap:غيّر المالك", "tap:Change owner"]),
  S("manage-owners--step-6", "manager", "owners/requests"),
  S("client-requests--step-1", "broker", "requests"),
  S("client-requests--step-2", "broker", "requests", ["tap:طلب جديد", "tap:New request"]),
  S("client-requests--step-3", "broker", "requests", ["tap:طلب جديد", "tap:New request"], ["الليد (اختياري)", "Client (optional)"]),
  S("client-requests--step-6", "broker", "requests", ["الحالية", "Pending"]),
  S("manage-settings--step-1", "manager", "settings"),
  S("manage-settings--step-2", "manager", "settings", ["اللغة والشكل", "Language and theme"]),
  S("manage-settings--step-3", "manager", "settings", ["tap:الإشعارات", "tap:Notifications"]),
  S("manage-settings--step-5", "manager", "settings", ["tap:إعدادات الشركة", "tap:Agency settings"]),
  S("manage-team--step-1", "manager", "team"),
  S("manage-team--step-2", "manager", "team", ["tap:توزيع الليدز والقواعد", "tap:Lead rules"], ["مين ياخد الليدز الجديدة", "Who gets new leads"]),
  S("owner-confirm--step-1", "manager", "units/confirm"),
  S("owner-confirm--step-2", "manager", "units/{unit}/ask-owner"),
  S("owner-confirm--step-3", "manager", "units/confirm", ["محتاجة تأكيد", "Due"]),
  S("owner-confirm--step-4", "manager", "units/{unit}"),
  S("add-edit-unit--step-1", "manager", "units/new"),
  S("add-edit-unit--step-2", "manager", "units/new", ["الوحدة والمكان", "Unit and place"]),
  S("add-edit-unit--step-3", "manager", "units/{unit}/edit", ["المساحة والسعر", "Size and price"]),
  S("add-edit-unit--step-4", "manager", "units/{unit}/edit", ["التسليم والدفع", "Delivery and payment"]),
  S("add-edit-unit--step-5", "manager", "units/{unit}/edit", ["المالك والصور", "Owner and photos"], ["تليفون المالك *", "Owner phone *"]),
  S("add-edit-unit--step-6", "manager", "units/{unit}/edit", ["حفظ التعديلات", "Save changes"]),
  S("search-units--step-2", "broker", "search?q=apartment"),
  S("search-units--step-3", "broker", "search?q=apartment", ["tap:الفلاتر", "tap:Filters"]),
  S("to-review--step-2", "broker", "review"),
  S("to-review--step-4", "broker", "review", ["افصل أو ادمج", "Split or merge"])
];

test("retake the manual screenshots", async () => {
  const h = await createHarness();
  const sharp = require("sharp");
  const { chromium } = require("playwright");
  const q = async (sql, args = []) => (await h.query(sql, args));
  const problems = [];

  const now = new Date();
  const agencyId = (await q("INSERT INTO agencies (name, slug, code_prefix, plan, approval, team_style, paid_until, referral_code) VALUES ('Aqar Prime','aqar-shots','AQP','office','approved','shared',$1,'SHOTS1') RETURNING id", [new Date(now.getTime() + 240 * 86400000)]))[0].id;
  const data = require("../../tests/fixtures/aqar-prime/large").generate({ today: now.toISOString().slice(0, 10) });
  await require("../seed-aqar-prime-large").seedLarge(h.pool, agencyId, { now, data });
  await require("../seed-staging-extras").seedExtras(h.pool, agencyId, { now, selfPhones: [`2${data.people.find((p) => p.key === "b1").phone}`] });
  await require("../../services/commissions").syncAgency(h.pool, agencyId);

  // A few leases nobody follows, and a lead that just arrived, so those steps have something to show.
  await q("UPDATE leases SET broker_id = NULL WHERE listing_id IN (SELECT listing_id FROM leases WHERE agency_id = $1 ORDER BY id LIMIT 3)", [agencyId]);
  const b1 = (await q("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, `2${data.people.find((p) => p.key === "b1").phone}`]))[0];
  await require("../../services/leads").captureLead(h.pool, b1, { phones: ["01055550111"], name: "Salma Adel" });

  const one = async (label, sql, args = [agencyId]) => {
    try { return Object.values((await q(sql, args))[0] || {})[0] ?? ""; } catch (e) { problems.push(`id ${label}: ${e.message}`); return ""; }
  };
  await q("UPDATE brokers SET role = 'owner' WHERE id = (SELECT id FROM brokers WHERE agency_id = $1 ORDER BY (role = 'owner') DESC, (role = 'admin') DESC, (role = 'manager') DESC, created_at LIMIT 1)", [agencyId]);
  const people = {
    broker: (await q("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, `2${data.people.find((p) => p.key === "b1").phone}`]))[0],
    manager: (await q("SELECT * FROM brokers WHERE agency_id = $1 AND role = 'owner' LIMIT 1", [agencyId]))[0]
  };
  const ids = {
    project: await one("project", "SELECT p.id FROM projects p LEFT JOIN project_plans pl ON pl.project_id = p.id WHERE p.agency_id = $1 ORDER BY pl.id NULLS LAST LIMIT 1"),
    unit: await one("unit", "SELECT code FROM listings WHERE agency_id = $1 AND status = 'active' AND listing_type = 'sale' ORDER BY code_norm LIMIT 1"),
    lease: await one("lease", "SELECT u.code FROM leases z JOIN listings u ON u.id = z.listing_id WHERE z.agency_id = $1 ORDER BY z.id DESC LIMIT 1"),
    developer: await one("developer", "SELECT developer_id FROM commissions WHERE agency_id = $1 AND developer_id IS NOT NULL LIMIT 1"),
    lead: await one("lead", "SELECT 'L-' || lpad(ref::text, 4, '0') FROM leads WHERE agency_id = $1 AND assigned_broker_id = $2 AND stage NOT IN ('won','lost','junk') ORDER BY ref LIMIT 1", [agencyId, people.broker.id]),
    codes: await one("codes", "SELECT string_agg(code, ',') FROM (SELECT code FROM listings WHERE agency_id = $1 AND status = 'active' AND listing_type = 'sale' ORDER BY code_norm LIMIT 3) x"),
    sheet: await one("sheet", "SELECT sheet_id FROM cold_call_rows WHERE agency_id = $1 LIMIT 1"),
    commission: await one("commission", "SELECT id FROM commissions WHERE agency_id = $1 LIMIT 1"),
    deal: await one("deal", "SELECT 'D-' || lpad(ref::text, 4, '0') FROM deals WHERE agency_id = $1 ORDER BY ref LIMIT 1"),
    owner: await one("owner", "SELECT 'O-0101'::text WHERE $1::uuid IS NOT NULL")
  };

  const server = h.app.app.listen(PORT);
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  fs.mkdirSync(OUT, { recursive: true });
  const seen = new Set();
  for (const lang of ["ar", "en"]) {
    for (const [who, person] of Object.entries(people)) {
      await q("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [person.id, lang]);
      const { sid } = await WebAuth.createSession(h.pool, (await q("SELECT * FROM brokers WHERE id = $1", [person.id]))[0]);
      const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 });
      await ctx.addCookies([{ name: "aq_sid", value: sid, domain: "127.0.0.1", path: "/" }]);
      const pg = await ctx.newPage();
      for (const shot of SHOTS.filter((s) => s.who === who && /^(track-commissions--step-3|record-deal--step-4|manage-leases--step-[2-5]|manage-team--step-2|today-follow-ups--step-2)$/.test(s.name))) {
        const name = `${shot.name}.${lang}`;
        try {
          const path = shot.path.replace(/\{(\w+)\}/g, (_, k) => ids[k]);
          const res = await pg.goto(`${BASE}/app/${path}`, { waitUntil: "load", timeout: 20000 });
          if (res.status() !== 200) problems.push(`${name}: HTTP ${res.status()} /app/${path}`);
          await pg.waitForTimeout(500);
          for (const pair of shot.goals) {
            let text = pair[lang === "en" ? 1 : 0];
            const tap = text.startsWith("tap:");
            if (tap) text = text.slice(4);
            const el = pg.getByText(text).locator("visible=true").first();
            try {
              if (tap) { await el.click({ timeout: 4000 }); await pg.waitForTimeout(500); }
              await el.evaluate((n) => { n.scrollIntoView({ behavior: "instant" }); window.scrollBy(0, -80); }, null, { timeout: 4000 });
            } catch { problems.push(`${name}: no "${text}"`); }
          }
          await pg.waitForTimeout(500);
          // Two steps may not be the same picture: move down until it differs.
          let buf, hash;
          for (let i = 0; i < 4; i++) {
            buf = await sharp(await pg.screenshot()).resize(600).webp({ quality: 72 }).toBuffer();
            hash = crypto.createHash("sha256").update(buf).digest("hex");
            if (!seen.has(hash)) break;
            await pg.evaluate(() => window.scrollBy(0, 260));
            await pg.waitForTimeout(300);
          }
          if (seen.has(hash)) problems.push(`${name}: same picture as an earlier step`);
          seen.add(hash);
          fs.writeFileSync(`${OUT}/${name}.webp`, buf);
        } catch (e) { problems.push(`${name}: ${e.message.split("\n")[0]}`); }
      }
      await ctx.close();
    }
  }
  fs.writeFileSync(`${OUT}/problems.txt`, problems.join("\n"));
  console.log(problems.join("\n") || "all captured");
  await browser.close();
  server.close();
  await closeHarness();
});
