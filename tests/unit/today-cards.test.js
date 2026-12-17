const { render } = require("../../web/todayCards");

test("Today does not repeat the agency counts that the attention list already shows", () => {
  const page = String(render({ ops: { unassigned: 3, uncontactedOld: 2, overdue: 4 } }, true));
  expect(page).not.toContain("with no broker");
  expect(page).not.toContain("ops-panel");
});
