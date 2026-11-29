// ── Browser/web push (P1 roadmap) ─────────────────────────────────────────────
// VAPID-configured Web Push for user-facing alerts. Subscriptions live in the
// PushSubscription table (one row per unique endpoint per user); fan-out is a
// best-effort side branch of notify() and can NEVER break the notification
// write itself. When WEB_PUSH_* env is absent the platform reports "not
// configured" and the register endpoint refuses (HTTP 503) so clients don't
// subscribe into a void.
//
// Tests inject a one-line stub sender (`__setPushSenderForTests`) — the real
// sender is only built lazily when keys exist.

import webpush from 'web-push';
import { prisma } from './prisma.js';
import { logger } from './logger.js';

export interface PushPayload {
  title: string;
  body: string;
  /** Deep link path, e.g. /app — resolved against the web origin. */
  link?: string;
  tag?: string;
}

export interface PushSendResult { endpoint: string; ok: boolean; gone?: boolean; error?: string }

/** The real sender, built only when VAPID keys are present. NULL
 *  endpooints (410/404 from the push service) are REMOVED from the table on
 *  the spot — stale browser subscriptions must not be re-tried forever. */
export type PushSender = (endpoint: string, p256dh: string, auth: string, payload: PushPayload) => Promise<PushSendResult>;

let testSender: PushSender | null = null;

export function __setPushSenderForTests(sender: PushSender | null): void {
  testSender = sender;
}

export function webPushConfigured(): boolean {
  if (testSender) return true;
  return !!publicKey() && !!privateKey() && !!subject();
}

/** VAPID public key the browser needs to subscribe (PUT in manifest via API). */
export function publicKey(): string {
  return process.env.WEB_PUSH_PUBLIC_KEY ?? '';
}

function privateKey(): string {
  return process.env.WEB_PUSH_PRIVATE_KEY ?? '';
}

function subject(): string {
  return process.env.WEB_PUSH_SUBJECT ?? 'mailto:support@sweep.pro';
}

/** Register/de-register prisma rows are handled by the routes in features.ts;
 *  this module owns only the SEND half. */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<PushSendResult[]> {
  if (!webPushConfigured()) return [];
  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subs.length === 0) return [];

  const sender: PushSender = testSender ?? ((endpoint, p256dh, auth, p) => {
    const opts = { vapidDetails: { subject: subject(), publicKey: publicKey()!, privateKey: privateKey()! } };
    return webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(p), opts)
      .then(() => ({ endpoint, ok: true } as PushSendResult))
      .catch((err: unknown) => {
        const statusCode = (err as { statusCode?: number }).statusCode;
        return { endpoint, ok: false, gone: statusCode === 410 || statusCode === 404, error: String(statusCode ?? 0) } as PushSendResult;
      });
  });

  const results: PushSendResult[] = [];
  for (const s of subs) {
    try {
      const r = await sender(s.endpoint, s.p256dh, s.auth, payload);
      results.push(r);
      if (r.gone) {
        await prisma.pushSubscription.deleteMany({ where: { endpoint: s.endpoint } }).catch(() => {});
        logger.info({ userId, endpoint: s.endpoint.slice(0, 60) }, '[push] stale subscription removed (push service 410/404)');
      }
    } catch (err) {
      results.push({ endpoint: s.endpoint, ok: false, error: String(err).slice(0, 160) });
    }
  }
  return results;
}
