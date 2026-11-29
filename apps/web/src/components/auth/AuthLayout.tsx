import { ReactNode, useEffect, useState } from 'react';
import { applyTheme, getTheme } from '../../theme';
import { Link } from 'react-router-dom';

interface PublicBranding { platformName: string; tagline: string; logoUrl: string; faviconUrl: string; loginHeroHeadline: string }

/** Shared split-panel shell for all authentication pages. `wide` widens the
 *  form panel for content-heavy pages (e.g. the maintenance waitlist). */
export default function AuthLayout({ title, subtitle, children, footer, wide }: {
  title: string; subtitle: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  useEffect(() => { applyTheme(getTheme()); }, []);
  // Login hero follows Admin → Global Settings → Branding (public projection,
  // GET /api/public/branding). Network failure degrades gracefully to the
  // built-in headline + wordmark below.
  const [brand, setBrand] = useState<PublicBranding | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/public/branding')
      .then(r => (r.ok ? r.json() : null))
      .then((b: PublicBranding | null) => { if (!cancelled) setBrand(b); })
      .catch(() => { /* built-in copy serves */ });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (brand?.faviconUrl) {
      let rel = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!rel) { rel = document.createElement('link'); rel.rel = 'icon'; document.head.appendChild(rel); }
      rel.href = brand.faviconUrl;
    }
  }, [brand?.faviconUrl]);
  const heroHeadline = brand?.loginHeroHeadline?.trim();
  const platformName = brand?.platformName?.trim() || 'SweepPro';
  return (
    <div className="flex min-h-screen">
      {/* Brand panel */}
      <div className="dark-section relative hidden flex-1 flex-col justify-between overflow-hidden p-12 lg:flex">
        <Link to="/" className="flex items-center gap-3 [&]:text-white">
          {brand?.logoUrl
            ? <img src={brand.logoUrl} alt="" className="h-10 w-10 rounded-xl object-contain" onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
            : <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-lg font-extrabold text-white">S</div>}
          <span className="font-heading text-lg font-extrabold tracking-tight">{platformName}</span>
        </Link>
        <div className="max-w-md">
          <h1 className="h1-hero font-heading font-bold">{heroHeadline ?? <>Turn idle cash into <span className="neon-glow">earning assets</span> — automatically.</>}</h1>
          <p className="mt-4 text-white/60">
            Engine-powered overnight sweeps move excess funds into high-yield portfolios and return them
            with interest by morning. Full liquidity. Full control.
          </p>
          <div className="mt-8 grid grid-cols-3 gap-4">
            {[['5.1%', 'Blended APY'], ['$44M', 'Swept nightly'], ['06:00', 'Funds back']].map(([v, l]) => (
              <div key={l} className="rounded-2xl border border-white/10 bg-white/5 p-4">
                <div className="font-heading text-xl font-extrabold text-accent">{v}</div>
                <div className="text-xs text-white/50">{l}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs text-white/40">
          <span className="neon-dot h-1.5 w-1.5 animate-pulse" />
          SOC 2 · ISO 27001 · GDPR · AES-256-GCM encrypted
        </div>
        <div className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-accent/10 blur-3xl" />
      </div>

      {/* Form panel */}
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">
        <div className={`w-full ${wide ? 'max-w-xl' : 'max-w-sm'}`}>
          <Link to="/" className="mb-8 flex items-center gap-2 lg:hidden">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent font-extrabold text-white">S</div>
            <span className="font-heading font-extrabold tracking-tight">SweepPro</span>
          </Link>
          <h2 className="font-heading text-2xl font-extrabold tracking-tight">{title}</h2>
          <p className="mt-1 text-sm text-muted">{subtitle}</p>
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-6 text-sm text-muted">{footer}</div>}
        </div>
      </div>
    </div>
  );
}
