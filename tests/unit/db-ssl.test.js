// tests/unit/db-ssl.test.js — lib/dbSsl.js: the certificate is checked for a database reached over the internet only.
"use strict";

const { isInternalHost, sslOptions } = require("../../lib/dbSsl");

const at = (host) => `postgres://u:p%40ss@${host}:5432/db`;

test("Docker names, this machine and private addresses are internal; anything else is not", () => {
  for (const h of ["localhost", "wehdathub-db", "k8s0abc123", "127.0.0.1", "10.0.1.4", "172.18.0.2", "192.168.1.9", "db.internal", "[::1]", "[fd00::2]"]) expect([h, isInternalHost(at(h))]).toEqual([h, true]);
  for (const h of ["db.example.com", "8.8.8.8", "172.32.0.1", "aws-0-eu.pooler.supabase.com"]) expect([h, isInternalHost(at(h))]).toEqual([h, false]);
  expect(isInternalHost("not a url")).toBe(false);
});

test("the certificate check follows the host; no TLS stays no TLS; an own authority is always checked", () => {
  expect(sslOptions({ url: at("wehdathub-db"), ssl: false })).toBe(false);
  expect(sslOptions({ url: at("wehdathub-db"), ssl: true })).toEqual({ rejectUnauthorized: false });
  expect(sslOptions({ url: at("db.example.com"), ssl: true })).toEqual({ rejectUnauthorized: true });
  const pem = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----";
  expect(sslOptions({ url: at("db.example.com"), ssl: true, sslCa: Buffer.from(pem).toString("base64") })).toEqual({ rejectUnauthorized: true, ca: pem });
});
