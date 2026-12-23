// lib/dbSsl.js — The TLS settings of a database connection. A database on this machine or on the private network (Docker's
// one-word host names, private addresses) may use its own certificate; one reached over the internet must show a valid one.
"use strict";

const net = require("net");

const PRIVATE_V4 = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** True for a host on this machine or the private network. An unreadable address counts as outside. */
function isInternalHost(databaseUrl) {
  let host;
  try {
    host = new URL(String(databaseUrl || "")).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (net.isIPv4(host)) return PRIVATE_V4.test(host);
  if (net.isIPv6(host)) return host === "::1" || /^f[cd]/.test(host) || /^fe80:/.test(host);
  return host === "" || !host.includes(".") || /\.(localhost|internal|local)$/.test(host);
}

/** pg's `ssl` option: false, or whether the certificate is checked (ca: an own authority's certificate, PEM or base64 of it). */
function sslOptions({ url, ssl, sslCa = "" }) {
  if (!ssl) return false;
  if (sslCa) return { rejectUnauthorized: true, ca: sslCa.includes("BEGIN CERTIFICATE") ? sslCa.replace(/\\n/g, "\n") : Buffer.from(sslCa, "base64").toString("utf8") };
  return { rejectUnauthorized: !isInternalHost(url) };
}

module.exports = { isInternalHost, sslOptions };
