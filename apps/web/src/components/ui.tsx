import { ReactNode, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { GlyphIcon } from './icons';

export function fmtMoney(n: number, currency = 'USD', decimals = 0): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: decimals }).format(n);
}

/** Short money shorthand for tight card layouts: 700.85K, 98.19M, 4.58B, $1,250.
 *  Keeps 3 significant digits (2 fractionals) wherever the magnitude suffix
 *  applies; plain currency below $1M so small values never read cryptically.
 *  Defensive: API DECIMALs can arrive as strings (MySQL plain()), and string
 *  inputs fed into producer-side sums would otherwise concatenate — coerce to
 *  a real number first and fail visibly (never scientific notation) on NaN. */
export function fmtMoneyShort(n: number | string, currency = 'USD', digits = 2): string {
  const num = Number(n);
  if (!Number.isFinite(num) || n === '') return '—';
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  const prefix = currency === 'USD' ? '$' : `${currency} `;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(digits)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(digits)}M`;
  if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(digits)}K`;
  return `${sign}${prefix}${abs.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
}

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function StatCard({ label, value, sub, spark }: { label: string; value: string; sub?: string; icon?: ReactNode; spark?: ReactNode }) {
  return (
    <div className="card flex min-h-[92px] flex-col px-[18px] py-[14px]">
      <div className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted">{label}</div>
      <div className="mt-1.5 text-[22px] font-bold tracking-[-0.01em] text-brandink tabular-nums">{value}</div>
      <div className="mt-auto pt-1">
        {spark && <div className="-mx-1">{spark}</div>}
        {sub && <div className="text-[11.5px] tabular-nums text-muted">{sub}</div>}
        {!spark && !sub && <div className="h-[15px]" />}
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-[18px] flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="font-heading text-[19px] font-bold tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-[3px] text-xs text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

/** Deep-green hero strip — mock .hero: greeting, context line, stat row. */
export function Hero({ title, subtitle, stats }: { title: string; subtitle?: string; stats?: { label: string; value: string }[] }) {
  return (
    <div className="mb-[18px] rounded-xl bg-[linear-gradient(120deg,#0b3d2e,#0f5132)] px-7 py-[26px] text-[#e9f5ee] dark:bg-[linear-gradient(120deg,#0d241a,#123524)]">
      <h2 className="text-[17px] font-bold">{title}</h2>
      {subtitle && <p className="mt-1 max-w-[560px] text-[12.5px] text-[#bcd8c9]">{subtitle}</p>}
      {stats && stats.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-7">
          {stats.map(s => (
            <div key={s.label}>
              <div className="text-[19px] font-extrabold tabular-nums">{s.value}</div>
              <div className="text-[10.5px] uppercase tracking-[0.07em] text-[#9dc4b0]">{s.label}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Badge({ tone, children }: { tone: 'green' | 'gold' | 'blue' | 'red' | 'gray'; children: ReactNode }) {
  const tones = {
    green: 'bg-okbg text-ok',
    gold: 'bg-warnbg text-warn',
    blue: 'bg-infobg text-info',
    red: 'bg-badbg text-bad',
    gray: 'bg-raised text-muted',
  };
  return <span className={`badge ${tones[tone]}`}>{children}</span>;
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="card w-full max-w-lg p-6" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted transition hover:bg-raised hover:text-text"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Destructive/irreversible action confirmation — the app's replacement for
 *  native window.confirm so dialogs match the design system. */
export function ConfirmDialog({ open, onClose, onConfirm, title, body, confirmLabel = 'Confirm', busy = false }: {
  open: boolean; onClose: () => void; onConfirm: () => void;
  title: string; body?: ReactNode; confirmLabel?: string; busy?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      {body && <div className="mb-5 text-sm text-muted">{body}</div>}
      <div className="flex justify-end gap-2">
        <button className="btn-ghost text-sm" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn-danger text-sm" onClick={onConfirm} disabled={busy}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-muted">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      <span className="text-sm">{label}</span>
    </div>
  );
}

export function EmptyState({ icon = '◍', title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-raised text-muted" aria-hidden="true">
        {typeof icon === 'string' ? <GlyphIcon glyph={icon} className="h-6 w-6" /> : icon}
      </div>
      <div className="font-semibold">{title}</div>
      {hint && <div className="mt-1 max-w-sm text-sm text-muted">{hint}</div>}
    </div>
  );
}

export function Th({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <th className={`px-3 py-[9px] align-middle text-left text-[10.5px] font-semibold uppercase tracking-[0.07em] text-faint ${className}`}>{children}</th>;
}

/** Footer for cursor-paginated tables: shows the cumulative count and a
 *  Load-more action that pulls the next page from the API envelope. */
export function LoadMoreFooter({ shown, total, hasMore, loading, onLoadMore }: {
  shown: number; total: number; hasMore: boolean; loading: boolean; onLoadMore: () => void;
}) {
  return (
    <div className="border-t border-border">
      <div className="flex items-center justify-between px-4 py-2.5 text-xs text-muted">
        <span>Showing {shown} of {total}</span>
        {hasMore && (
          <button className="btn-ghost !px-3 !py-1.5 text-xs font-semibold text-accent" disabled={loading} onClick={onLoadMore}>
            {loading ? 'Loading…' : `Load more (${total - shown} remaining)`}
          </button>
        )}
      </div>
    </div>
  );
}

export function Td({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <td className={`px-3 py-[10px] align-middle text-[12.5px] tabular-nums ${className}`}>{children}</td>;
}

/** Row of compact selectable filter pills (status / category filters). */
export function FilterPills<T extends string>({ options, value, onChange, label }: {
  options: { key: T; label: string; count?: number }[];
  value: T;
  onChange: (key: T) => void;
  label?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label ?? 'Filters'}>
      {options.map(o => (
        <button key={o.key}
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
            value === o.key ? 'border-accent bg-accent text-surface' : 'border-border bg-raised text-muted hover:border-accent/40 hover:text-foreground'
          }`}>
          {o.label}{o.count != null && <span className="ml-1 opacity-70">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Client-side pagination hook: truncate any row list to PAGE_SIZE records per
 *  display, paging through the rest. Resets the page when the row set or the
 *  active filters change (e.g. new rows arrive from polling). */
export function usePagedRows<T>(rows: T[], deps: unknown[] = []) {
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  useEffect(() => { setPage(0); }, deps);
  const clamped = Math.min(page, pageCount - 1);
  const slice = rows.slice(clamped * PAGE_SIZE, (clamped + 1) * PAGE_SIZE);
  return { page: clamped, pageCount, pageRows: slice, setPage, total: rows.length };
}

/** Footer for client-side paginated tables: X–Y of Z + prev/next. */
export function TablePager({ page, pageCount, total, setPage, label = 'rows' }: {
  page: number; pageCount: number; total: number; setPage: (p: number) => void; label?: string;
}) {
  if (total === 0) return null;
  const from = page * 20 + 1;
  const to = Math.min(total, (page + 1) * 20);
  return (
    <div className="border-t border-border px-4 py-2.5">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>Showing {from}–{to} of {total} {label}</span>
        <div className="flex items-center gap-1">
          <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">‹ Prev</button>
          <span className="px-1 tabular-nums">{page + 1} / {pageCount}</span>
          <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={page >= pageCount - 1} onClick={() => setPage(page + 1)} aria-label="Next page">Next ›</button>
        </div>
      </div>
    </div>
  );
}
