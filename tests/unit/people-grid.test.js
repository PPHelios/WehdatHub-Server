// tests/unit/people-grid.test.js — Task 3: shared peopleGrid header/content detection, Arabic-Indic digits, and column overrides
"use strict";

const PeopleGrid = require("../../lib/peopleGrid");
const ColdCallImport = require("../../domain/coldCallImport");

describe("peopleGrid shared browser-grid mapper", () => {
  test("infers phone, name, and area/notes on headerless tab with Arabic-Indic digits", () => {
    const tabs = [
      {
        name: "Madinaty List",
        rows: [
          { n: 1, v: ["أحمد حسن", "٠١٠١٢٣٤٥٦٧٨", "ميفيدا التجمع الخامس"] },
          { n: 2, v: ["منى علي", "٠١١٢٢٢٢٣٣٣٣", "عايزة شقة ٣ غرف استلام فوري"] },
          { n: 3, v: ["كريم محمود", "01234567890", "التجمع الأول - مهتم جدا بالتقسيط"] }
        ]
      }
    ];
    const sheet = PeopleGrid.buildSheet(tabs, { mode: "cold_calls", filename: "october.xlsx" });
    expect(sheet.rows).toHaveLength(3);
    expect(sheet.tabs[0].mode).toBe("content");
    expect(sheet.mapped).toEqual(expect.arrayContaining(["phone", "name"]));

    const first = ColdCallImport.rowToColdCall(sheet.rows[0].cells);
    expect(first.phones).toEqual(["+201012345678"]);
    expect(first.name).toBe("أحمد حسن");
  });

  test("applies interactive column override per tab", () => {
    const tabs = [
      {
        name: "Tab1",
        rows: [
          { n: 1, v: ["Name", "Phone", "Custom Col"] },
          { n: 2, v: ["سارة", "01099988877", "التجمع الخامس"] },
          { n: 3, v: ["عمر", "01211122233", "الشيخ زايد"] }
        ]
      }
    ];
    const sheet = PeopleGrid.buildSheet(tabs, {
      mode: "cold_calls",
      overrides: { Tab1: { "3": "area_or_compound" } }
    });
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rows[0].cells.area_or_compound).toBe("التجمع الخامس");
    expect(sheet.rows[0].cells.name).toBe("سارة");
    expect(sheet.rows[0].cells.phone).toBe("01099988877");
  });

  test("enforces max 5000 rows per batch and max 60 tabs", () => {
    const manyTabs = Array.from({ length: 61 }, (_, i) => ({ name: `T${i}`, rows: [{ n: 1, v: ["01012345678"] }] }));
    expect(() => PeopleGrid.buildSheet(manyTabs, { mode: "cold_calls" })).toThrow();

    const bigRows = Array.from({ length: 5001 }, (_, i) => ({ n: i + 1, v: ["Name", `010${String(10000000 + i).slice(0, 8)}`] }));
    expect(() => PeopleGrid.buildSheet([{ name: "Big", rows: bigRows }], { mode: "cold_calls" })).toThrow();
  });
});
