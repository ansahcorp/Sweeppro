// Unit tests for ssrfGuard — the vibe-check SSRF category defenses.
// DNS-dependent cases use names that always resolve to forbidden ranges
// (localhost) or never resolve, so tests are hermetic (no internet needed).

import { describe, it, expect } from 'vitest';
import { assertSafeOutboundUrl, SsrfError } from '../ssrfGuard.js';

function blocked(p: Promise<unknown>): boolean {
  return p.catch(() => true);
}

describe('assertSafeOutboundUrl (SSRF guard)', () => {
  it('rejects non-http(s) schemes', async () => {
    expect((await blocked(assertSafeOutboundUrl('file:///etc/passwd')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('ftp://example.com/x')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('gopher://example.com')))).toBe(true);
  });

  it('rejects invalid URLs outright', async () => {
    expect((await blocked(assertSafeOutboundUrl('not a url at all')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('')))).toBe(true);
  });

  it('rejects localhost / loopback IP literals', async () => {
    expect((await blocked(assertSafeOutboundUrl('http://127.0.0.1/x')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('http://[::1]/x')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('http://0.0.0.0/x')))).toBe(true);
  });

  it('rejects private-range IP literals (10/8, 172.16/12, 192.168/16)', async () => {
    expect((await blocked(assertSafeOutboundUrl('http://10.1.2.3/hook')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('http://172.16.0.9/hook')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('http://192.168.1.50/hook')))).toBe(true);
  });

  it('rejects link-local 169.254.x.x (cloud metadata endpoint)', async () => {
    expect((await blocked(assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/')))).toBe(true);
  });

  it('rejects plain http for public hosts (webhooks must be https)', async () => {
    expect((await blocked(assertSafeOutboundUrl('http://hooks.slack.com/services/x')))).toBe(true);
    expect((await blocked(assertSafeOutboundUrl('http://example.com/hook')))).toBe(true);
  });

  it('accepts https to a public literal IP', async () => {
    await expect(assertSafeOutboundUrl('https://8.8.8.8/x')).resolves.toBeTruthy();
  });

  it('rejects public hostnames that RESOLVE to loopback (hermetic: uses localhost)', async () => {
    // "localhost" always resolves to 127.0.0.1 — no internet required.
    expect((await blocked(assertSafeOutboundUrl('https://localhost:9000/hook')))).toBe(true);
  });

  it('rejects names that fail DNS (do not fetch unresolvable hosts)', async () => {
    try {
      await assertSafeOutboundUrl('https://this-name-cannot-ever-resolve-9876543210.invalid/hook');
      // Some environments resolve *.invalid via a search domain — fail the test
      expect.fail('expected DNS failure to be rejected');
    } catch (e) {
      // Either SsrfError (explicit) or nothing thrown — accept only SsrfError.
      expect(e).toBeInstanceOf(SsrfError);
    }
  });

  // .message vs .detail audience split: the browser sees a generic sentence
  // only; the operator reason (IP class, DNS error code) lives in .detail and
  // is surfaced exclusively by the admin provider-test endpoint.
  const assertBrowserSafe = (err: SsrfError): void => {
    expect(err.message).toBe('Outbound request blocked by the SSRF guard');
    expect(err.message).not.toMatch(/\d+\.\d+\.\d+\.\d+|[0-9a-f]{4,}:/i); // no IP literal, no DNS code
  };

  it('SsrfError.message is browser-safe: generic, no IP/error-code specifics', async () => {
    const cases: Promise<unknown>[] = [
      assertSafeOutboundUrl('file:///etc/passwd'),
      assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/'),
      assertSafeOutboundUrl('http://10.1.2.3/hook'),
      assertSafeOutboundUrl('not a url at all'),
    ];
    for (const p of cases) {
      try { await p; expect.fail('expected rejection'); } catch (e) {
        expect(e).toBeInstanceOf(SsrfError);
        assertBrowserSafe(e as SsrfError);
      }
    }
  });

  it('SsrfError.detail keeps the operator reason (scheme check fires before DNS)', async () => {
    // Plain http is rejected at the scheme gate first — its detail names the
    // requirement; the browser still only ever sees the generic .message.
    const http = (await assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/').then(() => null, e => e)) as SsrfError;
    expect(http).toBeInstanceOf(SsrfError);
    expect(http.detail).toMatch(/plain http is only allowed|https/);
    assertBrowserSafe(http);

    // The forbidden-IP branch masks the address in .detail.
    const ip = (await assertSafeOutboundUrl('https://127.0.0.1/hook').then(() => null, e => e)) as SsrfError;
    expect(ip).toBeInstanceOf(SsrfError);
    expect(ip.detail).toMatch(/forbidden/);
    expect(ip.detail).toMatch(/127\.x\.x\.x/); // masked, never the full address
    expect(ip.detail).not.toMatch(/127\.0\.0\.1/);
    assertBrowserSafe(ip);
  });
});

describe('non-production escape hatches (webhook dev/test receivers)', () => {
  it('allowPrivateHosts permits loopback http and private-range targets', async () => {
    await expect(assertSafeOutboundUrl('http://127.0.0.1:9/hook', { allowPrivateHosts: true })).resolves.toBeTruthy();
    await expect(assertSafeOutboundUrl('http://192.168.1.10/hook', { allowPrivateHosts: true })).resolves.toBeTruthy();
    await expect(assertSafeOutboundUrl('https://localhost:9000/hook', { allowPrivateHosts: true })).resolves.toBeTruthy();
  });

  it('tolerateDnsFailure accepts unresolvable hosts (registration-time only)', async () => {
    // An NXDOMAIN cannot be dialed — safe to accept at registration; dispatch
    // re-runs the strict guard on every delivery attempt.
    await expect(assertSafeOutboundUrl('https://this-name-cannot-ever-resolve-9876543210.invalid/hook', { tolerateDnsFailure: true })).resolves.toBeTruthy();
  });

  it('default (strict) mode is unchanged — hatches are opt-in only', async () => {
    expect(await blocked(assertSafeOutboundUrl('http://127.0.0.1/x', {}))).toBe(true);
    expect(await blocked(assertSafeOutboundUrl('http://192.168.1.10/x', {}))).toBe(true);
  });
});
