// Email and SMS delivery.
// Email: nodemailer over SMTP (SendGrid, AWS SES, Mailgun, etc.)
//        — falls back to console.log when SMTP_HOST is not configured.
// SMS:   Twilio REST API — falls back to console.log when TWILIO_* vars absent.
//
// Both channels are intentionally side-effect-free when unconfigured so the
// app stays runnable in development without any external accounts.

import { createTransport, type Transporter } from 'nodemailer';

// ── Email ─────────────────────────────────────────────────────────────────────

let _mailer: Transporter | null = null;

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
  });
  return _mailer;
}

export interface EmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const FROM_ADDRESS = process.env.EMAIL_FROM ?? 'notifications@sweep.pro';
const FROM_NAME = process.env.EMAIL_FROM_NAME ?? 'SweepPro';

/** In-memory capture of every email sent this process — used by tests and the dev console. */
export const emailOutbox: { to: string; subject: string; text: string; at: Date }[] = [];

export async function sendEmail(opts: EmailOptions): Promise<{ ok: boolean; error?: string }> {
  emailOutbox.push({ to: opts.to, subject: opts.subject, text: opts.text, at: new Date() });
  const mailer = getMailer();
  if (!mailer) {
    console.log(`[email:dev] To: ${opts.to} | Subject: ${opts.subject}`);
    return { ok: true };
  }
  try {
    await mailer.sendMail({
      from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html: opts.html ?? opts.text.replace(/\n/g, '<br>'),
    });
    return { ok: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[email] send failed:', msg);
    return { ok: false, error: msg };
  }
}

// Convenience: send a one-liner notification email
export async function sendNotificationEmail(to: string, title: string, detail: string) {
  return sendEmail({
    to,
    subject: `SweepPro — ${title}`,
    text: `${title}\n\n${detail}\n\n— SweepPro`,
    html: `<p><strong>${title}</strong></p><p>${detail}</p><p style="color:#6b7280;font-size:12px">— SweepPro</p>`,
  });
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
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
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
      ? `Test email delivered to ${to} via ${process.env.SMTP_HOST ?? 'console (SMTP_HOST not set)'}`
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
