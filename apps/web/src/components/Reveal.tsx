import { ReactNode, useEffect, useRef, useState } from 'react';

type Variant = 'fade-up' | 'scale-in' | 'slide-left' | 'slide-right';

/**
 * Scroll-entrance wrapper for elements inside an already-rendered section
 * (LazySection gates whole sections; Reveal staggers children). Pure CSS
 * animation via the .reveal-* classes in index.css; honors
 * prefers-reduced-motion through the global kill-switch (duration -> 0.01ms
 * so the final state applies instantly).
 */
export default function Reveal({
  children,
  variant = 'fade-up',
  delay = 0,
  className = '',
  as: Tag = 'div',
}: {
  children: ReactNode;
  variant?: Variant;
  /** stagger delay in ms */
  delay?: number;
  className?: string;
  as?: 'div' | 'section' | 'li' | 'span';
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setVisible(true); io.disconnect(); } },
      { rootMargin: '60px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <Tag
      ref={ref as never}
      className={`reveal reveal-${variant} ${visible ? 'is-visible' : ''} ${className}`}
      style={delay ? { transitionDelay: `${delay}ms` } : undefined}
    >
      {children}
    </Tag>
  );
}
