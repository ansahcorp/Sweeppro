import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useBranding } from '../branding';

/** SEO/GEO: sets per-page title, meta description, canonical URL, and Open Graph tags.
 *  Any literal "SweepPro" in the title/description is rewritten to the live
 *  platform name from Global Settings → Branding, and re-applied once branding
 *  finishes loading. */
export function useDocumentMeta(title: string, description: string, path = '/') {
  const brand = useBranding();
  const name = brand.platformName || 'SweepPro';
  useEffect(() => {
    const rebrand = (s: string) => s.replace(/SweepPro/g, name);
    const origin = window.location.origin;
    document.title = rebrand(title);
    const setMeta = (selector: string, attr: string, value: string, create: () => HTMLElement) => {
      let el = document.head.querySelector(selector) as HTMLElement | null;
      if (!el) { el = create(); document.head.appendChild(el); }
      el.setAttribute(attr, value);
    };
    setMeta('meta[name="description"]', 'content', rebrand(description),
      () => Object.assign(document.createElement('meta'), { name: 'description' }));
    setMeta('meta[property="og:title"]', 'content', rebrand(title),
      () => Object.assign(document.createElement('meta'), { property: 'og:title' }));
    setMeta('meta[property="og:description"]', 'content', rebrand(description),
      () => Object.assign(document.createElement('meta'), { property: 'og:description' }));
    setMeta('meta[property="og:url"]', 'content', `${origin}${path}`,
      () => Object.assign(document.createElement('meta'), { property: 'og:url' }));
    setMeta('link[rel="canonical"]', 'href', `${origin}${path}`,
      () => Object.assign(document.createElement('link'), { rel: 'canonical' }));
  }, [title, description, path, name]);
}

/** Smooth-scrolls to the URL hash target (#pricing, /help#faq…) once the page mounts. */
export function useHashScroll() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    window.dispatchEvent(new CustomEvent('sweeppro:render-lazy', { detail: hash.slice(1) }));
    const scroll = () => document.querySelector(hash)?.scrollIntoView({ behavior: 'smooth' });
    const t = setTimeout(scroll, 150);
    return () => clearTimeout(t);
  }, [hash]);
}
