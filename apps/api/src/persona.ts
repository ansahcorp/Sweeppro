// Persona KYC/KYB integration
// Docs: https://docs.withpersona.com/reference/create-an-inquiry
// Credentials resolve through the provider store first (Admin → Integrations),
// then env: PERSONA_API_KEY / PERSONA_WEBHOOK_SECRET / PERSONA_TEMPLATE_ID.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from './prisma.js';
import { logger } from './logger.js';
import { getCredential } from './providerConfig.js';

const PERSONA_BASE = 'https://api.withpersona.com/api/v1';
const PERSONA_VERSION = '2023-01-05';

function apiKey(): string { return getCredential('persona', 'api_key') ?? ''; }
function webhookSecret(): string { return getCredential('persona', 'webhook_secret') ?? process.env.PERSONA_WEBHOOK_SECRET ?? ''; }
function defaultTemplate(): string { return process.env.PERSONA_TEMPLATE_ID ?? ''; }
export function personaConfigured(): boolean { return apiKey().length > 0; }

function headers() {
  return {
    'Authorization': `Bearer ${apiKey()}`,
    'Persona-Version': PERSONA_VERSION,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
}

export interface PersonaInquiryResult {
  inquiryId: string;
  sessionToken: string;
  status: string;
  referenceId: string;
}

// Create a new KYC inquiry for a user and return the session token for the front-end widget
export async function createInquiry(userId: string, referenceId: string, templateId?: string): Promise<PersonaInquiryResult> {
  const key = apiKey();
  if (!key) {
    // Simulated response for development
    const inquiryId = `inq_dev_${userId}_${Date.now()}`;
    const sessionToken = `session_sim_${Date.now()}`;
    await prisma.personaInquiry.create({
      data: { id: inquiryId, userId, status: 'created', templateId: templateId ?? defaultTemplate(), referenceId, sessionToken },
    });
    return { inquiryId, sessionToken, status: 'created', referenceId };
  }

  const response = await fetch(`${PERSONA_BASE}/inquiries`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      data: {
        attributes: {
          'inquiry-template-id': templateId ?? defaultTemplate(),
          // Canonical account reference: Persona auto-creates/links the
          // account reference so webhook payloads carry our user id.
          meta: { 'auto-create-account-reference-id': referenceId },
        },
      },
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Persona inquiry creation failed: ${response.status} ${err}`);
  }

  const body = await response.json() as { data: { id: string; attributes: { status: string; 'session-token': string } } };
  const { id: inquiryId, attributes } = body.data;
  const sessionToken = attributes['session-token'];

  await prisma.personaInquiry.create({
    data: { id: inquiryId, userId, status: attributes.status, templateId: templateId ?? defaultTemplate(), referenceId, sessionToken },
  });

  return { inquiryId, sessionToken, status: attributes.status, referenceId };
}

// Resume an existing inquiry (returns a fresh session token for re-entry)
export async function resumeInquiry(inquiryId: string): Promise<string> {
  if (!apiKey()) return `session_sim_resume_${Date.now()}`;

  const response = await fetch(`${PERSONA_BASE}/inquiries/${inquiryId}/resume`, {
    method: 'POST',
    headers: headers(),
  });

  if (!response.ok) throw new Error(`Persona resume failed: ${response.status}`);
  const body = await response.json() as { data: { attributes: { 'session-token': string } } };
  return body.data.attributes['session-token'];
}

/**
 * Verify a Persona-Signature header. Persona signs `${t}.${rawBody}` with
 * HMAC-SHA256 and sends `t=<unix>,v1=<hex>` (optionally multiple v1 values).
 * Fails CLOSED: with no webhook secret configured every delivery is rejected.
 */
function verifyPersonaSignature(signatureHeader: string, rawBody: string): boolean {
  const secret = webhookSecret();
  if (!secret) {
    logger.error('Persona webhook rejected — PERSONA_WEBHOOK_SECRET / persona.webhook_secret is not configured');
    return false;
  }
  const parts = Object.fromEntries(
    signatureHeader.split(',').map(p => p.trim().split('=') as [string, string]),
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Process an incoming Persona webhook event
export async function handlePersonaWebhook(
  payload: Record<string, unknown>,
  signature: string,
  rawBody: string,
  updateUserStatus: (userId: string, status: 'active' | 'rejected') => Promise<void>,
): Promise<{ ok: boolean; action?: string }> {
  if (!verifyPersonaSignature(signature, rawBody)) {
    logger.warn('Persona webhook signature mismatch or missing secret');
    return { ok: false };
  }

  const eventName = (payload as { name?: string }).name ?? '';
  const inquiryId = ((payload as { payload?: { data?: { id?: string } } }).payload?.data?.id) ?? '';
  const attributes = ((payload as { payload?: { data?: { attributes?: Record<string, unknown> } } }).payload?.data?.attributes) ?? {};
  const referenceId = (attributes['reference-id'] as string) ?? '';
  const status = (attributes['status'] as string) ?? '';

  logger.info({ event: eventName, inquiryId, referenceId, status }, 'Persona webhook received');

  // Update our record
  if (inquiryId) {
    await prisma.personaInquiry.updateMany({
      where: { id: inquiryId },
      data: { status, completedAt: status === 'completed' ? new Date() : undefined },
    }).catch(() => {});
  }

  // Map Persona status → user status
  if (referenceId) {
    if (eventName === 'inquiry.completed' || status === 'completed' || status === 'approved') {
      await updateUserStatus(referenceId, 'active');
      return { ok: true, action: 'approved' };
    }
    if (eventName === 'inquiry.expired' || eventName === 'inquiry.failed' || status === 'failed' || status === 'declined' || status === 'expired') {
      await updateUserStatus(referenceId, 'rejected');
      return { ok: true, action: 'rejected' };
    }
  }

  return { ok: true };
}
