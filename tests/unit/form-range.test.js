const { explainInvalid } = require("../../lib/formChecks");

const fields = (body) => explainInvalid([], body, "en").map((b) => b.field);

describe("unit form numbers that cannot be real", () => {
  test("a minus sign, an absurd size and paid above the price are refused", () => {
    expect(fields({ price_value: "-5" })).toEqual(["price_value"]);
    expect(fields({ price_value: "99999999999999999999" })).toEqual(["price_value"]);
    expect(fields({ area_value: "99999999" })).toEqual(["area_value"]);
    expect(fields({ price_value: "5 مليون", down_payment_value: "6 مليون" })).toEqual(["down_payment_value"]);
  });
  test("ordinary values pass", () => {
    expect(fields({ price_value: "8.5 مليون", down_payment_value: "3 مليون", area_value: "150" })).toEqual([]);
  });
});
