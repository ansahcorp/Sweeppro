# SweepPro — Engine-Powered Liquidity Management Platform

SweepPro maximizes interest earnings through automated overnight bank sweeps: excess funds are moved
into high-yield investment portfolios and returned with interest by morning — while you keep full
liquidity and operational control, including wallet operations (send, receive, convert, escrow).

## Portals

| Portal | Login | Path |
|---|---|---|
| User (treasurers / HNW) | `user@sweep.pro` | `/app` — dashboard, sweep rules, wallets, portfolios, bank connections, AI insights |
| Liquidity Manager | `manager@sweep.pro` | `/manager` — portfolio creation/configuration, allocations & performance |
| Admin | `admin@sweep.pro` | `/admin` — users & roles, hash-chained audit trail, integrations, platform settings |

All demo passwords: **demo1234** (also pre-filled on the login screen).

## Quick start

```bash
npm install
npm run dev        # API on :4000, web on :5173 (proxied)
```

Then open http://localhost:5173

## Architecture

```
apps/
  web/    React 18 + TypeScript + Vite, TanStack Query, Recharts, Tailwind (dark/light themes)
  api/    Node + Express + TypeScript, JWT auth (3 roles), seeded demo data
packages/
  shared/ Domain types shared by web & api
```

- **Dark & light themes** with a toggle; theme persists in localStorage.
- **Audit trail** is an append-only hash-chained ledger (every entry hashes the previous).
- **AI engine** (`apps/api/src/ai.ts`): EWMA cash-flow forecast + threshold optimizer behind a
  pluggable `ForecastEngine` interface — swap in a real model endpoint without touching the frontend.

## Real integrations

Providers run in **simulated mode** until API keys are configured, then switch to live mode with no
code changes. Copy `.env.example` to `apps/api/.env`:

```
PLAID_CLIENT_ID=…      PLAID_CLIENT_SECRET=…      PLAID_ENV=sandbox
SALTEDGE_APP_ID=…      SALTEDGE_SECRET=…
MONO_SECRET_KEY=…
QUICKBOOKS_CLIENT_ID=… XERO_CLIENT_ID=…
```

The Admin → Integrations page shows live vs simulated status per provider.

## Secrets management (Infisical)

Secrets live in [Infisical](https://infisical.com) instead of a plaintext `.env` on disk.
The API keeps reading `process.env` exactly as before — only the way values arrive changes.

1. **Create the project.** In Infisical, create a project (e.g. `sweeppro`) and open the
   **Development** environment. Drag and drop `apps/api/.env` onto the Secrets Overview page
   to import every key at once.
2. **Install the CLI.** `winget install infisical` (Windows) or
   `brew install infisical/get-cli/infisical` (macOS). On WSL 2, Codespaces, or a remote SSH
   session, sign in with `infisical login -i`.
3. **Link this repo.** From the repository root run `infisical init` and pick the project. It
   writes `.infisical.json`, which holds local project settings only, contains no secrets, and
   is safe to commit.
4. **Run through Infisical.** `apps/api` scripts (`dev`, `start`, `db:migrate`, `db:seed`,
   `db:studio`) are already wrapped as `infisical run --env=dev -- <command>`, so
   `npm run dev` injects secrets at runtime. To wrap any other command, prefix it:
   `infisical run --env=dev -- <your command>`.
5. **Delete the local file.** Once the app starts cleanly through `infisical run`, rename
   `apps/api/.env` to `apps/api/.env.backup` (gitignored) and confirm it still starts. That
   proves the values come from Infisical, not disk.

`.env` is already gitignored. If a secret was ever committed, rotate it — git history keeps it
forever — and scan the repository with the
[Infisical CLI secret scanner](https://infisical.com/docs/cli/scanning-overview).

### CI/CD and production

Do not use interactive login outside local development. For CI, Kubernetes, or production,
create a [machine identity](https://infisical.com/docs/documentation/platform/identities/machine-identities)
and use [Universal Auth](https://infisical.com/docs/documentation/platform/identities/universal-auth):
store the client ID and client secret in the platform's own secret store (e.g. GitHub Actions
secrets) and scope the identity to the minimum project and environment it needs. The API accepts
those credentials through `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET` (or `infisical login`
locally), then `infisical run` resolves them — no application code changes.

## Maintenance mode (waitlist)

To take the whole platform offline and collect waitlist signups instead of
sign-in/sign-up:

1. Set `PUBLIC_MAINTENANCE=true` in `apps/api/.env` — every `/api/*` request
   returns 503 except `POST /api/waitlist`, `GET /api/public/branding` and
   `GET /api/health`.
2. Set `VITE_MAINTENANCE_MODE=true` in `apps/web/.env` — every route renders
   the waitlist screen (`apps/web/src/pages/Maintenance.tsx`).
3. Restart both servers (env vars are read at boot).

Waitlist entries persist in `sweeppro-data.json` under `waitlistEntries` and
are readable by admins at `GET /api/admin/waitlist` once the API is back up.
This is separate from Admin → Config → maintenance, which only pauses money
movement for signed-in users.

## Build

```bash
npm run build   # type-checks and builds all three packages
```
