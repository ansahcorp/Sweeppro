/** Canonical server-side money formatting for user-facing strings
 *  (notifications, emails, API errors, report text). Mirrors the web
 *  fmtMoney/fmtMoneyShort contract: maximumFractionDigits so whole
 *  values never gain trailing zeros, cents appear only when present. */

export function fmtMoney(n: number | string, currency = 'USD', decimals = 0): string {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: decimals }).format(num);
  } catch {
    return `${currency} ${num.toLocaleString('en-US', { maximumFractionDigits: decimals })}`;
  }
}

/** Compact shorthand for tight strings: $1.23M, $789K, $1,250. */
export function fmtMoneyShort(n: number | string, currency = 'USD', digits = 2): string {
  const num = Number(n);
  if (!Number.isFinite(num) || n === '') return '—';
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  const prefix = currency === 'USD' ? '$' : `${currency} `;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(digits)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(digits)}M`;
  if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(digits)}K`;
  return `${sign}${prefix}${abs.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
}
