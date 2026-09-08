import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { FxQuote, Wallet, WalletTransaction } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, Td, Th, fmtDate, fmtMoney } from '../../components/ui';
import { GlassChartCard, GlassTooltip, chartGrid, chartAxisProps, compactNum } from '../../components/charts';

const TX_TONE = { send: 'red', receive: 'green', convert: 'blue', escrow_lock: 'gold', escrow_release: 'gold', sweep: 'green' } as const;
const TX_LABEL = { send: 'Send', receive: 'Receive', convert: 'Convert', escrow_lock: 'Escrow lock', escrow_release: 'Escrow release', sweep: 'Sweep' } as const;

const BAR_COLORS = ['#3EB655', '#146C43', '#7CFFB2', '#6366F1', '#8B5CF6', '#EC4899'];

type OpType = 'send' | 'receive' | 'convert' | 'escrow_lock' | 'escrow_release';

export default function Wallets() {
  const qc = useQueryClient();
  const { data: wallets, isLoading } = useQuery({ queryKey: ['wallets'], queryFn: () => api.get<Wallet[]>('/wallets') });
  const { data: txs } = useQuery({ queryKey: ['wallet-tx'], queryFn: () => api.get<WalletTransaction[]>('/wallet-transactions') });

  const [op, setOp] = useState<{ wallet: Wallet; type: OpType } | null>(null);
  const [form, setForm] = useState({ amount: 10000, counterparty: '', memo: '' });
  const [error, setError] = useState('');

  // ── FX quote widget (convert modal): transparent locked-rate disclosure ──
  const FX_TO = ['USD', 'EUR', 'GBP', 'CAD', 'NGN', 'SGD'];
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
    setForm({ amount: 10000, counterparty: '', memo: '' });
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
      if (t.type === 'send' || t.type === 'escrow_lock') e.outflow += t.amount;
      else if (t.type === 'convert') { e.outflow += t.amount; e.inflow += t.amount * 0.98; }
      else e.inflow += t.amount;
      byDay.set(day, e);
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-30);
  }, [txs]);
  const txCount = txs?.length ?? 0;

  if (isLoading) return <Spinner />;

  const needsCounterparty = op && ['send', 'receive', 'escrow_lock', 'escrow_release'].includes(op.type);

  return (
    <div>
      <PageHeader title="Wallets" subtitle="Send, receive, convert, and escrow funds across currencies." />

      <div className="grid gap-4 md:grid-cols-3">
        {wallets?.map(w => (
          <div key={w.id} className="card p-5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">{w.label}</div>
              <Badge tone="blue">{w.currency}</Badge>
            </div>
            <div className="mt-2 text-2xl font-extrabold tracking-tight">{fmtMoney(w.balance, w.currency)}</div>
            {w.escrowBalance > 0 && (
              <div className="mt-1 text-xs text-accent2">In escrow: {fmtMoney(w.escrowBalance, w.currency)}</div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20" onClick={() => start(w, 'receive')}>Receive</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => start(w, 'send')}>Send</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => start(w, 'convert')}>Convert</button>
              {w.escrowBalance > 0
                ? <button className="rounded-lg bg-accent2/10 px-3 py-1.5 text-xs font-semibold text-accent2" onClick={() => start(w, 'escrow_release')}>Release escrow</button>
                : <button className="rounded-lg bg-accent2/10 px-3 py-1.5 text-xs font-semibold text-accent2" onClick={() => start(w, 'escrow_lock')}>Escrow</button>
              }
            </div>
          </div>
        ))}
      </div>

      {(walletData.length > 0 || flowData.length > 0) && (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <GlassChartCard title="Balances by wallet" subtitle="Available vs escrowed, per currency">
            {walletData.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-sm text-muted">No wallets yet.</div>
            ) : (
              <div style={{ height: 224 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={walletData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                    <CartesianGrid {...chartGrid} vertical={false} />
                    <XAxis dataKey="name" {...chartAxisProps} interval={0} tickFormatter={(v: string) => v.replace(/ \(.+\)$/, '')} />
                    <YAxis {...chartAxisProps} tickFormatter={compactNum} width={44} />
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
                    <CartesianGrid {...chartGrid} vertical={false} />
                    <XAxis dataKey="day" {...chartAxisProps} tickFormatter={(v: string) => v.slice(5)} />
                    <YAxis {...chartAxisProps} tickFormatter={compactNum} width={44} />
                    <Tooltip content={<GlassTooltip money />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                    <Bar dataKey="inflow" name="Inflow" fill="rgb(var(--c-accent))" radius={[3, 3, 0, 0]} animationDuration={900} />
                    <Bar dataKey="outflow" name="Outflow" fill="#F59E0B" fillOpacity={0.8} radius={[3, 3, 0, 0]} animationDuration={1100} />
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
              {txs?.map(t => (
                <tr key={t.id}>
                  <Td><Badge tone={TX_TONE[t.type]}>{TX_LABEL[t.type]}</Badge></Td>
                  <Td className="font-medium">{t.counterparty}{t.memo ? <span className="block text-xs text-muted">{t.memo}</span> : null}</Td>
                  <Td className={t.type === 'send' || t.type === 'escrow_lock' || t.type === 'convert' ? 'font-semibold' : 'font-semibold text-accent'}>
                    {t.type === 'send' || t.type === 'escrow_lock' || t.type === 'convert' ? '−' : '+'}{fmtMoney(t.amount, t.currency)}
                  </Td>
                  <Td className="text-muted">{fmtDate(t.createdAt)}</Td>
                  <Td className="font-mono text-xs text-muted">{t.hash.slice(0, 12)}…</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={!!op} onClose={() => setOp(null)} title={op ? `${TX_LABEL[op.type as keyof typeof TX_LABEL] ?? op.type} — ${op.wallet.label}` : ''}>
        {op && (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="label">Amount ({op.wallet.currency})</label>
              <input className="input" type="number" min={1} step="any" value={form.amount}
                onChange={e => setForm({ ...form, amount: Number(e.target.value) })} required />
              <div className="mt-1 text-xs text-muted">
                Available: {fmtMoney(op.type === 'escrow_release' ? op.wallet.escrowBalance : op.wallet.balance, op.wallet.currency)}
                {op.type === 'convert' && ' · 2% FX spread applied'}
              </div>
            </div>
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
              <div className="rounded-xl bg-raised p-4">
                <div className="flex items-center justify-between gap-3">
                  <label className="label !mb-0">Live quote →</label>
                  <div className="flex items-center gap-2">
                    <select className="input !w-24 !py-1.5 text-sm" value={fxTo} onChange={e => setFxTo(e.target.value)}>
                      {FX_TO.filter(c => c !== op.wallet.currency).map(c => <option key={c}>{c}</option>)}
                    </select>
                    <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => setQuoteTick(t => t + 1)}>Refresh</button>
                  </div>
                </div>
                {quoteErr && <div className="mt-2 text-xs text-red-500">{quoteErr}</div>}
                {quote && (
                  <div className="mt-3 space-y-1.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-muted">You receive</span>
                      <span className="font-bold text-accent">{fmtMoney(quote.toAmount, quote.toCurrency)}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Client rate (locked)</span>
                      <span className="font-mono">{quote.clientRate}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Mid-market rate</span>
                      <span className="font-mono">{quote.midRate}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Spread</span>
                      <Badge tone="gold">{quote.spreadPct}% disclosed</Badge>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted">Quote locks until</span>
                      <span className="font-mono">{new Date(quote.expiresAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
                    </div>
                  </div>
                )}
                {!quote && !quoteErr && <div className="mt-2 text-xs text-muted">Fetching locked quote…</div>}
              </div>
            )}
            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setOp(null)}>Cancel</button>
              <button className="btn-primary" disabled={submitOp.isPending}>{submitOp.isPending ? 'Processing…' : 'Confirm'}</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
