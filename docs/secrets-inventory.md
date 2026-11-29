# Secrets Inventory — what moves into Infisical now

Audit of every provider credential surface in the API (2026-10). The app reads credentials
from two planes: the **encrypted provider store** (Admin → Integrations; AES-256-GCM at rest)
and the **environment fallback** (`getCredential` / direct `process.env`). Infisical is the
injection plane for the environment in every deployment — this list is, by provider, the keys
that should land in the Infisical Development environment (and CI/production machine identity)
now. Keys already in the admin store don't *need* environment injection, but the store's
snapshot lives in `sweeppro-data.json` — for tier-1 secrets prefer Infisical as the source.

## Tier 1 — platform core (move first; everything keys off these)

| Infisical key | Consumer | Notes |
|---|---|---|
| `JWT_SECRET` | index.ts (sessions) — and **derives** `CRYPTO_KEY` (chat encryption) and the provider-store master key when `PROVIDER_CONFIG_KEY` is unset | The original .env-import target; keep stable — rotation invalidates sessions + chat ciphertext |
| `DATABASE_URL` | Prisma | Original .env-import target |
| `PROVIDER_CONFIG_KEY` | providerConfig.ts | If explicitly set, it is the primary AES-256-GCM key for the credential store — a crown jewel. Key ring order: `PROVIDER_CONFIG_KEY` → `PROVIDER_CONFIG_KEY_PREVIOUS` (comma-separated old masters, for rotation windows) → `JWT_SECRET`-derived → public dev default; decryption tries the whole ring, so a missing provided key falls back to JWT_SECRET derivation automatically and a rotation window recovers existing credentials. Entries readable only under a non-primary ring key are re-encrypted onto the primary by the startup integrity gate (lazy at-rest migration, log `providerConfig` key ring migration). Values no ring key can open are rejected + admin-alerted at boot |
| `SMTP_USER`, `SMTP_PASS` | mailer.ts | With non-secret companions `SMTP_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `EMAIL_FROM`, `EMAIL_FROM_NAME` (move together for one coherent env) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | SMS (2FA, sendSms) | With `TWILIO_FROM_NUMBER`, `TWILIO_SENDER_ID` (non-secret) |
| `GEMINI_API_KEY` | chat.ts (Gemini 2.0 Flash) | Optional — chat degrades to rule-based when absent |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | billing (plans/prices) | Price ids (`STRIPE_PRICE_*`) are non-secret but move with them |
| `SENTRY_DSN` | observability | Secret-ish; standard practice in the secret store |

## Tier 2 — provider-catalog credentials (env fallbacks of the Integrations console)

Naming: `getCredential(provider, field)` falls back to `PROVIDER_<FIELD-UPPERCASED>`
(legacy aliases `_SECRET→_CLIENT_SECRET`, `_APP_ID→_APPID` apply).

| Provider | Secret keys to move | Non-secret companions |
|---|---|---|
| Plaid | `PLAID_CLIENT_ID`, `PLAID_CLIENT_SECRET` | `PLAID_ENV` (sandbox/production) |
| Salt Edge | `SALTEDGE_APP_ID`, `SALTEDGE_CLIENT_SECRET` | `SALTEDGE_RETURN_URL` |
| Mono | `MONO_SECRET_KEY` | — |
| MyStocks | `MYSTOCKS_API_KEY`, `MYSTOCKS_WEBHOOK_SECRET` | `MYSTOCKS_ENV` (sandbox/production) |
| Persona | `PERSONA_API_KEY`, `PERSONA_WEBHOOK_SECRET` | `PERSONA_TEMPLATE_ID` |
| QuickBooks | `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET` | `QUICKBOOKS_REDIRECT_URI` |
| Xero | `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET` | `XERO_REDIRECT_URI` |
| Sage | `SAGE_CLIENT_ID`, `SAGE_CLIENT_SECRET` | `SAGE_REDIRECT_URI` |
| FreshBooks | `FRESHBOOKS_CLIENT_ID`, `FRESHBOOKS_CLIENT_SECRET` | `FRESHBOOKS_REDIRECT_URI` |
| Zoho Books | `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` | data_center (in-store field) |
| Slack | `SLACK_WEBHOOK_URL` | — |
| Teams | `TEAMS_WEBHOOK_URL` | — |

## Tier 3 — custody / repo execution (repoBroker env credentials)

| Provider (repo exec) | Secret keys to move | Non-secret companions |
|---|---|---|
| BNY Tri-Party Repo | `BNY_CLIENT_ID`, `BNY_CLIENT_SECRET` | `BNY_ENV` |
| DTCC | `DTCC_API_KEY`, `DTCC_API_SECRET` | — |
| TMX analytics | `TMX_API_KEY` | `TMX_ANALYTICS_ENDPOINT` |
| Clearstream / CDS-CCMS | — (no secret keys read) | `CLEARSTREAM_BIC`, `CLEARSTREAM_SWIFT_CHANNEL`, `CDS_CCMS_BIC`, `CDS_CCMS_SWIFT_CHANNEL` — routing config; move for a single coherent env, low priority |
| Didit (KYC/KYB) | `DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET` | `DIDIT_KYC_WORKFLOW_ID`, `DIDIT_KYB_WORKFLOW_ID`, `DIDIT_SANDBOX_SCENARIO` |

## Tier 4 — data providers

| Key | Consumer |
|---|---|
| `FX_RATES_PROVIDER_HOST_KEY` | fx.ts — switches FX to the keyed ExchangeRate.host executive provider when set |

## Handling rules

1. **Secret values never in chat/git**: set them via Infisical (CLI or dashboard import) or a
   user-provided private file — same discipline as the .env import in the README's Infisical
   section.
2. **Non-secret companions move too** (env, redirect URIs, BICs, price ids, from-numbers):
   one coherent environment beats splitting values between disk and store.
3. **Store vs env precedence is intentional**: the admin console (encrypted store) always
   wins over env; Infisical is the deployment-plane source, the console is the per-env
   runtime override.
4. **JWT_SECRET stability**: since `PROVIDER_CONFIG_KEY` and `CRYPTO_KEY` derive from it,
   changing it must be a planned rotation (new sessions re-established; chat ciphertext
   re-keyed), not a casual move.
5. Rotation due-for-anything-ever-committed: the README notes history is forever — anything
   that touched git is compromised regardless of where it now lives.
