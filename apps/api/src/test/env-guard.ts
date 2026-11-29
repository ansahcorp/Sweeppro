/** Global vitest env guard.
 *
 *  The API's outbound channels must never actually fire from a test process:
 *  with SMTP configured in the dev .env, suites that exercise auth/mailer
 *  paths (magic links, support tickets) were sending REAL emails — a burst
 *  that even tripped the sandbox provider's 20-per-30-min sender rate limit.
 *
 *  Deleting the vars at setup time is NOT enough: index.ts imports
 *  'dotenv/config' afterwards, which re-loads SMTP_* from apps/api/.env
 *  (dotenv never overrides pre-existing vars, so deletes from setup do not
 *  survive the reload — bursts of real sends proved exactly that). Setting
 *  SMTP_HOST to an empty string DOES survive: dotenv treats it as existing,
 *  and mailer's getMailer() treats a falsy host as unconfigured → every
 *  suite validates the pipeline through mailer's dev-log fallback
 *  (emailOutbox) instead of the network.
 *
 *  Real SMTP is exercised only by the deliberate outside-suite smoke runs
 *  and by the production server process, never by tests.
 */
process.env.SMTP_HOST = ''; // empty string survives dotenv and means "no SMTP"
delete process.env.SMTP_PORT;
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.SMTP_SECURE;

// Provider credentials persisted in the dev data file (providerConfig.bny etc.)
// flip provider clients into live mode — suites then hit real networks
// (BNY sandbox ENOTFOUND → 502s). Point DATA_PATH at a per-file sanitized
// snapshot of the dev file with providerConfig stripped: each suite hydrates
// keyless/simulated, and test writes land on the copy — the real
// sweeppro-data.json is never touched by the suite. Suites that need
// credentials (persist/providerIntegrity) set their own DATA_PATH afterwards.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

if (!process.env.DATA_PATH) {
  try {
    const src = join(process.cwd(), 'sweeppro-data.json');
    if (existsSync(src)) {
      const data = JSON.parse(readFileSync(src, 'utf-8')) as Record<string, unknown>;
      if (data.providerConfig && typeof data.providerConfig === 'object' && Object.keys(data.providerConfig as object).length > 0) {
        delete data.providerConfig;
        const copy = join(tmpdir(), `sweeppro-vitest-data-${process.pid}.json`);
        writeFileSync(copy, JSON.stringify(data), 'utf-8');
        process.env.DATA_PATH = copy;
      }
    }
  } catch { /* fall back to the real data file */ }
}
