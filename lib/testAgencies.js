// lib/testAgencies.js — Agencies the platform owner marked as a test (agencies.is_test) count in no owner number. Every owner
// query that counts people, money, use or errors puts this condition in its WHERE; a row with no agency still counts.
"use strict";

/** SQL condition: the agency in this column is not a test one. Give the column with its table or alias ("o.agency_id"). */
const notTest = (col) => `NOT EXISTS (SELECT 1 FROM agencies tst WHERE tst.id = ${col} AND tst.is_test)`;

module.exports = { notTest };
