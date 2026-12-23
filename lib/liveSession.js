// lib/liveSession.js — The SQL check that a phone or browser registered for alerts still belongs to a standing sign-in
// (device_tokens and push_subscriptions keep the session's hash). Rows registered before the hash was kept have none and pass.
"use strict";

/** For a table alias with a session_hash column. */
const liveSession = (alias) =>
  `(${alias}.session_hash IS NULL OR EXISTS (SELECT 1 FROM web_sessions s WHERE s.id_hash = ${alias}.session_hash AND s.revoked_at IS NULL AND s.expires_at > NOW()))`;

module.exports = { liveSession };
