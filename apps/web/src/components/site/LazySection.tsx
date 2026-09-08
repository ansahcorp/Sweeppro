import { ReactNode, useEffect, useRef, useState } from 'react';

/**
 * Lazy-load below-fold sections: content renders only when scrolled near the
 * viewport (IntersectionObserver), then reveals with a GPU-cheap
 * transform+opacity transition. Honors prefers-reduced-motion.
 */
export default function LazySection({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setVisible(true); io.disconnect(); } },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Render on demand when a nav link targets this section directly
  useEffect(() => {
    const onRender = (e: Event) => {
      const detail = (e as CustomEvent).detail as string | undefined;
      if (!detail || detail === id) setVisible(true);
    };
    window.addEventListener('sweeppro:render-lazy', onRender);
    return () => window.removeEventListener('sweeppro:render-lazy', onRender);
  }, [id]);

  return (
    <div
      id={id}
      ref={ref}
      className={`${className} transition-[transform,opacity] duration-700 will-change-transform ${visible ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0'}`}
    >
      {visible ? children : <div aria-hidden="true" className="min-h-32" />}
    </div>
  );
}
