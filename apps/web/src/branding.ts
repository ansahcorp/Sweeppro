import { useSyncExternalStore } from 'react';

/** Public branding projection served by GET /api/public/branding — the same
 *  curated field set the auth pages already consume. Cached module-wide so
 *  chrome (sidebar wordmark, header, footer, document titles) follows
 *  Admin → Global Settings → Branding without a reload. */
export interface PublicBranding {
  platformName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  loginHeroHeadline: string;
  legal?: { termsUrl: string; privacyUrl: string; dpaUrl: string; cookieBannerEnabled: boolean };
}

export const DEFAULT_BRANDING: PublicBranding = {
  platformName: 'SweepPro',
  tagline: 'Engine-Powered Liquidity Management',
  logoUrl: '',
  faviconUrl: '',
  primaryColor: '#10b981',
  accentColor: '#eab308',
  loginHeroHeadline: 'Turn idle cash into earning assets — automatically.',
};

let cached: PublicBranding = DEFAULT_BRANDING;
let loaded = false;
let inflight: Promise<PublicBranding> | null = null;
const listeners = new Set<() => void>();

function emit() { for (const l of listeners) l(); }

export function fetchBranding(): Promise<PublicBranding> {
  if (loaded) return Promise.resolve(cached);
  inflight ??= fetch('/api/public/branding')
    .then(r => (r.ok ? r.json() : null))
    .then((b: PublicBranding | null) => {
      if (b?.platformName) {
        cached = { ...DEFAULT_BRANDING, ...b };
        loaded = true;
        applyFavicon(cached.faviconUrl);
        emit();
      }
      return cached;
    })
    .catch(() => cached)
    .finally(() => { inflight = null; });
  return inflight;
}

function applyFavicon(url: string) {
  if (!url) return;
  let el = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!el) {
    el = document.createElement('link');
    el.rel = 'icon';
    document.head.appendChild(el);
  }
  el.href = url;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  void fetchBranding();
  return () => listeners.delete(cb);
}

const getSnapshot = () => cached;

/** Reactive branding for components. Returns DEFAULT_BRANDING until the
 *  public endpoint responds (or forever, if it fails). */
export function useBranding(): PublicBranding {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_BRANDING);
}

/** Synchronous accessor for non-React code (api clients, helpers). */
export function brandName(): string {
  return cached.platformName || DEFAULT_BRANDING.platformName;
}
