import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * Creates a throwaway database with the same roles as production:
 *   migrator  owns the tables and runs migrations
 *   app_user  the runtime role, no BYPASSRLS
 * Needs a superuser URL in TEST_DATABASE_ADMIN_URL (CI: the Postgres service container).
 * Never point this at a real environment.
 */
export const ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres@localhost:5433/postgres';

const MIGRATOR_PW = 'migrator_test_pw';
const APP_PW = 'app_user_test_pw';

function withDb(url: string, db: string, user?: string, pw?: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = pw ?? '';
  }
  return u.toString();
}

export interface TestDb {
  name: string;
  appUrl: string;
  migratorUrl: string;
  drop(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const host = new URL(ADMIN_URL).hostname;
  if (!['localhost', '127.0.0.1', 'postgres'].includes(host)) {
    throw new Error(`Refusing to create test databases on ${host}`);
  }
  const name = `trova_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    for (const [role, pw] of [
      ['migrator', MIGRATOR_PW],
      ['app_user', APP_PW],
    ] as const) {
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (exists.rowCount === 0) {
        await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}' NOSUPERUSER NOBYPASSRLS`);
      }
    }
    await admin.query(`CREATE DATABASE ${name} OWNER migrator`);
  } finally {
    await admin.end();
  }

  const migratorUrl = withDb(ADMIN_URL, name, 'migrator', MIGRATOR_PW);
  const appUrl = withDb(ADMIN_URL, name, 'app_user', APP_PW);

  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, DIRECT_DATABASE_URL: migratorUrl },
    stdio: 'pipe',
  });

  return {
    name,
    appUrl,
    migratorUrl,
    async drop() {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      try {
        await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await c.end();
      }
    },
  };
}
