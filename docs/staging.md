# Staging

A second copy of the site at `staging.wehdathub.com`, on the same server, with its own database and photo bucket and
sample data only. The `staging` branch deploys there after CI is green; it moves to `main` only after the owner says OK.

## Variables of the staging app (Coolify)

| Name | Value |
|---|---|
| `STAGING` | `true` |
| `PUBLIC_BASE_URL` | `https://staging.wehdathub.com` |
| `DATABASE_URL` | the staging database's internal address |
| `DATABASE_SSL` | `false` |
| `DB_POOL_MAX` | `8` |
| `TEST_SWITCH_PHONE` | the test mobile number |
| `STAGING_LOGIN_CODE` | 6 digits, the only sign-in code |
| `GEMINI_API_KEY`, `MAP_TILES_URL`, `R2_ACCOUNT_ID` | as on live |
| `AI_QUOTA_AGENCY_DAILY` | `50` |
| `R2_BUCKET`, `R2_PUBLIC_URL`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | the staging bucket and its own token |

Do not copy the live database address, R2 keys, or any Telegram, WhatsApp or Firebase value (staging switches those
off anyway). On the live app, set `STAGING_URL=https://staging.wehdathub.com` to show the "Staging" link to the test account.

## What happens there

- The first start on an empty database loads the sample office (Aqar Prime) around today.
- "Refresh sample data" deletes it and loads it again; the test account stays signed in.
- Calls and WhatsApp buttons do nothing.
