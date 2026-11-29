import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp } from 'lucide-react';

// ── Searchable combobox (filter + select) ─────────────────────────────────────
// Replaces native <select> everywhere: typing filters the option list, full
// keyboard support (↑/↓/Enter/Esc/Home/End), WAI-ARIA combobox semantics, and
// click-outside / scroll-aware positioning. Equal footprint to .input so it
// drops into existing form layouts without changes.
//
//   <Combobox
//     value={form.accountId}
//     onChange={id => ...}
//     options={accounts.map(a => ({ value: a.id, label: a.accountName, hint: `${a.institutionName} ••${a.mask}` }))}
//     placeholder="Pick an account…"
//   />
//
// `allowEmpty` adds a clearable "None" row for optional fields.

export interface ComboOption {
  value: string;
  label: string;
  hint?: ReactNode;      // secondary line, searched as text
  keywords?: string;     // extra searchable text (e.g. currency code, role name)
  disabled?: boolean;
}

interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: ComboOption[];
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;     // width / margin tweaks; visual styling is built-in
  allowEmptyLabel?: string; // set to render a clear/none option row
  ariaLabel?: string;
}

export function Combobox({ value, onChange, options, placeholder = 'Select…', disabled, required, className = '', allowEmptyLabel, ariaLabel }: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selected = options.find(o => o.value === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(o =>
      o.label.toLowerCase().includes(q) ||
      o.keywords?.toLowerCase().includes(q) ||
      (typeof o.hint === 'string' && o.hint.toLowerCase().includes(q))
    );
  }, [options, query]);

  const effectiveActive = Math.min(activeIdx, Math.max(0, filtered.length - 1));

  const openList = () => {
    if (disabled) return;
    setOpen(true);
    setQuery('');
    setActiveIdx(Math.max(0, filtered.findIndex(o => o.value === value)));
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const close = (refocus = true) => {
    setOpen(false);
    setQuery('');
    if (refocus) boxRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  };

  const pick = (opt: ComboOption) => {
    onChange(opt.value);
    close();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'ArrowDown') setActiveIdx(i => Math.min(i + 1, filtered.length - 1));
    else if (e.key === 'ArrowUp') setActiveIdx(i => Math.max(i - 1, 0));
    else if (e.key === 'Home') setActiveIdx(0);
    else if (e.key === 'End') setActiveIdx(filtered.length - 1);
    else if (e.key === 'Enter' && filtered[effectiveActive]) pick(filtered[effectiveActive]);
  };

  // Keep the active row visible while arrowing through a long list.
  const scrollActiveIntoView = () => {
    listRef.current?.querySelectorAll('li')[effectiveActive]?.scrollIntoView({ block: 'nearest' });
  };
  scrollActiveIntoView();

  const closeOnOutside = (e: MouseEvent) => {
    if (open && !boxRef.current?.contains(e.target as Node)) close(false);
  };
  // (re-bound every render — cheap, and avoids effect churn on filter typing)
  document.onclick = closeOnOutside;

  const pos = open ? dropdownPosition(boxRef.current) : null;

  return (
    <div ref={boxRef} className={`relative ${className}`} onKeyDown={onKey}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? close() : openList())}
        className={`flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-white px-3 py-2 text-left text-sm transition dark:bg-raised ${disabled ? 'cursor-not-allowed opacity-50' : 'hover:border-accent/40'}`}
      >
        <span className={selected ? '' : 'text-muted'}>
          {selected ? <span className="block truncate">{selected.label}</span> : placeholder}
        </span>
        {selected?.hint != null && <span className="hidden text-xs text-muted sm:block">{typeof selected.hint === 'string' ? selected.hint : selected.hint}</span>}
        <span className="text-muted">{open ? <ChevronUp className="h-4 w-4" strokeWidth={2} /> : <ChevronDown className="h-4 w-4" strokeWidth={2} />}</span>
      </button>

      {open && pos && createPortal(
        // Portaled to document.body — re-apply the portal trust scope so the
        // dropdown inherits the same tokens as the authenticated portal pages
        // that host this component (Combobox is only used inside portals).
        <div
          role="listbox"
          aria-label={ariaLabel ?? placeholder}
          id={listId}
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}
          className={`portal-trust z-[100] overflow-hidden rounded-xl border border-border bg-white shadow-xl dark:bg-raised`}
        >
          <div className="border-b border-border p-2">
            <input
              ref={inputRef}
              className="w-full rounded-lg bg-raised px-3 py-1.5 text-sm outline-none placeholder:text-muted focus:ring-1 focus:ring-accent/40"
              placeholder="Type to filter…"
              value={query}
              onChange={e => { setQuery(e.target.value); setActiveIdx(0); }}
            />
          </div>
          <ul ref={listRef} role="presentation" className="max-h-60 overflow-y-auto py-1">
            {allowEmptyLabel && (
              <li
                role="option" aria-selected={value === ''}
                onClick={() => { onChange(''); close(); }}
                className={`cursor-pointer px-3 py-2 text-sm text-muted hover:bg-raised ${value === '' ? 'font-semibold text-accent' : ''}`}
              >
                {allowEmptyLabel}
              </li>
            )}
            {filtered.map((o, i) => (
              <li
                key={o.value}
                role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
                onClick={() => !o.disabled && pick(o)}
                onMouseEnter={() => setActiveIdx(i)}
                className={`cursor-pointer px-3 py-2 text-sm ${o.disabled ? 'cursor-not-allowed opacity-40' : ''} ${i === effectiveActive ? 'bg-raised' : ''} ${o.value === value ? 'font-semibold text-accent' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate">{o.label}</span>
                  {o.hint != null && <span className="shrink-0 text-xs text-muted">{o.hint}</span>}
                </div>
              </li>
            ))}
            {filtered.length === 0 && !allowEmptyLabel && (
              <li className="px-3 py-3 text-center text-xs text-muted">No matches for “{query}”</li>
            )}
          </ul>
          {required && value === '' && (
            <div className="border-t border-border px-3 py-1.5 text-[11px] text-muted">Required — pick an option</div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

/** Fixed-position dropdown geometry: flips above when the viewport space below is thin. */
function dropdownPosition(anchor: HTMLElement | null): { top: number; left: number; width: number; maxHeight: number } | null {
  if (!anchor) return null;
  const r = anchor.getBoundingClientRect();
  const below = window.innerHeight - r.bottom;
  const openUp = below < 260 && r.top > below;
  const maxHeight = Math.min(320, (openUp ? r.top - 12 : below - 12));
  return {
    top: openUp ? r.top - Math.min(maxHeight, 320) - 6 : r.bottom + 4,
    left: r.left,
    width: r.width,
    maxHeight,
  };
}
