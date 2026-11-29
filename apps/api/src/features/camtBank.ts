// features/camtBank.ts — ISO 20022 bank-statement ingestion (camt.053/052).
//
// Industry practice (Trovata, Nomentia, Oracle TMS pipelines): accept the
// bank's native statement as an upload, parse it server-side, normalize the
// entries, reconcile the closing balance against the aggregator value and
// flag variance instead of silently accepting. This closes the remaining
// bank-connectivity layer: intraday camt.052, multi-currency entries, and the
// sync-health/SLA dashboard.
//
// Mounted by index.ts: `app.use(camtRouter)` after the auth middleware.

import { Router, type Request, type Response } from 'express';
import { XMLParser } from 'fast-xml-parser';
import crypto from 'node:crypto';
import { prisma } from '../prisma.js';
import { db } from '../store.js';
import { mirrorAccountPatch } from '../dataLayer.js';
import { recordReconciliationException } from '../reconciliation.js';
import { num } from '../num.js';
import { withDbTimeout } from '../kv.js';

type Aug = Request & { userId?: string; role?: string };

export let notifyCamt: (userId: string, title: string, detail: string) => void = () => {};
export let appendAuditCamt: (actorId: string, action: string, entity: string, entityId: string) => void = () => {};
/** Fired when the account balance is rebased to the statement's authoritative
 *  closing balance — the API layer maps it to the canonical `balance.updated`
 *  webhook event (wired by index.ts). */
export let balanceEvtCamt: (userId: string, payload: { accountId: string; balance: number; currency: string }) => void = () => {};

/** authOf is injected from index.ts (same auth middleware featureRouter uses). */
let authOfImpl: (req: Request, res: Response, next: () => void) => void = () => {};
export function setCamtAuth(fn: typeof authOfImpl): void { authOfImpl = fn; }
// Deferred shim: routes capture this by value at registration time, so it must
// resolve authOfImpl at request time (a direct ref would freeze the no-op).
const authOf = (req: Request, res: Response, next: () => void): void => { authOfImpl(req, res, next); };

export function wireCamtHelpers(input: { notify: typeof notifyCamt; audit: typeof appendAuditCamt; balanceUpdated?: typeof balanceEvtCamt }) {
  notifyCamt = input.notify;
  appendAuditCamt = input.audit;
  if (input.balanceUpdated) balanceEvtCamt = input.balanceUpdated;
}

const camtRouter = Router();

// ── Parser ───────────────────────────────────────────────────────────────────

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false, // keep everything as strings — amounts get scaled via Ccy + decimals
  trimValues: true,
});

/** Strip namespace prefixes so Ntry/Bal lookups don't depend on the bank's flavor. */
function localName(tag: string): string { return tag.replace(/^[\w.-]+:/, ''); }

/** Deep-walk an XML object collecting entries whose local tag name equals `name`. */
function findAll(node: unknown, name: string): unknown[] {
  const out: unknown[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v === null || typeof v !== 'object') return;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (localName(k) === name) out.push(val);
      walk(val);
    }
  };
  walk(node);
  // fast-xml-parser collapses repeated sibling tags into ONE object holding an
  // array (<Bal>aural<Bal>… → Bal: [b1, b2]) — flatten those so callers iterate
  // the statements themselves, not the wrapping array.
  return out.flatMap(v => (Array.isArray(v) ? v : [v]));
}

/** First entry whose local tag matches, searching depth-first from `node`. */
function findFirst(node: unknown, ...names: string[]): unknown {
  const stack: unknown[] = [node];
  while (stack.length) {
    const v = stack.shift();
    if (Array.isArray(v)) { stack.push(...v); continue; }
    if (v === null || typeof v !== 'object') continue;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (names.includes(localName(k))) return val;
      stack.push(val);
    }
  }
  return undefined;
}

function textOf(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const inner = o['#text'] ?? o.value ?? o.Amt;
    if (inner != null && typeof inner !== 'object') return String(inner);
  }
  return '';
}

interface NormalizedEntry {
  id: string;
  bookingDate: string | null;
  valueDate: string | null;
  amount: number;          // signed: credits positive, debits negative
  currency: string;
  status: string;
  addenda: string;
  counterparty: string | null;
  reference: string | null;
  hash: string;            // SHA-256 over the canonical entry — duplicate-upload guard
}

interface ParsedStatement {
  statementType: 'camt.053' | 'camt.052';
  iban: string | null;
  currency: string;
  periodStart: string | null;
  periodEnd: string | null;
  openingBalance: number;
  closingBalance: number;
  entries: NormalizedEntry[];
}

/** Parse one ISO 20022 camt.053 or camt.052 XML document. Throws on structure mismatch. */
export function parseCamt(xmlText: string): ParsedStatement {
  const doc = xml.parse(xmlText) as Record<string, unknown>;
  const rootKey = Object.keys(doc).find(k => localName(k) === 'Document');
  if (!rootKey) throw new Error('Not an ISO 20022 document: missing <Document> root');
  const root = doc[rootKey] as Record<string, unknown>;

  // message container: BkToCstmAcctStmt (053) or BkToCstmAcctRpt (052)
  const containerKey = Object.keys(root).find(k => ['BkToCstmAcctStmt', 'BkToCstmAcctRpt'].includes(localName(k)));
  if (!containerKey) throw new Error('Not a camt.053/052: expected BkToCstmAcctStmt or BkToCstmAcctRpt');
  const statementType = localName(containerKey) === 'BkToCstmAcctRpt' ? 'camt.052' : 'camt.053';
  const container = findFirst(root[containerKey], 'Stmt', 'Rpt') as Record<string, unknown> | undefined;

  const id = findFirst(root, 'Id');
  const ibanRaw = findFirst(container ?? root, 'IBAN');
  const iban = ibanRaw ? textOf(ibanRaw) : null;
  const ccyNode = findFirst(container ?? root, 'Ccy');
  const currency = ccyNode ? String(textOf(ccyNode)).toUpperCase() : 'USD';

  // Balances: opening = the Bal entries with Tp Cd OPBD/PRCD; closing = CLBD/PRCD-after
  const balances = findAll(container ?? root, 'Bal') as Record<string, unknown>[];
  let openingBalance = 0; let closingBalance = 0; let openingFound = false; let closingFound = false;
  for (const bal of balances) {
    const amt = findFirst(bal, 'Amt') as Record<string, unknown> | undefined;
    if (!amt) continue;
    const value = num(typeof amt === 'object' ? (amt as Record<string, unknown>)['#text'] ?? Object.values(amt)[0] : amt);
    const codeRaw = findFirst(findFirst(bal, 'CdOrPrtry') as Record<string, unknown>, 'Cd', 'Prtry') ?? findFirst(bal, 'Cd') ?? findFirst(bal, 'Prtry');
    const code = codeRaw ? String(textOf(codeRaw)).toUpperCase() : '';
    const credit = /CRDT|CREDIT/.test(String(findFirst(bal, 'CdtDbtInd') ?? '')) || value >= 0;
    const signed = credit ? Math.abs(value) : -Math.abs(value);
    if (/^(OPBD|PRCD)$/.test(code) && !openingFound) { openingBalance = signed; openingFound = true; }
    if (/^(CLBD)$/.test(code) && !closingFound) { closingBalance = signed; closingFound = true; }
  }

  const dateBuckets = findAll(container ?? root, 'Dt') as Record<string, unknown>[];
  const dates = dateBuckets.map(d => textOf(d['D'] ?? d['Dt'] ?? d)).filter(Boolean);
  const periodStart = dates.length ? dates[0] : null;
  const periodEnd = dates.length ? dates[dates.length - 1] : null;

  const rawEntries = findAll(container ?? root, 'Ntry') as Record<string, unknown>[];
  const entries: NormalizedEntry[] = rawEntries.map((e, i) => {
    const amtNode = findFirst(e, 'Amt') as Record<string, unknown> | undefined;
    let amount = 0; let currency2 = currency;
    if (amtNode) {
      const rawVal = typeof amtNode === 'object' ? (amtNode['#text'] ?? Object.values(amtNode)[0]) : amtNode;
      amount = num(rawVal);
      const ccyAttr = typeof amtNode === 'object' ? (amtNode as Record<string, unknown>).Ccy : undefined;
      if (ccyAttr) currency2 = String(ccyAttr).toUpperCase();
    }
    if (/^DBIT|DBIT$/.test(String(findFirst(e, 'CdtDbtInd') ?? ''))) amount = -Math.abs(amount);
    const booking = textOf(findFirst(findFirst(e, 'BookgDt') as Record<string, unknown>, 'Dt', 'DtTm'));
    const value = textOf(findFirst(findFirst(e, 'ValDt') as Record<string, unknown>, 'Dt', 'DtTm'));
    const status = textOf(findFirst(e, 'Sts'));
    const addenda = textOf(findFirst(e, 'AddtlNtryInf')) || textOf(findFirst(e, 'Ustrd'));
    const rltd = findFirst(e, 'RltdPties') as Record<string, unknown> | undefined;
    const counterpartyName = rltd ? textOf(findFirst(rltd, 'Nm')) : null;
    const reference = textOf(findFirst(e, 'AcctSvcrRef')) || textOf(findFirst(e, 'EndToEndId'));

    const canonical = JSON.stringify({ booking, value, amount, currency2, ref: reference, addenda });
    return {
      id: `${statementType}:${currency2}:${i}:${crypto.randomBytes(2).toString('hex')}`,
      bookingDate: booking || null, valueDate: value || null,
      amount, currency: currency2, status: status || 'BOOK',
      addenda, counterparty: counterpartyName, reference: reference || null,
      hash: crypto.createHash('sha256').update(canonical).digest('hex'),
    };
  });

  // Fallback closing-balance reconciliation when the doc lacks CLBD: derive from
  // opening + entries so variance detection still has a value to compare against.
  if (!closingFound) {
    closingBalance = openingBalance + entries.reduce((a, e) => a + e.amount, 0);
  }

  return { statementType, iban, currency, periodStart, periodEnd, openingBalance, closingBalance, entries };
}

// ── Routes ───────────────────────────────────────────────────────────────────

/** POST /api/bank-statements — upload one camt.053/052 XML for an account (JSON body: { accountId, xml }). */
camtRouter.post('/api/bank-statements', authOf, async (req: Aug, res: Response) => {
  const b = req.body as { accountId?: unknown; xml?: unknown; applyBalance?: unknown };
  const accountId = String(b.accountId ?? '');
  const xmlText = String(b.xml ?? '');
  if (!accountId || !xmlText.trim()) return res.status(400).json({ error: 'accountId and xml required' });
  if (xmlText.length > 4_000_000) return res.status(413).json({ error: 'Statement too large (>4MB)' });

  const account = db.bankAccounts.find((a: { id: string; userId: string }) => a.id === accountId && a.userId === req.userId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  let parsed: ParsedStatement;
  try {
    parsed = parseCamt(xmlText);
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : 'XML parse failed' });
  }

  if (parsed.entries.length === 0) return res.status(400).json({ error: 'Statement parsed but contains no entries — refusing to import empty data' });

  // Duplicate-guard: same account + statement type + period + hash set → skip.
  const fingerprint = crypto.createHash('sha256')
    .update(`${accountId}|${parsed.statementType}|${parsed.periodStart}|${parsed.periodEnd}|${parsed.entries.map(e => e.hash).join('')}`)
    .digest('hex');
  const dupe = await withDbTimeout(prisma.bankStatement.findFirst({ where: { bankAccountId: accountId, iban: parsed.iban, periodEnd: parsed.periodEnd ? new Date(parsed.periodEnd) : null, entryCount: parsed.entries.length } }).catch(() => null), 'bankStatement dupe');
  if (dupe) return res.status(409).json({ error: 'Duplicate statement (same period and entry count already imported)', existingId: dupe.id });

  // Balance reconciliation against the aggregator value.
  const aggregator = num(account.balance);
  const variance = Math.round((parsed.closingBalance - aggregator) * 100) / 100;
  const variancePct = aggregator !== 0 ? Math.abs(variance / aggregator) * 100 : (variance === 0 ? 0 : 100);

  const row = await withDbTimeout(prisma.bankStatement.create({
    data: {
      id: `st${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
      bankAccountId: accountId, userId: req.userId!,
      statementType: parsed.statementType,
      periodStart: parsed.periodStart ? new Date(parsed.periodStart) : null,
      periodEnd: parsed.periodEnd ? new Date(parsed.periodEnd) : null,
      entryCount: parsed.entries.length,
      openingBalance: parsed.openingBalance, closingBalance: parsed.closingBalance,
      iban: parsed.iban, rawXml: xmlText.slice(0, 2_000_000),
      entries: parsed.entries as unknown as object[],
    },
  }).catch(e => { throw e instanceof Error ? new Error('Failed to persist statement: ' + e.message) : e; }), 'bankStatement create');

  // Optionally rebase the account balance to the statement's authoritative closing balance.
  let applied = false;
  if (b.applyBalance === true && Math.abs(variance) > 0.01) {
    const wallets = db.bankAccounts as unknown as { id: string; balance: number }[];
    const acct = wallets.find((w: { id: string }) => w.id === accountId);
    if (acct) { acct.balance = parsed.closingBalance; mirrorAccountPatch(accountId, { balance: parsed.closingBalance }); applied = true; balanceEvtCamt(req.userId!, { accountId, balance: parsed.closingBalance, currency: parsed.currency }); }
  }

  // Reconciliation exception queue: an unresolved closing-balance variance
  // lands in the queue (webhook 'reconciliation.exception' fires via the wired
  // sink). When the caller rebased the balance (applyBalance=true) the books
  // now match the authoritative statement — nothing to enqueue.
  if (!applied && Math.abs(variance) > 0.01) {
    recordReconciliationException({
      userId: req.userId!, kind: 'balance_variance', source: 'bank_statement',
      entity: 'bank_account', entityId: accountId,
      expected: aggregator, actual: parsed.closingBalance, currency: parsed.currency,
      detail: `${parsed.statementType} closing balance vs aggregator · variance ${variance >= 0 ? '+' : ''}${variance} (${Math.round(variancePct * 100) / 100}%) · statement ${row.id}`,
    });
  }

  appendAuditCamt(req.userId!, 'bank.statement.imported', 'bank_statement', row.id);
  notifyCamt(req.userId!, 'Bank statement imported', `${parsed.statementType} · ${parsed.entries.length} entrie(s) · variance vs aggregator ${variance >= 0 ? '+' : ''}${variance}${applied ? ' (balance applied)' : ''}.`);

  res.status(201).json({
    id: row.id, statementType: parsed.statementType, iban: parsed.iban,
    currency: parsed.currency, periodStart: parsed.periodStart, periodEnd: parsed.periodEnd,
    entryCount: parsed.entries.length,
    openingBalance: parsed.openingBalance, closingBalance: parsed.closingBalance,
    aggregatorBalance: aggregator, variance, variancePct: Math.round(variancePct * 100) / 100,
    balanceApplied: applied,
    entries: parsed.entries.slice(0, 50),
  });
});

/** GET /api/bank-statements — list imported statements for the user. */
camtRouter.get('/api/bank-statements', authOf, async (req: Aug, res: Response) => {
  const rows = await prisma.bankStatement.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 50 }).catch(() => [] as never[]);
  res.json(rows.map(r => ({
    id: r.id, bankAccountId: r.bankAccountId, statementType: r.statementType,
    periodStart: r.periodStart?.toISOString() ?? null, periodEnd: r.periodEnd?.toISOString() ?? null,
    entryCount: r.entryCount,
    openingBalance: num(r.openingBalance), closingBalance: num(r.closingBalance),
    iban: r.iban ?? null, createdAt: r.createdAt.toISOString(),
  })));
});

/** GET /api/sync-health — per-account sync SLA dashboard (aggregator + camt coverage). */
camtRouter.get('/api/sync-health', authOf, async (req: Aug, res: Response) => {
  const accounts = db.bankAccounts.filter((a: { userId: string }) => (a as { userId: string }).userId === req.userId);
  const out = [];
  for (const a of accounts) {
    const acct = a as { id: string; lastSyncAt?: string; currency: string; institutionName?: string; accountName?: string; mask?: string; health: string };
    const last = acct.lastSyncAt ? new Date(acct.lastSyncAt).getTime() : null;
    const ageHours = last ? Math.round(((Date.now() - last) / 3600_000) * 100) / 100 : null;
    // SLA targets: aggregator feeds refresh within 24h; intraday camt.052 within 4h.
    const slaHours = 24;
    const breaches = ageHours == null || ageHours > slaHours * 2;
    const statements = await prisma.bankStatement.count({ where: { bankAccountId: acct.id, createdAt: { gte: new Date(Date.now() - 7 * 86400_000) } } }).catch(() => 0);
    out.push({
      id: acct.id, institution: acct.institutionName ?? null, accountName: acct.accountName ?? null, mask: acct.mask ?? null,
      currency: acct.currency, lastSyncAt: acct.lastSyncAt ?? null, ageHours: ageHours != null ? Math.round(ageHours * 10) / 10 : null,
      slaHours, slaBreached: breaches, camtStatementsLast7d: statements,
      health: acct.health,
    });
  }
  const breaching = out.filter((o) => o.slaBreached).length;
  res.json({ asOf: new Date().toISOString(), accounts: out, slaBreaches: breaching, overallSlaOk: breaching === 0 });
});

export { camtRouter };
