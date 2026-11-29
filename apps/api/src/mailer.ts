// Email and SMS delivery.
// Email: nodemailer over SMTP (SendGrid, AWS SES, Mailgun, Postmark, etc.)
//        — falls back to console.log when SMTP_HOST is not configured.
// SMS:   Twilio REST API — falls back to console.log when TWILIO_* vars absent.
//
// Both channels are intentionally side-effect-free when unconfigured so the
// app stays runnable in development without any external accounts. When SMTP
// IS configured, transient failures are retried with exponential backoff and
// the transport is verified at boot (warn-only: a broken SMTP config must not
// take the API down).

import { createTransport, type Transporter } from 'nodemailer';
import { logger } from './logger.js';
import { globalSettings, brandName, brandSiteUrl } from './store.js';

// ── Email ─────────────────────────────────────────────────────────────────────

/** Named SMTP provider presets. The provider is ONE env var; credentials are
 *  NEVER in presets or code — they come from the secret store via SMTP_USER /
 *  SMTP_PASS. Explicit SMTP_HOST / SMTP_PORT / SMTP_SECURE envs override the
 *  preset for bring-your-own relays. */
const SMTP_PRESETS: Record<string, { host: string; port: number; secure: boolean }> = {
  // Production transactional relay for this deployment (STARTTLS on 2525).
  maildog: { host: 'mail.maildog.io', port: 2525, secure: false },
};

export function smtpProviderName(): string {
  const fromEnv = process.env.SMTP_PROVIDER?.toLowerCase();
  if (fromEnv) return fromEnv;
  // Admin → Global Settings → Email provider, when it names a known preset.
  const fromSettings = String(globalSettings.email?.provider ?? '').toLowerCase();
  return fromSettings in SMTP_PRESETS ? fromSettings : 'maildog';
}

/** Effective SMTP endpoint: explicit env overrides, then Admin → Global
 *  Settings → Email (host/port/encryption), else the named preset. */
export function smtpEndpoint(): { provider: string; host: string; port: number; secure: boolean } | null {
  const name = smtpProviderName();
  const preset = SMTP_PRESETS[name];
  const gs = globalSettings.email as { smtpHost?: string; smtpPort?: number; encryption?: string } | undefined;
  // Settings host/port/encryption only take over when the admin actually
  // configured a relay — an empty smtpHost means "use env/preset".
  const gsHost = gs?.smtpHost?.trim();
  const host = process.env.SMTP_HOST ?? (gsHost || preset?.host);
  if (!host) return null;
  const gsPort = Number(gs?.smtpPort);
  const enc = gsHost ? gs?.encryption : undefined;
  return {
    provider: name,
    host,
    port: parseInt(process.env.SMTP_PORT ?? String(gsHost && gsPort > 0 ? gsPort : preset?.port ?? '587'), 10),
    secure: process.env.SMTP_SECURE != null
      ? process.env.SMTP_SECURE === 'true'
      : enc === 'ssl' ? true : enc === 'tls' || enc === 'none' ? false : (preset?.secure ?? false),
  };
}

let _mailer: Transporter | null = null;
let _verified = false;
// Result of the most recent SMTP handshake — surfaced to the admin Health
// panel via smtpHealth() so operators can see endpoint, credential state and
// the boot verify result without touching the secret env.
let lastVerify: { ok: boolean; at: string; error?: string } | null = null;

function getMailer(): Transporter | null {
  if (_mailer) return _mailer;
  const endpoint = smtpEndpoint();
  const user = process.env.SMTP_USER ?? '';
  const pass = process.env.SMTP_PASS ?? '';
  if (!endpoint) return null;
  if (!user || !pass) {
    // Credentials must come from the secret store. A live host without them
    // degrades to the dev outbox (never a crash, never a failed-auth churn).
    logger.warn(`[email] SMTP ${endpoint.host} configured without SMTP_USER/SMTP_PASS credentials — falling back to dev outbox. Store credentials in the secret env.`);
    return null;
  }
  _mailer = createTransport({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.secure,
    auth: { user, pass },
    // Sensible bounds so a hung SMTP server can't stall request handlers.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
  });
  return _mailer;
}

/** Test-only hygiene: drop the cached transport so a suite can re-resolve
 *  SMTP env changes (mirrors vitest per-file isolation needs). */
export function resetMailerForTests(): void {
  _mailer = null;
  _verified = false;
}

/** Verify the SMTP handshake once per process; warn (never throw) on failure. */
export async function verifyMailer(): Promise<boolean> {
  const mailer = getMailer();
  if (!mailer) return false;
  const endpoint = smtpEndpoint();
  if (_verified) return true;
  try {
    await mailer.verify();
    _verified = true;
    lastVerify = { ok: true, at: new Date().toISOString() };
    logger.info(`[email] SMTP ready — provider ${endpoint?.provider} via ${endpoint?.host}:${endpoint?.port}${endpoint?.secure ? ' (implicit TLS)' : ' (STARTTLS)'}`);
    return true;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    lastVerify = { ok: false, at: new Date().toISOString(), error: msg.slice(0, 300) };
    logger.warn(`[email] SMTP verify failed (${msg}) — will retry on first send`);
    return false;
  }
}

/** Admin Health feed: effective SMTP provider/endpoint, credential presence
 *  (boolean only — values NEVER leave the process), transport readiness and
 *  the last verify handshake result. */
export interface SmtpHealthInfo {
  provider: string;
  host: string;
  port: number;
  secure: boolean;              // implicit TLS when true, STARTTLS when false
  configured: boolean;          // endpoint resolvable from env/preset
  credsPresent: boolean;        // SMTP_USER + SMTP_PASS present (boolean only)
  transportReady: boolean;      // live nodemailer transport resolved
  lastVerifyAt?: string;        // absent until the first verify handshake ran
  lastVerifyOk?: boolean;
  lastVerifyError?: string;
}

export function smtpHealth(): SmtpHealthInfo {
  const endpoint = smtpEndpoint();
  const credsPresent = !!(process.env.SMTP_USER ?? '') && !!(process.env.SMTP_PASS ?? '');
  return {
    provider: smtpProviderName(),
    host: endpoint?.host ?? '',
    port: endpoint?.port ?? 0,
    secure: endpoint?.secure ?? false,
    configured: !!endpoint,
    credsPresent,
    transportReady: _mailer !== null,
    ...(lastVerify?.at ? { lastVerifyAt: lastVerify.at } : {}),
    ...(lastVerify ? { lastVerifyOk: lastVerify.ok } : {}),
    ...(lastVerify?.error ? { lastVerifyError: lastVerify.error } : {}),
  };
}

export interface EmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Nodemailer-style attachments — used for branded PDF report delivery. */
  attachments?: { filename: string; content: Buffer; contentType?: string }[];
}

// Sender identity: env wins, then Admin → Global Settings → Email, then defaults.
const fromAddress = () => process.env.EMAIL_FROM ?? ((globalSettings.email?.fromAddress as string) || 'notifications@sweep.pro');
const fromName = () => process.env.EMAIL_FROM_NAME ?? ((globalSettings.email?.fromName as string) || brandName());
const emailEnabled = () => globalSettings.email?.enabled !== false;
const notifEmailEnabled = () => globalSettings.notifications?.emailEnabled !== false;

/** In-memory capture of every email this process — used by tests and the dev console. */
export const emailOutbox: { to: string; subject: string; text: string; status: 'logged' | 'sent' | 'failed'; error?: string; attachmentCount?: number; at: Date }[] = [];

/** Transient SMTP failures worth retrying (network/4xx-class). */
function isRetryable(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: string })?.code ?? '';
  return ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNRESET', 'EAI_AGAIN'].some(p => code.startsWith(p) || msg.includes(p)) ||
    /rate ?limit|try again|temporar|throttl/i.test(msg);
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!isRetryable(e) || i === attempts - 1) throw e;
      await new Promise(r => setTimeout(r, 500 * 2 ** i)); // 500ms, 1s
    }
  }
  throw last;
}

/** Escape untrusted text for safe interpolation into HTML templates. */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** Wrap content in the transactional template. Body must already be HTML-escaped or trusted markup. */
function wrapHtml(title: string, bodyHtml: string, ctaUrl?: string, ctaLabel?: string): string {
  const name = esc(brandName());
  const site = esc(brandSiteUrl());
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
    <tr><td style="background:#0f172a;padding:20px 28px">
      <span style="color:#38bdf8;font-weight:700;font-size:18px;letter-spacing:0.5px">${name}</span>
    </td></tr>
    <tr><td style="padding:28px">
      <h2 style="margin:0 0 16px;font-size:18px;color:#0f172a">${esc(title)}</h2>
      ${bodyHtml}
      ${ctaUrl && ctaLabel ? `<p style="margin:24px 0 8px"><a href="${ctaUrl}" style="display:inline-block;background:#0ea5e9;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 22px;border-radius:8px">${esc(ctaLabel)}</a></p>
      <p style="color:#6b7280;font-size:12px;word-break:break-all">Or paste this link into your browser:<br>${ctaUrl}</p>` : ''}
    </td></tr>
    <tr><td style="padding:16px 28px;border-top:1px solid #e5e7eb;color:#9ca3af;font-size:12px">
      ${name} · Automated treasury · <a href="${site}" style="color:#6b7280">${site.replace(/^https?:\/\//, '')}</a>
    </td></tr>
  </table>
</body></html>`;
}

/** Convert plain-text body to paragraphs (escaped) when no HTML is supplied. */
function textToHtml(text: string): string {
  return text.split(/\n{2,}/).map(p => `<p style="margin:0 0 12px;color:#374151;font-size:14px;line-height:1.6">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}

export async function sendEmail(opts: EmailOptions): Promise<{ ok: boolean; error?: string; status: 'logged' | 'sent' | 'failed' }> {
  if (!emailEnabled()) {
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'logged', attachmentCount: opts.attachments?.length ?? 0, at: new Date() });
    logger.info(`[email:disabled] To: ${opts.to} | Subject: ${opts.subject} — suppressed by Global Settings`);
    return { ok: true, status: 'logged' };
  }
  const mailer = getMailer();
  if (!mailer) {
    // Dev fallback: log instead of send so the app works with zero config.
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'logged', attachmentCount: opts.attachments?.length ?? 0, at: new Date() });
    logger.info(`[email:dev] To: ${opts.to} | Subject: ${opts.subject}${opts.attachments ? ` | +${opts.attachments.length} attachment(s)` : ''}`);
    return { ok: true, status: 'logged' };
  }
  const subjectPrefix = `${brandName()} — `;
  const html = opts.html ?? wrapHtml(opts.subject.startsWith(subjectPrefix) ? opts.subject.slice(subjectPrefix.length) : opts.subject, textToHtml(opts.text));
  try {
    await withRetry(() => mailer.sendMail({
      from: `"${fromName()}" <${fromAddress()}>`,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html,
      ...(globalSettings.email?.replyTo ? { replyTo: globalSettings.email.replyTo as string } : {}),
      ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
    }));
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'sent', attachmentCount: opts.attachments?.length ?? 0, at: new Date() });
    return { ok: true, status: 'sent' };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'failed', error: msg, attachmentCount: opts.attachments?.length ?? 0, at: new Date() });
    logger.error({ err: msg }, '[email] send failed after retries');
    return { ok: false, error: msg, status: 'failed' };
  }
}

/** Send an auth-critical email (magic link, verification) — surfaces delivery failure to the caller. */
export async function sendRequiredEmail(opts: EmailOptions): Promise<{ ok: boolean; error?: string }> {
  const r = await sendEmail(opts);
  if (!r.ok) throw new Error(r.error ?? 'email delivery failed');
  return r;
}

// Convenience: send a one-liner notification email
export async function sendNotificationEmail(to: string, title: string, detail: string) {
  if (!notifEmailEnabled()) {
    logger.info(`[email:notif-disabled] ${title} → ${to} — suppressed by Global Settings`);
    return { ok: true, status: 'logged' as const };
  }
  return sendEmail({
    to,
    subject: `${brandName()} — ${title}`,
    text: `${title}\n\n${detail}\n\n— ${brandName()}`,
    html: wrapHtml(title, `<p style="margin:0 0 12px;color:#374151;font-size:14px;line-height:1.6"><strong>${esc(title)}</strong></p><p style="margin:0 0 12px;color:#374151;font-size:14px;line-height:1.6">${esc(detail)}</p>`),
  });
}

/** Branded verification / magic-link emails with a CTA button. */
export function authEmailHtml(action: string, url: string, validityNote: string): string {
  return wrapHtml(
    action,
    `<p style="margin:0 0 12px;color:#374151;font-size:14px;line-height:1.6">Use the button below to continue. ${esc(validityNote)}</p>
     <p style="margin:0;color:#6b7280;font-size:13px;line-height:1.6">If you didn't request this, you can safely ignore this email — your account is not at risk.</p>`,
    url, action,
  );
}

// ── SMS ───────────────────────────────────────────────────────────────────────

const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const twilioFrom = () => process.env.TWILIO_FROM_NUMBER ?? process.env.TWILIO_SENDER_ID ?? ((globalSettings.sms?.senderId as string) || 'SWEEPPRO');
const smsEnabled = () => globalSettings.sms?.enabled !== false && globalSettings.notifications?.smsEnabled !== false;

export async function sendSms(to: string, body: string): Promise<{ ok: boolean; error?: string }> {
  if (!smsEnabled()) {
    console.log(`[sms:disabled] To: ${to} | ${body} — suppressed by Global Settings`);
    return { ok: true };
  }
  if (!TWILIO_SID || !TWILIO_TOKEN) {
    console.log(`[sms:dev] To: ${to} | ${body}`);
    return { ok: true };
  }
  try {
    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
    const params = new URLSearchParams({ To: to, From: twilioFrom(), Body: body });
    const res = await withRetry(() => fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    }));
    if (!res.ok) {
      const err = await res.text();
      console.error('[sms] Twilio error:', err);
      return { ok: false, error: err };
    }
    return { ok: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[sms] send failed:', msg);
    return { ok: false, error: msg };
  }
}

// ── 2FA code delivery ─────────────────────────────────────────────────────────

export async function send2faCode(channel: 'email' | 'sms', destination: string, code: string) {
  const name = brandName();
  const body = `Your ${name} verification code is: ${code}\n\nThis code expires in 5 minutes. Do not share it.`;
  if (channel === 'sms') {
    return sendSms(destination, `${name}: Your verification code is ${code}. Expires in 5 min.`);
  }
  return sendEmail({ to: destination, subject: `${name} — Verification Code`, text: body });
}

// ── Email config test (used by admin panel) ───────────────────────────────────

export async function testEmailConfig(to: string): Promise<{ ok: boolean; message: string }> {
  const result = await sendEmail({
    to,
    subject: `${brandName()} — Email Configuration Test`,
    text: `This is a test message from ${brandName()}. If you received this, your SMTP configuration is working correctly.`,
  });
  return {
    ok: result.ok,
    message: result.ok
      ? `Test email ${result.status === 'sent' ? 'delivered' : 'logged (dev mode)'} to ${to} via ${smtpEndpoint()?.provider ?? 'console'} (${smtpEndpoint()?.host ?? 'SMTP not configured'})`
      : `Delivery failed: ${result.error}`,
  };
}

export async function testSmsConfig(to: string): Promise<{ ok: boolean; message: string }> {
  const result = await sendSms(to, `${brandName()} test message — if you received this, SMS delivery is working correctly.`);
  return {
    ok: result.ok,
    message: result.ok
      ? `Test SMS delivered to ${to} via ${TWILIO_SID ? 'Twilio' : 'console (TWILIO_* not set)'}`
      : `Delivery failed: ${result.error}`,
  };
}
