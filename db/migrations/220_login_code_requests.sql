-- 220: a sign-in code remembers the request that asked for it (hashes only), and a phone or browser registered for alerts
-- remembers its session, so alerts stop with the sign-in (lib/loginCodes.js, lib/liveSession.js).
ALTER TABLE web_login_tokens ADD COLUMN IF NOT EXISTS request_hash text;
ALTER TABLE web_login_tokens ADD COLUMN IF NOT EXISTS request_ip_hash text;
ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS session_hash text;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_hash text;

-- What is registered today goes to that person's latest standing session of the same kind (the app or a browser); with no
-- standing session it gets none ('none' matches no session) until the next sign-in registers it again.
UPDATE device_tokens d SET session_hash = COALESCE((
  SELECT s.id_hash FROM web_sessions s
   WHERE s.broker_id = d.broker_id AND s.revoked_at IS NULL AND s.expires_at > now()
   ORDER BY (COALESCE(s.user_agent, '') ILIKE 'Mozilla%'), s.last_seen_at DESC LIMIT 1), 'none')
 WHERE d.session_hash IS NULL;
UPDATE push_subscriptions p SET session_hash = COALESCE((
  SELECT s.id_hash FROM web_sessions s
   WHERE s.broker_id = p.broker_id AND s.revoked_at IS NULL AND s.expires_at > now()
   ORDER BY (COALESCE(s.user_agent, '') ILIKE 'Mozilla%') DESC, s.last_seen_at DESC LIMIT 1), 'none')
 WHERE p.session_hash IS NULL;
