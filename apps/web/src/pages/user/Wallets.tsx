import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Circle, X } from 'lucide-react';
import type { BankAccount, FxQuote, Wallet, WalletTransaction } from '@sweeppro/shared';
import { CURRENCIES } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { Bar, BarChart, ResponsiveContainer, Tooltip, Cell } from 'recharts';
import { GlassChartCard, GlassTooltip } from '../../components/charts';

const TX_TONE = { send: 'red', receive: 'green', convert: 'blue', escrow_lock: 'gold', escrow_release: 'gold', sweep: 'green', deposit: 'green', withdraw: 'red', sweep_out: 'blue', sweep_in: 'green', repo_out: 'blue', repo_in: 'green', income_in: 'gold' } as const;
const TX_LABEL = { send: 'Send', receive: 'Receive', convert: 'Convert', escrow_lock: 'Escrow lock', escrow_release: 'Escrow release', sweep: 'Sweep', deposit: 'Deposit', withdraw: 'Withdraw', sweep_out: 'Sweep out', sweep_in: 'Sweep in', repo_out: 'Repo out', repo_in: 'Repo in', income_in: 'Income' } as const;
// Money leaving the user's accounts (wallet sends, escrow locks, withdrawals to
// bank, sweep/repo deployments). Everything else is an inflow for the flow chart.
const OUTFLOW_TYPES = new Set(['send', 'escrow_lock', 'withdraw', 'sweep_out', 'repo_out']);

const BAR_COLORS = ['rgb(var(--c-chart))', 'rgb(var(--c-brand))', 'rgb(var(--c-info))', 'rgb(var(--c-warn))', 'rgb(var(--c-brandink))', 'rgb(var(--c-faint))'];

// 'receive' is not an operation — inbound funds arrive via deposits, partner
// settlements and ledger events, never a client-initiated credit.
type OpType = 'send' | 'convert' | 'escrow_lock' | 'escrow_release' | 'deposit' | 'withdraw';

type MsOpType = 'deposit' | 'withdraw' | 'invest';

/** GET /mystocks/wallet payload — partner wallet + USD Basket snapshot. */
interface MyStocksWallet {
  accountId: string;
  subAccountId: string;
  mode: 'sandbox' | 'live';
  walletBalance: number;
  buyingPowerUsd: number | null;
  withdrawableUsd: number | null;
  kycStatus: string | null;
  fund: { symbol: string; name: string | null; assetClass: string | null; price: number | null; tradable: boolean; source: 'pinned' | 'catalog' } | null;
  fundError?: string;
  fetchedAt: string;
}

export default function Wallets() {
  const qc = useQueryClient();
  const { data: wallets, isLoading } = useQuery({ queryKey: ['wallets'], queryFn: () => api.get<Wallet[]>('/wallets') });
  const { data: txs } = useQuery({ queryKey: ['wallet-tx'], queryFn: () => api.get<WalletTransaction[]>('/wallet-transactions') });
  // Linked bank accounts for the deposit/withdraw "add to wallet" picker.
  const { data: accountsPage } = useQuery({
    queryKey: ['accounts', 'picker'],
    queryFn: () => api.get<{ data: BankAccount[]; nextCursor?: string; total: number }>('/accounts?limit=100'),
  });

  const [op, setOp] = useState<{ wallet: Wallet; type: OpType } | null>(null);
  const [form, setForm] = useState({ amount: 10000, counterparty: '', memo: '', bankAccountId: '' });
  const [error, setError] = useState('');

  // ── Add-currency wallet: users hold one wallet per currency ──
  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState({ currency: '', label: '' });
  const [addError, setAddError] = useState('');
  const addWallet = useMutation({
    mutationFn: () => api.post<Wallet>('/wallets', {
      currency: addForm.currency,
      ...(addForm.label.trim() ? { label: addForm.label.trim() } : {}),
    }),
    onSuccess: () => {
      setAddOpen(false); setAddError('');
      setAddForm({ currency: '', label: '' });
      qc.invalidateQueries({ queryKey: ['wallets'] });
    },
    onError: (e: Error) => setAddError(e.message),
  });
  const addCurrencyOptions = useMemo(() => {
    const held = new Set((wallets ?? []).map(w => w.currency));
    return CURRENCIES
      .filter(c => !held.has(c.code))
      .map(c => ({ value: c.code, label: `${c.code} — ${c.name}${c.fund ? ' ★' : ''}` }));
  }, [wallets]);

  // ── MyStocks wallet (partner rails): balance + USD Basket sweep actions ──
  // Hidden entirely when there is no linked MyStocks wallet (404) — the card
  // must never render invented balances. Deposit/withdraw/invest are REAL
  // partner calls; the wallet query refetches authoritative balances after.
  const msWallet = useQuery({
    queryKey: ['mystocks-wallet'],
    queryFn: () => api.get<MyStocksWallet>('/mystocks/wallet'),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [msOp, setMsOp] = useState<{ type: MsOpType; amount: number } | null>(null);
  const [msMessage, setMsMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const msAction = useMutation({
    mutationFn: (o: { type: MsOpType; amount: number }) =>
      api.post<Record<string, unknown>>(o.type === 'invest' ? '/mystocks/fund/subscribe' : `/mystocks/${o.type}`, { amount: o.amount }),
    onSuccess: (_r, o) => {
      setMsOp(null);
      setMsMessage({ ok: true, text: o.type === 'invest'
        ? `Invested into the MyStocks USD Basket (${o.amount.toLocaleString()} USD).`
        : `${o.type === 'deposit' ? 'Deposit' : 'Withdrawal'} of ${o.amount.toLocaleString()} USD confirmed by MyStocks.` });
      qc.invalidateQueries({ queryKey: ['mystocks-wallet'] });
      qc.invalidateQueries({ queryKey: ['wallets'] });
    },
    onError: (e: Error) => setMsMessage({ ok: false, text: e.message }),
  });

  // ── FX quote widget (convert modal): transparent locked-rate disclosure ──
  // Full ISO 4217 list — any currency can be a conversion target; pairs the
  // rate provider doesn't cover surface a quote error in the modal.
  const FX_TO = CURRENCIES.map(c => c.code);
  const [fxTo, setFxTo] = useState('USD');
  const [quote, setQuote] = useState<FxQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState('');
  const [quoteTick, setQuoteTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setQuote(null); setQuoteErr('');
    if (op?.type !== 'convert' || !(form.amount > 0)) return;
    const from = op.wallet.currency;
    if (from === fxTo) { setQuoteErr('Choose a different target currency'); return; }
    const t = setTimeout(async () => {
      try {
        const q = await api.get<FxQuote>(`/fx/quote?from=${from}&to=${fxTo}&amount=${form.amount}`);
        if (!cancelled) setQuote(q);
      } catch (e) { if (!cancelled) setQuoteErr(e instanceof Error ? e.message : 'Quote failed'); }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [op?.type, op?.wallet.currency, fxTo, form.amount, quoteTick]);

  const submitOp = useMutation({
    mutationFn: (o: { wallet: Wallet; type: OpType }) =>
      api.post(`/wallets/${o.wallet.id}/operations`, {
        type: o.type, amount: form.amount, counterparty: form.counterparty, memo: form.memo,
        ...(form.bankAccountId ? { bankAccountId: form.bankAccountId } : {}),
      }),
    onSuccess: () => {
      setOp(null); setError('');
      qc.invalidateQueries({ queryKey: ['wallets'] });
      qc.invalidateQueries({ queryKey: ['wallet-tx'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const start = (wallet: Wallet, type: OpType) => {
    setOp({ wallet, type }); setError('');
    setForm({ amount: 10000, counterparty: '', memo: '', bankAccountId: '' });
    setQuote(null); setQuoteErr('');
    setFxTo(wallet.currency === 'USD' ? 'EUR' : 'USD');
  };

  const submit = (e: FormEvent) => { e.preventDefault(); if (op) submitOp.mutate(op); };

  // Chart data — real balances and signed transaction flow, derived from live queries.
  const walletData = useMemo(
    () => (wallets ?? []).map(w => ({ name: `${w.label} (${w.currency})`, available: w.balance, escrow: w.escrowBalance })),
    [wallets],
  );
  const flowData = useMemo(() => {
    const byDay = new Map<string, { day: string; inflow: number; outflow: number }>();
    for (const t of (txs ?? []).slice(0, 120)) {
      const day = t.createdAt.slice(0, 10);
      const e = byDay.get(day) ?? { day, inflow: 0, outflow: 0 };
      if (OUTFLOW_TYPES.has(t.type)) e.outflow += t.amount;
      else if (t.type === 'convert') { e.outflow += t.amount; e.inflow += t.amount * 0.98; }
      else e.inflow += t.amount;
      byDay.set(day, e);
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-30);
  }, [txs]);
  const txCount = txs?.length ?? 0;
  const bankOptions = useMemo(() => {
    const ccy = op?.wallet.currency;
    return (accountsPage?.data ?? [])
      .filter(a => a.currency === ccy)
      .map(a => ({ value: a.id, label: `${a.institutionName} ••${a.mask} — ${fmtMoney(a.balance, a.currency)}` }));
  }, [accountsPage, op?.wallet.currency]);

  const txRows = usePagedRows(txs ?? [], [txs]);

  if (isLoading) return <Spinner />;

  const needsCounterparty = op && ['send', 'escrow_lock', 'escrow_release'].includes(op.type);
  const needsBankAccount = op && (op.type === 'deposit' || op.type === 'withdraw');

  return (
    <div>
      <PageHeader
        title="Wallets"
        subtitle="Deposit, send, convert, and escrow funds across currencies."
        action={
          <button className="btn-primary" onClick={() => { setAddForm({ currency: '', label: '' }); setAddError(''); setAddOpen(true); }}>
            Add currency
          </button>
        }
      />

      <div className="grid gap-4 md:grid-cols-3">
        {wallets?.map(w => (
          <div key={w.id} className="card p-5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">{w.label}</div>
              <Badge tone="blue">{w.currency}</Badge>
            </div>
            <div className="mt-2 font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums tracking-tight">{fmtMoney(w.balance, w.currency)}</div>
            {w.escrowBalance > 0 && (
              <div className="mt-1 text-xs text-accent2">In escrow: {fmtMoney(w.escrowBalance, w.currency)}</div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20" onClick={() => start(w, 'deposit')}>Add funds</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => start(w, 'send')}>Send</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => start(w, 'withdraw')}>Withdraw</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => start(w, 'convert')}>Convert</button>
              {w.escrowBalance > 0
                ? <button className="rounded-lg bg-accent2/10 px-3 py-1.5 text-xs font-semibold text-accent2" onClick={() => start(w, 'escrow_release')}>Release escrow</button>
                : <button className="rounded-lg bg-accent2/10 px-3 py-1.5 text-xs font-semibold text-accent2" onClick={() => start(w, 'escrow_lock')}>Escrow</button>
              }
            </div>
          </div>
        ))}
      </div>

      {/* MyStocks partner wallet — only when actually linked (never a mock). */}
      {msWallet.data && (
        <div className="card mt-6 p-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold">MyStocks wallet</h3>
              <p className="text-xs text-muted">Sub-account {msWallet.data.subAccountId} · partner rails ({msWallet.data.mode})</p>
            </div>
            <Badge tone={msWallet.data.mode === 'live' ? 'green' : 'gold'}>{msWallet.data.mode === 'live'
              ? <span className="inline-flex items-center gap-1">live<Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" /></span>
              : <span className="inline-flex items-center gap-1">sandbox<Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" /></span>}</Badge>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Wallet balance</div>
              <div className="font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums tracking-tight">{fmtMoney(msWallet.data.walletBalance, 'USD')}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Buying power</div>
              <div className="text-lg font-semibold tabular-nums">{msWallet.data.buyingPowerUsd != null ? fmtMoney(msWallet.data.buyingPowerUsd, 'USD') : '—'}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Withdrawable</div>
              <div className="text-lg font-semibold tabular-nums">{msWallet.data.withdrawableUsd != null ? fmtMoney(msWallet.data.withdrawableUsd, 'USD') : '—'}</div>
            </div>
          </div>
          <div className="mt-4 rounded-[10px] bg-raised px-3 py-2.5 text-sm">
            <div className="flex items-center justify-between">
              <div>
                <span className="font-semibold">MyStocks USD Basket</span>
                <span className="block text-[10px] text-muted">Near-overnight cash-management fund — the sweep target for idle wallet cash{msWallet.data.fund?.source === 'catalog' ? ' · discovered from the partner catalog' : msWallet.data.fund?.source === 'pinned' ? ' · admin-pinned symbol' : ''}.</span>
              </div>
              {msWallet.data.fund && (
                <span className="text-right">
                  <span className="block tabular-nums text-xs">{msWallet.data.fund.symbol}</span>
                  {msWallet.data.fund.price != null && <span className="block text-xs text-muted">NAV {fmtMoney(msWallet.data.fund.price, 'USD')}</span>}
                </span>
              )}
            </div>
            {!msWallet.data.fund && msWallet.data.fundError && (
              <p className="mt-1.5 text-xs text-muted">Basket unavailable: {msWallet.data.fundError}</p>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20" onClick={() => { setMsOp({ type: 'deposit', amount: 10_000 }); setMsMessage(null); }}>Deposit</button>
            <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => { setMsOp({ type: 'withdraw', amount: 1_000 }); setMsMessage(null); }}>Withdraw</button>
            <button className="rounded-lg bg-accent2/10 px-3 py-1.5 text-xs font-semibold text-accent2" onClick={() => { setMsOp({ type: 'invest', amount: Math.min(1_000, Math.max(msWallet.data.walletBalance, 1)) }); setMsMessage(null); }}>Invest into USD Basket</button>
          </div>
          {msMessage && <p className={`mt-3 flex items-center gap-1 text-xs ${msMessage.ok ? 'text-ok' : 'text-bad'}`}>{msMessage.ok ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{msMessage.text}</p>}
        </div>
      )}

      {(walletData.length > 0 || flowData.length > 0) && (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <GlassChartCard title="Balances by wallet" subtitle="Available vs escrowed, per currency">
            {walletData.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-sm text-muted">No wallets yet.</div>
            ) : (
              <div style={{ height: 224 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={walletData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                    <Tooltip content={<GlassTooltip money />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                    <Bar dataKey="available" name="Available" radius={[4, 4, 0, 0]} animationDuration={900}>
                      {walletData.map((_, i) => <Cell key={i} fill={BAR_COLORS[i % BAR_COLORS.length]} />)}
                    </Bar>
                    <Bar dataKey="escrow" name="In escrow" fill="rgb(var(--c-accent2))" fillOpacity={0.45} radius={[4, 4, 0, 0]} animationDuration={1100} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </GlassChartCard>
          <GlassChartCard title="Transaction flow" subtitle={`Inflows vs outflows by day · last ${Math.min(txCount, 120)} transactions`}>
            {flowData.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-sm text-muted">No wallet activity yet.</div>
            ) : (
              <div style={{ height: 224 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={flowData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                    <Tooltip content={<GlassTooltip money />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                    <Bar dataKey="inflow" name="Inflow" fill="rgb(var(--c-accent))" radius={[3, 3, 0, 0]} animationDuration={900} />
                    <Bar dataKey="outflow" name="Outflow" fill="rgb(var(--c-warn))" fillOpacity={0.8} radius={[3, 3, 0, 0]} animationDuration={1100} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </GlassChartCard>
        </div>
      )}

      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Transaction history</div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Type</Th><Th>Counterparty</Th><Th>Amount</Th><Th>When</Th><Th>Audit hash</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {txRows.pageRows.map(t => (
                <tr key={t.id}>
                  <Td><Badge tone={TX_TONE[t.type]}>{TX_LABEL[t.type]}</Badge></Td>
                  <Td className="font-medium">{t.counterparty}{t.memo ? <span className="block text-xs text-muted">{t.memo}</span> : null}</Td>
                  <Td className={`font-semibold tabular-nums ${OUTFLOW_TYPES.has(t.type) || t.type === 'convert' ? '' : 'text-accent'}`}>
                    {OUTFLOW_TYPES.has(t.type) || t.type === 'convert' ? '−' : '+'}{fmtMoney(t.amount, t.currency)}
                  </Td>
                  <Td className="text-muted">{fmtDate(t.createdAt)}</Td>
                  <Td className="tabular-nums text-xs text-muted">{t.hash.slice(0, 12)}…</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={txRows.page} pageCount={txRows.pageCount} total={txRows.total} setPage={txRows.setPage} label="transactions" />
      </div>

      <Modal open={!!op} onClose={() => setOp(null)} title={op ? `${TX_LABEL[op.type as keyof typeof TX_LABEL] ?? op.type} — ${op.wallet.label}` : ''}>
        {op && (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="label">Amount ({op.wallet.currency})</label>
              <input className="input" type="number" min={1} step="any" value={form.amount}
                onChange={e => setForm({ ...form, amount: Number(e.target.value) })} required />
              <div className="mt-1 text-xs text-muted">
                {op.type === 'deposit' || op.type === 'withdraw'
                  ? `${op.type === 'deposit' ? 'Moves funds from a linked bank account into' : 'Moves funds from this wallet back to a linked bank account — from'} this wallet. Bank accounts must be ${op.wallet.currency}.`
                  : <>Available: {fmtMoney(op.type === 'escrow_release' ? op.wallet.escrowBalance : op.wallet.balance, op.wallet.currency)}
                    {op.type === 'convert' && ' · 2% FX spread applied'}</>}
              </div>
            </div>
            {needsBankAccount && (
              <div>
                <label className="label">{op.type === 'deposit' ? 'From bank account' : 'To bank account'}</label>
                <Combobox
                  value={form.bankAccountId}
                  onChange={(v) => setForm({ ...form, bankAccountId: v })}
                  options={bankOptions}
                  placeholder={bankOptions.length ? 'Select account…' : `No linked ${op.wallet.currency} bank accounts`}
                  ariaLabel="Bank account"
                />
                {bankOptions.length === 0 && (
                  <p className="mt-1 text-xs text-muted">Link a {op.wallet.currency} account under Bank Links first.</p>
                )}
              </div>
            )}
            {needsCounterparty && (
              <div>
                <label className="label">Counterparty</label>
                <input className="input" value={form.counterparty} onChange={e => setForm({ ...form, counterparty: e.target.value })} placeholder="e.g. Vendor, payroll, client" required />
              </div>
            )}
            <div>
              <label className="label">Memo (optional)</label>
              <input className="input" value={form.memo} onChange={e => setForm({ ...form, memo: e.target.value })} />
            </div>
            {op.type === 'convert' && (
              <div className="rounded-[10px] bg-raised p-4">
                <div className="flex items-center justify-between gap-3">
                  <label className="label !mb-0 inline-flex items-center gap-1">Live quote <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /></label>
                  <div className="flex items-center gap-2">
                    <span className="block w-24">
                      <Combobox dense
                        value={fxTo}
                        onChange={setFxTo}
                        ariaLabel="Target currency"
                        options={FX_TO.filter(c => c !== op.wallet.currency).map(c => ({ value: c, label: c }))}
                      />
                    </span>
                    <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => setQuoteTick(t => t + 1)}>Refresh</button>
                  </div>
                </div>
                {quoteErr && <div className="mt-2 text-xs text-bad">{quoteErr}</div>}
                {quote && (
                  <div className="mt-3 space-y-1.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-muted">You receive</span>
                      <span className="font-bold text-accent">{fmtMoney(quote.toAmount, quote.toCurrency)}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Client rate (locked)</span>
                      <span className="tabular-nums">{quote.clientRate}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Mid-market rate</span>
                      <span className="tabular-nums">{quote.midRate}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Spread</span>
                      <Badge tone="gold">{quote.spreadPct}% disclosed</Badge>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Quote locks until</span>
                      <span className="tabular-nums">{new Date(quote.expiresAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
                    </div>
                  </div>
                )}
                {!quote && !quoteErr && <div className="mt-2 text-xs text-muted">Fetching locked quote…</div>}
              </div>
            )}
            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setOp(null)}>Cancel</button>
              <button className="btn-primary" disabled={submitOp.isPending || (!!needsBankAccount && !form.bankAccountId)}>{submitOp.isPending ? 'Processing…' : 'Confirm'}</button>
            </div>
          </form>
        )}
      </Modal>

      {/* MyStocks wallet operation modal (deposit / withdraw / invest) */}
      <Modal open={!!msOp} onClose={() => setMsOp(null)} title={msOp ? ({ deposit: 'Deposit — MyStocks wallet', withdraw: 'Withdraw — MyStocks wallet', invest: 'Invest — MyStocks USD Basket' } as const)[msOp.type] : ''}>
        {msOp && (
          <form onSubmit={(e) => { e.preventDefault(); msAction.mutate({ type: msOp.type, amount: msOp.amount }); }} className="space-y-4">
            <div>
              <label className="label">Amount (USD)</label>
              <input
                className="input"
                type="number"
                min={1}
                step="any"
                value={msOp.amount}
                onChange={(e) => setMsOp({ ...msOp, amount: Number(e.target.value) })}
                required
              />
              <div className="mt-1 text-xs text-muted">
                {msOp.type === 'invest'
                  ? `Sweeps wallet cash into the basket fund. Wallet balance: ${fmtMoney(msWallet.data?.walletBalance ?? 0, 'USD')}.`
                  : msOp.type === 'withdraw'
                    ? `Moves funds back to the partner master wallet. Withdrawable: ${msWallet.data?.withdrawableUsd != null ? fmtMoney(msWallet.data.withdrawableUsd, 'USD') : 'wallet balance'}. Settlement holds (UNSETTLED_FUNDS) can block excess amounts.`
                    : `Funds the wallet from the partner master wallet (managed FX).`}
              </div>
            </div>
            {msOp.type === 'invest' && msWallet.data?.fund && (
              <p className="rounded-[10px] bg-raised px-3 py-2.5 text-xs text-muted">
                Basket: <span className="tabular-nums">{msWallet.data.fund.symbol}</span>
                {msWallet.data.fund.name ? ` — ${msWallet.data.fund.name}` : ''}
                {msWallet.data.fund.price != null ? ` · NAV ${fmtMoney(msWallet.data.fund.price, 'USD')}` : ''}
                {msWallet.data.fund.tradable ? ' · OMS-tradable' : ' · NAV subscription'}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setMsOp(null)}>Cancel</button>
              <button className="btn-primary" disabled={msAction.isPending}>{msAction.isPending ? 'Processing…' : ({ deposit: 'Deposit', withdraw: 'Withdraw', invest: 'Invest' } as const)[msOp.type]}</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Add-currency wallet modal — full ISO 4217 picker */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add currency wallet">
        <form onSubmit={(e) => { e.preventDefault(); if (addForm.currency) addWallet.mutate(); }} className="space-y-4">
          <div>
            <label className="label">Currency</label>
            <Combobox
              value={addForm.currency}
              onChange={(v) => setAddForm({ ...addForm, currency: v })}
              options={addCurrencyOptions}
              placeholder="Select a currency…"
              ariaLabel="Currency"
            />
            <p className="mt-1 text-xs text-muted">★ marks currencies commonly used for cash management. You can hold one wallet per currency.</p>
          </div>
          <div>
            <label className="label">Label (optional)</label>
            <input className="input" value={addForm.label} onChange={e => setAddForm({ ...addForm, label: e.target.value })} placeholder="e.g. Lagos Operations" maxLength={60} />
          </div>
          {addError && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{addError}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAddOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={addWallet.isPending || !addForm.currency}>{addWallet.isPending ? 'Creating…' : 'Create wallet'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
