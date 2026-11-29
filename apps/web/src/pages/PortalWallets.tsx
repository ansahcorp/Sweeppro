import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WalletTransaction } from '@sweeppro/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { Badge, EmptyState, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../components/ui';

interface OverviewWallet {
  id: string; userId: string; ownerName: string; ownerEmail: string;
  currency: string; label: string; balance: number; escrowBalance: number;
  transactionCount: number;
}
interface CurrencyTotal { currency: string; balance: number; escrowBalance: number; wallets: number }
interface OverviewTx extends WalletTransaction { ownerName: string }
interface WalletOverview { wallets: OverviewWallet[]; totals: CurrencyTotal[]; transactions: OverviewTx[] }

const TX_TONE = { send: 'red', receive: 'green', convert: 'blue', escrow_lock: 'gold', escrow_release: 'gold', sweep: 'green', deposit: 'green', withdraw: 'red' } as const;
const TX_LABEL = { send: 'Send', receive: 'Receive', convert: 'Convert', escrow_lock: 'Escrow lock', escrow_release: 'Escrow release', sweep: 'Sweep', deposit: 'Deposit', withdraw: 'Withdraw' } as const;

/** Cross-user wallet ledger for the manager and admin portals — the wallet is
 *  the single source of truth for money movement, so oversight roles see every
 *  client wallet, per-currency totals, and the recent transaction feed. */
export default function PortalWallets() {
  const { user } = useAuth();
  const endpoint = user?.role === 'admin' ? '/admin/wallets' : '/manager/wallets';
  const { data, isLoading } = useQuery({ queryKey: ['wallet-overview', endpoint], queryFn: () => api.get<WalletOverview>(endpoint) });

  const walletRows = usePagedRows(data?.wallets ?? [], [data?.wallets.length]);
  const txRows = usePagedRows(data?.transactions ?? [], [data?.transactions.length]);
  const grand = useMemo(() => (data?.totals ?? []).reduce((a, t) => a + t.balance, 0), [data]);
  const escrow = useMemo(() => (data?.totals ?? []).reduce((a, t) => a + t.escrowBalance, 0), [data]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Wallets"
        subtitle="Platform wallet ledger — every client wallet, balance and money movement. The wallet is the source of truth for funds in the app."
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Wallets" value={String(data?.wallets.length ?? 0)} sub="across all clients" icon="≡" />
        <StatCard label="Currencies" value={String(data?.totals.length ?? 0)} sub={data?.totals.map(t => t.currency).join(' · ') || '—'} icon="◈" />
        <StatCard label="Total balance (USD-equiv view)" value={fmtMoney(grand, 'USD')} sub="sum across currencies — see per-currency totals" icon="$" />
        <StatCard label="In escrow" value={fmtMoney(escrow, 'USD')} sub="locked pending release" icon="◉" />
      </div>

      {data && data.totals.length > 0 && (
        <div className="mb-6 flex flex-wrap gap-2">
          {data.totals.map(t => (
            <div key={t.currency} className="card flex items-center gap-4 px-4 py-3">
              <Badge tone="blue">{t.currency}</Badge>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t.wallets} wallet{t.wallets === 1 ? '' : 's'}</div>
                <div className="font-heading text-[22px] font-bold tabular-nums tracking-tight">{fmtMoney(t.balance, t.currency)}</div>
                {t.escrowBalance > 0 && <div className="text-[11px] text-muted">+ {fmtMoney(t.escrowBalance, t.currency)} escrow</div>}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card mb-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Client wallets</div>
        {walletRows.total === 0 ? (
          <EmptyState title="No wallets yet" hint="Client wallets appear here as users fund them via Bank Links deposits and sweeps." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-raised">
                  <tr><Th>Owner</Th><Th>Wallet</Th><Th>Currency</Th><Th className="text-right">Available</Th><Th className="text-right">Escrow</Th><Th className="text-right">Txns</Th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {walletRows.pageRows.map(w => (
                    <tr key={w.id}>
                      <Td>
                        <div className="font-medium">{w.ownerName}</div>
                        <div className="text-xs text-muted">{w.ownerEmail}</div>
                      </Td>
                      <Td>{w.label}</Td>
                      <Td><Badge tone="blue">{w.currency}</Badge></Td>
                      <Td className="text-right font-semibold tabular-nums">{fmtMoney(w.balance, w.currency)}</Td>
                      <Td className="text-right tabular-nums text-muted">{w.escrowBalance > 0 ? fmtMoney(w.escrowBalance, w.currency) : '—'}</Td>
                      <Td className="text-right tabular-nums text-muted">{w.transactionCount}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <TablePager page={walletRows.page} pageCount={walletRows.pageCount} total={walletRows.total} setPage={walletRows.setPage} label="wallets" />
          </>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Recent transactions <span className="ml-1 text-xs font-normal text-muted">(latest 100 across all wallets)</span></div>
        {txRows.total === 0 ? (
          <EmptyState title="No wallet activity" hint="Deposits, sends, converts and escrow movements appear here." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-raised">
                  <tr><Th>Type</Th><Th>Owner</Th><Th>Counterparty</Th><Th className="text-right">Amount</Th><Th>When</Th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {txRows.pageRows.map(t => (
                    <tr key={t.id}>
                      <Td><Badge tone={TX_TONE[t.type]}>{TX_LABEL[t.type]}</Badge></Td>
                      <Td className="font-medium">{t.ownerName}</Td>
                      <Td>{t.counterparty}{t.memo ? <span className="block text-xs text-muted">{t.memo}</span> : null}</Td>
                      <Td className={`text-right font-semibold tabular-nums ${['send', 'escrow_lock', 'convert', 'withdraw'].includes(t.type) ? '' : 'text-accent'}`}>
                        {['send', 'escrow_lock', 'convert', 'withdraw'].includes(t.type) ? '−' : '+'}{fmtMoney(t.amount, t.currency)}
                      </Td>
                      <Td className="text-muted">{fmtDate(t.createdAt)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <TablePager page={txRows.page} pageCount={txRows.pageCount} total={txRows.total} setPage={txRows.setPage} label="transactions" />
          </>
        )}
      </div>
    </div>
  );
}
