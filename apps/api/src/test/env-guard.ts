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
