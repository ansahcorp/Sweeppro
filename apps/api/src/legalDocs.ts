// ── Admin-editable legal documents (CMS) ─────────────────────────────────────
// The /legal/* pages are served text documents that admins can edit in
// Admin → Global Settings → Legal (markdown, rendered client-side with a
// safe node renderer — no dangerouslySetInnerHTML). A doc whose body is
// empty serves the BUILT-IN default shipped with Legal.tsx, so an admin can
// always revert to stock text by clearing the field.
//
// Persisted under the `legalDocs` key of the shared data file via the same
// atomic/serialized pipeline as the rest of the platform state.

export const LEGAL_DOC_IDS = ['terms', 'privacy', 'aml', 'dpa', 'cookies', 'security'] as const;
export type LegalDocId = typeof LEGAL_DOC_IDS[number];

export interface LegalDocState {
  /** Admin title override (empty → built-in title). */
  title: string;
  /** Admin "last updated" date string override (ISO or human-readable). */
  updated: string;
  /** Markdown body. Empty string → the built-in default text renders. */
  body: string;
}

export const legalDocs: Record<LegalDocId, LegalDocState> = {
  terms:    { title: '', updated: '', body: '' },
  privacy:  { title: '', updated: '', body: '' },
  aml:      { title: '', updated: '', body: '' },
  dpa:      { title: '', updated: '', body: '' },
  cookies:  { title: '', updated: '', body: '' },
  security: { title: '', updated: '', body: '' },
};

export function isLegalDocId(value: string): value is LegalDocId {
  return (LEGAL_DOC_IDS as readonly string[]).includes(value);
}

const MAX_BODY = 200_000;   // ~200 KB of legal text is generous per doc
const MAX_TITLE = 200;

export function sanitizeLegalDocPatch(input: { title?: unknown; updated?: unknown; body?: unknown }): Partial<LegalDocState> {
  const patch: Partial<LegalDocState> = {};
  if (typeof input.title === 'string') patch.title = input.title.slice(0, MAX_TITLE);
  if (typeof input.updated === 'string') patch.updated = input.updated.slice(0, 60);
  if (typeof input.body === 'string') patch.body = input.body.slice(0, MAX_BODY);
  return patch;
}

/** Public-facing projection — never leaks anything beyond the doc itself. */
export function legalDocPublic(id: LegalDocId) {
  const d = legalDocs[id];
  const hasCustom = d.body.trim().length > 0;
  return {
    id,
    title: d.title.trim() || null,
    updated: d.updated.trim() || null,
    body: d.body,
    hasCustom,
  };
}
