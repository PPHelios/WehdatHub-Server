// lib/excel.js — Hardened Financial Spreadsheet Generator & Ingestion Reports
"use strict";

const ExcelJS = require("exceljs");


/* ====================================================================== */
/* 0. Security Sanitization (Formula / CSV Injection Defense)             */
/* ====================================================================== */
/**
 * Prevents remote code execution and formula injection in Microsoft Excel.
 * Any string beginning with =, +, -, @, \t, or \r is escaped with a single quote.
 */
function sanitizeCellValue(val) {
  if (val === null || val === undefined) return "-";
  if (typeof val === "number" || typeof val === "boolean") return val;
  const str = String(val).trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/* ====================================================================== */
/* Design Palette & Reusable Cell Styles                                  */
/* ====================================================================== */
const STYLES = {
  fontFamily: "Calibri",
  headerFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0F172A" } // Dark Slate
  },
  headerFont: {
    name: "Calibri",
    size: 11,
    bold: true,
    color: { argb: "FFFFFFFF" }
  },
  bannerFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF1F5F9" } // Light Slate
  },
  zebraFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF8FAFC" }
  },
  maintenanceFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFEF3C7" } // Subtle Amber Highlight
  },
  maintenanceFont: {
    name: "Calibri",
    size: 10,
    bold: true,
    color: { argb: "FF92400E" }
  },
  errorHeaderFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF991B1B" } // Dark Crimson
  },
  errorFill: {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFEE2E2" } // Subtle Red
  },
  errorFont: {
    name: "Calibri",
    size: 10,
    color: { argb: "FF991B1B" }
  },
  borderThin: {
    top: { style: "thin", color: { argb: "FFE2E8F0" } },
    bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
    left: { style: "thin", color: { argb: "FFE2E8F0" } },
    right: { style: "thin", color: { argb: "FFE2E8F0" } }
  },
  borderHeader: {
    top: { style: "thin", color: { argb: "FF0F172A" } },
    bottom: { style: "medium", color: { argb: "FF0F172A" } },
    left: { style: "thin", color: { argb: "FF334155" } },
    right: { style: "thin", color: { argb: "FF334155" } }
  },
  borderTotal: {
    top: { style: "thin", color: { argb: "FF0F172A" } },
    bottom: { style: "double", color: { argb: "FF0F172A" } }
  }
};

/**
 * Automatically adjusts column widths based on cell text content length.
 */
function autoFitColumns(sheet, minWidth = 12, padding = 4) {
  sheet.columns.forEach((col) => {
    let maxLength = minWidth;
    col.eachCell({ includeEmpty: false }, (cell) => {
      const valStr = cell.value ? String(cell.value) : "";
      if (valStr.length > maxLength && !valStr.includes("\n")) {
        maxLength = Math.min(valStr.length, 45);
      }
    });
    col.width = maxLength + padding;
  });
}

/* ====================================================================== */
/* 1. Full Agency Inventory Export (`excel` Command)                      */
/* ====================================================================== */

async function buildAgencyInventoryWorkbook({
  listings = [],
  agency = {},
  broker = {},
  lang = "en"
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = agency.name || broker.name || "WehdatHub";
  workbook.lastModifiedBy = broker.name || "Agent";
  workbook.created = new Date();

  // Locked strictly to English LTR
  const sheet = workbook.addWorksheet("Agency Inventory", {
    views: [{ state: "frozen", ySplit: 5, rightToLeft: false }]
  });

  // Top Branding Banner (Row 1)
  sheet.mergeCells("A1:T1");
  const bannerCell = sheet.getCell("A1");
  bannerCell.value = `${sanitizeCellValue(
    agency.name || "Aqar Real Estate"
  )} | Master Agency Inventory Ledger`;
  bannerCell.font = {
    name: "Calibri",
    size: 14,
    bold: true,
    color: { argb: "FF0F172A" }
  };
  bannerCell.alignment = { horizontal: "left", vertical: "middle" };
  bannerCell.fill = STYLES.bannerFill;
  sheet.getRow(1).height = 32;

  // Sub-Banner Info (Row 2) - Uses correct broker phone schema
  sheet.mergeCells("A2:T2");
  const subBanner = sheet.getCell("A2");
  const brokerPhone =
    broker.contact_phone ||
    broker.phone_number ||
    broker.phone_normalized ||
    "";
  subBanner.value = `Exported by: ${sanitizeCellValue(
    broker.name || "Broker"
  )} (${sanitizeCellValue(
    brokerPhone
  )}) | Date: ${new Date().toLocaleDateString("en-GB")} | Total Active Units: ${
    listings.length
  }`;
  subBanner.font = {
    name: "Calibri",
    size: 10,
    italic: true,
    color: { argb: "FF475569" }
  };
  subBanner.alignment = { horizontal: "left", vertical: "middle" };
  sheet.getRow(2).height = 20;

  sheet.addRow([]); // Blank spacer (Row 3)
  sheet.getRow(3).height = 8;

  // Standardized Headers (Row 4)
  const headers = [
    "Code",
    "Title",
    "Compound / Project",
    "Property Type",
    "Purpose",
    "Price",
    "Upfront Cash",
    "Quarterly Check",
    "Tenure (Years)",
    "Area (sqm)",
    "Bedrooms",
    "Bathrooms",
    "Orientation",
    "Delivery",
    "Finishing",
    "Amenities",
    "District / City",
    "Status",
    "Description (Original AR)",
    "Summary (English)"
  ];

  const headerRow = sheet.addRow(headers);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.fill = STYLES.headerFill;
    cell.font = STYLES.headerFont;
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = STYLES.borderHeader;
  });

  const TYPE_MAP = {
    apartment: "Apartment",
    villa: "Standalone Villa",
    townhouse: "Townhouse",
    twinhouse: "Twinhouse",
    duplex: "Duplex",
    penthouse: "Penthouse",
    chalet: "Chalet",
    studio: "Studio",
    office: "Office",
    commercial: "Commercial",
    land: "Land"
  };

  const STATUS_MAP = {
    active: "Active",
    sold: "Sold",
    archived: "Archived"
  };

  listings.forEach((l, idx) => {
    const det = l.details || {};
    const typeKey = String(l.property_type || "apartment").toLowerCase();
    const statusKey = String(l.status || "active").toLowerCase();
    const purpose = l.listing_type === "rent" ? "Rent" : "Sale";

    const compoundDisplay =
      det.compound_en || l.compound_en || l.compound || "-";
    const deliveryDisplay = det.ready_to_move
      ? "Immediate (Ready)"
      : det.delivery_date || l.delivery_date || "-";
    const upfrontVal =
      det.total_upfront_cash ||
      det.down_payment_value ||
      l.down_payment_value ||
      0;
    const featuresStr =
      Array.isArray(det.features_en) && det.features_en.length
        ? det.features_en.join(" • ")
        : Array.isArray(l.features) && l.features.length
        ? l.features.join(" • ")
        : "-";

    const row = sheet.addRow([
      sanitizeCellValue(String(l.code || "").toUpperCase()),
      sanitizeCellValue(det.title_en || l.title || "-"),
      sanitizeCellValue(compoundDisplay),
      sanitizeCellValue(TYPE_MAP[typeKey] || l.property_type || "-"),
      sanitizeCellValue(purpose),
      Number(l.price_value) || 0,
      Number(upfrontVal) || 0,
      Number(
        l.installment_value || det.installment_amount || det.installment_value
      ) || 0,
      Number(l.installment_years || det.installment_years) || 0,
      Number(l.area_value) || 0,
      l.bedrooms !== null && l.bedrooms !== undefined
        ? Number(l.bedrooms)
        : typeKey === "studio"
        ? 0
        : "-",
      det.bathrooms || l.bathrooms ? Number(det.bathrooms || l.bathrooms) : "-",
      sanitizeCellValue(det.orientation_en || det.orientation || "-"),
      sanitizeCellValue(deliveryDisplay),
      sanitizeCellValue(det.finishing_en || det.finishing || "-"),
      sanitizeCellValue(featuresStr),
      sanitizeCellValue(l.district || l.city || l.location || "-"),
      sanitizeCellValue(STATUS_MAP[statusKey] || l.status || "Active"),
      sanitizeCellValue(det.clean_summary || l.raw_text || "-"),
      sanitizeCellValue(det.summary_en || "-")
    ]);

    row.height = 22;
    const isZebra = idx % 2 === 1;

    row.eachCell((cell, colNumber) => {
      cell.border = STYLES.borderThin;
      cell.font = { name: "Calibri", size: 10 };
      if (isZebra) cell.fill = STYLES.zebraFill;

      // Numeric formatting
      if (colNumber === 6 || colNumber === 7 || colNumber === 8) {
        if (typeof cell.value === "number") cell.numFmt = "#,##0";
        cell.alignment = { horizontal: "right", vertical: "middle" };
      } else if (
        colNumber === 9 ||
        colNumber === 10 ||
        colNumber === 11 ||
        colNumber === 12
      ) {
        if (typeof cell.value === "number") cell.numFmt = "#,##0";
        cell.alignment = { horizontal: "center", vertical: "middle" };
      } else if (colNumber === 19) {
        // XLS-04: the sheet stays LTR; the Arabic description reads right to left.
        cell.alignment = { horizontal: "right", vertical: "middle", readingOrder: "rtl" };
      } else {
        cell.alignment = { horizontal: "left", vertical: "middle" };
      }
    });
  });

  // Enable Auto-Filter on data range
  sheet.autoFilter = {
    from: { row: 4, column: 1 },
    to: { row: 4 + listings.length, column: headers.length }
  };

  autoFitColumns(sheet, 13, 3);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/* ====================================================================== */
/* 2. Broker-Branded Payment Matrix & Schedules (Multi-Plan)              */
/* ====================================================================== */

/* ====================================================================== */
/* 3. Automatic Rejection Spreadsheet (`مرفوضات_المخزون.xlsx`)             */
/* ====================================================================== */

module.exports = {
  buildAgencyInventoryWorkbook,
  sanitizeCellValue
};
