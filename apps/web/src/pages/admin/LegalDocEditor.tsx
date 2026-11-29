import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { markdownToNodes } from '../../components/md';

// ── Admin legal-document editor (CMS for the /legal/* pages) ────────────────
// Selects one of the six legal docs, edits title/updated/body as plain text,
// and patches it to `PATCH /api/admin/legal-docs/:id`. The body is markdown
// that the public /legal/:doc page renders through the SAFE node renderer
// (components/md.tsx) — never raw HTML. An EMPTY body means the built-in
// default text ships again, so admins can always revert in one keystroke.

const DOC_TABS: { id: string; label: string }[] = [
  { id: 'terms', label: 'Terms of Service' },
  { id: 'privacy', label: 'Privacy Policy' },
  { id: 'aml', label: 'AML & KYC Policy' },
  { id: 'dpa', label: 'Data Processing Agreement' },
  { id: 'security', label: 'Security Overview' },
  { id: 'cookies', label: 'Cookie Policy' },
];

interface AdminDoc { id: string; title: string | null; updated: string | null; body: string; hasCustom: boolean }

/** Insert a markdown wrap/command at the cursor of the body textarea.
 *  For templates the selection is replaced when present. */
function insertAround(ta: HTMLTextAreaElement, before: string, after: string): string {
  const start = ta.selectionStart ?? 0;
  const end = ta.selectionEnd ?? start;
  const sel = ta.value.slice(start, end);
  const next = `${ta.value.slice(0, start)}${before}${sel}${after}${ta.value.slice(end)}`;
  requestAnimationFrame(() => {
    ta.focus();
    const caret = start + before.length + sel.length + after.length;
    ta.setSelectionRange(start + before.length, caret - after.length);
  });
  return next;
}

function linePrefix(ta: HTMLTextAreaElement, prefix: string): string {
  const start = ta.selectionStart ?? 0;
  const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
  const next = `${ta.value.slice(0, lineStart)}${prefix}${ta.value.slice(lineStart)}`;
  requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(start + prefix.length, (ta.selectionEnd ?? start) + prefix.length); });
  return next;
}

export default function LegalDocEditor() {
  const qc = useQueryClient();
  const [docId, setDocId] = useState('terms');
  const [title, setTitle] = useState('');
  const [updated, setUpdated] = useState('');
  const [body, setBody] = useState('');
  const [hasCustom, setHasCustom] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus(null); setDirty(false);
    api.get<AdminDoc>(`/legal-docs/${docId}`).then(d => {
      if (cancelled) return;
      setTitle(d.title ?? ''); setUpdated(d.updated ?? ''); setBody(d.body); setHasCustom(d.hasCustom);
    }).catch(() => setStatus({ ok: false, msg: 'Could not load the document.' }));
    return () => { cancelled = true; };
  }, [docId]);

  const save = useMutation({
    mutationFn: () => api.patch<AdminDoc>(`/admin/legal-docs/${docId}`, { title, updated, body }),
    onSuccess: d => {
      setBody(d.body); setHasCustom(d.hasCustom); setDirty(false);
      setStatus({ ok: true, msg: d.hasCustom ? 'Document published — /legal/:doc serves this text now.' : 'Saved — cleared body serves the built-in default text again.' });
      void qc.invalidateQueries({ queryKey: ['legal-docs'] });
    },
    onError: e => setStatus({ ok: false, msg: e instanceof Error ? e.message : 'Save failed' }),
  });

  const ta = () => taRef.current;
  const wrap = (b: string, a: string) => { const t = ta(); if (!t) return; setBody(insertAround(t, b, a)); setDirty(true); };
  const prefix = (p: string) => { const t = ta(); if (!t) return; setBody(linePrefix(t, p)); setDirty(true); };
  const chars = body.length;
  const OVER = 200_000;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {DOC_TABS.map(t => (
          <button type="button" key={t.id} onClick={() => setDocId(t.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${docId === t.id ? 'bg-accent/10 text-accent' : 'text-muted hover:bg-raised hover:text-text'}`}>
            {t.label}
            {docId === t.id && hasCustom && <span className="ml-1.5 rounded-full bg-accent px-1 text-[9px] font-bold text-white">edited</span>}
            {docId !== t.id && null}
          </button>
        ))}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Title override</label>
          <input className="input" value={title} onChange={e => { setTitle(e.target.value); setDirty(true); }} placeholder="(built-in title used when empty)" />
        </div>
        <div>
          <label className="label">“Last updated” stamp</label>
          <input className="input" value={updated} onChange={e => { setUpdated(e.target.value); setDirty(true); }} placeholder="(built-in date used when empty)" />
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <label className="label mb-0">Body — markdown</label>
          <span className={`text-[10px] ${chars > OVER ? 'text-red-500 font-bold' : 'text-muted'}`}>{chars.toLocaleString()} / 200,000</span>
        </div>
        <div className="mb-1.5 flex flex-wrap gap-1">
          {([['H2', () => prefix('## ')], ['H3', () => prefix('### ')], ['B', () => wrap('**', '**')], ['I', () => wrap('*', '*')], ['• Bullet', () => prefix('- ')], ['1. List', () => prefix('1. ')], ['❝ Quote', () => prefix('> ')], ['─ Rule', () => wrap('\n\n---\n\n', '')], ['Link', () => wrap('[', '](https://example.com)')], ['Code', () => wrap('`', '`')]] as [string, () => void][]).map(([label, fn]) => (
            <button type="button" key={label} onClick={fn} className="rounded-md border border-border px-2 py-1 text-[11px] font-semibold text-muted transition hover:bg-raised hover:text-text">{label}</button>
          ))}
        </div>
        <textarea
          ref={taRef}
          className="input min-h-[280px] font-mono text-[13px] leading-relaxed"
          value={body}
          maxLength={OVER}
          onChange={e => { setBody(e.target.value); setDirty(true); setStatus(null); }}
          placeholder={'## 1. Agreement\n\nType the legal document as markdown…\n\nLeave the body EMPTY to serve the built-in default legal text.'}
        />
        <div className="mt-1.5 text-[10px] text-muted">
          Markdown only — headings, bold/italic, lists, quotes, https links and `code` render on the public page. Script/HTML is never executed.
        </div>
      </div>

      {status && (
        <div className={`rounded-xl px-4 py-3 text-sm ${status.ok ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'border border-red-500/30 bg-red-500/10 text-red-500'}`}>
          {status.msg}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button type="button" disabled={save.isPending || (!dirty && body === '' && !hasCustom)} onClick={() => save.mutate()}
          className="btn-primary px-5 py-2.5 text-sm disabled:opacity-50">
          {save.isPending ? 'Saving…' : 'Save & publish'}
        </button>
        {dirty && <button type="button" onClick={() => { setDocId(docId); }} className="text-xs text-muted hover:text-text">Discard edits</button>}
        {hasCustom && <span className="text-xs text-muted">Custom text is live on <code className="font-mono">/legal/{docId}</code></span>}
      </div>

      {body.trim() && (
        <details className="rounded-[10px] border border-border">
          <summary className="cursor-pointer px-4 py-2.5 text-xs font-semibold text-muted">Live preview — how the public page renders this</summary>
          <div className="px-4 pb-4">{markdownToNodes(body)}</div>
        </details>
      )}
    </div>
  );
}
