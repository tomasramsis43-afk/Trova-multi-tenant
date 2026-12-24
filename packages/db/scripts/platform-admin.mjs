// Adds, removes or lists Trova staff who can use the owner panel (docs/OWNER_PANEL.md).
// Runs as the migrator role with DIRECT_DATABASE_URL; the API can never do this itself.
// The person must already have a verified Trova account and MFA turned on to use the panel.
//
//   DIRECT_DATABASE_URL=... pnpm --filter @trova/db platform-admin add someone@example.com
//   DIRECT_DATABASE_URL=... pnpm --filter @trova/db platform-admin remove someone@example.com
//   DIRECT_DATABASE_URL=... pnpm --filter @trova/db platform-admin list
import pg from 'pg';

const [cmd, emailArg] = process.argv.slice(2);
const url = process.env.DIRECT_DATABASE_URL;
if (!url) {
  console.error('DIRECT_DATABASE_URL is not set');
  process.exit(1);
}
if (!['add', 'remove', 'list'].includes(cmd ?? '') || (cmd !== 'list' && !emailArg)) {
  console.error('Usage: platform-admin add|remove <email> | list');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (cmd === 'list') {
    const r = await client.query(
      `SELECT u.email, u.mfa_enabled_at IS NOT NULL AS mfa, pa.created_at
         FROM platform_admins pa JOIN users u ON u.id = pa.user_id ORDER BY pa.created_at`,
    );
    for (const row of r.rows)
      console.log(`${row.email}\tmfa=${row.mfa}\tsince=${row.created_at.toISOString()}`);
  } else {
    const email = emailArg.trim().toLowerCase();
    const u = await client.query(
      'SELECT id, mfa_enabled_at, managed_by_tenant_id FROM users WHERE email = $1',
      [email],
    );
    if (u.rowCount === 0) {
      console.error(`No Trova account for ${email}. Sign up and verify the email first.`);
      process.exitCode = 1;
    } else if (cmd === 'add' && u.rows[0].managed_by_tenant_id) {
      console.error('An employee account is run by its company and cannot be a platform admin.');
      process.exitCode = 1;
    } else if (cmd === 'add') {
      await client.query(
        'INSERT INTO platform_admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [u.rows[0].id],
      );
      console.log(
        `Added ${email}.${u.rows[0].mfa_enabled_at ? '' : ' Turn on MFA before using the panel.'}`,
      );
    } else {
      await client.query('DELETE FROM platform_admins WHERE user_id = $1', [u.rows[0].id]);
      console.log(`Removed ${email}.`);
    }
  }
} finally {
  await client.end();
}
