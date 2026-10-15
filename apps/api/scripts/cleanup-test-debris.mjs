// Dev-DB test-debris cleanup (P1 roadmap guard, 2026-10-15).
//
// Removes test-fixture debris that leaked into the persistent dev database and
// is visible to real users — golden*@ test accounts and wallet transactions
// with known test-smell counterparties ("Mirror Test", "owner negative-control",
// …). CONSERVATIVE by design: only exact/documented smells are matched, demo
// users (user@/user2@/manager@/admin@sweep.pro) are always protected, and every
// deletion is printed. Add new smells to the two constants below.
//
// Run: npm run cleanup:debris -w apps/api        (delete, with full log)
//      npm run cleanup:debris:dry -w apps/api    (report only)

const DB = process.env.MYSQL_URL ?? 'mysql://root@127.0.0.1:3306/sweep';
const dry = process.argv.includes('--dry-run');

/** Email local-part smells — rows whose email matches are DELETED (with FK cascade). */
function isDebrisUser(email) {
  const local = String(email).split('@')[0];
  return /^golden/i.test(local);
}

/** Exact wallet-transaction counterparties from the 2026-10 debris sweep. */
const DEBRIS_COUNTERPARTY = ['Mirror Test', 'Canonical taxonomy test', 'owner negative-control', 'E2E Payroll', 'E2E Below Threshold'];

let mysql;
const url = await import('node:url');
try {
  ({ default: mysql } = await import('mysql2/promise'));
} catch {
  console.error('[cleanup] mysql2 not installed in apps/api — aborting');
  process.exit(1);
}

const u2 = new url.URL(DB);
const conn = await mysql.createConnection({
  host: u2.hostname || '127.0.0.1',
  port: Number(u2.port) || 3306,
  user: decodeURIComponent(u2.username || 'root'),
  password: decodeURIComponent(u2.password || ''),
  database: (u2.pathname || '/sweep').slice(1) || 'sweep',
});

try {
  const [users] = await conn.query('SELECT id, email FROM `User`');
  const debrisUsers = users.filter(u => isDebrisUser(u.email));
  for (const u of debrisUsers) console.log(`  DELETE user ${u.email} (${u.id})`);

  const [txs] = await conn.query(
    `SELECT wt.id, wt.walletId, w.userId, wt.currency, wt.amount, wt.note FROM \`WalletTransaction\` wt
     JOIN \`Wallet\` w ON w.id = wt.walletId
     WHERE wt.note IN (${DEBRIS_COUNTERPARTY.map(() => '?').join(',')})`,
    DEBRIS_COUNTERPARTY,
  );
  for (const t of txs) console.log(`  DELETE wallet-tx ${t.id} · "${t.note}" · ${t.amount} ${t.currency} · wallet ${t.walletId} (user ${t.userId})`);

  if (dry) {
    console.log(`[cleanup] dry run — ${dbTotal(debrisUsers, txs)} matched rows; nothing deleted.`);
  } else {
    for (const t of txs) await conn.query('DELETE FROM `WalletTransaction` WHERE id = ?', [t.id]);
    for (const u of debrisUsers) {
      // Row-order guards for RESTRICT FKs (Prisma schema: AuditEntry.actorId,
      // SweepTransaction.accountId → BankAccount RESTRICT): remove the debris
      // users' OWN dependent rows first — never another actor's chain entries.
      await conn.query('DELETE FROM `SweepTransaction` WHERE userId = ?', [u.id]);
      await conn.query('DELETE FROM `AuditEntry` WHERE actorId = ?', [u.id]);
      await conn.query('DELETE FROM `User` WHERE id = ?', [u.id]);
    }
    console.log(`[cleanup] removed ${txs.length} wallet transactions and ${debrisUsers.length} users (FK cascades included).`);
  }
} catch (err) {
  console.error('[cleanup] failed —', err.message);
  process.exit(2);
} finally {
  await conn.end().catch(() => {});
}

function dbTotal(users, txs) { return users.length + txs.length; }
