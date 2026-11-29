// Outbound webhook dispatch engine.
// Signs every delivery with HMAC-SHA256 so subscribers can verify authenticity.
// Retries with jittered exponential back-off (2s → 4s → 8s, ±20% jitter).
// Every attempt is recorded in an in-memory delivery log (bounded) so the
// developer portal and admin console can inspect delivery history and
// re-deliver or ping endpoints.
//
// Webhooks can be user-scoped (registered by a customer in the developer
// portal) or platform-scoped (registered by an admin to receive internal
// platform events). Platform webhooks receive the same events plus platform
// events the user layer never sees.

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { CONFIG } from './config.js';
import { globalSettings } from './store.js';
import { ssrfSafeFetch } from './ssrfGuard.js';
import { logger } from './logger.js';

export interface WebhookRegistration {
  id: string;
  userId: string;              // owning user; 'system' for platform webhooks
  url: string;
  events: string[];
  active: boolean;
  secret?: string;             // per-webhook HMAC secret; falls back to global WEBHOOK_SECRET
  scope?: 'user' | 'platform'; // 'user' by default; 'platform' = admin-managed
  createdAt?: string;
}

type WebhookDeliveryStatus = 'sending' | 'delivered' | 'failed';

export interface WebhookDelivery {
  id: string;                  // delivery id — unique per attempt chain
  webhookId: string;
  event: string;
  deliveryId: string;          // shared across retries of the same delivery
  status: WebhookDeliveryStatus;
  attempts: number;
  httpStatus?: number;
  error?: string;
  durationMs?: number;
  payload?: string;            // exact JSON sent (kept for redelivery)
  at: string;
}

// Fallback signing secret for legacy registrations without a per-webhook
// secret. Never a hardcoded public value — an unset env gets a random
// per-boot secret (signatures simply won't verify across restarts, which is
// the safe failure mode) and a loud warning.
const GLOBAL_SECRET = process.env.WEBHOOK_SECRET
  ?? (() => { logger.warn('WEBHOOK_SECRET not set — using a random per-boot signing secret'); return randomBytes(32).toString('hex'); })();

// Private/loopback targets are reachable only outside production so dev and
// test webhook receivers keep working; production enforces the SSRF guard.
export const WEBHOOK_ALLOW_PRIVATE_HOSTS = process.env.NODE_ENV !== 'production';
// Delivery timeout: WEBHOOK_TIMEOUT_MS env wins, then Admin → Global Settings →
// API webhookTimeoutSec, then the deployment default. Resolved per attempt so
// admin changes apply without a restart.
function webhookTimeoutMs(): number {
  const env = parseInt(process.env.WEBHOOK_TIMEOUT_MS ?? '', 10);
  if (env > 0) return env;
  const fromSettings = Number(globalSettings.api?.webhookTimeoutSec);
  return (fromSettings > 0 ? fromSettings * 1000 : 0) || CONFIG.api.webhookTimeoutSec * 1000 || 10_000;
}
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const DELIVERY_LOG_LIMIT = 1_000;

/** Bounded delivery log — exported for the API layer to serve. */
export const webhookDeliveries: WebhookDelivery[] = [];

function record(d: WebhookDelivery) {
  webhookDeliveries.unshift(d);
  if (webhookDeliveries.length > DELIVERY_LOG_LIMIT) webhookDeliveries.length = DELIVERY_LOG_LIMIT;
}

/** Jittered exponential backoff: base·2^n ± 20%, capped. */
function backoff(attempt: number): number {
  const exp = Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  const jitter = exp * 0.2 * (Math.random() * 2 - 1);
  return Math.max(250, Math.round(exp + jitter));
}

function sign(payload: string, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
}

/** Deliver one payload to one endpoint, recording every attempt. */
async function deliver(reg: WebhookRegistration, event: string, payload: string, deliveryId: string): Promise<WebhookDelivery> {
  const secret = reg.secret ?? GLOBAL_SECRET;
  const started = Date.now();
  const entry: WebhookDelivery = {
    id: randomUUID(), webhookId: reg.id, event,
    deliveryId, status: 'sending', attempts: 0, payload, at: new Date().toISOString(),
  };
  record(entry);

  const attemptEntry = async (attempt: number): Promise<void> => {
    entry.attempts = attempt;
    const sig = sign(payload, secret);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), webhookTimeoutMs());
    try {
      // SSRF guard: user-supplied webhook URLs must not reach internal
      // addresses. Private hosts allowed only outside production.
      const res = await ssrfSafeFetch(reg.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SweepPro-Event': event,
          'X-SweepPro-Signature': sig,
          'X-SweepPro-Delivery': `${deliveryId}`,
          'X-SweepPro-Attempt': String(attempt),
          'User-Agent': 'SweepPro-Webhooks/1.0',
        },
        body: payload,
        signal: controller.signal,
      }, { allowPrivateHosts: WEBHOOK_ALLOW_PRIVATE_HOSTS });
      entry.httpStatus = res.status;
      entry.durationMs = Date.now() - started;
      if (res.ok) {
        entry.status = 'delivered';
        return;
      }
      entry.error = `HTTP ${res.status}`;
      if (attempt < MAX_RETRIES) {
        await new Promise(r => setTimeout(r, backoff(attempt)));
        return attemptEntry(attempt + 1);
      }
      entry.status = 'failed';
    } catch (e) {
      entry.error = e instanceof Error ? e.message : String(e);
      entry.durationMs = Date.now() - started;
      if (attempt < MAX_RETRIES) {
        await new Promise(r => setTimeout(r, backoff(attempt)));
        return attemptEntry(attempt + 1);
      }
      entry.status = 'failed';
    } finally {
      clearTimeout(timeout);
    }
  };

  await attemptEntry(1);
  return entry;
}

/**
 * Dispatch an event to all matching active webhook registrations.
 * Fire-and-forget: callers do not await delivery completion.
 */
export function dispatchWebhook(
  registrations: WebhookRegistration[],
  event: string,
  data: Record<string, unknown>,
): void {
  const targets = registrations.filter(r => r.active && r.events.includes(event));
  if (targets.length === 0) return;

  const payload = JSON.stringify({
    event,
    delivery_id: randomUUID().slice(0, 8),
    timestamp: new Date().toISOString(),
    data,
  });

  for (const reg of targets) {
    const deliveryId = randomUUID();
    deliver(reg, event, payload, deliveryId).catch(() => {/* recorded inside deliver */});
  }
}

/** Send a test ping event to a single endpoint (returns after delivery). */
export async function pingWebhook(reg: WebhookRegistration): Promise<WebhookDelivery> {
  const payload = JSON.stringify({
    event: 'ping',
    delivery_id: randomUUID().slice(0, 8),
    timestamp: new Date().toISOString(),
    data: { message: 'Ping from SweepPro — webhook endpoint is healthy.' },
  });
  return deliver(reg, 'ping', payload, randomUUID());
}

/** Replay a previously recorded delivery's exact payload. */
export async function redeliverWebhook(reg: WebhookRegistration, deliveryId: string): Promise<WebhookDelivery | null> {
  const prior = webhookDeliveries.find(d => d.id === deliveryId && d.webhookId === reg.id);
  if (!prior || !prior.payload) return null;
  const event = prior.event === 'ping' ? 'ping' : prior.event;
  return deliver(reg, event, prior.payload, randomUUID());
}

/** Generate a per-webhook HMAC secret. */
export function generateWebhookSecret(): string {
  return createHmac('sha256', GLOBAL_SECRET)
    .update(Math.random().toString() + Date.now())
    .digest('hex')
    .slice(0, 32);
}

/** Verify an inbound webhook signature (for platforms that call us back). */
export function verifySignature(payload: string, signature: string, secret = GLOBAL_SECRET): boolean {
  const expected = sign(payload, secret);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}