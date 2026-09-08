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

// ── Email ─────────────────────────────────────────────────────────────────────

let _mailer: Transporter | null = null;
let _verified = false;

function getMailer(): Transporter | null {
  if (_mailer) return _mailer;
  const host = process.env.SMTP_HOST;
  if (!host) return null;
  _mailer = createTransport({
    host,
    port: parseInt(process.env.SMTP_PORT ?? '587'),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER ?? 'apikey',
      pass: process.env.SMTP_PASS ?? '',
    },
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

/** Verify the SMTP handshake once per process; warn (never throw) on failure. */
export async function verifyMailer(): Promise<boolean> {
  const mailer = getMailer();
  if (!mailer) return false;
  if (_verified) return true;
  try {
    await mailer.verify();
    _verified = true;
    logger.info(`[email] SMTP ready via ${process.env.SMTP_HOST}`);
    return true;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.warn(`[email] SMTP verify failed (${msg}) — will retry on first send`);
    return false;
  }
}

export interface EmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const FROM_ADDRESS = process.env.EMAIL_FROM ?? 'notifications@sweep.pro';
const FROM_NAME = process.env.EMAIL_FROM_NAME ?? 'SweepPro';

/** In-memory capture of every email this process — used by tests and the dev console. */
export const emailOutbox: { to: string; subject: string; text: string; status: 'logged' | 'sent' | 'failed'; error?: string; at: Date }[] = [];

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

/** Wrap content in the SweepPro transactional template. Body must already be HTML-escaped or trusted markup. */
function wrapHtml(title: string, bodyHtml: string, ctaUrl?: string, ctaLabel?: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
    <tr><td style="background:#0f172a;padding:20px 28px">
      <span style="color:#38bdf8;font-weight:700;font-size:18px;letter-spacing:0.5px">SweepPro</span>
    </td></tr>
    <tr><td style="padding:28px">
      <h2 style="margin:0 0 16px;font-size:18px;color:#0f172a">${esc(title)}</h2>
      ${bodyHtml}
      ${ctaUrl && ctaLabel ? `<p style="margin:24px 0 8px"><a href="${ctaUrl}" style="display:inline-block;background:#0ea5e9;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 22px;border-radius:8px">${esc(ctaLabel)}</a></p>
      <p style="color:#6b7280;font-size:12px;word-break:break-all">Or paste this link into your browser:<br>${ctaUrl}</p>` : ''}
    </td></tr>
    <tr><td style="padding:16px 28px;border-top:1px solid #e5e7eb;color:#9ca3af;font-size:12px">
      SweepPro · Automated treasury · <a href="https://sweep.pro" style="color:#6b7280">sweep.pro</a>
    </td></tr>
  </table>
</body></html>`;
}

/** Convert plain-text body to paragraphs (escaped) when no HTML is supplied. */
function textToHtml(text: string): string {
  return text.split(/\n{2,}/).map(p => `<p style="margin:0 0 12px;color:#374151;font-size:14px;line-height:1.6">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}

export async function sendEmail(opts: EmailOptions): Promise<{ ok: boolean; error?: string; status: 'logged' | 'sent' | 'failed' }> {
  const mailer = getMailer();
  if (!mailer) {
    // Dev fallback: log instead of send so the app works with zero config.
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'logged', at: new Date() });
    logger.info(`[email:dev] To: ${opts.to} | Subject: ${opts.subject}`);
    return { ok: true, status: 'logged' };
  }
  const html = opts.html ?? wrapHtml(opts.subject.replace(/^SweepPro — /, ''), textToHtml(opts.text));
  try {
    await withRetry(() => mailer.sendMail({
      from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html,
    }));
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'sent', at: new Date() });
    return { ok: true, status: 'sent' };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, status: 'failed', error: msg, at: new Date() });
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
  return sendEmail({
    to,
    subject: `SweepPro — ${title}`,
    text: `${title}\n\n${detail}\n\n— SweepPro`,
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
const TWILIO_FROM = process.env.TWILIO_FROM_NUMBER ?? process.env.TWILIO_SENDER_ID ?? 'SWEEPPRO';

export async function sendSms(to: string, body: string): Promise<{ ok: boolean; error?: string }> {
  if (!TWILIO_SID || !TWILIO_TOKEN) {
    console.log(`[sms:dev] To: ${to} | ${body}`);
    return { ok: true };
  }
  try {
    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
    const params = new URLSearchParams({ To: to, From: TWILIO_FROM, Body: body });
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
  const body = `Your SweepPro verification code is: ${code}\n\nThis code expires in 5 minutes. Do not share it.`;
  if (channel === 'sms') {
    return sendSms(destination, `SweepPro: Your verification code is ${code}. Expires in 5 min.`);
  }
  return sendEmail({ to: destination, subject: 'SweepPro — Verification Code', text: body });
}

// ── Email config test (used by admin panel) ───────────────────────────────────

export async function testEmailConfig(to: string): Promise<{ ok: boolean; message: string }> {
  const result = await sendEmail({
    to,
    subject: 'SweepPro — Email Configuration Test',
    text: 'This is a test message from SweepPro. If you received this, your SMTP configuration is working correctly.',
  });
  return {
    ok: result.ok,
    message: result.ok
      ? `Test email ${result.status === 'sent' ? 'delivered' : 'logged (dev mode)'} to ${to} via ${process.env.SMTP_HOST ?? 'console (SMTP_HOST not set)'}`
      : `Delivery failed: ${result.error}`,
  };
}

export async function testSmsConfig(to: string): Promise<{ ok: boolean; message: string }> {
  const result = await sendSms(to, 'SweepPro test message — if you received this, SMS delivery is working correctly.');
  return {
    ok: result.ok,
    message: result.ok
      ? `Test SMS delivered to ${to} via ${TWILIO_SID ? 'Twilio' : 'console (TWILIO_* not set)'}`
      : `Delivery failed: ${result.error}`,
  };
}
