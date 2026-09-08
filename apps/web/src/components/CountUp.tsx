import { useEffect, useRef, useState } from 'react';

/**
 * Animates a number from 0 (or `from`) to `value` the first time it scrolls
 * into view. Renders the final value immediately when the user prefers
 * reduced motion.
 */
export default function CountUp({
  value,
  from = 0,
  duration = 1200,
  format,
  className,
}: {
  value: number;
  from?: number;
  duration?: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [display, setDisplay] = useState(from);
  const started = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver === 'undefined') {
      setDisplay(value);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || started.current) return;
        started.current = true;
        io.disconnect();
        const t0 = performance.now();
        const tick = (t: number) => {
          const p = Math.min(1, (t - t0) / duration);
          // ease-out cubic
          const eased = 1 - Math.pow(1 - p, 3);
          setDisplay(from + (value - from) * eased);
          if (p < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      { rootMargin: '40px' },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [value, from, duration]);

  return <span ref={ref} className={className}>{format ? format(display) : Math.round(display).toLocaleString()}</span>;
}
