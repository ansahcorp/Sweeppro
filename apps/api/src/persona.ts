// Persona KYC/KYB integration
// Docs: https://docs.withpersona.com/reference/create-an-inquiry
// Set PERSONA_API_KEY and PERSONA_TEMPLATE_ID in .env

import { prisma } from './prisma.js';
import { logger } from './logger.js';

const PERSONA_BASE = 'https://withpersona.com/api/v1';
const API_KEY = process.env.PERSONA_API_KEY ?? '';
const DEFAULT_TEMPLATE = process.env.PERSONA_TEMPLATE_ID ?? '';

function headers() {
  return {
    'Authorization': `Bearer ${API_KEY}`,
    'Persona-Version': '2023-01-05',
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
  if (!API_KEY) {
    // Simulated response for development
    const inquiryId = `inq_dev_${userId}_${Date.now()}`;
    await prisma.personaInquiry.create({
      data: { id: inquiryId, userId, status: 'created', templateId: templateId ?? DEFAULT_TEMPLATE, referenceId, sessionToken: `session_sim_${Date.now()}` },
    });
    return { inquiryId, sessionToken: `session_sim_${Date.now()}`, status: 'created', referenceId };
  }

  const response = await fetch(`${PERSONA_BASE}/inquiries`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      data: {
        attributes: {
          'inquiry-template-id': templateId ?? DEFAULT_TEMPLATE,
          'reference-id': referenceId,
          fields: { 'reference-id': { value: referenceId } },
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
    data: { id: inquiryId, userId, status: attributes.status, templateId: templateId ?? DEFAULT_TEMPLATE, referenceId, sessionToken },
  });

  return { inquiryId, sessionToken, status: attributes.status, referenceId };
}

// Resume an existing inquiry (returns a fresh session token for re-entry)
export async function resumeInquiry(inquiryId: string): Promise<string> {
  if (!API_KEY) return `session_sim_resume_${Date.now()}`;

  const response = await fetch(`${PERSONA_BASE}/inquiries/${inquiryId}/resume`, {
    method: 'POST',
    headers: headers(),
  });

  if (!response.ok) throw new Error(`Persona resume failed: ${response.status}`);
  const body = await response.json() as { data: { attributes: { 'session-token': string } } };
  return body.data.attributes['session-token'];
}

// Process an incoming Persona webhook event
export async function handlePersonaWebhook(
  payload: Record<string, unknown>,
  signature: string,
  rawBody: string,
  updateUserStatus: (userId: string, status: 'active' | 'rejected') => Promise<void>,
): Promise<{ ok: boolean; action?: string }> {
  // Verify HMAC-SHA256 signature
  if (process.env.PERSONA_WEBHOOK_SECRET) {
    const { createHmac } = await import('node:crypto');
    const expected = createHmac('sha256', process.env.PERSONA_WEBHOOK_SECRET).update(rawBody).digest('hex');
    if (signature !== `sha256=${expected}`) {
      logger.warn('Persona webhook signature mismatch');
      return { ok: false };
    }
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
    if (eventName === 'inquiry.completed' || status === 'completed') {
      await updateUserStatus(referenceId, 'active');
      return { ok: true, action: 'approved' };
    }
    if (eventName === 'inquiry.expired' || eventName === 'inquiry.failed' || status === 'failed' || status === 'declined') {
      await updateUserStatus(referenceId, 'rejected');
      return { ok: true, action: 'rejected' };
    }
  }

  return { ok: true };
}
