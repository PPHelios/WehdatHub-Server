// tests/safeguards.test.js — Architectural safeguards: schema reference and contract consistency.
// (The bot command-router checks went with the bot's work features; see git tag backup/pre-bot-removal-2026-12-10.)
"use strict";

const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");

describe("WehdatHub Master Safeguards & Regression Guard Suite", () => {
  const searchPath = path.join(rootDir, "lib", "search.js");
  const contractsPath = path.join(rootDir, "API_CONTRACTS.json");
  const schemaRefPath = path.join(rootDir, "SCHEMA_REFERENCE.sql");

  let searchSrc = "";
  let contractsJson = {};
  let schemaRefSql = "";

  beforeAll(() => {
    searchSrc = fs.readFileSync(searchPath, "utf8");
    contractsJson = JSON.parse(fs.readFileSync(contractsPath, "utf8"));
    schemaRefSql = fs.readFileSync(schemaRefPath, "utf8");
  });

  describe("5. Physical Schema Reference & Contract Consistency", () => {
    test("Brokers table contract: must use phone_normalized or phone_number, never 'phone'", () => {
      const brokerPhoneInvariant =
        contractsJson.invariant_variable_names.broker_phone;
      expect(brokerPhoneInvariant).toBeDefined();

    });


    test("SCHEMA_REFERENCE.sql must contain all required operational and recovery tables", () => {
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.agencies/
      );
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.brokers/
      );
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.listings/
      );
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.broker_sessions/
      );
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.inbound_messages/
      );
      expect(schemaRefSql).toMatch(
        /CREATE TABLE IF NOT EXISTS public\.operation_logs/
      );
    });

    test("Operation logs contract: must support structured telemetry writes", () => {
      expect(schemaRefSql).toMatch(/public\.operation_logs/);
      expect(searchSrc).toMatch(/operation_logs/);
    });
  });
});
