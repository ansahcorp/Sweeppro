// Unit tests for utilizationPct (@sweeppro/shared) — the single source of
// truth every utilization bar + % label in the UI renders from. Contract:
//   • Number-coerces inputs so MySQL DECIMAL strings cannot produce NaN/concat;
//   • capacity <= 0 or junk → 0% (honest empty bar, never "NaN%");
//   • over-capacity clamps the bar to 100 but exposes rawPct for flags.

import { describe, it, expect } from 'vitest';
import { utilizationPct } from '@sweeppro/shared';

describe('utilizationPct', () => {
  it('computes integer-rounded pct from numbers', () => {
    expect(utilizationPct(9_800_000, 20_000_000).pct).toBe(49);
    expect(utilizationPct(50, 100).pct).toBe(50);
    expect(utilizationPct(1, 3).pct).toBe(33); // 33.33 → 33
    expect(utilizationPct(2, 3).pct).toBe(67); // 66.67 → 67
  });

  it('accepts DECIMAL strings straight from the API without coercion bugs', () => {
    // The bug this guards against: "9800000" / "20000000" is fine, but string
    // inputs into Math.round((a / b) * 100) chains previously produced NaN or
    // concatenation when one side was a string-built sum.
    expect(utilizationPct('9800000', '20000000').pct).toBe(49);
    expect(utilizationPct(9_800_000, '20000000').pct).toBe(49);
    expect(utilizationPct('9800000', 20_000_000).pct).toBe(49);
  });

  it('handles capacity 0, negative, and junk inputs as 0% (never NaN)', () => {
    expect(utilizationPct(10, 0).pct).toBe(0);
    expect(utilizationPct(10, -5).pct).toBe(0);
    expect(utilizationPct(Number.NaN, 10).pct).toBe(0);
    expect(utilizationPct('not-a-number', '10').pct).toBe(0);
    expect(utilizationPct(10, 'not-a-number').pct).toBe(0);
    expect(utilizationPct(undefined as never, 10).pct).toBe(0);
    // And always finite (a NaN leaked into style={{width}} would render "NaN%")
    expect(Number.isFinite(utilizationPct(10, 0).pct)).toBe(true);
  });

  it('clamps over-capacity positions for the bar but exposes the raw ratio', () => {
    const over = utilizationPct(25_000_000, 20_000_000);
    expect(over.pct).toBe(100);       // bar never renders >100% width
    expect(over.rawPct).toBe(125);    // callers can flag "125% — over capacity"
    expect(utilizationPct(25_000_000, 20_000_000).rawPct).toBeLessThanOrEqual(10_000);
  });

  it('clamps negative utilization to 0', () => {
    const under = utilizationPct(-5_000, 10_000);
    expect(under.pct).toBe(0);
    expect(under.rawPct).toBe(-50);
  });

  it('keeps exact-100 boundary exact', () => {
    expect(utilizationPct(20_000_000, 20_000_000).pct).toBe(100);
    expect(utilizationPct(20_000_000, 20_000_000).rawPct).toBe(100);
  });
});
