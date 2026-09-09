#!/usr/bin/env node
// One-time Didit setup: verifies the API key, ensures the KYC workflow exists,
// and registers the webhook destination. Run from the repo root:
//   node scripts/didit-setup.mjs
// Requires DIDIT_API_KEY in apps/api/.env (DIDIT_KYC_WORKFLOW_ID /
// DIDIT_KYB_WORKFLOW_ID / DIDIT_WEBHOOK_SECRET are written back if created).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const API_BASE = 'https://verification.didit.me';
const API_KEY = process.env.DIDIT_API_KEY ?? readEnvKey();
const WEB_URL = process.env.WEB_PUBLIC_URL ?? 'http://localhost:5173';

const KYC_FEATURES = [
  { feature: 'OCR' },
  { feature: 'LIVENESS', config: { face_liveness_method: 'PASSIVE' } },
  { feature: 'FACE_MATCH' },
  { feature: 'AML' },
  { feature: 'IP_ANALYSIS' },
];
// Scaffolded for the KYB phase — create with --with-kyb when ready.
const KYB_FEATURES = [
  { feature: 'KYB_REGISTRY' },
  { feature: 'KYB_DOCUMENTS' },
  { feature: 'KYB_KEY_PEOPLE' },
  { feature: 'AML' },
];

function readEnvKey() {
  const envPath = path.resolve('apps/api/.env');
  if (!fs.existsSync(envPath)) return '';
  const m = fs.readFileSync(envPath, 'utf8').match(/^DIDIT_API_KEY=(.+)$/m);
  return (m?.[1] ?? '').trim();
}

async function api(method, url, body) {
  const res = await fetch(`${API_BASE}${url}`, {
    method,
    headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    throw new Error(`${method} ${url} → ${res.status}: ${text.slice(0, 300)}`);
  }
  return json;
}

function writeEnv(vars) {
  const envPath = path.resolve('apps/api/.env');
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  for (const [k, v] of Object.entries(vars)) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    if (re.test(content)) content = content.replace(re, `${k}=${v}`);
    else content += (content.endsWith('\n') || !content ? '' : '\n') + `${k}=${v}\n`;
  }
  fs.writeFileSync(envPath, content);
}

async function ensureWorkflow(label, features, envVar) {
  const list = await api('GET', '/v3/workflows/');
  const existing = (list.results ?? []).find(w => w.workflow_label === label);
  if (existing) {
    console.log(`✓ workflow exists: ${label} (${existing.workflow_id ?? existing.uuid})`);
    return { id: existing.workflow_id ?? existing.uuid, created: false };
  }
  const created = await api('POST', '/v3/workflows/', { workflow_label: label, features });
  const id = created.workflow_id ?? created.uuid;
  console.log(`✓ workflow created: ${label} (${id})`);
  return { id, created: true };
}

async function ensureWebhook() {
  const url = `${WEB_URL.replace(/\/$/, '')}/api/webhooks/didit`;
  const existing = await api('GET', '/v3/webhook/destinations/');
  const found = (existing.results ?? []).find(d => d.url === url);
  if (found) {
    console.log(`✓ webhook destination exists: ${url}`);
    return { created: false };
  }
  const secret = crypto.randomBytes(32).toString('hex');
  const created = await api('POST', '/v3/webhook/destinations/', {
    label: 'SweepPro session webhooks',
    url,
    webhook_version: 'v3',
    subscribed_events: ['status.updated', 'data.updated'],
    // Some tenants accept a shared key at create time; if the API generates
    // one instead we read it from the response below.
    ...(process.env.DIDIT_WEBHOOK_SECRET ? {} : {}),
  }).catch(err => { throw err; });
  const responseSecret = created?.secret_shared_key;
  writeEnv({ DIDIT_WEBHOOK_SECRET: responseSecret ?? secret });
  console.log(`✓ webhook destination created: ${url}`);
  console.log(responseSecret
    ? '  → DIDIT_WEBHOOK_SECRET saved from Didit response'
    : '  → DIDIT_WEBHOOK_SECRET generated locally (set the same value in the console if required)');
  return { created: true };
}

async function main() {
  if (!API_KEY) {
    console.error('DIDIT_API_KEY not set — add it to apps/api/.env first.');
    process.exit(1);
  }
  // Auth sanity check: a bad key fails here with 403 before anything is created.
  try {
    await api('GET', '/v3/workflows/');
  } catch (err) {
    if (String(err).includes('403')) {
      console.error('✗ API key rejected (403) — check DIDIT_API_KEY.');
      process.exit(1);
    }
    throw err;
  }
  console.log('✓ API key valid');

  const kyc = await ensureWorkflow('SweepPro KYC', KYC_FEATURES, 'DIDIT_KYC_WORKFLOW_ID');
  writeEnv({ DIDIT_KYC_WORKFLOW_ID: kyc.id });

  if (process.argv.includes('--with-kyb')) {
    const kyb = await ensureWorkflow('SweepPro KYB', KYB_FEATURES, 'DIDIT_KYB_WORKFLOW_ID');
    writeEnv({ DIDIT_KYB_WORKFLOW_ID: kyb.id });
  } else {
    console.log('• KYB workflow skipped (pass --with-kyb to create it)');
  }

  try {
    await ensureWebhook();
  } catch (err) {
    console.warn(`! webhook registration failed (${String(err).slice(0, 200)})`);
    console.warn('  Dev machines without a public URL can still verify users —');
    console.warn('  the callback page pulls decisions server-side. Re-run this later');
    console.warn('  from a publicly reachable host.');
  }

  console.log('\nDone. Restart the API to pick up the new env vars.');
}

main().catch(err => { console.error(err); process.exit(1); });
