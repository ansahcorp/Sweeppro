/**
 * Credential-scoped mutation policy for API keys.
 *
 * Two complementary lists, deliberately asymmetric:
 *
 *  - TEST_KEY_SAFE_MUTATIONS — an ALLOWLIST for `sk_test_` sandbox credentials.
 *    Sandbox keys may read everything but may only mutate the routes listed
 *    here; every other non-GET/HEAD request is refused (fail closed). A new
 *    endpoint is therefore safe-by-default-denied for test keys until someone
 *    deliberately classifies it — the inverse of a denylist, where a forgotten
 *    entry silently opens a hole.
 *
 *  - MONEY_MOVEMENT_PATHS — a DENYLIST still used for `liquidity_manager` keys
 *    (sk_live_ included). Manager keys are trusted production credentials whose
 *    legitimate surface spans the whole non-money API; blocking them by
 *    allowlist would risk breaking manager automation. They keep the money
 *    denylist, which is kept complete by the route-classification test.
 *
 * testKeyPolicy.test.ts introspects the live Express route table and fails if
 * any mutating route is unclassified, so neither list can silently rot.
 */

// ── sk_test_ allowlist ──────────────────────────────────────────────────────
// Homogeneous self-service / role-gated domains: every mutation under these
// prefixes is non-money by construction (auth flows, account settings,
// onboarding/KYC, admin & manager surfaces whose requireRole gates still apply).
const TEST_KEY_SAFE_PREFIXES: RegExp[] = [
  /^\/api\/auth(\/|$)/,      // login, register, 2fa, passkeys, magic links, token consume
  /^\/api\/settings(\/|$)/,  // account self-service (password change requires current password)
  /^\/api\/onboarding(\/|$)/,// KYC onboarding drafts/submissions
  /^\/api\/verification(\/|$)/,
  /^\/api\/compliance(\/|$)/,// SAR filings
  /^\/api\/admin(\/|$)/,     // admin-gated — requireRole('admin') still applies
  /^\/api\/manager(\/|$)/,   // manager-gated — requireRole('liquidity_manager','admin') still applies
  /^\/api\/notifications(\/|$)/,
  /^\/api\/ai(\/|$)/,        // suggestions/scenarios — apply writes rule config only
  /^\/api\/team(\/|$)/,
  /^\/api\/integrations(\/|$)/, // accounting connects, slack/teams notify, oauth callbacks
];

// Mixed domains where money and non-money routes coexist — every safe mutation
// is listed explicitly so a new sibling route cannot inherit safety by prefix.
const TEST_KEY_SAFE_PATTERNS: RegExp[] = [
  /^\/api\/accounts\/link$/,
  /^\/api\/accounts\/[^/]+$/,
  /^\/api\/accounts\/[^/]+\/(verify|reconnect|sync)$/,
  /^\/api\/alert-rules(\/[^/]+)?$/,
  /^\/api\/beneficiaries(\/[^/]+)?$/,
  /^\/api\/bny\/account-validation$/,
  /^\/api\/chat(\/|$)/,
  /^\/api\/features$/,
  /^\/api\/goals(\/[^/]+)?$/,
  /^\/api\/mono\/exchange-token$/,
  /^\/api\/mystocks\/(connect|sync(\/[^/]+)?)$/,
  /^\/api\/plaid\/exchange-token$/,
  /^\/api\/portfolios(\/[^/]+)?$/,
  /^\/api\/push\/subscriptions(\/[^/]+)?$/,
  /^\/api\/reconciliation\/exceptions\/[^/]+\/status$/,
  /^\/api\/reports\/(delivery|generate)$/,
  /^\/api\/rules(\/[^/]+)?$/,
  /^\/api\/saltedge\/sessions$/,
  /^\/api\/sandbox-keys(\/[^/]+)?$/,
  /^\/api\/support$/,
  /^\/api\/waitlist$/,
  /^\/api\/wallets$/,                // opens an empty currency wallet — no balance moves
  /^\/api\/webhooks(\/|$)/,
];

/** Mutations a sandbox (`sk_test_`) key may attempt. GET/HEAD always pass —
 *  reads are unrestricted; only state-changing verbs are classified. */
export function isTestKeyAllowedMutation(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  return TEST_KEY_SAFE_PREFIXES.some(re => re.test(path)) || TEST_KEY_SAFE_PATTERNS.some(re => re.test(path));
}

// Non-money mutations that are STILL unreachable for test keys — credential
// provisioning (a sandbox key must never mint a stronger credential) and
// inbound provider webhooks (signature-verified; an sk_test_ bearer is
// meaningless there). Listed explicitly so the route-classification test can
// tell "deliberately blocked" apart from "forgotten".
export const TEST_KEY_NEVER_PATTERNS: RegExp[] = [
  /^\/api\/apikeys(\/|$)/,        // mints sk_live_ keys — full lockdown bypass
  /^\/api\/oauth\/clients(\/|$)/, // OAuth client provisioning
  /^\/api\/billing\/stripe\/webhook$/,
  /^\/api\/partner\//,           // inbound partner webhooks (MyStocks etc.)
];

export function isTestKeyNeverMutation(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  return TEST_KEY_NEVER_PATTERNS.some(re => re.test(path));
}

// ── Manager-key money denylist ──────────────────────────────────────────────
// Every route that moves money or participates in the money workflow. Kept in
// sync with the sk_test_ allowlist by testKeyPolicy.test.ts: a route that is
// money for test keys must also be money for manager keys.
export const MONEY_MOVEMENT_PATHS: RegExp[] = [
  /^\/api\/sweeps\/manual$/,
  /^\/api\/sweeps\/[^/]+\/(retry|cancel)$/,
  /^\/api\/wallets\/[^/]+\/operations$/,
  /^\/api\/wallets\/import$/,                    // writes 'receive' ledger rows
  /^\/api\/bny\/transfers(\/[^/]+\/cancel)?$/,
  /^\/api\/bny\/fx\/quote$/,                     // FX quote — consumable by transfers
  /^\/api\/mystocks\/(deposit|withdraw|fund\/subscribe)$/,
  /^\/api\/repo\/orders(\/[^/]+\/(cancel|retry))?$/,
  /^\/api\/repo\/trades\/[^/]+\/rollover$/,
  /^\/api\/escrow\/holds/,
  /^\/api\/approvals(\/|$)/,                     // create, decision, bulk, execute, policy — the whole money-approval workflow
  /^\/api\/billing\/(plan|checkout)$/,
  /^\/api\/bank-statements$/,                    // applyBalance rebases sweep funding source
];

export function isMoneyMovementRequest(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  return MONEY_MOVEMENT_PATHS.some(re => re.test(path));
}
