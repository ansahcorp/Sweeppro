// End-of-batch debris guard — run AFTER `vitest run` (npm test chains it).
// Every suite cleans up after itself (since 2026-10-15), so ANY remaining
// debris after the full batch is a leak. Exits 1 with remediation hint.
//
//     npm run guard:debris -w apps/api

let mysql;
try {
  ({ default: mysql } = await import('mysql2/promise'));
} catch { process.exit(0); } // no driver in CI → nothing to guard

const url = new URL(process.env.MYSQL_URL ?? 'mysql://root@127.0.0.1:3306/sweep');
const conn = await mysql.createConnection({
  host: url.hostname || '127.0.0.1',
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username || 'root'),
  password: decodeURIComponent(url.password || ''),
  database: (url.pathname || '/sweep').slice(1) || 'sweep',
});

const SMELLS = ['Mirror Test', 'Canonical taxonomy test', 'owner negative-control', 'E2E Payroll', 'E2E Below Threshold'];
try {
  const [users] = await conn.query('SELECT id, email FROM `User` WHERE email LIKE ?', ['golden%@sweep.pro']);
  const [txs] = await conn.query(`SELECT id, note FROM \`WalletTransaction\` WHERE note IN (${SMELLS.map(() => '?').join(',')})`, SMELLS);
  const n = users.length + txs.length;
  if (n > 0) {
    console.error(`[hygiene-guard] ${n} debris row(s) in the dev DB after the batch:`);
    for (const u of users) console.error(`  golden user: ${u.email}`);
    for (const t of txs) console.error(`  wallet tx: ${t.id} ("${t.note}")`);
    console.error('Run: npm run cleanup:debris -w apps/api — then fix the leaking fixture.');
    process.exit(1);
  }
  console.log('[hygiene-guard] dev DB clean after batch (0 golden users, 0 test-smell transactions).');
  process.exit(0);
} catch (err) {
  // DB unreachable (CI in-memory mode) — cannot guard; don't break CI on it.
  console.warn('[hygiene-guard] skipped —', err.message);
  process.exit(0);
} finally {
  await conn.end().catch(() => {});
}
