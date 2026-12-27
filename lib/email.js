// lib/email.js — Minimal transactional email helper (Resend HTTP API) and email validation.
// When RESEND_API_KEY or EMAIL_FROM is not set, send() is a clean no-op. Never logs email addresses (PII).
"use strict";

const { getConfig } = require("../config");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Normalizes an optional email input.
 * Returns { ok: true, email: string | null } or { ok: false, error: "email" }.
 */
function parseOptionalEmail(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { ok: true, email: null };
  if (s.length > 120 || !EMAIL_RE.test(s)) return { ok: false, error: "email" };
  return { ok: true, email: s };
}

/** Sends a plain-text email via Resend if configured; never throws. */
async function send({ to, subject, text }) {
  const cfg = getConfig().email;
  if (!cfg?.resendApiKey || !cfg?.from) return { skipped: "not_configured" };
  const parsed = parseOptionalEmail(to);
  if (!parsed.ok || !parsed.email) return { skipped: "invalid_to" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${cfg.resendApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [parsed.email],
        subject: String(subject || "").slice(0, 200),
        text: String(text || "")
      })
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message || "network" };
  }
}

module.exports = { parseOptionalEmail, send };
