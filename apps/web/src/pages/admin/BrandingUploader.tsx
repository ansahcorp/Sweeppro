import { useRef, useState } from 'react';

// ── Branding uploads (logo + favicon) ───────────────────────────────────────
// Upload-format pickers for the platform logo and favicon. A picked file is
// read locally and stored as a data URI in the existing `branding.logoUrl` /
// `branding.faviconUrl` fields — no server-side file store, and the report
// PDF renderer already decodes `data:image/png|jpeg` logo URIs directly.
// PDF note: PDFKit embeds PNG/JPEG only, so an SVG upload warns that the
// PDF letterhead will fall back to the S-mark (the web UI/favicon still use it).

const LOGO_MAX_BYTES = 512 * 1024;
const FAVICON_MAX_BYTES = 512 * 1024;

type Kind = 'logo' | 'favicon';

const SPEC: Record<Kind, { accept: string; label: string; hint: string; pdfSafe: boolean }> = {
  logo: {
    accept: 'image/png,image/jpeg,image/svg+xml,image/webp',
    label: 'Upload logo',
    hint: 'Best for PDF reports: PNG or JPEG up to 512 KB. SVG works for the UI, but PDF letterheads fall back to the built-in S-mark.',
    pdfSafe: true,
  },
  favicon: {
    accept: 'image/png,image/x-icon,image/svg+xml,image/webp',
    label: 'Upload favicon',
    hint: 'PNG, ICO or SVG up to 512 KB — applied as the browser tab icon.',
    pdfSafe: false,
  },
};

function FileSlot({ kind, value, onChange }: { kind: Kind; value: string; onChange: (v: string) => void }) {
  const spec = SPEC[kind];
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const isData = value.startsWith('data:');
  const isPdfSafe = isData && /^data:image\/(png|jpe?g);/.test(value);

  const pick = (file: File | undefined) => {
    if (!file) return;
    setError('');
    const limit = kind === 'logo' ? LOGO_MAX_BYTES : FAVICON_MAX_BYTES;
    if (file.size > limit) { setError(`File is ${(file.size / 1024) | 0} KB — over the ${limit / 1024 | 0} KB limit.`); return; }
    if (!file.type.startsWith('image/')) { setError('Please choose an image file (PNG, JPEG, SVG, ICO or WebP).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const uri = String(reader.result || '');
      if (kind === 'logo' && !/^data:image\/(png|jpe?g|svg\+xml|webp);base64,/.test(uri)) { setError('Unsupported image encoding.'); return; }
      onChange(uri);
    };
    reader.onerror = () => setError('Could not read the file.');
    reader.readAsDataURL(file);
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-3 rounded-[10px] border border-border p-3">
        <div className="flex items-center gap-3">
          <label className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-border bg-surface">
            {value
              ? <img src={value} alt="" className="h-full w-full object-contain" onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
              : <span className="text-[10px] font-semibold text-muted">{kind === 'logo' ? 'LOGO' : 'FAV'}</span>}
          </label>
          <div>
            <div className="text-sm font-semibold">{spec.label}</div>
            <div className="text-[11px] text-muted">{isData ? `${((value.length * 0.75) / 1024) | 0} KB embedded${kind === 'logo' && !isPdfSafe ? ' · not PDF-embeddable (SVG/WebP) — PDFs keep the S-mark' : isPdfSafe === true && kind === 'logo' ? ' · PDF-embeddable' : ''}` : 'No file uploaded — URL field below is used.'}</div>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" onClick={() => inputRef.current?.click()} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted transition hover:bg-raised hover:text-text">
            Choose file…
          </button>
          {(value || '') && (
            <button type="button" onClick={() => { onChange(''); setError(''); }} className="rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-500 transition hover:bg-red-500/10">
              Remove
            </button>
          )}
        </div>
        <input ref={inputRef} type="file" accept={spec.accept} className="hidden" onChange={e => { pick(e.target.files?.[0]); e.currentTarget.value = ''; }} />
      </div>
      {error && <div className="mt-1.5 text-[11px] font-medium text-red-500">{error}</div>}
      <div className="mt-1.5 text-[10px] text-muted">{spec.hint}</div>
    </div>
  );
}

export default function BrandingUploader({ logoUrl, faviconUrl, onLogo, onFavicon }: {
  logoUrl: string;
  faviconUrl: string;
  onLogo: (v: string) => void;
  onFavicon: (v: string) => void;
}) {
  return (
    <div className="space-y-3">
      <FileSlot kind="logo" value={logoUrl} onChange={v => onLogo(v)} />
      <FileSlot kind="favicon" value={faviconUrl} onChange={v => onFavicon(v)} />
    </div>
  );
}
