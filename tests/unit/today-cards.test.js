const { render } = require("../../web/todayCards");

test("Home ops counts link only to matching lead queues", () => {
  const page = String(render({ ops: { unassigned: 3, uncontactedOld: 2, overdue: 4 } }, true));

  expect(page).toContain('href="/app/leads?queue=unassigned"><b>3</b> <span>with no broker</span></a>');
  expect(page).toContain('href="/app/leads?queue=delayed-first-contact"><b>2</b> <span>not contacted in 24h</span></a>');
  expect(page).toContain('href="/app/leads?tab=overdue"><b>4</b> <span>overdue</span></a>');
});

test("team lead Home ops label retains team scope", () => {
  const page = String(render({ ops: { unassigned: 0, uncontactedOld: 1, overdue: 1, team: true } }, false));

  expect(page).toContain("فريقك</h2>");
  expect(page).toContain('href="/app/leads?tab=overdue"><b>1</b> <span>متأخرة</span></a>');
});
