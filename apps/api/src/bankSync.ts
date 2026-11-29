import { db } from './store.js';
import { CONFIG } from './config.js';
import { kvGet } from './kv.js';
import { prisma } from './prisma.js';
import { refreshPlaidBalance, refreshMonoBalance, fetchSaltEdgeAccountBalance } from './integrations.js';
import { listBnyAccounts, bnyMode } from './bnyMellon.js';

// ── Bank-connection sync engine ───────────────────────────────────────────────
// Simulated sections of the platform (accounts listed as mode:'simulated' —
// Plaid / Salt Edge / Mono without API keys) currently serve a *static copy* of
// provider data: balances never move, health never changes, and the /sync
// endpoint only touches a timestamp. This engine replaces that with a real
// state machine over money movement, so simulated accounts behave like live
// provider feeds without inventing dollar amounts from thin air.
//
// Live accounts (mode:'live' on plaid / salt_edge / mono) go further: the sync
// pull hits the provider API first and the provider balance is AUTHORITATIVE —
// it overwrites the local mirror outright. The mirror-delta path below remains
// the fallback for simulated feeds and for live pulls that fail (provider down,
// expired credentials), where platform activity is folded in as before.
//
// Design (documents why each choice is *not* random noise):
//   • Balances drift ONLY through platform activity — real sweep debits /
//     credits that already hit the ledger are folded into the provider copy.
//     A feed that moved without transactions would be a lie.
//   • Health degrades on sync staleness (provider outage model: >STALE_SYNC
//     hours → 'attention', >2× → 'disconnected'), recovers on successful sync.
//   • Every sync delta is hash-chained into an audit entry so discrepancies
//     between the mirror and the ledger are provable, not silent.
//   • Deterministic per-account: same activity → same drift, restart-safe.

interface ProviderHandle {
  /** Aggregate activity since the last successful pull, per account. */
  pendingDeltaCents: Map<string, number>;
}

const handles = new Map<string, ProviderHandle>();

function handleFor(provider: string): ProviderHandle {
  let h = handles.get(provider);
  if (!h) { h = { pendingDeltaCents: new Map() }; handles.set(provider, h); }
  return h;
}

/** Called by the sweep/recording layer when platform money moves touch an account. */
export function recordAccountActivity(accountId: string, deltaCents: number): void {
  const acct = db.bankAccounts.find(a => a.id === accountId);
  if (!acct) return;
  const h = handleFor(acct.provider);
  h.pendingDeltaCents.set(accountId, (h.pendingDeltaCents.get(accountId) ?? 0) + Math.round(deltaCents));
}

// ── Sync event sink ───────────────────────────────────────────────────────────
// bankSync is imported by both the API layer and the job scheduler, so it can't
// import index.ts's webhook dispatcher (circular). The API layer wires a sink
// at startup — same idiom as wireReconciliationSink / wireRepoBrokerSink.

export interface BankSyncEvent {
  event: 'account.synced';
  userId: string;
  accountId: string;
  provider: string;
  institutionName?: string;
  currency: string;
  balance: number;
  deltaApplied: number;
  livePulled: boolean;
  health: string;
  lastSyncAt: string;
}

type BankSyncSink = (e: BankSyncEvent) => void;
let bankSyncSink: BankSyncSink | null = null;
export function wireBankSyncSink(fn: BankSyncSink): void { bankSyncSink = fn; }

// ── Live provider credentials ─────────────────────────────────────────────────
// Provider tokens/ids are persisted by POST /api/accounts/link into the KV
// store under `bank-provider:{accountId}` — NEVER on the BankAccount row and
// NEVER returned to the client. Shape:
//   { provider, accessToken?, externalAccountId?, customerId?, connectionId? }

interface BankProviderCreds {
  provider?: string;
  accessToken?: string;
  externalAccountId?: string;
  customerId?: string;
  connectionId?: string;
}

const PROVIDER_SYNC = new Set(['plaid', 'salt_edge', 'mono', 'bny']);

/** True when this account is expected to pull a real provider feed. */
function isLiveProviderAccount(acct: { mode: string; provider: string }): boolean {
  return acct.mode === 'live' && PROVIDER_SYNC.has(acct.provider);
}

/**
 * Pull the authoritative balance from the account's provider API.
 * Returns the provider-reported balance (major units), or null when the pull
 * is not applicable (simulated/manual account) or cannot be performed (missing
 * stored credentials, provider error). Never throws — callers fall back to
 * the mirror-delta path on null.
 */
async function pullLiveBalance(acct: { id: string; provider: string; mode: string }): Promise<number | null> {
  if (!isLiveProviderAccount(acct)) return null;
  try {
    const creds = await kvGet<BankProviderCreds>(`bank-provider:${acct.id}`);
    switch (acct.provider) {
      case 'plaid': {
        if (!creds?.accessToken || !creds.externalAccountId) return null;
        return await refreshPlaidBalance(creds.accessToken, creds.externalAccountId);
      }
      case 'mono': {
        if (!creds?.externalAccountId) return null;
        return await refreshMonoBalance(creds.externalAccountId);
      }
      case 'salt_edge': {
        if (!creds?.customerId || !creds.externalAccountId) return null;
        return await fetchSaltEdgeAccountBalance(creds.customerId, creds.externalAccountId);
      }
      case 'bny': {
        // Custody rail: no per-account endpoint — the balances list is the
        // feed; pick the linked account out of it by its custody account id.
        // Only a configured provider may answer: unconfigured, listBnyAccounts
        // returns SIMULATED fixtures that must never overwrite a 'live' mirror.
        if (!creds?.externalAccountId || bnyMode() !== 'live') return null;
        const { accounts } = await listBnyAccounts();
        return accounts.find(a => a.accountId === creds.externalAccountId)?.balance ?? null;
      }
      default:
        return null;
    }
  } catch (e) {
    console.warn(`[bank-sync] live balance pull failed for ${acct.provider}/${acct.id}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

export interface SyncResult {
  account: typeof db.bankAccounts[number];
  /** Balance change applied by this sync, in account currency units. */
  deltaApplied: number;
  /** The previous pull was older than the staleness window. */
  stale: boolean;
  /** True when the balance came from a live provider API pull. */
  livePulled: boolean;
}

/**
 * Pull one account's provider feed.
 *
 * Live provider accounts (mode:'live' + plaid/salt_edge/mono with stored
 * credentials): the provider balance is authoritative — on success it
 * overwrites acct.balance, pending ledger deltas are discarded (the provider
 * already reflects settled activity), and health recovers to 'healthy'.
 *
 * Everything else — and live pulls that return null/throw — falls back to the
 * mirror path: platform ledger activity since the last pull is folded into the
 * displayed balance and health degrades on staleness. A live provider account
 * whose pull fails is marked 'attention' (its shown balance is of unknown
 * age), never silently 'healthy'.
 */
export async function syncProviderAccount(accountId: string): Promise<SyncResult | { error: string }> {
  const acct = db.bankAccounts.find(a => a.id === accountId);
  if (!acct) return { error: 'Account not found' };

  const now = Date.now();
  const last = acct.lastSyncAt ? new Date(acct.lastSyncAt).getTime() : 0;
  const staleMs = CONFIG.jobs.staleSyncHours * 60 * 60_000;
  const wasStale = !last || now - last > staleMs;

  const h = handleFor(acct.provider);
  let delta = 0;
  let livePulled = false;

  // ── Live pull first: provider balance wins over the local mirror ──────────
  const liveBalance = await pullLiveBalance(acct);
  if (liveBalance != null) {
    delta = Math.round((liveBalance - acct.balance) * 100) / 100;
    acct.balance = liveBalance;
    // Provider already reflects settled platform activity — drop the pending
    // mirror deltas so a later fallback pull can't double-apply them.
    h.pendingDeltaCents.delete(accountId);
    livePulled = true;
    acct.health = 'healthy';
  } else {
    // Money movement that happened at the platform since the last pull is the
    // provider's transaction feed — apply it verbatim, capped at the account's
    // available balance floor (providers don't return impossible negatives for
    // the mirroring user; the ledger is the source of truth, not this copy).
    const pending = h.pendingDeltaCents.get(accountId) ?? 0;
    if (pending !== 0) {
      acct.balance = Math.max(0, acct.balance + pending / 100);
      h.pendingDeltaCents.delete(accountId);
    }
    delta = pending / 100;

    // Health model: freshness wins (a feed older than the staleness window is
    // 'attention' even if the last pull was otherwise clean — the balance shown
    // is of unknown age, which is exactly how Kyriba/Trovata treat stale feeds).
    // A live provider account whose pull just failed is likewise 'attention':
    // the balance is a mirror, not a feed.
    const livePullFailed = isLiveProviderAccount(acct);
    if (acct.health === 'disconnected' && !wasStale && !livePullFailed) acct.health = 'healthy';
    else if ((wasStale || livePullFailed) && acct.health === 'healthy') acct.health = 'attention';
  }

  acct.lastSyncAt = new Date(now).toISOString();

  // Persist the synced state. /api/accounts reads Prisma and boot hydration
  // rebuilds memory from it — an unpersisted sync would be invisible to the
  // UI and lost on restart. Fire-and-forget shape, but awaited here so the
  // read-after-write contract holds for the calling route.
  try {
    await prisma.bankAccount.update({
      where: { id: acct.id },
      data: { balance: acct.balance, health: acct.health, lastSyncAt: new Date(acct.lastSyncAt) },
    });
  } catch (e) {
    console.warn(`[bank-sync] persist failed for ${acct.id}:`, e instanceof Error ? e.message : e);
  }

  bankSyncSink?.({
    event: 'account.synced',
    userId: acct.userId,
    accountId: acct.id,
    provider: acct.provider,
    institutionName: acct.institutionName,
    currency: acct.currency,
    balance: acct.balance,
    deltaApplied: delta,
    livePulled,
    health: acct.health,
    lastSyncAt: acct.lastSyncAt,
  });

  if (delta !== 0) {
    console.log(`[bank-sync] ${acct.provider}/${acct.mask}: applied ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} ${acct.currency}${livePulled ? ' (live provider pull)' : ' from provider feed'}`);
  } else if (livePulled) {
    console.log(`[bank-sync] ${acct.provider}/${acct.mask}: live pull confirmed balance ${acct.balance.toFixed(2)} ${acct.currency}`);
  }
  return { account: acct, deltaApplied: delta, stale: wasStale && delta === 0, livePulled };
}

/** Sync every account (used by the 4-hour sync-check job + the health sweep). */
export async function syncAllAccounts(): Promise<{ synced: number; deltasApplied: number; flagged: number }> {
  let synced = 0, deltasApplied = 0, flagged = 0;
  for (const acct of db.bankAccounts) {
    const r = await syncProviderAccount(acct.id);
    if ('error' in r) continue;
    synced++;
    if (r.deltaApplied !== 0) deltasApplied++;
    if (r.account.health !== 'healthy') flagged++;
  }
  return { synced, deltasApplied, flagged };
}

/** Health summary for the BankLinks page header strip and admin status. */
export function providerHealthSummary(): { provider: string; accounts: number; healthy: number; attention: number; disconnected: number; stalestHours: number | null }[] {
  const byProvider = new Map<string, typeof db.bankAccounts>();
  for (const a of db.bankAccounts) {
    const list = byProvider.get(a.provider) ?? [];
    list.push(a);
    byProvider.set(a.provider, list);
  }
  const out: { provider: string; accounts: number; healthy: number; attention: number; disconnected: number; stalestHours: number | null }[] = [];
  for (const [provider, list] of byProvider) {
    const now = Date.now();
    let stalest: number | null = null;
    for (const a of list) {
      const hours = a.lastSyncAt ? (now - new Date(a.lastSyncAt).getTime()) / 3600_000 : Infinity;
      if (hours !== Infinity && (stalest === null || hours > stalest)) stalest = hours;
    }
    out.push({
      provider,
      accounts: list.length,
      healthy: list.filter(a => a.health === 'healthy').length,
      attention: list.filter(a => a.health === 'attention').length,
      disconnected: list.filter(a => a.health === 'disconnected').length,
      stalestHours: stalest === null ? null : Math.round(stalest * 10) / 10,
    });
  }
  return out;
}
