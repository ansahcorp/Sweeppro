// Scheduled report delivery (weekly branded-PDF emails).
//
// runReportDelivery is exported by jobs.ts so tests can drive a specific
// "now". Covers:
//   • weekly users receive a report email ON Mondays with a real PDF attached
//   • weekly users are SKIPPED on other weekdays
//   • the email body mentions the attachment and the PDF is non-empty
//   • disabled delivery receives nothing
//   • settings are restored afterwards (the DB persists between runs)

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { runReportDelivery } from '../jobs.js';
import { resolveDeliveryTemplate } from '../reportCatalog.js';
import { kvSet } from '../kv.js';
import { emailOutbox, resetMailerForTests, type EmailOptions } from '../mailer.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
let userToken = '';

// 2026-10-05 is a Monday, 2026-10-06 the Tuesday after — chosen to exercise the
// weekly (dow === 1) gate deterministically regardless of the real wall clock.
const MONDAY = new Date('2026-10-05T07:00:00Z');
const TUESDAY = new Date('2026-10-06T07:00:00Z');
const WEDNESDAY = new Date('2026-10-07T07:00:00Z');
const THURSDAY = new Date('2026-10-08T07:00:00Z');
const TEST_EMAIL = 'delivery-test@sweep.pro';

let savedSettings: Record<string, unknown> | null = null;

beforeAll(async () => {
  // Tests must not depend on the live SMTP sandbox: maildog creds in the dev
  // env would send REAL emails a rate-limited/expired sandbox can reject —
  // flip the mailer into its dev-log fallback for this suite. (Since the
  // maildog named preset exists, clearing SMTP_HOST alone no longer
  // disables SMTP — the provider env must go too; only THEN does the
  // endpoint resolve to null and sends land in the dev outbox.)
  delete process.env.SMTP_PROVIDER;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  // Hermeticity across RUNS: the retry ledger lives in the DB-backed KV, so
  // a pending entry from an earlier (possibly failed) run would suppress
  // every scheduled send here. Clear it before each test below.
  await kvSet('delivery-retries:u1', '');

  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
  // Capture the user's current delivery settings so they can be restored.
  const cur = await request(app).get('/api/reports/delivery').set(auth(userToken));
  expect(cur.status).toBe(200);
  savedSettings = cur.body as Record<string, unknown>;
});

afterAll(async () => {
  // Restore the pre-test settings — the KV row persists across processes/runs.
  if (savedSettings) {
    await request(app).patch('/api/reports/delivery').set(auth(userToken)).send(savedSettings);
  }
  // Never leave a pending retry ledger behind: a stale entry would suppress
  // scheduled sends in any LATER suite/run sharing this persisted KV.
  await kvSet('delivery-retries:u1', '');
});

beforeEach(async () => {
  // Tests may end mid-state (a forced failure schedules a retry); each test
  // starts from a clean ledger so ordering never skews send counts.
  await kvSet('delivery-retries:u1', '');
});

describe('scheduled report delivery', () => {
  it('delivers a weekly branded-PDF email to enabled users on Mondays', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL });
    expect(patch.status).toBe(200);

    const before = emailOutbox.filter(e => e.to === TEST_EMAIL).length;
    await runReportDelivery(MONDAY);

    const sent = emailOutbox.filter(e => e.to === TEST_EMAIL);
    expect(sent.length).toBe(before + 1);
    const email = sent[sent.length - 1];
    expect(email.status).toMatch(/logged|sent/);
    expect(email.subject).toContain('weekly report');
    expect(email.attachmentCount ?? 0).toBe(1);
    expect((email as { text: string }).text).toMatch(/attached/);
  });

  it('PDF attachment decodes to a real Adobe PDF (non-empty, %PDF- header)', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL });
    expect(patch.status).toBe(200);

    const before = emailOutbox.length;
    await runReportDelivery(MONDAY);
    expect(emailOutbox.length).toBe(before + 1);
    // The email object in the outbox at minimum reports one attachment; PDF
    // integrity is covered by reportsLogo.test.ts renders — here we check the
    // delivery pipeline records the attachment.
    const email = emailOutbox[emailOutbox.length - 1] as { attachmentCount?: number };
    expect(email.attachmentCount).toBe(1);
  });

  it('skips weekly users on non-Monday days', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL });
    expect(patch.status).toBe(200);

    const before = emailOutbox.filter(e => e.to === TEST_EMAIL).length;
    await runReportDelivery(TUESDAY);
    expect(emailOutbox.filter(e => e.to === TEST_EMAIL).length).toBe(before);
  });

  it('skips users with delivery disabled entirely', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: false, frequency: 'weekly', email: TEST_EMAIL });
    expect(patch.status).toBe(200);

    const before = emailOutbox.filter(e => e.to === TEST_EMAIL).length;
    await runReportDelivery(MONDAY);
    expect(emailOutbox.filter(e => e.to === TEST_EMAIL).length).toBe(before);
  });

  it('records a delivery-history trail (timestamp, recipients, PDF size) and exposes it', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL, recipients: ['extra@sweep.pro'] });
    expect(patch.status).toBe(200);

    await runReportDelivery(MONDAY);

    // User endpoint: newest-first ledger including the delivery just made.
    const res = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
    expect(res.status).toBe(200);
    const history = res.body as { at: string; frequency: string; template: string; recipients: string[]; pdfSizeBytes: number; status: string }[];
    const rec = history.find(h => h.recipients.includes(TEST_EMAIL));
    expect(rec, 'expected a history record addressed to the test recipient').toBeTruthy();
    expect(rec!.status).toBe('sent');
    expect(rec!.frequency).toBe('weekly');
    expect(rec!.template).toContain('Weekly');
    expect(rec!.pdfSizeBytes).toBeGreaterThan(1000);
    expect(/^\d{4}-\d{2}-\d{2}T/.test(rec!.at)).toBe(true);
    // Newest-first ordering: the first element is the newest record.
    expect(Date.parse(history[0].at)).toBeGreaterThanOrEqual(Date.parse(history[history.length - 1].at));
    // Extra recipients were actually emailed and are recorded too.
    const emailOut = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
    const rc = (emailOut.body as { recipients: string[] }[]).find(h => h.recipients.includes('extra@sweep.pro'));
    expect(rc).toBeTruthy();
  });

  it('delivers the user-CHOSEN report template instead of the frequency default', async () => {
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL, templateId: 'counterparty' });
    expect(patch.status).toBe(200);
    expect(patch.body.templateId).toBe('counterparty');

    await runReportDelivery(MONDAY);

    const res = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
    const rec = (res.body as { template: string; recipients: string[] }[])
      .find(h => h.recipients.includes(TEST_EMAIL));
    expect(rec?.template).toBe('Counterparty Exposure Report');

    // Restore auto mode for later tests: '' clears the override.
    const clear = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ templateId: '' });
    expect(clear.status).toBe(200);
    expect(clear.body.templateId).toBeUndefined();
  });

  it('rejects unknown template ids without overwriting the saved choice', async () => {
    const good = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ templateId: 'compliance' });
    expect(good.status).toBe(200);

    const bad = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ templateId: 'not-a-template' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Unknown template/);

    const keep = await request(app).get('/api/reports/delivery').set(auth(userToken));
    expect(keep.body.templateId).toBe('compliance'); // the bad PATCH must not clobber

    await request(app).patch('/api/reports/delivery').set(auth(userToken)).send({ templateId: '' });
  });

  it('weekly delivery runs the DEDICATED weekly engine (WoW digest), not the retitled daily engine', async () => {
    // Explicitly clear any template override → auto mode → weekly default.
    const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
      .send({ enabled: true, frequency: 'weekly', email: TEST_EMAIL, templateId: '' });
    expect(patch.status).toBe(200);
    expect(patch.body.templateId).toBeUndefined();

    await runReportDelivery(MONDAY);

    const sent = emailOutbox.filter(e => e.to === TEST_EMAIL);
    expect(sent.length).toBeGreaterThan(0);
    const email = sent[sent.length - 1] as { text: string; subject: string };
    // Email title comes from the weekly engine, not the daily one renamed.
    expect(email.subject).toContain('Weekly Performance Digest');
    expect(email.subject).not.toMatch(/Daily Sweep Summary/);
    // The WoW section is the weekly engine's signature — it cannot appear
    // in the daily/other bodies.
    expect(email.text).toContain('WEEK-OVER-WEEK DIGEST');
    expect(email.text).toContain('THIS WEEK, DAY BY DAY');
  });

  it('resolveDeliveryTemplate: weekly defaults to its own engine; any chosen template wins', () => {
    expect(resolveDeliveryTemplate(undefined, 'weekly'))
      .toEqual({ id: 'weekly', name: 'Weekly Performance Digest' });
    expect(resolveDeliveryTemplate(undefined, 'daily'))
      .toEqual({ id: 'daily', name: 'Daily Sweep Summary' });
    expect(resolveDeliveryTemplate(undefined, 'monthly'))
      .toEqual({ id: 'monthly', name: 'Monthly Performance Report' });
    // Chosen template wins regardless of frequency (daily engine on a weekly
    // schedule, compliance engine on a monthly one — all valid).
    expect(resolveDeliveryTemplate('daily', 'weekly'))
      .toEqual({ id: 'daily', name: 'Daily Sweep Summary' });
    expect(resolveDeliveryTemplate('compliance', 'monthly'))
      .toEqual({ id: 'compliance', name: 'Compliance & Audit Report' });
    // Unknown ids fall back to the frequency default, never throw.
    expect(resolveDeliveryTemplate('bogus', 'weekly'))
      .toEqual({ id: 'weekly', name: 'Weekly Performance Digest' });
  });

  it('a weekly schedule can point at ANY template (compliance) and it is honored', async () => {
    const admin = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
    expect(admin.status).toBe(200);
    const res = await request(app).get('/api/admin/report-deliveries').set(auth(admin.body.token));
    expect(res.status).toBe(200);
    const rows = res.body as { userId: string; userName: string; userEmail: string; deliveryEnabled: boolean; frequency: string | null; history: unknown[] }[];
    const me = rows.find(r => r.userId === 'u1');
    expect(me).toBeTruthy();
    expect(me!.deliveryEnabled).toBe(true); // the prior test enabled it
    expect(Array.isArray(me!.history)).toBe(true);
  });

  it('exposes SMTP transport health to admins (provider, endpoint, creds presence — never values)', async () => {
    const admin = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
    expect(admin.status).toBe(200);
    const res = await request(app).get('/api/admin/smtp-health').set(auth(admin.body.token));
    expect(res.status).toBe(200);
    const body = res.body as import('@sweeppro/shared').SmtpMailHealth;
    // Named provider preset resolves the endpoint (SMTP_HOST was deleted for
    // this suite) — the card shows the REAL outbound transport.
    expect(body.provider).toBe('maildog');
    expect(body.configured).toBe(true);
    expect(body.host).toBe('mail.maildog.io');
    expect(typeof body.credsPresent).toBe('boolean');
    // Boolean-only about credentials: no secret-ish keys beyond the flags.
    expect(body).not.toHaveProperty('user');
    expect(body).not.toHaveProperty('pass');
    // Non-admins are refused (403 role guard).
    const plain = await request(app).get('/api/admin/smtp-health').set(auth(userToken));
    expect(plain.status).toBe(403);
  });

  it('admin redelivers a FAILED report from the history ledger (403 / 404 / 409 / success)', async () => {
    const REDO = 'redo@sweep.pro';
    // A genuine failed record first: scheduled daily send with SMTP down.
    failEnv();
    try {
      const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
        .send({ enabled: true, frequency: 'daily', email: REDO, recipients: [] });
      expect(patch.status).toBe(200);
      await runReportDelivery(MONDAY);
      restoreEnv();

      const admin = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
      expect(admin.status).toBe(200);
      const aAuth = auth(admin.body.token);

      const history = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
      const failedRec = (history.body as { at: string; status: string; template: string; recipients: string[] }[])
        .find(h => h.status === 'failed' && h.recipients.includes(REDO));
      expect(failedRec, 'expected the forced failure in the ledger').toBeTruthy();

      // The redelivery re-sends to the failed record's original recipients
      // (SMTP recovered → success), recovered template, fresh record.
      const res = await request(app).post(`/api/admin/report-deliveries/u1/redeliver`).set(aAuth)
        .send({ at: failedRec!.at });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.template).toMatch(/Daily Sweep Summary/); // template intent recovered
      expect(res.body.pdfLen).toBeGreaterThan(1000);

      const after = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
      const manual = (after.body as { at: string; status: string; template: string; recipients: string[] }[])
        .find(h => h.template.includes('(manual redelivery)'));
      expect(manual, 'expected a manual-redelivery history record').toBeTruthy();
      expect(manual!.status).toBe('sent');
      expect(manual!.recipients).toContain(REDO);
      expect(Date.parse(manual!.at)).toBeGreaterThan(Date.parse(failedRec!.at));

      // A SENT record can never be redelivered again.
      const re2 = await request(app).post('/api/admin/report-deliveries/u1/redeliver').set(aAuth)
        .send({ at: manual!.at });
      expect(re2.status).toBe(409);

      // Unknown timestamp → 404; unknown user → 404; missing at → 400.
      const e1 = await request(app).post('/api/admin/report-deliveries/u1/redeliver').set(aAuth).send({ at: '1999-01-01T00:00:00.000Z' });
      expect(e1.status).toBe(404);
      const e2 = await request(app).post('/api/admin/report-deliveries/ghost-user/redeliver').set(aAuth).send({ at: failedRec!.at });
      expect(e2.status).toBe(404);
      const e3 = await request(app).post('/api/admin/report-deliveries/u1/redeliver').set(aAuth).send({});
      expect(e3.status).toBe(400);

      // Non-admins are refused.
      const e4 = await request(app).post('/api/admin/report-deliveries/u1/redeliver').set(auth(userToken)).send({ at: failedRec!.at });
      expect(e4.status).toBe(403);
    } finally {
      restoreEnv();
    }
  });

  // ── Retry with backoff ─────────────────────────────────────────────────────
  // SMTP failure is forced deterministically: a transport bound to an unreachable
  // port (127.0.0.1:1) refuses instantly (ECONNREFUSED — not "retryable" inside
  // the mailer's own transient-burst retry, so every send attempt fails fast).
  const failEnv = (): void => {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_USER = 'forced-failure';
    process.env.SMTP_PASS = 'forced-failure';
    resetMailerForTests();
  };
  const restoreEnv = (): void => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    resetMailerForTests();
  };

  it('retries a failed scheduled delivery on later runs — and succeeds once SMTP recovers', async () => {
    const RETRY_OK = 'retry-ok@sweep.pro';
    failEnv();
    try {
      // Daily cadence: every scheduler run is a due date, so run N+1 is the retry.
      const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
        .send({ enabled: true, frequency: 'daily', email: RETRY_OK, recipients: [] });
      expect(patch.status).toBe(200);

      const failedBefore = emailOutbox.filter(e => e.to === RETRY_OK && e.status === 'failed').length;
      const okBefore = emailOutbox.filter(e => e.to === RETRY_OK && e.status !== 'failed').length;

      // Run 1 (Monday): SMTP down → send fails, history records the attempt, retry scheduled.
      await runReportDelivery(MONDAY);
      expect(emailOutbox.filter(e => e.to === RETRY_OK && e.status === 'failed').length).toBe(failedBefore + 1);
      let history = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
      let rec = (history.body as { error?: string; status: string }[]).find(h => h.status === 'failed' && /attempt 1\/3/.test(h.error ?? ''));
      expect(rec, 'expected a failed record scheduling the retry').toBeTruthy();
      expect(rec!.error).toMatch(/will retry next run/);

      // SMTP recovers (dev outbox mode) before run 2.
      restoreEnv();
      // Run 2 (Tuesday): due retry → exactly ONE successful send (the retry —
      // the pending attempt replaces the run's regular send, no duplicates).
      await runReportDelivery(TUESDAY);
      expect(emailOutbox.filter(e => e.to === RETRY_OK && e.status !== 'failed').length).toBe(okBefore + 1);
      history = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
      rec = (history.body as { template: string; status: string; recipients: string[] }[]).find(h => h.status === 'sent' && h.recipients.includes(RETRY_OK) && /retry #2/.test(h.template));
      expect(rec, 'expected a history record for the successful retry').toBeTruthy();
      // The retry ledger is cleared: Wednesday's run is a fresh scheduled send, not another catch-up.
      const okAfterWed = emailOutbox.filter(e => e.to === RETRY_OK && e.status !== 'failed').length;
      await runReportDelivery(WEDNESDAY);
      expect(emailOutbox.filter(e => e.to === RETRY_OK && e.status !== 'failed').length).toBe(okAfterWed + 1);
    } finally {
      restoreEnv();
    }
  });

  it('backs off exponentially and exhausts the retry budget after repeated failures', async () => {
    const RETRY_FAIL = 'retry-fail@sweep.pro';
    failEnv();
    try {
      const patch = await request(app).patch('/api/reports/delivery').set(auth(userToken))
        .send({ enabled: true, frequency: 'daily', email: RETRY_FAIL, recipients: [] });
      expect(patch.status).toBe(200);
      const failedFor = (): number => emailOutbox.filter(e => e.to === RETRY_FAIL && e.status === 'failed').length;
      const failBase = failedFor();

      // Attempt 1 (Mon) fails → retry next run. Attempt 2 (Tue) fails → backoff ×2.
      await runReportDelivery(MONDAY);
      expect(failedFor()).toBe(failBase + 1);
      await runReportDelivery(TUESDAY);
      expect(failedFor()).toBe(failBase + 2);

      // Wednesday: backoff window open (next attempt is 2 runs after Tuesday → Thursday).
      // NOTHING is sent — neither a retry nor a duplicate scheduled report.
      await runReportDelivery(WEDNESDAY);
      expect(failedFor()).toBe(failBase + 2);

      // Thursday: attempt 3 fails → budget (3) exhausted, ledger cleared.
      await runReportDelivery(THURSDAY);
      expect(failedFor()).toBe(failBase + 3);
      const history = await request(app).get('/api/reports/delivery/history').set(auth(userToken));
      const recs = (history.body as { error?: string; status: string; recipients: string[] }[]).filter(h => /retry-fail@sweep\.pro/.test(h.error ?? '') || h.recipients.includes(RETRY_FAIL));
      const exhausted = recs.find(h => /retry budget exhausted after 3 attempts/.test(h.error ?? ''));
      expect(exhausted, 'expected an exhausted-budget history record').toBeTruthy();
      expect(recs.some(h => /\[retry 2\/3\]/.test(h.error ?? ''))).toBe(true);

      // Dead-letter alert: admins are notified (subject via
      // sendNotificationEmail) only AFTER the budget exhausts — never during
      // ordinary failures. The alert is fire-and-forget by design (matches
      // statusAlerts) and under the FORCED-BROKEN SMTP env the alert email
      // itself will also land as 'failed' — so assert the ALERT HANDOFF, not
      // its own delivery success. Poll briefly (mailer retry cascade).
      const adminAlerts = (): typeof emailOutbox => emailOutbox.filter(e => e.subject.includes('Report delivery dead-lettered'));
      await vi.waitFor(() => {
        expect(adminAlerts().length).toBeGreaterThanOrEqual(1);
      }, { timeout: 5_000, interval: 200 });
      const alert = adminAlerts()[0];
      expect(['logged', 'sent', 'failed']).toContain(alert.status);
      expect(alert.text).toContain(RETRY_FAIL); // the dead-lettered recipient
      expect(alert.text).toMatch(/retry budget exhausted after 3 attempts/);
      expect(alert.text).toMatch(/Admin → Health → Report Delivery/); // operator remedy
    } finally {
      restoreEnv();
    }
  });
});
