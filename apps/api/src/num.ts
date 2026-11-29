// num.ts — shared numeric coercion used by feature modules. Handles Prisma
// Decimal-ish objects (with toNumber()), numeric strings and plain numbers.
export function num(v: unknown, fallback = 0): number {
  let n: number;
  if (typeof v === 'string') n = parseFloat(v);
  else if (typeof v === 'number') n = v;
  else if (v !== null && typeof v === 'object' && typeof (v as { toNumber?: unknown }).toNumber === 'function') n = (v as { toNumber(): number }).toNumber();
  else n = NaN;
  return Number.isFinite(n) ? n : fallback;
}
