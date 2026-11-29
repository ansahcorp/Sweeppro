// Didit identity verification (KYC / KYB) integration.
// Docs: https://docs.didit.me — Verification API base: https://verification.didit.me
// Set DIDIT_API_KEY (+ DIDIT_KYC_WORKFLOW_ID / DIDIT_KYB_WORKFLOW_ID) in .env.
//
// Session creation is PAY-PER-CALL, so unfinished sessions are reused locally
// (mirroring Didit's own vendor_data idempotency) and creation is rate-limited.

import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { logger } from './logger.js';
import { getCredential } from './providerConfig.js';
import type { DiditDecisionSummary, DiditSessionDto, DiditStatus } from '@sweeppro/shared';
import {
  DIDIT_COMPLETED_STATUSES, DIDIT_OUTCOME_FOR, DIDIT_VERIFIED_STATUSES, diditLifecycle,
  type DiditEvent, type DiditOutcome,
} from '@sweeppro/shared';

const VERIFY_BASE = 'https://verification.didit.me';

const UNFINISHED: DiditStatus[] = ['Not Started', 'In Progress', 'Awaiting User', 'Resubmitted'];
const ACTIVE_OR_UNFINISHED: DiditStatus[] = [...UNFINISHED, 'In Review'];

// Credential resolution: the admin Integrations store takes precedence;
// DIDIT_* env vars remain the fallback (existing deployments keep working).
// getCredential(providerConfig.ts) implements exactly that store-first,
// <PROVIDER>_<FIELD>-env-fallback contract for the id 'didit'.
export function apiKey(): string {
  return getCredential('didit', 'api_key') ?? '';
}

export function diditConfigured(): boolean {
  return !!apiKey();
}

function workflowId(kind: 'kyc' | 'kyb'): string {
  const id = getCredential('didit', kind === 'kyb' ? 'kyb_workflow_id' : 'kyc_workflow_id')
    ?? process.env[kind === 'kyb' ? 'DIDIT_KYB_WORKFLOW_ID' : 'DIDIT_KYC_WORKFLOW_ID'];
  if (!apiKey() || !id) throw new DiditError(503, 'Identity verification is not configured');
  return id;
}

/** Public app origin used for the post-verification redirect. */
export function verificationCallback(): string {
  return `${(process.env.WEB_PUBLIC_URL ?? 'http://localhost:5173').replace(/\/$/, '')}/app/verification/callback`;
}

export class DiditError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function headers(): Record<string, string> {
  const key = apiKey();
  if (!key) throw new DiditError(503, 'Identity verification is not configured');
  return { 'x-api-key': key, 'Content-Type': 'application/json' };
}

// ── Session lifecycle ─────────────────────────────────────────────────────────

interface DiditCreateSessionResponse {
  session_id: string;
  session_token: string;
  url: string;
  status: string;
  vendor_data: string;
  metadata: unknown;
  workflow_id: string;
  workflow_version: number;
  callback: string;
  session_number: number;
}

/** Latest non-terminal session for the user+kind, if any. */
async function reusableSession(userId: string, kind: 'kyc' | 'kyb') {
  const rows = await prisma.diditSession.findMany({
    where: { userId, kind, status: { in: UNFINISHED } },
    orderBy: { createdAt: 'desc' },
    take: 1,
  });
  return rows[0] ?? null;
}

export async function createVerificationSession(
  userId: string,
  kind: 'kyc' | 'kyb' = 'kyc',
): Promise<DiditSessionDto> {
  const existing = await reusableSession(userId, kind);
  if (existing) return toDto(existing);

  const body: Record<string, unknown> = {
    workflow_id: workflowId(kind),
    vendor_data: userId,
    callback: verificationCallback(),
    callback_method: 'both',
    metadata: { kind },
  };
  // Sandbox-only: force a deterministic outcome in dev when explicitly opted in.
  if (process.env.DIDIT_SANDBOX_SCENARIO) body.sandbox_scenario = process.env.DIDIT_SANDBOX_SCENARIO;

  const res = await fetch(`${VERIFY_BASE}/v3/session/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // Auth failures on /v3 are always 403 — surface an actionable message.
    if (res.status === 403) throw new DiditError(502, 'Didit rejected the API key — check DIDIT_API_KEY');
    throw new DiditError(502, `Didit session creation failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const created = (await res.json()) as DiditCreateSessionResponse;

  const record = {
    id: created.session_id,
    userId,
    kind,
    status: created.status,
    workflowId: created.workflow_id,
    sessionToken: created.session_token,
    url: created.url,
    vendorData: created.vendor_data,
    metadata: (created.metadata ?? undefined) as never,
    environment: process.env.NODE_ENV === 'production' ? 'live' : 'sandbox',
  };
  // A fast webhook could race us to the insert — on conflict, keep the row.
  const row = await prisma.diditSession.create({ data: record }).catch(async (e: unknown) => {
    if ((e as { code?: string }).code === 'P2002') {
      return prisma.diditSession.findUnique({ where: { id: created.session_id } });
    }
    throw e;
  });
  if (!row) throw new DiditError(502, 'Didit session could not be persisted');

  logger.info({ sessionId: row.id, kind, userId }, 'Didit session created');
  return toDto(row);
}

function toDto(row: {
  id: string; status: string; kind: string; url: string; environment: string;
  createdAt: Date; completedAt: Date | null;
}): DiditSessionDto {
  return {
    sessionId: row.id,
    status: row.status as DiditStatus,
    kind: row.kind as 'kyc' | 'kyb',
    url: row.url,
    environment: row.environment as 'live' | 'sandbox',
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

// ── Decision retrieval ────────────────────────────────────────────────────────

interface DiditDecision {
  id_verifications?: Array<Record<string, unknown>> | null;
  liveness_checks?: Array<Record<string, unknown>> | null;
  face_matches?: Array<Record<string, unknown>> | null;
  aml_screenings?: Array<Record<string, unknown>> | null;
  ip_analyses?: Array<Record<string, unknown>> | null;
  [key: string]: unknown;
}

/** Pull the latest decision for a session from Didit and persist it. */
/**
 * Pull status + decision for a session from Didit and apply them through the
 * same pipeline as webhooks. Used on the callback landing page where a public
 * webhook cannot reach a dev machine. No-ops (without notifying) when the
 * status is unchanged.
 */
export async function refreshAndApply(sessionId: string): Promise<WebhookOutcome> {
  const row = await prisma.diditSession.findUnique({ where: { id: sessionId } });
  if (!row) throw new DiditError(404, 'Session not found');
  if (!ACTIVE_OR_UNFINISHED.includes(row.status as DiditStatus) && row.decision) {
    return { handled: true, action: 'progress', userId: row.userId, status: row.status as DiditStatus };
  }

  const res = await fetch(`${VERIFY_BASE}/v3/session/${sessionId}/decision/`, {
    headers: headers(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new DiditError(502, `Didit decision fetch failed (${res.status})`);
  const body = (await res.json()) as { status?: string; decision?: DiditDecision | null };
  const status = (body.status ?? row.status) as DiditStatus;

  if (status === row.status) {
    // Same status — refresh stored decision media/data only, no notifications.
    if (body.decision && JSON.stringify(body.decision) !== JSON.stringify(row.decision)) {
      await prisma.diditSession.update({
        where: { id: row.id },
        data: { decision: body.decision as Prisma.InputJsonValue },
      });
    }
    return { handled: true, userId: row.userId, status, decision: summarizeDecision(body.decision) };
  }
  return applySessionUpdate(row, status, body.decision ?? null, `poll:${row.id}:${status}`);
}

function str(v: unknown): string | null { return typeof v === 'string' && v.length ? v : null; }
function num(v: unknown): number | null { return typeof v === 'number' && Number.isFinite(v) ? v : null; }

/** Compact projection of the v3 decision for UI display (no media URLs). */
export function summarizeDecision(decision: unknown): DiditDecisionSummary | null {
  if (!decision || typeof decision !== 'object') return null;
  const d = decision as DiditDecision;
  const id = d.id_verifications?.[0] ?? {};
  const liveness = d.liveness_checks?.[0] ?? {};
  const face = d.face_matches?.[0] ?? {};
  const aml = d.aml_screenings?.[0] ?? {};
  const ip = d.ip_analyses?.[0] ?? {};
  return {
    fullName: [str(id.first_name), str(id.last_name)].filter(Boolean).join(' ') || null,
    dateOfBirth: str(id.date_of_birth),
    nationality: str(id.nationality),
    documentType: [str(id.document_type), str(id.document_subtype)].filter(Boolean).join(' · ') || null,
    documentNumber: str(id.document_number),
    expirationDate: str(id.expiration_date),
    warnings: Array.isArray(id.warnings) ? id.warnings.filter((w): w is string => typeof w === 'string') : [],
    livenessScore: num(liveness.score),
    faceMatchScore: num(face.score),
    amlScore: num(aml.score),
    amlTotalHits: num(aml.total_hits),
    ipCountry: str(ip.ip_country_code),
    isVpnOrTor: typeof ip.is_vpn_or_tor === 'boolean' ? ip.is_vpn_or_tor : null,
  };
}

export async function getStatusForUser(userId: string): Promise<{
  session: DiditSessionDto | null;
  decision: DiditDecisionSummary | null;
  verified: boolean;
  configured: boolean;
}> {
  const configured = diditConfigured();
  const row = await prisma.diditSession.findFirst({
    where: { userId, kind: 'kyc' },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return { session: null, decision: null, verified: false, configured };
  return {
    session: toDto(row),
    decision: summarizeDecision(row.decision),
    // Derived from the shared constant, never a local literal: adding a verified
    // vendor status must only require editing DIDIT_VERIFIED_STATUSES.
    verified: DIDIT_VERIFIED_STATUSES.includes(row.status as DiditStatus),
    configured,
  };
}

// ── Webhooks (V3 envelope, X-Signature-V2) ────────────────────────────────────

/** Vendor status → lifecycle event, so the shared table decides legality. */
const DIDIT_EVENT_FOR: Record<DiditStatus, DiditEvent> = {
  'Not Started': 'start',
  'In Progress': 'progress',
  'Awaiting User': 'await_user',
  'In Review': 'review',
  Approved: 'approve',
  Declined: 'decline',
  Resubmitted: 'resubmit',
  Abandoned: 'abandon',
  Expired: 'expire',
  'Kyc Expired': 'kyc_expire',
};

// Canonicalization helpers — MUST match Didit's spec exactly:
// shortenFloats (whole-number floats → integers) → sortKeys (recursive,
// arrays preserved) → JSON.stringify with unescaped Unicode (JS default).
function shortenFloats(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shortenFloats);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shortenFloats(x)]),
    );
  }
  if (typeof v === 'number' && Number.isInteger(v)) return Math.trunc(v);
  return v;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.keys(v as object)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = sortKeys((v as Record<string, unknown>)[k]);
        return acc;
      }, {});
  }
  return v;
}

export function canonicalWebhookJson(parsed: unknown): string {
  return JSON.stringify(sortKeys(shortenFloats(parsed)));
}

export type WebhookVerifyResult = { ok: true } | { ok: false; reason: 'stale' | 'bad-signature' | 'no-secret' };

/** Verify X-Signature-V2 + X-Timestamp freshness. Rejects anything questionable. */
export function verifyWebhookSignature(
  parsedBody: unknown,
  signatureHex: string,
  timestampSec: number,
): WebhookVerifyResult {
  const secret = process.env.DIDIT_WEBHOOK_SECRET ?? getCredential('didit', 'webhook_secret') ?? '';
  if (!secret) return { ok: false, reason: 'no-secret' };
  if (!Number.isFinite(timestampSec) || Math.abs(Date.now() / 1000 - timestampSec) > 300) {
    return { ok: false, reason: 'stale' };
  }
  const expected = crypto.createHmac('sha256', secret).update(canonicalWebhookJson(parsedBody), 'utf8').digest('hex');
  const sig = signatureHex.toLowerCase();
  if (sig.length !== expected.length) return { ok: false, reason: 'bad-signature' };
  try {
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) {
      return { ok: false, reason: 'bad-signature' };
    }
  } catch {
    return { ok: false, reason: 'bad-signature' };
  }
  return { ok: true };
}

// event_id is stable per event across retries and fan-out — dedupe on it.
const processedEventIds = new Set<string>([]);
const EVENT_ID_CACHE_MAX = 5_000;

function alreadyProcessed(eventId: string): boolean {
  return processedEventIds.has(eventId);
}

function markProcessed(eventId: string): void {
  if (processedEventIds.size >= EVENT_ID_CACHE_MAX) {
    const oldest = processedEventIds.values().next().value;
    if (oldest) processedEventIds.delete(oldest);
  }
  processedEventIds.add(eventId);
}

export interface DiditWebhookEvent {
  event_id: string;
  webhook_type: string;
  environment: 'live' | 'sandbox';
  session_id?: string;
  status?: DiditStatus;
  vendor_data?: string;
  decision?: DiditDecision | null;
  resubmit_info?: { nodes_to_resubmit: { node_id: string; feature: string }[]; reasons: Record<string, string> };
  [key: string]: unknown;
}

export interface WebhookOutcome {
  handled: boolean;
  duplicate?: boolean;
  /** Received, acknowledged, and deliberately not applied (illegal transition). */
  ignored?: boolean;
  action?: DiditOutcome;
  userId?: string;
  status?: DiditStatus;
  decision?: DiditDecisionSummary | null;
}

/** Persist a status (and any decision) transition, returning the action taken. */
async function applySessionUpdate(
  row: { id: string; userId: string; status: string },
  status: DiditStatus,
  decision: DiditDecision | null,
  dedupeKey: string,
): Promise<WebhookOutcome> {
  if (alreadyProcessed(dedupeKey)) return { handled: true, duplicate: true };
  markProcessed(dedupeKey);

  // Late or out-of-order vendor events must not downgrade a verified session:
  // `Approved` is final (identity expiry aside), so the shared lifecycle table
  // decides whether this event may be applied at all. The event is still
  // acknowledged so the vendor stops retrying it.
  const lifecycleEvent = DIDIT_EVENT_FOR[status];
  if (!diditLifecycle.can(row.status, lifecycleEvent)) {
    logger.warn(
      { sessionId: row.id, from: row.status, to: status, event: lifecycleEvent },
      'Didit webhook ignored — illegal session transition',
    );
    return { handled: true, ignored: true, userId: row.userId, status: row.status as DiditStatus };
  }

  const data: { status: string; completedAt?: Date; decision?: Prisma.InputJsonValue } = { status };
  if (DIDIT_COMPLETED_STATUSES.includes(status)) data.completedAt = new Date();
  if (decision) data.decision = decision as Prisma.InputJsonValue;
  await prisma.diditSession.update({ where: { id: row.id }, data });

  const summary = decision ? summarizeDecision(decision) : null;
  // Decided by the transition the table applied, not by a status literal.
  const action: DiditOutcome = DIDIT_OUTCOME_FOR[lifecycleEvent];

  logger.info({ sessionId: row.id, status, action, userId: row.userId }, 'Didit verification status applied');
  return { handled: true, action, userId: row.userId, status, decision: summary };
}

/**
 * Apply a verified webhook event: dedupe on event_id (stable across retries
 * and fan-out), persist status/decision, and return a coarse action for the
 * caller to notify/audit on. Unknown sessions (minted by another tool or org)
 * are acknowledged as unhandled.
 */
export async function processWebhookEvent(event: DiditWebhookEvent): Promise<WebhookOutcome> {
  if (!event.event_id || !event.session_id || !event.status) return { handled: false };
  if (alreadyProcessed(event.event_id)) return { handled: true, duplicate: true };

  const row = await prisma.diditSession.findUnique({ where: { id: event.session_id } });
  if (!row) return { handled: false };
  return applySessionUpdate(row, event.status, event.decision ?? null, event.event_id);
}
