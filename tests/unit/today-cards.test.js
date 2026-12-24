const { render } = require("../../web/todayCards");

test("Today does not repeat the agency counts that the attention list already shows", () => {
  const page = String(render({ ops: { unassigned: 3, uncontactedOld: 2, overdue: 4 } }, true));
  expect(page).not.toContain("with no broker");
  expect(page).not.toContain("ops-panel");
});

test("the money row shows each amount once with thousands commas; the EGP estimate only beside another currency", () => {
  const egpOnly = { scope: "agency", received: { original: ["572750.00 EGP"], egp: { missing: [], display: "572750.00 EGP" } } };
  const page = String(render({ money: egpOnly }, true));
  expect(page).toContain("572,750 EGP");
  expect(page).not.toContain("≈");
  const mixed = { scope: "agency", received: { original: ["1000.50 USD", "2000.00 EGP"], egp: { missing: [], display: "51025.00 EGP" } } };
  expect(String(render({ money: mixed }, true))).toContain("1,000.50 USD + 2,000 EGP · ≈ 51,025 EGP");
});

test("a solo owner's collections are not called the company's", () => {
  const money = { scope: "agency", received: { original: ["100 EGP"], egp: { missing: [], display: "100 EGP" } } };
  expect(String(render({ money }, true, true))).toContain("Your collections this month");
  expect(String(render({ money }, false, true))).toContain("تحصيلك الشهر ده");
});

test("more than two payouts read as one row; one or two keep their own rows", () => {
  const three = String(render({ moneyPayouts: ["D-1", "D-2", "D-3"] }, true));
  expect(three).toContain("3 commissions ready to pay");
  expect(three).not.toContain("/app/deals/D-1");
  const two = String(render({ moneyPayouts: ["D-1", "D-2"] }, true));
  expect(two).toContain("/app/deals/D-1");
  expect(two).toContain("/app/deals/D-2");
});
