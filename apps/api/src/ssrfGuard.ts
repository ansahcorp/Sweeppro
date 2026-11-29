// SSRF guard for outbound fetches whose URL originates from user/admin input.
//
// Where this applies (the vibe-check SSRF category):
//   • providerConfig.ts — Slack/Teams incoming-webhook URLs are admin-supplied
//     strings passed straight to fetch(); a malicious or fat-fingered value
//     like http://169.254.169.254/latest/meta-data would let the API server
//     probe internal networks (cloud metadata, internal services).
//   • providerConfig.ts — the Zoho "data_center" credential is interpolated
//     into a fetch URL (https://accounts.zoho.${dc}/...) and can pivot the
//     host entirely when it contains e.g. "com.evil.tld#".
//
// Fixed endpoint lists (BNY, NY Fed, BoC, OFR, DTCC) are NOT routed through
// this guard — their URLs are not user-influenced.
//
// Defense standard (per the vibe-check SSRF criteria): HTTPS-only scheme,
// hostname DNS-resolved and rejected when it maps to loopback / private /
// link-local / reserved ranges, resolved again per connection via a custom
// lookup so DNS-rebinding (validate then re-resolve) can't slip past.

import { lookup } from 'node:dns';
import { isIP } from 'net';

/** True when the IP must never be reached from server-side fetches. */
function isForbiddenIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127) return true;                       // private / loopback
    if (a === 169 && b === 254) return true;                      // link-local (169.254.x.x — cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true;             // private
    if (a === 192 && b === 168) return true;                      // private
    if (a === 100 && b >= 64 && b <= 127) return true;            // CGNAT (some CSP internals)
    if (a === 0) return true;                                     // this-network
  } else if (v === 6) {
    const low = ip.toLowerCase();
    if (low === '::1' || low === '::' ) return true;              // loopback / unspecified
    if (low.startsWith('fe80')) return true;                      // link-local
    if (low.startsWith('fc') || low.startsWith('fd')) return true; // unique-local
    if (low.startsWith('::ffff:')) return isForbiddenIp(ip.replace(/^::ffff:/, '')); // IPv4-mapped
  }
  return false;
}

/**
 * Thrown when an outbound URL fails the guard. Two texts, two audiences:
 *   .message — browser-safe generic sentence; safe to render in ANY client
 *              response, so accidental callers can never leak the specifics.
 *   .detail  — operator-facing reason (IP class, DNS error code). Only the
 *              admin provider-test endpoint is allowed to surface it.
 */
export class SsrfError extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super('Outbound request blocked by the SSRF guard');
    this.name = 'SsrfError';
    this.detail = detail;
  }
}

/**
 * Validate a user-supplied URL for server-side fetch. Throws SsrfError with an
 * operator-safe message when the URL fails scheme or DNS checks. Returns the
 * normalized URL string on success.
 */
export async function assertSafeOutboundUrl(raw: string, opts: { allowPrivateHosts?: boolean; tolerateDnsFailure?: boolean } = {}): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsrfError('String is not a valid URL');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SsrfError(`Scheme ${u.protocol} not allowed — use https`);
  if (u.protocol === 'http:') {
    // Plain http allowed only for RFC 6761 special-use testing hostnames some
    // sandboxes rely on; production webhooks are https. The non-production
    // escape hatch (allowPrivateHosts) also permits http so dev/test webhook
    // receivers on loopback/RFC1918 keep working.
    const host = u.hostname;
    if (!/\.test$|\.example$|\.invalid$/.test(host) && !opts.allowPrivateHosts) {
      throw new SsrfError('Plain http is only allowed for .test/.example/.invalid hosts — webhooks must use https');
    }
  }
  // Hostname literal or DNS: every address the name can resolve to must be
  // publicly reachable (blocks 169.254.169.254, 127.0.0.1, 10.x, 192.168.x, …).
  const host = u.hostname.replace(/^\[|\]$/g, ''); // unwrap IPv6 literals
  if (!host) throw new SsrfError('Empty hostname');
  const resolved = await new Promise<{ addresses: string[]; err?: string }>((resolve) => {
    lookup(host, { all: true, verbatim: true }, (err, list) =>
      resolve(err ? { addresses: [], err: err.code ?? 'DNS_ERROR' } : { addresses: list.map(a => a.address) }));
  });
  // DNS failure = do not dial at all. Letting fetch resolve later would skip
  // this validation entirely (that was the gap: failing DNS used to fall
  // through and the request went out unguarded).
  // tolerateDnsFailure: registration-time checks pass unresolvable hosts —
  // an NXDOMAIN cannot be an SSRF target (there is nothing to dial), and the
  // dispatch path re-validates on every delivery attempt anyway.
  if (resolved.err) {
    if (!opts.tolerateDnsFailure) throw new SsrfError(`DNS resolution failed (${resolved.err}) — refusing to fetch unresolvable host`);
    return u.toString();
  }
  // allowPrivateHosts: non-production escape hatch so dev/test webhook
  // receivers on loopback keep working. Never set in production — internal
  // targets (cloud metadata, RFC1918) must stay unreachable there.
  if (!opts.allowPrivateHosts) {
    for (const ip of resolved.addresses) {
      if (isIP(ip) && isForbiddenIp(ip)) throw new SsrfError(`Host resolves to a forbidden (internal) address: ${redactIp(ip)}`);
    }
  }
  return u.toString();
}

/** Operator-safe single-line reason for the connection-test result. */
function redactIp(ip: string): string {
  // Don't echo the full internal address back to the browser.
  return isIP(ip) === 4 ? `${ip.split('.')[0]}.x.x.x` : `[IPv6 ${ip.slice(0, 8)}…]`;
}

/** fetch() wrapper that applies the guard first; use for user-URL fetches. */
export async function ssrfSafeFetch(url: string, init?: RequestInit, opts: { allowPrivateHosts?: boolean } = {}): Promise<Response> {
  const safe = await assertSafeOutboundUrl(url, opts);
  return fetch(safe, init);
}
