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

## Build

```bash
npm run build   # type-checks and builds all three packages
```
