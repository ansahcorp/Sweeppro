import type { AccountChangeEntry } from '@sweeppro/shared';
import { fmtDate } from './ui';

/**
 * One account's plan/role/status history. Extracted so the admin user modal and
 * the grouped audit page render the same view — support reads "who changed what
 * and when" in both places, and two hand-maintained copies would drift.
 *
 * `history` undefined means "not loaded yet" and renders nothing; an empty array
 * is a loaded account with no changes and gets the explicit empty state.
 */
export function AccountHistory({ history, className = '' }: { history?: AccountChangeEntry[]; className?: string }) {
  if (!history) return null;
  return (
    <div className={`rounded-[10px] bg-raised px-3 py-2 ${className}`}>
      <div className="flex items-center justify-between">
        <div className="text-xs text-muted">Account history</div>
        {history.length > 0 && (
          <div className="text-xs text-muted">
            {history.length} change{history.length === 1 ? '' : 's'}
          </div>
        )}
      </div>
      {history.length === 0 && (
        <p className="mt-1 text-xs text-muted">No plan, role or status changes recorded for this account.</p>
      )}
      <ol className="mt-1.5 space-y-1.5">
        {history.map((h, i) => (
          <li key={`${h.at}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
            <span>
              <span className="mr-1.5 rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent">
                {h.kind}
              </span>
              <span className="font-semibold">{h.fromLabel ?? h.from ?? 'unknown'}</span>
              <span className="text-muted"> → </span>
              <span className="font-semibold">{h.toLabel ?? h.to ?? 'not recorded'}</span>
              <span className="text-muted"> · by {h.actorName}</span>
            </span>
            <span className="text-muted">{fmtDate(h.at)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
