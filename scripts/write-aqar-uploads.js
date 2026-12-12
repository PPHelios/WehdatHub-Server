// scripts/write-aqar-uploads.js — Writes the messy cold-call files to try in the app's upload screen.
// Usage: node scripts/write-aqar-uploads.js <folder>
// messy-cold-calls-{known,unknown,arabic,none}.csv + .xlsx: 22 rows with a known answer each (tests/fixtures/aqar-prime/coldcalls.js).
// big-cold-calls.csv: 3,000 rows (valid, written in different styles, with a few bad cells) to try the size and speed.
"use strict";
const fs = require("fs");
const path = require("path");
const Fx = require("../tests/fixtures/aqar-prime/coldcalls");
const { generate } = require("../tests/fixtures/aqar-prime/large");

async function main() {
  const dir = process.argv[2];
  if (!dir) return console.log("Usage: node scripts/write-aqar-uploads.js <folder>");
  fs.mkdirSync(dir, { recursive: true });
  const ExcelJS = require("exceljs");
  for (const layout of Object.keys(Fx.LAYOUTS)) {
    const rows = Fx.grid(layout);
    fs.writeFileSync(path.join(dir, `messy-cold-calls-${layout}.csv`), Fx.toCsv(rows));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    rows.forEach((r) => ws.addRow(r));
    await wb.xlsx.writeFile(path.join(dir, `messy-cold-calls-${layout}.xlsx`));
  }
  // 3,000 people: names from the large set's name pool (people + leads + owners), phones in rotating styles; every 50th cell is bad.
  const g = generate({});
  const names = [...g.people.map((p) => p.name), ...g.leads.map((l) => l.name), ...g.owners.map((o) => o.name)];
  const styles = [(d) => `0${d}`, (d) => `+20${d}`, (d) => `0020 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`, (d) => `0${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`, (d) => d];
  const big = [["Name", "Phone", "Area", "Notes"]];
  for (let i = 0; i < 3000; i++) {
    const d = `${["10", "11", "12", "15"][i % 4]}${String(20000000 + i * 7).padStart(8, "0")}`;
    big.push([`${names[i % names.length]}${i >= names.length ? ` ${Math.floor(i / names.length) + 1}` : ""}`, i % 50 === 49 ? "12ab" : styles[i % styles.length](d), ["New Cairo", "الشيخ زايد", "Madinaty", "", "6th of October"][i % 5], ""]);
  }
  fs.writeFileSync(path.join(dir, "big-cold-calls.csv"), Fx.toCsv(big));
  console.log("Written to", dir);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
