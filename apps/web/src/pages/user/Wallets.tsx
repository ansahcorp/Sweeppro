import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle, X } from 'lucide-react';
import type { MoneyInstruction, Wallet, WalletTransaction } from '@sweeppro/shared';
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

// 'receive'/'deposit'/'withdraw'/'convert' are not operations — inbound funds
// arrive via bank feeds and sweep/repo settlements, outbound money moves at
// the user's own bank. The app never holds funds.
type OpType = 'send' | 'escrow_lock' | 'escrow_release';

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
  // Money instructions — the traced rail every movement goes through.
  const { data: instructions } = useQuery({ queryKey: ['money-instructions'], queryFn: () => api.get<MoneyInstruction[]>('/money-instructions') });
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
        ? `Invested into the MyStocks USD Basket (${fmtMoney(o.amount, 'USD')}).`
        : `${o.type === 'deposit' ? 'Deposit' : 'Withdrawal'} of ${fmtMoney(o.amount, 'USD')} confirmed by MyStocks.` });
      qc.invalidateQueries({ queryKey: ['mystocks-wallet'] });
      qc.invalidateQueries({ queryKey: ['wallets'] });
    },
    onError: (e: Error) => setMsMessage({ ok: false, text: e.message }),
  });

  const submitOp = useMutation({
    mutationFn: (o: { wallet: Wallet; type: OpType }) =>
      api.post(`/wallets/${o.wallet.id}/operations`, {
        type: o.type, amount: form.amount, counterparty: form.counterparty, memo: form.memo,
      }),
    onSuccess: () => {
      setOp(null); setError('');
      qc.invalidateQueries({ queryKey: ['wallets'] });
      qc.invalidateQueries({ queryKey: ['wallet-tx'] });
      qc.invalidateQueries({ queryKey: ['money-instructions'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const start = (wallet: Wallet, type: OpType) => {
    setOp({ wallet, type }); setError('');
    // escrow_release cancels the whole hold — the API ignores amount, but the
    // schema still requires a positive value; prefill with the held sum.
    setForm({ amount: type === 'escrow_release' ? Math.max(1, wallet.escrowBalance) : 10000, counterparty: '', memo: '', bankAccountId: '' });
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

  const txRows = usePagedRows(txs ?? [], [txs]);
  const instrRows = usePagedRows((instructions ?? []).slice(0, 100), [instructions]);

  if (isLoading) return <Spinner />;

  const needsCounterparty = op && op.type !== 'escrow_release';

  return (
    <div>
      <PageHeader
        title="Wallets"
        subtitle="Wallets mirror your linked bank accounts — the app never holds funds. Send and escrow create bank instructions you can track below."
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
            {(w.pendingOut ?? 0) > 0 && (
              <div className="mt-1 text-xs text-warn">Pending: {fmtMoney(w.pendingOut ?? 0, w.currency)}</div>
            )}
            {(w.escrowBalance ?? 0) > 0 && (
              <div className="mt-1 text-xs text-accent2">In escrow: {fmtMoney(w.escrowBalance, w.currency)}</div>
            )}
            {(w.accounts?.length ?? 0) > 0 && (
              <div className="mt-2 space-y-0.5">
                {w.accounts!.slice(0, 3).map(a => (
                  <div key={a.id} className="flex items-center justify-between text-[11px] text-muted">
                    <span className="truncate">{a.label}</span>
                    <span className="tabular-nums">{fmtMoney(a.balance, a.currency)}</span>
                  </div>
                ))}
                {(w.accounts!.length > 3) && <div className="text-[11px] text-muted">+{w.accounts!.length - 3} more</div>}
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20" onClick={() => start(w, 'send')}>Send</button>
              {(w.escrowBalance ?? 0) > 0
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
                  {msWallet.data.fund.price != null && <span className="block text-xs text-muted">NAV {fmtMoney(msWallet.data.fund.price, 'USD', 2)}</span>}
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

      {/* Money instructions — every movement's two-phase trail: instructed →
          feed-confirmed (settled) or reversed/failed/expired. Reservations on
          'instructed' rows reduce available balance until the bank feed lands. */}
      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Money instructions</div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Type</Th><Th>Direction</Th><Th>Destination / reference</Th><Th>Amount</Th><Th>Status</Th><Th>Instructed</Th><Th>Confirmed</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {instrRows.pageRows.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-muted">No money instructions yet — sweeps, repo orders, sends and escrow holds will appear here.</td></tr>
              )}
              {instrRows.pageRows.map(m => (
                <tr key={m.id}>
                  <Td><Badge tone={m.type === 'sweep' || m.type === 'return' ? 'blue' : m.type === 'repo' ? 'gold' : m.type === 'hold' ? 'gold' : 'blue'}>{m.type}</Badge></Td>
                  <Td className="text-muted">{m.direction === 'out' ? 'out' : 'in'}</Td>
                  <Td className="font-medium">
                    {m.refLabel ?? '—'}
                    {m.note && <span className="block text-xs text-muted">{m.note}</span>}
                  </Td>
                  <Td className="font-semibold tabular-nums">
                    {fmtMoney(m.amount + (m.interestAmount ?? 0), m.currency, 2)}
                    {(m.feeAmount ?? 0) > 0 && <span className="block text-[11px] font-normal text-muted">incl. {fmtMoney(m.feeAmount, m.feeCurrency, 2)} bank fee</span>}
                  </Td>
                  <Td>
                    <Badge tone={m.status === 'settled' ? 'green' : m.status === 'instructed' ? 'gold' : 'red'}>{m.status}</Badge>
                  </Td>
                  <Td className="text-muted">{fmtDate(m.instructedAt)}</Td>
                  <Td className="text-muted">{m.feedConfirmedAt ? fmtDate(m.feedConfirmedAt) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={instrRows.page} pageCount={instrRows.pageCount} total={instrRows.total} setPage={instrRows.setPage} label="instructions" />
      </div>

      <Modal open={!!op} onClose={() => setOp(null)} title={op ? `${TX_LABEL[op.type as keyof typeof TX_LABEL] ?? op.type} — ${op.wallet.label}` : ''}>
        {op && (
          <form onSubmit={submit} className="space-y-4">
            {op.type !== 'escrow_release' && (
              <div>
                <label className="label">Amount ({op.wallet.currency})</label>
                <input className="input" type="number" min={1} step="any" value={form.amount}
                  onChange={e => setForm({ ...form, amount: Number(e.target.value) })} required />
                <div className="mt-1 text-xs text-muted">
                  {op.type === 'escrow_lock'
                    ? <>Reserves {fmtMoney(op.wallet.balance, op.wallet.currency)} of available bank funds — nothing moves until release. Available: {fmtMoney(op.wallet.balance, op.wallet.currency)}</>
                    : <>Sends a bank transfer instruction from your linked {op.wallet.currency} account — the app never holds the funds. Available: {fmtMoney(op.wallet.balance, op.wallet.currency)}</>}
                </div>
              </div>
            )}
            {op.type === 'escrow_release' && (
              <p className="rounded-[10px] bg-raised px-3 py-2.5 text-sm text-muted">
                Releases the escrow reservation of {fmtMoney(op.wallet.escrowBalance, op.wallet.currency)} — the hold is cancelled and the funds stay in your bank account.
              </p>
            )}
            {needsCounterparty && op.type !== 'escrow_release' && (
              <div>
                <label className="label">{op.type === 'send' ? 'Recipient' : 'Counterparty'}</label>
                <input className="input" value={form.counterparty} onChange={e => setForm({ ...form, counterparty: e.target.value })} placeholder="e.g. Vendor, payroll, client" required />
              </div>
            )}
            <div>
              <label className="label">Memo (optional)</label>
              <input className="input" value={form.memo} onChange={e => setForm({ ...form, memo: e.target.value })} />
            </div>
            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setOp(null)}>Cancel</button>
              <button className="btn-primary" disabled={submitOp.isPending}>{submitOp.isPending ? 'Processing…' : 'Confirm'}</button>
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
                {msWallet.data.fund.price != null ? ` · NAV ${fmtMoney(msWallet.data.fund.price, 'USD', 2)}` : ''}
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
