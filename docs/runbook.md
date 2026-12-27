# WehdatHub runbook (admin and deploy)

One Node service (production: Coolify on OCI, section 2a) runs everything: the WhatsApp webhook, the broker web app (`/app/`) and the public unit pages (`/<agency-slug>/<unit-code>?s=<token>`). It talks to Postgres (`wehdathub-db`) and Storage (R2; Supabase Storage as the rollback), the WhatsApp Cloud API (Meta) and Gemini. Architecture details: `ARCHITECTURE_MANIFEST.md`; features: `FEATURE_REGISTRY.md`.

## 1. Environment variables

Secrets are set in Coolify (`wehdathub-app` → Environment Variables). In production (`NODE_ENV=production`) the service refuses to start without the required ones; the log line is `Startup failed: Missing required environment variables: …`.

| Variable | Required | Default | What it is |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | yes | — | `production` on Render (set by the blueprint). |
| `DATABASE_URL` | yes | — | Postgres connection string of `wehdathub-db` on OCI (Coolify, section 2a; internal address, no public port). Copy it from `wehdathub-app` → environment variables in Coolify. Never paste it in chat or commit it. |
| `PUBLIC_BASE_URL` | yes* | `RENDER_EXTERNAL_URL` | Every link the app sends (sign-in links, "refine and see all", client share links, OG tags) is built from it. Must be `https://`. *While unset, Render's own `RENDER_EXTERNAL_URL` (`https://<service>.onrender.com`) is used. Live today: `https://wehdathub.com`. Changing it moves every new link; links already sent keep their old host. |
| `TELEGRAM_BOT_TOKEN` | for Telegram | — | The bot's token from @BotFather. Set it yourself in Coolify; never paste it in chat. Without it the Telegram bot is off. |
| `TELEGRAM_WEBHOOK_SECRET` | with the token | — | A random string (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`) given to `setWebhook`; Telegram echoes it in `X-Telegram-Bot-Api-Secret-Token` and every other request is refused. The server registers the webhook with it on every start (`lib/tgSetup.js`), so changing it only needs a redeploy. |
| `TELEGRAM_BOT_USERNAME` | with the token | — | The bot's @username (without @), used to build the brokers' `t.me/<bot>?start=…` start links. |
| `WHATSAPP_ENABLED` | no | on | `false` (or `0`/`off`/`no`) switches the WhatsApp bot off: the webhook answers 200 and does nothing, nothing is sent on WhatsApp (alerts go to web push and the website inbox), and the `WHATSAPP_*` variables stop being required. Unset or empty = on. Clients' `wa.me` links and share pages don't depend on it. |
| `WHATSAPP_ALLOWED_NUMBER` | no | (none) | The only number WhatsApp talks to (the CRM owner's; national or international form). Other senders get no reply, and nothing is sent on WhatsApp to any other number. Both checks are in `lib/waOwnerOnly.js`. Unset means no number. The one exception: a sign-in/sign-up code replying to a number's own message. |
| `APP_MIN_VERSION` | no | `0.0.0` | Oldest app version served; the owner's settings page overrides it. |
| `TRUST_PROXY_HOPS` | no | `1` in production, `0` otherwise | How many reverse proxies sit in front of the app (0-5). `req.ip`, used by every per-IP rate limit (sign-up, login code), takes the client address that many hops from the right of `X-Forwarded-For`; extra hops a client sends are ignored. |
| `APP_ANDROID_URL` | no | — | `https://` link to the Android app (Play listing or a public APK). Shown on the sign-up page `/app/signup`, with a QR code, and in team invites. Both store links must be set: with one missing the page still says "coming soon". Sign-up happens in the app; `/app/signup` is only the install page. |
| `APP_IOS_URL` | no | — | `https://` link to the iPhone app (App Store or public TestFlight). Same page and rules as `APP_ANDROID_URL`. |
| `WHATSAPP_BUSINESS_PHONE` | no | `201099990000` | The business WhatsApp number shown on sign-up so a trial user can message it (used by `api/auth.js` and `services/trialSignup.js`). Empty hides the WhatsApp option; the owner switch must be on too (see "WhatsApp sign-in with a code"). |
| `TEST_SWITCH_PHONE` | no | (unset) | The test number that may switch its own role on the website (owner, manager, broker, data entry). Off unless `TEST_SWITCH_AGENCY_ID` is also set. The CRM admin number is never allowed. |
| `TEST_SWITCH_AGENCY_ID` | no | (unset) | The ID of the test agency the role switch works in (the POC test agency). Off unless `TEST_SWITCH_PHONE` is also set. |
| `TEST_SWITCH_VIEW_AGENCY_ID` | no | (unset) | Optional. The other agency (for example NCH) the test number may view on the website, read-only, with a switch. Nothing is written there, and Telegram and jobs stay on the test agency. |
| `ADMIN_USD_EGP` | no | the Plans page rate (60) | The dollar rate the owner board uses to turn logged AI cost (USD) into EGP estimates. |
| `WHATSAPP_OWNER_ONLY` | no | on | Set `false` only in tests: turns the owner-only check off. Leave it unset in production. |
| `WHATSAPP_INTAKE` | no | off | Only the starting value: the platform owner changes it on their page (App tracking, Agencies, "Forwarding number"), at once and without a restart, and that choice wins from then on. The forwarding number: brokers forward messages and photos to `WHATSAPP_BUSINESS_PHONE` and they land in their own review list. `on` = every active broker; a comma-separated list of phones = a pilot with those brokers only; anything else = off. Needs `WHATSAPP_ENABLED`. No WhatsApp reply is ever sent. Open it only after Haytham confirms. |
| `APP_FIXES_TOKEN` | no | — | Quick app fixes (`services/appFixes.js`): the secret, 32 characters or more, the app repo's "Quick app fix" workflow uploads a fix with. The same value goes into that repo's GitHub secrets. Unset = nothing can be uploaded. Which phones look for fixes is a separate switch on the owner page (App tracking, Agencies, "Quick app fixes"), off at first. Steps: `docs/OTA_RELEASE.md` in the app repo. |
| `WHATSAPP_APP_SECRET` | yes | — | Meta app secret; every webhook must carry a valid `X-Hub-Signature-256` (fail-closed). |
| `WHATSAPP_VERIFY_TOKEN` | yes | — | The token you type in Meta when subscribing the webhook (`GET /webhook`). |
| `WHATSAPP_ACCESS_TOKEN` | yes | — | System-user token for the Cloud API. |
| `WHATSAPP_PHONE_NUMBER_ID` | yes | — | The bot number's id. |
| `WHATSAPP_API_VERSION` | no | `v25.0` | Graph API version (v25.0 released February 2026; Meta supports a version for about two years, so bump it yearly and check the WhatsApp changelog first). |
| `GEMINI_API_KEY` | yes | — | Production Gemini key (billing on, budget alert set). The eval never uses it. |
| `SUPABASE_URL` | yes for photos | — | Storage project URL (public bucket `listing-images`; the old private bucket `chat-imports` from migration 026 is no longer used and can be deleted in the dashboard). Without it storage runs in a mock mode: photos are not kept. |
| `SUPABASE_SERVICE_ROLE_KEY` | yes for photos | — | Storage key (server only; never in the browser). `SUPABASE_ANON_KEY` is a fallback. |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET` / `R2_PUBLIC_URL` | no | (unset) | Cloudflare R2 storage. When **all five** are set, files go to R2 instead of Supabase Storage (see 2b); unset any one to roll back to Supabase. `R2_PUBLIC_URL` is the bucket's public address (custom domain or `r2.dev`), no trailing slash needed. The key pair is an R2 API token with Object Read & Write on that bucket (server only). |
| `R2_JURISDICTION` | no | (unset) | `eu` for a bucket created in the EU jurisdiction (endpoint `<account>.eu.r2.cloudflarestorage.com`). |
| `R2_PRIVATE_BUCKET` | no | (unset) | A second R2 bucket with **no** public address, for unit document photos and internal project files (needs all five `R2_*`; the same API token must have Object Read \& Write on it). They are then shown through links that work for 10 minutes. Unset = they stay in the main bucket. After setting it, move the existing files: `node --env-file=.env scripts/move-private-files.js` counts them, `--apply` moves them. Do not unset it later: moved files live only there. |
| `MALLOC_ARENA_MAX` | no | `2` (blueprint) | Keeps flyer rendering around 250 MB peak RSS. |
| `PORT` | no | `3000` | Render sets it. |
| `MIGRATE_ON_BOOT` | no | `true` | `false` skips migrations at start (then run `npm run migrate` by hand). |
| `DB_POOL_MAX` / `DB_STATEMENT_TIMEOUT_MS` / `DATABASE_SSL` | no | `20` / `10000` / on in production | Pool size, statement timeout, SSL. |
| `DATABASE_SSL_CA` | no | (unset) | Only for a database reached over the internet whose certificate comes from its own authority: that authority certificate (PEM, or base64 of it). Such a database must show a valid certificate; one on the private network (the current setup) is not checked. |
| `BODY_LIMIT` | no | `512kb` | JSON and form bodies (uploads have their own limits: 10 MB a photo, 5 MB an Excel file). |
| `AI_QUOTA_AGENCY_DAILY` / `AI_QUOTA_BROKER_DAILY` | no | `300` / `150` | Daily AI calls; over the limit the broker is told and nothing is lost. |
| `AI_PRICES_JSON` | no | built-in | Model prices for the cost column, e.g. `{"gemini-3.8-flash":{"inPerM":0.75,"outPerM":3.75}}`. Built in (checked 2026-10-25): 3.8/3.6 Flash $0.75 in / $3.75 out per million tokens, rising to $1.50 / $7.50 on 1 January 2027 (applied automatically by date); 3.5 Flash-Lite $0.30 / $2.50. Rows logged before 2026-10-25 used older prices and under-count cost about 10×. |
| `FLYER_WORKER` / `FLYER_MAX_QUEUE` / `FLYER_TIMEOUT_MS` | no | on / `12` / `45000` | Flyer rendering worker thread. |
| `SLOW_QUERY_MS` | no | `1000` | Slow-query log threshold. |
| `SLOW_REQUEST_MS` | no | `2000` | A website page slower than this is stored in the problem log (kind slow), one row per page per minute. |
| `TELEGRAM_SEND_GAP_MS` | no | `40` | Smallest gap between Telegram sends, so a mass send stays under Telegram's limit of about 30 a second. |
| `UPLOADS_IN_PARALLEL` | no | `5` | How many photo or file uploads (saves, imports) the website handles at once; others are told to retry in a few seconds (code default is `5`, not `16`; `uploadNew` accepts up to 11 × 25 MB = 275 MB/upload, so `5` is ~1.375 GB worst-case — never set to `16`. At a `3g` container limit use `3`; with `5g`–`6g` the default `5` has safe headroom). A form with no file never waits. |
| `AI_UPLOADS_IN_PARALLEL` | no | `5` | The same for uploads the AI reads (adding a unit from a description or voice, voice search, lead and catalogue voice notes), kept apart so a busy AI never blocks saving (code default is `5`, not `16`; up to 200 MB/upload, so `5` is ~1.0 GB worst-case — never set to `16`. At a `3g` container limit use `2`; with `5g`–`6g` the default `5` is safe). |
| `AI_REQUESTS_PER_MINUTE` | no | `300` | Gemini calls per minute for the whole server, all features together; the rest wait in line. Keep it under the per-model limits in AI Studio (Dec 2026: Flash-Lite 4,000, 3.6 and 3.8 Flash 1,000). |
| `WEBHOOK_ALLOW_UNSIGNED` | no | — | Local development only; ignored in production. |
| `WEB_PUSH_PUBLIC_KEY` / `WEB_PUSH_PRIVATE_KEY` | yes | — | VAPID keys for website notifications (web push). Generate once: `node -e "console.log(require('web-push').generateVAPIDKeys())"`. Rotating them turns push off for every broker until they turn it on again in ⚙️ Settings. |
| `LEAD_HASH_KEY` | yes | dev key outside production | Secret for the keyed hash (HMAC-SHA256) of an erased client's phone in `lead_erasures`, so a re-capture can say "this client asked to be deleted" without keeping the number. Generate once: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never rotate it casually: earlier erasures stop matching. |
| `TOKEN_ENCRYPTION_KEY` | for Facebook lead intake | dev test key outside production | 32 random bytes, base64: encrypts Facebook Page tokens in `lead_intakes` (AES-256-GCM, `lib/secretBox.js`). Without it, production refuses to connect a Page. Generate once: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Changing it makes stored tokens unreadable: re-enter each Page token (Update token on `/app/owner`). |
| `WEB_PUSH_SUBJECT` | no | `mailto:support@wehdathub.com` | Contact the push services see (a `mailto:` or `https:` URL). |
| `WA_CREDITS_MONTHLY` | no | `4000` | Message credits per agency per month (1 credit = 1 WhatsApp message the bot sends). An agency's own value in `agencies.wa_credits_monthly` wins. |
| `WA_CREDITS_CEILING_PCT` | no | `110` | Hard ceiling as a % of the credits: past it a broker gets one notice a day, then read ticks only. |
| `WA_GLOBAL_MONTHLY_CEILING` | no | `8000` | All agencies on our one number together, per month: reaching it is the ceiling for everyone. |
| `WA_LOGIN_MONTHLY_CEILING` | no | `200` | Sign-in links per agency per month (not counted in the credits). |
| `WA_PRICE_EGP` | no | `0.21` | Price of one WhatsApp message (EGP, with VAT), stored on each `wa_outbound` row for our cost reports. |
| `SCHEDULER_ENABLED` | no | `true` (off under tests) | Background jobs (follow-ups, match alerts, retention). `false` stops them on this instance. |
| `BOT_PHONE` | no | — | The bot's WhatsApp number with country code. Only `npm run onboard` reads it, to print each broker's start link (a `bot_phone` in the agency file wins). |
| `TELEGRAM_BOT_TOKEN` | no | — | The Telegram bot's token (@BotFather). Error alerts and bug reports are sent to the owner through it. Keep it only in Coolify. |
| `ALERT_TELEGRAM_CHAT_ID` | no | — | The owner's Telegram chat id: where error alerts and bug reports go. Unset = no alerts (errors are still stored in `error_events`). See §6b for how to find it. |
| `BANK_WEBHOOK_SECRET` | for SMS verification | — | Dedicated secret for the trusted bank SMS relay. Send it in `X-Bank-Webhook-Secret` to `POST /api/v1/webhooks/bank-sms`. Enable Bank SMS verification in the platform owner Payments section. An SMS never confirms a payment: each one is sent to the owner on Telegram for review, and the relay gets 503 when that delivery fails so it can retry. With Manual Telegram approval on, a message that exactly matches a waiting payment carries the confirm and cancel buttons (they work from a linked platform-owner Telegram account). |
| `BANK_SMS_SENDERS` | for SMS matching | — | Comma-separated sender ids of the bank or InstaPay alert SMS (for example `CIB,InstaPay`; case and spaces ignored). Only a message whose `sender` is listed is shown as a match (with the buttons); any other sender is forwarded with a note. No message confirms a payment by itself. |
| `ALERT_EVERY_MIN` | no | `60` | At most one alert per distinct error (fingerprint) in this many minutes. Bug reports always alert. |
| `STORAGE_CLEANUP_DELETE` | no | off | The weekly storage check only reports unused photo files (the owner gets a system alert). Set to `true` to let it delete them (files older than a week, 200 per run). Supabase Storage only. |
| `R2_CLEANUP_DELETE` | no | off | The same switch when files are on R2. The weekly check lists the app's own folders in the bucket and compares file names with every text and JSON column of the database except the logs. Read at least one report before setting `true`. Files older than a week only, 200 per run, and nothing at all when more than half look unused. |
| `EXCEL_WORKER` / `EXCEL_TIMEOUT_MS` | no | on / `60000` | The full units export is built in a worker thread, one at a time (three more wait, 512 MB heap cap). `EXCEL_WORKER=false` builds it on the main thread. |
| `PDF_WORKER` | no | on | Payment schedule and offer PDFs render in a worker thread, one at a time (four more wait, max 20 pages, 30 s timeout, 512 MB heap cap). `PDF_WORKER=false` renders them on the main thread. |
| `SCHEDULER_TICK_MS` | no | `60000` | How often each instance looks for due jobs (at least 5000). Each job still runs on one instance at a time. |
| `DEMO_LOGIN_ENABLED` | no | off | `true` turns on the store-review demo sign-in. Off unless set to exactly `true`. Turn it off after the review. While on, the demo broker's AI calls are refused (`AI_OFF`, `lib/ai.js`), so it uses the manual forms and never spends credits. |
| `DEMO_LOGIN_PHONE` | with demo on | — | Normalised phone of the one demo broker (e.g. `201044556666`). The fixed code works for this number only. |
| `DEMO_LOGIN_CODE` | with demo on | — | The fixed six-digit code for the demo broker. Keep it only in Coolify, never in the repo. |
| `DEMO_LOGIN_AGENCY_ID` | with demo on | — | The one agency the demo broker belongs to. The code is refused in any other agency. |
| `STAGING` | no | off | `true` only on the staging copy (`docs/staging.md`): sample data, no messages, fixed sign-in code. Never on live. |
| `STAGING_URL` | no | — | Live only: the staging site's address, shown as a "Staging" link to the test account. |
| `STAGING_LOGIN_CODE` | with staging | — | Staging only: the six-digit sign-in code for the test phones. Keep it only in Coolify. |
| `MAIN_URL` | no | derived | Staging only: the live site's address for "Back to main", when it is not the staging host without `staging.`. |
| `MAP_TILES_URL` | no | empty | Public address of the `.pmtiles` map file (Cloudflare R2, `https://….pmtiles`). Empty = the Map page says it is not set up. The bucket needs a CORS rule that allows `GET` and the `Range` header from the app's address, or the map stays blank. |
| `FIREBASE_SERVICE_ACCOUNT` | no | empty | The Firebase service account key (the whole JSON, one line) for alerts to the mobile app. Empty = app alerts are off; web push and Telegram are unaffected. If it is set but unreadable (not JSON, or missing `project_id`, `client_email` or `private_key`), the server logs one warning at startup and app alerts stay off. Keep it only in the Coolify (OCI) environment settings. The Android build also needs `android/app/google-services.json` (the Release Android workflow writes it from `GOOGLE_SERVICES_JSON_B64`); a local `build-aab.bat` build without it has no phone alerts. |
| `RESEND_API_KEY` | no | empty | Optional Resend API key for transactional billing emails (renewals, payment confirmations, lapsed notices). Empty = email sending is skipped. |
| `EMAIL_FROM` | no | empty | Sender address for transactional emails via Resend (e.g. `Wehdat Hub <billing@wehdathub.com>`). Required together with `RESEND_API_KEY` to send email. |
| `FIREBASE_CLIENT_CONFIG` | no | empty | The phone apps' public Firebase identifiers, one line: `{"android":{"apiKey":"…","appId":"…","projectId":"…","messagingSenderId":"…"},"ios":{…}}`. The app reads them from `/api/v1/config` and switches alerts and crash reports on; empty = both stay off. Not secret, but keep it in Coolify with the key above. |
| `GOOGLE_MAPS_API_KEY` | no | empty | Google key (Geocoding API only, restricted, daily quota capped) used by the owner's "Find missing pins" page as a fallback and check next to OpenStreetMap. Empty = OpenStreetMap only. |
| `GOOGLE_MAPS_BROWSER_KEY` | no | empty | A second, public Google key for the owner's pin review pages: it shows a satellite picture of the pins (Static Maps API only, limited to this website, with a quota cap). Empty = no satellite picture. Never reuse the server key above. |
| `SEARCH_SHADOW_AI` | no | off | `true` makes the AI read every search the quick reader answered alone, quietly after the answer, for the nightly check and word learning (POC). It uses no agency credits. |
| `SEARCH_AI_FIRST` | no | on | During the POC the AI reads every search and the quick reader runs beside it; the differences are kept in the search log. It uses no agency credits (the read has no broker in its context). `false` goes back to the quick reader first (AI only when it is unsure or asked). |
| `SEARCH_AI_FIRST_MIN_CONFIDENCE` | no | `3` | With AI-first on, the AI read is skipped when the quick reader already understood this many of: place, property type, budget (0-3). `4` never skips. Parsed AI reads are also cached 10 min per agency/role/query; counts (local/ai/cache) are logged every 100 parses. |
| `SEARCH_AI_FIRST_DAILY_MAX` | no | `2000` | Most AI-first reads per day across all agencies; past it, searches use the quick reader first until the next day. |
| `SEARCH_SHADOW_DAILY_MAX` | no | `300` | Most quiet AI reads per day (the POC budget). |
| `SUPPORT_TELEGRAM` | no | off | The owner's Telegram username. When set, every signed-in page footer shows "Talk to a person" linking to `t.me/<username>`. 5-32 letters, digits or `_` (a leading `@` is dropped); anything else stops the server at start with a clear message. |
| `OWNER_BROKER_IDS` | no | empty | Broker ids (comma-separated UUIDs) of the product owner. Only they see the app tracking dashboard at `/app/owner` (weekly active agencies and brokers, units/leads/deals, AI cost per agency, errors). Everyone else gets a 404 there. |
| `OWNER_CRASH_URL` | no | empty | The https address of the phone apps' crash reports (Firebase console), opened from the owner's Quality screen. Empty hides the link. |
| `REVENUECAT_PUBLIC_KEYS` | no | empty | JSON map of RevenueCat public SDK keys served by `GET /api/v1/config`: `{"ios":"appl_...","android":"goog_..."}`. Optional at boot; missing key hides in-app purchases on that platform. |
| `REVENUECAT_SECRET_KEY` | no | empty | RevenueCat REST API v1 secret key (`sk_...`) used by `POST /api/v1/plan/iap-sync`, webhook ground-truth checks, and the hourly `store_reconcile` job. Unset = fails closed with `503`. |
| `REVENUECAT_WEBHOOK_AUTH` | no | empty | Shared Authorization header value for `POST /webhooks/revenuecat`. Webhook fails closed (`503`) if neither this nor `REVENUECAT_WEBHOOK_HMAC_SECRET` is set. |
| `REVENUECAT_WEBHOOK_HMAC_SECRET` | no | empty | HMAC-SHA256 signing secret for `X-RevenueCat-Webhook-Signature` on `POST /webhooks/revenuecat` (5-minute replay window over raw body). |
| `REVENUECAT_ENTITLEMENT_ID` | no | `solo_access` | RevenueCat entitlement identifier granted by Solo Monthly IAP. |
| `REVENUECAT_SOLO_PRODUCT_IDS` | no | `wehdathub_solo_monthly` | Comma-separated store product IDs allowed for Solo Monthly IAP (Google Play `:basePlan` suffix is stripped when matching). |
| `REVENUECAT_API_BASE_URL` | no | `https://api.revenuecat.com` | Base URL for RevenueCat REST API v1 calls. |
| `REVENUECAT_SYNC_TIMEOUT_MS` | no | `8000` | Timeout (ms) for server-side RevenueCat REST API calls. |

## 2. Deploys

The old Render service and its `wehdathub.onrender.com` address are retired (2026-12-23); the only address is `https://wehdathub.com`.

* **Deploys:** the `deploy` job in `.github/workflows/test.yml` asks Coolify to deploy after the tests pass on `main`. It needs the GitHub secrets `COOLIFY_DEPLOY_URL` and `COOLIFY_TOKEN`; once they are set, turn Coolify's auto deploy off. While auto deploy is still on, every push to `main` goes live at once, tested or not. A deploy is healthy when `/health` answers `{"status":"healthy"}`. During a deploy the old instance drains: webhooks get 503 (Meta retries) for up to 25 s.
* **Webhook URL in Meta:** `<PUBLIC_BASE_URL>/webhook`, verify token = `WHATSAPP_VERIFY_TOKEN`, field `messages`.
* **Docker / Coolify (alternative to Render):** the root `Dockerfile` (`node:24-bookworm-slim`, multi-arch, so ARM64 servers work) runs `node server.js` as the `node` user on port 3000 with a `/health` check. Set the same env vars in Coolify, including `PUBLIC_BASE_URL` (there is no `RENDER_EXTERNAL_URL` fallback off Render). The disk is still treated as ephemeral: files go to Supabase or R2, never to the container.

## 2a. Production on OCI + Coolify (setup as of 2026-11-28)

* **Where:** one OCI server running Coolify v4 (panel address kept by the owner, not in this public repo). Project `My first project` → environment `production` holds two resources: `wehdathub-app` (this repo, Dockerfile build from `main`, domains `wehdathub.com` + `www.wehdathub.com`, port 3000) and `wehdathub-db` (`postgres:18-alpine`, no public port). The app's `DATABASE_URL` points at `wehdathub-db`, not Supabase.
* **Network:** no Cloudflare proxy in front (DNS goes straight to the server), so `trust proxy` = 1 hop (Coolify's Traefik) is right. If Cloudflare's proxy is ever switched on, `req.ip` becomes Cloudflare's address and per-IP rate limits break: set `TRUST_PROXY_HOPS` to the real number of proxies (2 behind Cloudflare + Traefik). The list of open ports is kept by the owner, not in this public repo.
* **App settings:** health check = the Dockerfile `HEALTHCHECK` on `/health` (Coolify's own check stays off). Memory limit `6g` (confirmed 2026-12-26; raised from historical `3g`) on the 2-core / 12 GB OCI host (shared with Postgres and Coolify) so the default `5`/`5` upload pools have headroom. If ever kept at `3g`, set `UPLOADS_IN_PARALLEL=3`, `AI_UPLOADS_IN_PARALLEL=2`, `NODE_OPTIONS=--max-old-space-size=1536`, `DB_POOL_MAX=15`, and `FLYER_MAX_QUEUE=6` (never set upload pools to `16`). Stop grace period empty = Coolify default 30 s, which covers the 25 s drain. Max restart count `0` = no limit. Rolling update drain 5 s. Deploys come from the `deploy` job (see Deploys). Environment values hidden in logs.
* **Database backups:** schedule `0 3 * * *` UTC (05:00 Cairo in winter, 06:00 in summer; Coolify's timezone field is fixed to UTC), all databases, timeout 3600 s. Uploaded to the backup storage set in Coolify (a private Cloudflare R2 bucket, Western Europe location, standard non-EU endpoint `<account-id>.r2.cloudflarestorage.com`, region `auto`, path-style URLs). R2 credentials are an **account** API token with Object Read & Write on that bucket only, no expiry. Retention: R2 30 backups / 30 days / 8 GB max; local copy 3 backups / 3 days. Alert if no backup for 2 days. First run 2026-11-28 succeeded (8.2 MB). Restore: `wehdathub-db` → Backups → Import backup (test a restore into a scratch database before you need it; last drill 2026-12-11: latest dump restored into a throwaway postgres:18 container, 127 tables, row counts matched live apart from changes made after the dump). A restore brings back clients erased since the backup (save `SELECT * FROM lead_erasures` from the live database first, then erase those clients again after the restore), may send again notifications that were held when the backup ran, and does not cover photos: R2 files have no backup (the database only).
* **Dashboard backup status:** set `BACKUP_R2_ENDPOINT`, `BACKUP_R2_BUCKET`, `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY` (read-only token; optional `BACKUP_R2_PREFIX`) so the owner settings page shows the last backup.
* **Monitoring:** server metrics (Sentinel) are on. Coolify notifications go to Telegram through the same bot (`TELEGRAM_BOT_TOKEN`) to the owner chat (`ALERT_TELEGRAM_CHAT_ID`): deploy failed, backup failed, container stopped, server unreachable, disk usage. App errors still alert separately from the app itself.
* **Redis:** not used. Rate limits and job locks live in Postgres, so they survive restarts and work across instances. Two guards do not: repeated form submits (`lib/requestIds.js`, 2 minutes) and repeated bot button taps (`lib/tapGuard.js`) are kept in each process's memory, so a restart forgets them and a second instance would not see the first one's. Small caches are per process too. Before running two instances, move those two guards to Postgres or pin each person to one instance.
* **Coolify updates:** auto-update is best off; update by hand about monthly, after a backup, at a quiet hour.
* **Known noise:** Coolify's "Cannot connect to real-time service" banner affects only its own dashboard refresh, not the app.

## 2b. Storage on R2

* **Switch:** set all five `R2_*` settings (section 1). Object keys are the same as in Supabase (`listings/…`, `thumbs/…`, `<agency>/brand/…`), so the database is not rewritten. Old rows that still hold a full Supabase link (`…/storage/v1/object/public/listing-images/<key>`) are shown from R2 under the same key. Rollback: unset an `R2_*` setting and redeploy; files written to R2 meanwhile must be copied back by hand.
* **Bucket access:** the bucket must be public for reading, through a custom domain (preferred; Cloudflare caches it) or the `r2.dev` address. `R2_PUBLIC_URL` is that address.
* **CORS (needed for direct photo uploads from the website):** on the bucket, allow `PUT` from the site origin (`PUBLIC_BASE_URL`), allowed headers `content-type`, `cache-control`, `x-upsert`. The app does not need CORS. Signed upload links are presigned `PUT` URLs valid 2 hours that sign only the host.
* **Copy existing files first:** `node --env-file=.env scripts/copy-storage-to-r2.js --dry-run`, then without `--dry-run`. It needs the Supabase and R2 settings, copies every object of `listing-images` one at a time under the same key and content type, skips keys already in R2 and prints counts only. Run it again right before switching, so files uploaded meanwhile are copied too.

## 3. Migrations

* Files live in `db/migrations/` (`NNN_name.sql`, or `NNN_name.js` exporting `up(client)`). They run in numeric prefix order at start (unless `MIGRATE_ON_BOOT=false`), each in its own transaction, under an advisory lock (including `CREATE TABLE IF NOT EXISTS schema_migrations`) so two instances never race or run them twice, and are recorded in `schema_migrations`.
* By hand: `npm run migrate` (reads `.env`). Check what ran: `SELECT * FROM schema_migrations ORDER BY version;`.
* A failed migration stops the start (`Migration 00X_… failed: …`) and rolls back that file only; fix it, deploy again.
* Adding one: new file with the next unique number (new duplicate numeric prefixes are rejected; historical pairs `061`, `064`, `077`, `104`, `110`, `220`, `241` are frozen because they are already applied in `schema_migrations`), never edit an applied one, keep it idempotent where SQL allows (`IF NOT EXISTS`), run `npm run schema:reference` and commit `SCHEMA_REFERENCE.sql` (a test fails otherwise). There is no automatic down-migration: undo with a new forward migration.
* Release 2 added `005_agency_slug` … `009_share_links` (slugs, web sign-in and sessions, rate limits, saved searches, imports, share links).
* Release 3: `012_notifications` (`notifications`, `push_subscriptions`, `brokers.notify_prefs`, agency credits and caps).
* Release 3 starts with `010_lock_public_api` (Supabase's Data API locked out: RLS on every table, no grants for `anon`/`authenticated`; **every new table must `ENABLE ROW LEVEL SECURITY`**, a test fails otherwise) and `011_crm_settings` (`agencies.crm_settings`, `crm_jobs`).

## 3b. Scheduler

* Every instance ticks once a minute; each job runs on one instance (advisory lock + the `crm_jobs` row). On Render Free the service sleeps when idle: jobs catch up once when it wakes.
* State: `SELECT name, last_started_at, last_finished_at, last_status, last_error, run_count FROM crm_jobs ORDER BY name;`
* `session_cleanup` (daily) removes import plans a week after they expire (35 days after an import was applied, so its 30-day undo still works) and sign-in sessions 30 days after they ended, except each person's newest.
* `match_sweep` stops after 3 minutes and keeps its place in its watermark (`resume`), so the next run carries on instead of starting again.
* A failed job with no finish time timed out and may still be running. Another instance waits until it finishes or reaches the stale threshold (at least 10 minutes from the recorded start).
* Telegram updates are recorded in `inbound_messages` before acknowledgement. The `telegram_updates` job retries claims older than 10 minutes, up to three attempts within 24 hours. Successful and exhausted updates drop their payload while retaining the update ID for deduplication.
* History: `SELECT operation_type, status, metadata, created_at FROM operation_logs WHERE operation_type LIKE 'crm_job_%' ORDER BY created_at DESC LIMIT 50;`
* Run a job again now: `UPDATE crm_jobs SET last_started_at = NULL, last_status = NULL WHERE name = '<job>';` (it runs on the next tick).

## 4. Onboarding an agency

**Easiest:** the CRM owner adds an agency on `/app/owner` (**More** → **New agency**): name, logo link, owner's name and mobile, pilot or trial. The owner's one-time Telegram link (7 days) is shown once; send it by hand. Only the CRM owner (`OWNER_BROKER_IDS`) sees the card. Full steps: `docs/agency-onboarding.md`.

The terminal route below is for bulk setups.

1. Copy `docs/pilot/agency.example.json`, fill the agency (name, optional `slug` for public links — lower-case letters, digits and dashes — colours, logo `https://` URL) and brokers (name, Egyptian mobile, role `broker`/`admin`/`owner`/`manager`, `lang` `ar`/`en`). At least one admin, owner or manager. Optional `code_prefix` (1–4 Latin letters) sets the agency's unit code letters (`NH` → auto codes `NH-V12`); without it they come from the agency's name and a manager can change them on 📊 My usage. Set `telegram_bot` (or `TELEGRAM_BOT_USERNAME`) so `onboard` prints each broker's one-time Telegram start link, and `bot_phone` (or `BOT_PHONE`) for WhatsApp start links. The file's `_notes` explain each field.
2. `npm run onboard -- my-agency.json --dry-run`, then without `--dry-run`. Re-running is safe (agency by name, brokers by phone). It prints the slug, the web app address and each broker's **start link** (`wa.me/<bot>?text=مساعدة`, or `help` for English brokers).
3. Telegram brokers: send each their Telegram start link privately (one tap on *Start* links their account; one use, 7 days; re-run `onboard` for fresh ones), then `docs/pilot/telegram-howto-ar.md` and `web-howto-ar.md` (or the `-en` versions). WhatsApp brokers must message the bot once before it can reply: send them their start link (one tap, then send), then `docs/pilot/broker-howto-ar.md` and `web-howto-ar.md`, or `broker-howto-en.md` and `web-howto-en.md`.
4. Deactivating a broker: `npm run onboard -- --deactivate my-agency.json 0101…` — the bot stops answering them, their web sessions end at once, their leads go to the unassigned pool and every manager gets one "N leads to reassign" notification (P6). Don't deactivate with a bare `UPDATE brokers SET is_active = false`: their leads would stay with nobody.

The first account a sign-up creates is the agency's **owner** (role `owner`). Migration `057` gave the same role to the earliest admin of any agency that had none. Old `admin` rows are managers (same powers as `manager`) and keep working.

## 4b. Telegram bot

1. In Coolify, set `TELEGRAM_BOT_TOKEN` (from @BotFather; the owner sets it, never paste it in chat), `TELEGRAM_WEBHOOK_SECRET` (random, see §1) and `TELEGRAM_BOT_USERNAME` (`Wehdat_Hub_bot`). `PUBLIC_BASE_URL` must be `https://`.
2. Deploy. On every start the server calls `setWebhook` (with the secret), sets the *WehdatHub* menu button (opens `/app/tg`, the website inside Telegram) and the `/help` `/login` commands. Render's log shows `[TELEGRAM] webhook and menu set`; `[TELEGRAM] setup failed: …` means the token or URL is wrong.
3. Check from any machine: `https://api.telegram.org/bot<token>/getWebhookInfo` shows our URL and `pending_update_count`. Only the owner runs this (it needs the token).
4. Brokers link with their start link or by tapping *📱 Share my number* in the bot (only their own number counts). Telegram replies, alerts and sign-in links are free (`tg_outbound`, never in the credits).
5. To switch the WhatsApp bot off, set `WHATSAPP_ENABLED=false` (clients' `wa.me` links and the "Send on WhatsApp" buttons keep working).
6. Rotating the token: revoke it in @BotFather, put the new one in Coolify, redeploy. Rotating the secret: change it in Coolify and redeploy.

## 5. Rotating secrets

| Secret | Steps | Effect |
| :--- | :--- | :--- |
| `WHATSAPP_ACCESS_TOKEN` | Meta Business → System users → generate a new token (permissions `whatsapp_business_messaging`, `whatsapp_business_management`) → update in Coolify → redeploy → revoke the old one. | Sends fail until the new token is live. |
| `WHATSAPP_APP_SECRET` | Meta app → Settings → Basic → reset the app secret → update in Coolify at once → redeploy. | Webhooks signed with the new secret get 401 until the deploy is live; Meta retries them. |
| `WHATSAPP_VERIFY_TOKEN` | Change in Coolify, redeploy, then re-verify the webhook in Meta with the new value. | Only used when (re)subscribing. |
| `GEMINI_API_KEY` | Google AI Studio → create a key in the billed project → update in Coolify → redeploy → delete the old key. | While no key works, search falls back to the local parser and adding by AI asks to retry. |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project settings → API → roll the key → update in Coolify → redeploy (R2: rotate the R2 API token in Cloudflare and update `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`). | Photo uploads fail until updated. |
| `LEAD_HASH_KEY` | Only if it leaked. Set the new value in Coolify and redeploy. | Clients erased before the change are no longer recognized on re-capture. |
| `DATABASE_URL` password | Change the `wehdathub-db` password in Coolify (database → General) → update `DATABASE_URL` in `wehdathub-app` → redeploy both. | The service cannot start without it. |

Web sign-in has no shared secret to rotate: tokens and sessions are random and stored only as hashes.
* Sign one broker out everywhere: `UPDATE web_sessions SET revoked_at = NOW() WHERE broker_id = '<id>' AND revoked_at IS NULL;`
* Sign everyone out: `UPDATE web_sessions SET revoked_at = NOW() WHERE revoked_at IS NULL;`
* Kill a client share link: `UPDATE share_links SET revoked_at = NOW() WHERE listing_id = '<listing id>';` (all links of that unit).

## 6. Reading `operation_logs`

`operation_logs` is append-only, with one exception below. The privacy job rolls up usage and search details after 90 days, and also turns `tg_outbound`, `web_failed`, `app_failed` and `unit_write_refused` rows older than 90 days into daily counts (`log_daily_summary`) and removes them. It also removes read notifications after 90 days, any notification after 180 days (never one still waiting to be sent) and emptied inbound rows after 180 days.

The site is checked from outside every 15 minutes by `.github/workflows/health.yml` (GitHub emails on failure; add the `ALERT_BOT_TOKEN` and `ALERT_CHAT_ID` repository secrets for a Telegram message too). GitHub can start scheduled runs late and pauses them after 60 days without repository activity.

The failure digest reads the previous 24 hours without changing audit records.

The owner board Overview shows unique enabled brokers and agencies using Search, web/mobile unit saves, web import apply, mobile WhatsApp import saves, and lead creation. Repeat brokers used the same feature in the selected period and the preceding period of the same length. These counts use first-party records.

Mobile product analytics uses the existing Firebase SDK when enabled for the app's Firebase project. Selected share/contact events go directly to Google Analytics with a server fallback when the SDK is unavailable. The in-product import report still uses server events. Verify Android and iOS in Firebase DebugView, and verify crash delivery from signed release builds separately. The website loads no third-party analytics script; its use is counted on our own server (`usage_events`). Product events use fixed event names, codes and counts. Keep client details and free text out of Analytics.


Every operation writes one row (success or failure): `agency_id`, `broker_id`, `listing_code`, `operation_type`, `status`, `error_code`, timings (`total_duration_ms`, `gemini_ms`, `db_ms`, …), tokens, `model_used`, `estimated_cost_usd`, `metadata` (JSON), `created_at`. Apart from the four row types above, **never delete or truncate it**; it is the audit trail and the AI quota reads it.

Useful `operation_type` values: `search_query` (`metadata.channel` text|voice|web), `search_parse`, `listing_extraction`, `audio_transcription`, `lead_update` (AI calls with tokens and cost; `metadata.free` = not charged on its own), `search_action`, `client_command` (one per charged user action, `services/aiCharge.js`), `draft_review`, `draft_commit`, `listing_edit`, `listing_price_update`, `listing_status_*`, `wa_outbound` (every WhatsApp send), `tg_outbound` (every Telegram send: free, never in the credits), `web_login_link`, `web_login`, `web_login_telegram` (the website opened from the bot), `web_unit_create`, `web_unit_edit`, `web_unit_extract`, `web_import_plan`, `web_import_apply`, `web_bulk_edit`, `share_opened`. Release 3: `lead_capture` and `lead_import` (outcome and `L-` reference only, never a name or phone), `web_lead_extract`, `crm_job_<name>` (one row per scheduler run), `bulk_excel_import` (WhatsApp Excel upload), `command_inventory_stats`.

Notification kinds (`notifications.kind`): `assignment`, `follow_up` (reminders, viewings and the 24-hour nudge), `match`, `share_opened`, `hot_client`, `manager_alert` (credits, leads to reassign, retention warnings).

```sql
-- Failures in the last 24 hours
SELECT operation_type, status, error_code, count(*) FROM operation_logs
WHERE created_at > now() - interval '24 hours' AND status NOT IN ('success', 'zero_matches', 'not_search')
GROUP BY 1, 2, 3 ORDER BY 4 DESC;

-- AI cost per agency per day (USD)
SELECT agency_id, date_trunc('day', created_at) AS day, round(sum(estimated_cost_usd)::numeric, 4) AS usd, count(*) AS calls
FROM operation_logs WHERE gemini_ms > 0 GROUP BY 1, 2 ORDER BY 2 DESC, 3 DESC;

-- Search latency (p50 / p90, ms) by channel, last 7 days
SELECT metadata->>'channel' AS channel,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY total_duration_ms) AS p50,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY total_duration_ms) AS p90, count(*)
FROM operation_logs WHERE operation_type = 'search_query' AND created_at > now() - interval '7 days' GROUP BY 1;

-- Web use: sign-ins, units added/edited, imports, client opens per agency (last 30 days)
SELECT agency_id, operation_type, count(*) FROM operation_logs
WHERE created_at > now() - interval '30 days'
  AND operation_type IN ('web_login', 'web_unit_create', 'web_unit_edit', 'web_import_apply', 'share_opened')
GROUP BY 1, 2 ORDER BY 1, 2;

-- Sign-in links that WhatsApp did not deliver (24-hour window closed): the broker should send «دخول»
SELECT broker_id, created_at FROM operation_logs WHERE operation_type = 'web_login_link' AND status <> 'success' ORDER BY created_at DESC LIMIT 20;
```

## 6b. Errors and bug reports (`error_events`)

Every error the service catches is stored in `error_events` and, when `ALERT_TELEGRAM_CHAT_ID` is set, the owner gets a Telegram message (🚨 `#E<id>`): bot turns on WhatsApp and Telegram (the broker sees the same `#E<id>` in the "temporary error" reply), webhook processing, boot recovery, website pages (the error page shows `#E<id>` and a "Report a problem" link), other HTTP routes, scheduler jobs, unhandled rejections and crashes (`source = 'process'`; the process then exits and Render restarts it), and script errors in brokers' browsers (`source = 'client'`, 20 an hour per broker). The same error (same fingerprint: source, type, message without numbers or ids, first frame in our code) alerts at most once per `ALERT_EVERY_MIN`; the alert says how often it happened in the last 24 hours.

Brokers report problems with *bug …* / *عطل …* in the bot (older *بلاغ* and *مشكلة* still work; a bare word asks for the description; the next message is the report), or 🐞 "Report a problem" at the bottom of every website page. They get `#R<id>`; the owner gets a 🐞 Telegram message every time (10 reports an hour per broker at most). A report keeps the broker's last actions (`operation_logs` types and statuses of the last 2 hours) and their recent `#E` ids, so it can be traced. Phone numbers (10+ digits) are masked to their last 3 digits before anything is stored or sent.

* **Finding the owner's chat id:** link your own broker account on the Telegram bot, then `SELECT name, telegram_chat_id FROM brokers WHERE telegram_chat_id IS NOT NULL;` and set `ALERT_TELEGRAM_CHAT_ID` to yours in Coolify. (Before Release 3T: message @userinfobot on Telegram, which replies with your id; you must also send /start to the bot once so it may write to you.)
* Latest errors: `SELECT id, source, message, path, created_at FROM error_events WHERE kind = 'error' ORDER BY id DESC LIMIT 20;`
* One error in full: `SELECT * FROM error_events WHERE id = 42;` (the stack, the broker, the message id; then `SELECT payload FROM inbound_messages WHERE msg_id = '<msg_id>';` for what the broker sent).
* Most frequent this week: `SELECT fingerprint, min(message) AS message, count(*) FROM error_events WHERE kind = 'error' AND created_at > now() - interval '7 days' GROUP BY 1 ORDER BY 3 DESC;`
* Open bug reports: `SELECT id, source, message, path, metadata, created_at FROM error_events WHERE kind = 'report' AND resolved_at IS NULL ORDER BY id DESC;` Close one with `UPDATE error_events SET resolved_at = now() WHERE id = 42;`
* Rows are deleted after 90 days by the `privacy` job.

## 7. Reading `agency_outbound_daily`

The view counts WhatsApp messages the bot sent per agency per Cairo day, from `wa_outbound` rows: `sent` (accepted by WhatsApp) and `failed` (refused, dropped or errored).

```sql
-- This month per agency
SELECT a.name, sum(o.sent) AS sent, sum(o.failed) AS failed
FROM agency_outbound_daily o JOIN agencies a ON a.id = o.agency_id
WHERE o.day >= date_trunc('month', now() AT TIME ZONE 'Africa/Cairo')
GROUP BY 1 ORDER BY 2 DESC;

-- Daily trend for one agency
SELECT day, sent, failed FROM agency_outbound_daily WHERE agency_id = '<id>' ORDER BY day DESC LIMIT 30;

-- What is sent (reply kinds, sign-in links, opened alerts)
SELECT metadata->>'kind' AS kind, count(*) FROM operation_logs
WHERE operation_type = 'wa_outbound' AND created_at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC;
```

Sizing: replies inside the 24-hour window are free up to Meta's monthly allowance per number (about 1,000), then about 0.19 EGP each. Many `failed` rows on one day usually mean an expired access token or brokers outside their 24-hour window (error 131047).

## 7b. Notifications and message credits

* **One notification, one channel.** Each alert is one `notifications` row per broker and event (`UNIQUE (broker_id, dedupe_key)`: never twice). It goes on WhatsApp when the broker chose WhatsApp for that kind (⚙️ Settings), their 24-hour window is open and the agency is below 100% of its credits; otherwise, or when WhatsApp refuses it, as web push; with no push either, it waits in the website inbox (🔔). Alerts of the same kind within 2 minutes go out as one message; quiet hours (default 22:00–08:00 Cairo) hold them until the end. The scheduler job `notifications` releases held and merged ones.
* **Credits:** every accepted WhatsApp send is a `wa_outbound` row (`metadata`: `kind`, `action`, `egp`). At 50/80/100% a one-line hint rides on a reply already being sent (once per broker per level per month); managers get an 80% and 100% alert. At 100% notifications move to the website and replies continue. At the ceiling (110%, the global ceiling, or a broker's cap) a broker gets one notice a day, then only read ticks. Sign-in links have their own ceiling. Brokers linked to Telegram get alerts and sign-in links there for free; a broker who picks Telegram but isn't linked gets them on the website (`reason = not_linked`), never on paid WhatsApp.

```sql
-- Credits used this month per agency (Cairo month), with the estimated cost
SELECT a.name, COALESCE(a.wa_credits_monthly, 4000) AS credits, count(o.*) AS used,
       round(sum((o.metadata->>'egp')::numeric), 2) AS egp
FROM agencies a LEFT JOIN operation_logs o ON o.agency_id = a.id AND o.operation_type = 'wa_outbound' AND o.status = 'success'
 AND o.created_at >= date_trunc('month', now() AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo'
 AND COALESCE(o.metadata->>'kind', '') <> 'web_login_link'
GROUP BY a.id ORDER BY used DESC;

-- Set an agency's credits and caps (NULL = server default / off)
UPDATE agencies SET wa_credits_monthly = 6000, wa_broker_daily_cap = NULL, wa_broker_weekly_cap = 400 WHERE id = '<agency id>';

-- The notification log: who got what, on which channel, why
SELECT n.created_at, b.name, n.kind, n.channel, n.reason, n.status FROM notifications n JOIN brokers b ON b.id = n.broker_id
WHERE n.agency_id = '<agency id>' ORDER BY n.created_at DESC LIMIT 50;
```

**The 10% alarm.** Check weekly: an agency whose month-to-date pace ends the month more than 10% over its credits reaches the hard ceiling (110%) before the month ends, and its brokers drop to read ticks. Raise its credits, or move its heavy work to the website (the CRM guide's "Do these on the website" table), before that happens.

```sql
-- Projected month-end use vs credits; alarm when over 110%
WITH m AS (
  SELECT date_trunc('month', now() AT TIME ZONE 'Africa/Cairo') AS start,
         extract(day FROM now() AT TIME ZONE 'Africa/Cairo') AS day,
         extract(day FROM date_trunc('month', now() AT TIME ZONE 'Africa/Cairo') + interval '1 month - 1 day') AS days
)
SELECT a.name, COALESCE(a.wa_credits_monthly, 4000) AS credits, count(o.*) AS used,
       round(count(o.*) / m.day * m.days) AS projected,
       round(count(o.*) / m.day * m.days / COALESCE(a.wa_credits_monthly, 4000) * 100) AS projected_pct,
       round(sum((o.metadata->>'egp')::numeric), 2) AS egp_so_far
FROM agencies a CROSS JOIN m
LEFT JOIN operation_logs o ON o.agency_id = a.id AND o.operation_type = 'wa_outbound' AND o.status = 'success'
 AND o.created_at >= m.start AT TIME ZONE 'Africa/Cairo' AND COALESCE(o.metadata->>'kind', '') <> 'web_login_link'
GROUP BY a.id, m.day, m.days
HAVING count(o.*) / m.day * m.days > 1.1 * COALESCE(a.wa_credits_monthly, 4000)
ORDER BY projected_pct DESC;
```

* `agencies.crm_settings` (JSON, default `{}`) is reserved for per-agency CRM options; nothing reads it yet, so leave it empty.
* Push subscriptions: `push_subscriptions` (removed when the browser answers 404/410). Turn a broker's push off: `DELETE FROM push_subscriptions WHERE broker_id = '<id>';`

## 7c. Leads (CRM)

* Leads live in `leads` (one row per client per agency; `phones` holds up to 3 numbers), their history in `lead_events` (append-only; an undo is a new event). Names and phones never go to `operation_logs` (`lead_capture` rows carry the outcome and the `L-` reference only).
* Who has what: `SELECT assigned_broker_id, stage, count(*) FROM leads WHERE agency_id = '<id>' GROUP BY 1, 2;`
* A broker leaves: `npm run onboard -- --deactivate <agency.json> <phone>` (see §4).
* **Match alerts:** the `match_sweep` job (every 5 minutes) alerts brokers when a unit newly fits a client's request. Its last run: `SELECT last_started_at, last_status, watermark FROM crm_jobs WHERE name = 'match_sweep';` What a lead was matched with: `SELECT status, count(*) FROM lead_matches WHERE lead_id = '<id>' GROUP BY 1;` Brokers get at most 10 match alerts a Cairo day.
* **Follow-up reminders:** the `follow_up_reminders` job (every minute) reminds brokers of due follow-ups and viewings and nudges once about new leads nobody contacted in 24 hours. Its last run: `SELECT last_started_at, last_status FROM crm_jobs WHERE name = 'follow_up_reminders';` A reminder that didn't come: `SELECT next_follow_up_at, follow_up_status, follow_up_reminded_at, assigned_broker_id FROM leads WHERE ref = <n> AND agency_id = '<id>';` (no assignee means no reminder; a stamped `follow_up_reminded_at` means it went to the inbox, held until quiet hours end if needed). To remind again, set the follow-up again.
* **Client privacy (PDPL):** a client asks for their data: a manager opens the client on the website and taps 📦 Export (a zip; 10 an hour). A client asks to be deleted: a manager types the last 4 digits of the client's number under 🗑️ Erase; this cannot be undone, and deals keep only the unit and the money. The `privacy` job erases clients with no activity for 18 months (managers get a warning 30 days before; a tenant is kept until their lease ends) and clears stored WhatsApp payloads after 7 days. Its last run: `SELECT last_started_at, last_status FROM crm_jobs WHERE name = 'privacy';` Never clear `operation_logs`; it holds no client names or numbers.
* **Importing a client list:** `/app/leads/import` (CSV or Excel, up to 2,000 rows; template at `/app/leads/import/template.xlsx`). The preview writes nothing; Import runs in the background, so the broker can leave the page. A stuck import: `SELECT id, status, result FROM web_imports WHERE kind = 'leads' ORDER BY created_at DESC LIMIT 5;` — a restart mid-way leaves it `processing` with `result.done` rows saved (each row is its own transaction, so nothing is half-written); the rest is re-imported by uploading the same file again (already-saved rows show as merges).
* **Needs manager flags:** one open flag per lead (`leads.flagged_at`, `flag_note`, `flagged_by`); each step is an event (`flag`, `flag_handled`) with the note or reply. Open flags for an agency: `SELECT ref, flagged_at, flag_note FROM leads WHERE agency_id = '<id>' AND flagged_at IS NOT NULL ORDER BY flagged_at;`. A broker sets a flag from the web stage form, from Telegram (🔄 Stage → 🙋 Needs manager, then an optional note or "Send without a note"), or by voice or text ("محتاج المدير في ليد …", confirmed before saving). A manager marks it handled from the web (optional reply) or Telegram (Stage → ✅ Handled, optional reply). Alerts go to managers (not the flagger) unless the lead is private.
* **Share target:** on Android, once the site is installed, WhatsApp's Share menu offers WehdatHub; the shared text opens `/app/share` → the add-lead form (nothing is saved until the broker taps Save). The text travels in the URL (GET), so it can appear in the browser history of that phone.

## 7d. Switching to the backup number

If Meta blocks or restricts the bot's number:
1. In WhatsApp Manager add the backup number to the same WhatsApp Business account, verify it and give it the display name.
2. Set `WHATSAPP_PHONE_NUMBER_ID` to the new number's id (and `BOT_PHONE` to the number) in Coolify; redeploy. The access token and webhook stay the same.
3. Run `npm run onboard -- <agency.json>` again for each agency: it changes nothing in the data and prints new start links. Send each broker theirs: the bot can't write first on a new number (no 24-hour window yet).
4. Old client share links keep working (they point at the website, not the number). Approved message templates belong to the account, not the number.

## 7e. Roles, private details and the activity log

* **Roles:** `owner` (agency owner: plan and payments, adding and removing managers, the secret-details switch, marking units private, deleting agency data), `manager` (and legacy `admin`: inventory, leads, imports, settings), `broker` (their own units and leads, the units they can see). The CRM owner (the product owner, `OWNER_BROKER_IDS`) is separate and sees `/app/owner` only.
* **Secret details:** `agencies.crm_settings->>'secret_details'` is `restricted` (default: the unit's broker and managers see owner, unit number, address, location and commission) or `all`. Under `restricted`, another broker's ask is a row in `unit_access_requests` (`pending`, then `approved` or `declined`; an approval lasts 30 days). Who answers: managers; the agency owner only when the agency has no active manager. Asks come from the search results and bot cards ("🔒 Ask details"); each step is in `operation_logs` (`secret_details_request`, `secret_details_decision`, `secret_details_scope`).
* **Private units:** `listings.is_private` (migration `054`). Hidden from every query except for the agency owner, managers included; the guard is `lib/visibility.js` with `tests/visibility-guard.test.js`. Jobs have no viewer, so they never see private units or leads.
* **Unit owners:** `unit_owners` (merged by phone within the agency), `listings.owner_id`, history in `unit_owner_events` (migrations `056`). Brokers see an owner only through a unit they can see.
* **Activity log:** `/app/activity-log` shows `operation_logs` for managers and the agency owner, 90 days, 50 per page.
* **Imports:** Managers can import Excel sheets and WhatsApp posts at `/app/import`. Data entry staff can import WhatsApp posts. Attach selected photos to posts during review. Direct photo import by unit code is no longer available. Spreadsheets sent to the bot in chat are no longer imported (the bot points to the website). Templates are generated by `lib/importTemplate.js`: mandatory columns red, optional grey, a Read me sheet and two marked dummy rows (delete them before a real import). Routes: `/app/import/template.xlsx`, `/app/leads/import/template.xlsx`.

## 7f. Lead intake from Facebook lead ads (direct webhook)

* The owner connects an agency's Page on `/app/owner` under **More** → **Facebook leads** (name, source, Page ID, Page access token, quiet days). The app checks the token with Graph and subscribes the Page to `leadgen`. Table: `lead_intakes` (the token is stored in `page_token`, never shown or logged; `token_hint` is its last 4); every lead is in `lead_intake_log` (last 4 digits of the phone only).
* Meta calls `POST /webhook/leadgen` (verify: `GET /webhook/leadgen`, same `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET` as `/webhook`). Setup steps, permissions and App Review notes are in `docs/facebook-lead-ads.md`. Test with 🧪 Test on `/app/owner`, which saves nothing.
* The Page token is stored encrypted (AES-256-GCM, `lib/secretBox.js`, key `TOKEN_ENCRYPTION_KEY`) and decrypted only to call Graph; every Graph call carries `appsecret_proof`. Without the key, production refuses to connect a Page. Changing the key makes stored tokens unreadable: press 🔑 Update token on each Page.
* A dead token (Graph code 190, or permission codes 10/200/283) marks the intake `disconnected` once: no Graph call is made for it, you get a Telegram alert, the agency's managers get an in-app alert and a red banner on `/app/sources` and `/app/owner`. Get a new Page token from the agency and press 🔑 Update token on the **Facebook leads** tab (or 🧪 Test if the token was only fixed on Facebook's side). A temporary error (5xx, network, rate limit) is retried once and logged; it never disconnects.
* **Facebook leads** (under **More** on `/app/owner`) shows each Page's health, last lead, leads for 24 hours, 7 and 30 days, failures, repeats, last error and the newest 20 log rows. One grouped query, no extra indexes.
* Revoke stops an intake: the token is deleted and the Page unsubscribed (best effort).

## 7g. Market analytics (aggregates, per-agency switch)

* What it is: anonymous aggregates (searches by band, market cells per area/type/bedrooms, monthly lead funnel) collected every night; details and privacy rules in `docs/analytics-plan.md`. Tables: `analytics_search_daily`, `analytics_market_daily`, `analytics_funnel_monthly`, `analytics_meta`, plus the history `listing_prices` and `listing_status_events` (filled by triggers on `listings`).
* Job `analytics_nightly` (checked every 3 hours; runs once a day after 02:00 Cairo, or at the first tick after wake-up on Render Free). State: `SELECT * FROM crm_jobs WHERE name = 'analytics_nightly';` and the last run with counts: `SELECT value FROM analytics_meta WHERE key = 'last_run';` (also on the **Market analytics** tab of `/app/owner`).
* Run it again now: `UPDATE crm_jobs SET last_started_at = NULL, last_status = NULL, watermark = '{}' WHERE name = 'analytics_nightly';` (runs on the next tick). It is safe to repeat: day and month rows are replaced and search counts move forward with a marker (`analytics_meta.search_rolled_through`).
* A failed run (time budget 60 s, 150,000 rows per step) shows as a failed job and is reported through the usual job error path; the next tick retries.
* Search counting also runs just before the 90-day prune of `search_log`; if it fails, old searches are kept.
* Switch it on for an agency: **/app/owner** → **More** → **Market analytics** → "Turn on" beside the agency, or the agency's own page (**/app/owner/agencies/:id**) → Market analytics. Off by default. Once on, that agency's managers and owner (not brokers) get the **Market** page (`/app/market`) and a menu item; off removes both at once. The mobile app has no insights endpoint yet.
* Export the aggregate tables as CSV from the same place (`/app/owner/analytics/market_daily.csv`, `funnel_monthly.csv`, `search_daily.csv`).
* Thresholds live in `domain/analyticsPrivacy.js` (5 agencies, 10 rows). Changing them only affects rows written from then on.

## 7h. Ask assistant QA loop (local only)

- **Seed:** `npm run qa:seed` (after `node --env-file=.env scripts/seed-ask.js seed`). Adds leads in every queue, viewings, deals, sources, lost reasons, leases and stale units, all tagged "QA " with fake `2010000xxxxx` phones; running it again replaces only its own rows. It refuses a database that is not localhost.
- **Run:** `npm run qa:assistant` asks every question of `tests/fixtures/assistant-questions.json` as owner, manager and broker1, with no AI (`--ai` allows it; `--only <id>`, `--fixture <file>`, `--agency <id>`). Exit code 1 when anything fails. Counts only, no client names.
- **Misses:** brokers' thumbs-down (`POST /api/v1/assistant/feedback`) and the automatic "didn't get that" are kept in `assistant_feedback` for 90 days (job `assistant_feedback_sweep`). Questions are scrubbed first (phones, emails and digit runs of 7+ become `#` / `@`, 200 characters). Read them with `node --env-file=.env scripts/assistant-misses.js [--days 7] [--agency <id>]`.
- **Weekly loop:** read the misses, add the real ones to the fixture (with the expected route), run `npm run qa:assistant`, fix the router, run again.

## 8. Common problems

| Symptom | Cause and fix |
| :--- | :--- |
| `Startup failed: Missing required environment variables: …` | Set the named variables in Coolify and redeploy. |
| Webhooks answer 401 | `WHATSAPP_APP_SECRET` does not match the Meta app. |
| Brokers get no reply | Check `/health`, then Logs; `wa_outbound` rows with `failed`; the broker may be inactive or unregistered (they get the "not registered" notice once a day). |
| "حد الذكاء الاصطناعي اليومي" messages | The daily AI quota is spent (`AI_QUOTA_*`) or Gemini billing is off. |
| A sign-in link never arrives (web form) | The broker's 24-hour WhatsApp window is closed; they send «دخول» to the bot instead. |
| A shared link shows "الصفحة غير موجودة" | Wrong or revoked link, or the unit's code changed; share a new one. Sold units show "مبقتش متاحة". |
| Web forms answer "Cross-site request refused" (403) | The browser's address differs from `PUBLIC_BASE_URL` (e.g. the custom domain is live but the variable still names onrender.com). Set `PUBLIC_BASE_URL` to the address brokers open. |
| No Telegram alert for an error | `ALERT_TELEGRAM_CHAT_ID` or `TELEGRAM_BOT_TOKEN` is unset, the owner never sent /start to the bot, or the same error alerted in the last `ALERT_EVERY_MIN` minutes; the row is in `error_events` either way. Logs show `Owner alert failed: …` when Telegram refused. |
| An owner Telegram alert or app alert does not arrive | The CRM owner may have switched its category off, or set "Send me" to a higher level, in Settings, "Alerts to me" (stored in `app_settings` key `owner_alerts`; no migration). The storage-cleanup alert is sent once per weekly `storage_check` run. |
| Flyer requests time out | Worker queue full (`FLYER_MAX_QUEUE`) or a slow render (`FLYER_TIMEOUT_MS`); check memory. |

## 9. Before Release 4

**Submit the Meta message templates now** (Meta Business → WhatsApp Manager → Message templates): the Release 4 morning brief and the "still available?" check are sent outside the 24-hour window, which only approved templates allow, and approval can take days. Submit:
* the morning brief and the "still available?" check (Release 4);
* **utility** templates for the follow-up reminder and the match alert, for brokers who chose WhatsApp for those notifications, so they arrive even when the broker hasn't written to the bot for 24 hours (today they fall back to web push or the inbox).

## WhatsApp sign-in with a code

**Flow.** The user enters a number; the device keeps a secret poll token. The user sends the ready message (`LOGIN li_…` or `VERIFY su_…`) from that number. The server replies on WhatsApp with a 6-digit code (10 minutes, stored as a hash, one per request). The code is typed on the device that started: only the code and that device's token together open a session or create the trial. The status check reports progress only. API: `POST /api/v1/auth/whatsapp-login/{start,status,verify}` and `/auth/signup`, `/auth/signup/{status,verify}`; start needs `flow: "code"` (old apps get `whatsapp_off`), and `trial-options` answers `waAvailable` only to `?waCode=1`.

**Limits.** 5 wrong codes per request; 5 codes per number per day; status 200 per 15 minutes per token and 1,200 per 5 minutes per IP; sign-in start per phone + IP.

**Monthly cap.** Every WhatsApp message (each attempt, retries included) is reserved in `wa_usage` before it is sent and never given back. Sign-in/sign-up stops at 900, everything at 950 (`services/waUsage.js`). If the database cannot count, nothing is sent. The month is `Africa/Cairo`; Meta resets in the messaging account's time zone, so check that setting and change `TIME_ZONE` if it differs.

**Switch.** Owner page, **More** → **Owner settings**: "WhatsApp sign-in and sign-up". Off by default, works at once without a deploy, and is checked again when a code is confirmed.

**Compare with Meta** (before switching on, then monthly): read the delivered service messages for the business number in WhatsApp Manager. If Meta's figure is higher, raise ours: `UPDATE wa_usage SET total = <Meta> WHERE month = date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')::date AND total < <Meta>;`
