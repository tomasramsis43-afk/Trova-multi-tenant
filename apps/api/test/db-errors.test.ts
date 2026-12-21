import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, withContext, type PrismaClient, type TenantTx } from '@trova/db';
import { isTransientDbError } from '../src/common/db-errors.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let prisma: PrismaClient;

beforeAll(async () => {
  db = await createTestDb();
  prisma = createPrismaClient(db.appUrl);
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await db?.drop();
});

const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (err: unknown) => err,
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('isTransientDbError', () => {
  it('a real deadlock is worth retrying', async () => {
    const lock = (tx: TenantTx, key: number) =>
      tx.$executeRaw`SELECT pg_advisory_xact_lock(${key}::bigint)`;
    const crossing = (first: number, second: number) =>
      failure(
        withContext(prisma, {}, async (tx) => {
          await lock(tx, first);
          await wait(200);
          await lock(tx, second);
        }),
      );
    const errors = (await Promise.all([crossing(1, 2), crossing(2, 1)])).filter(Boolean);
    expect(errors).toHaveLength(1);
    expect(isTransientDbError(errors[0])).toBe(true);
  });

  it('a transaction that ran out of time, a broken rule or a bug is not', async () => {
    const timedOut = await failure(
      withContext(
        prisma,
        {},
        async (tx) => {
          await wait(300);
          await tx.tenant.count();
        },
        { timeout: 100 },
      ),
    );
    expect(timedOut).toMatchObject({ code: 'P2028' });
    expect(isTransientDbError(timedOut)).toBe(false);
    const broken = await failure(
      withContext(prisma, {}, (tx) => tx.$executeRaw`INSERT INTO platform_admins DEFAULT VALUES`),
    );
    expect(broken).toBeTruthy();
    expect(isTransientDbError(broken)).toBe(false);
    expect(isTransientDbError(new TypeError('x'))).toBe(false);
  });

  it('waiting too long for a connection is worth retrying', () => {
    const err = Object.assign(new Error('Unable to start a transaction in the given time.'), {
      code: 'P2028',
    });
    expect(isTransientDbError(err)).toBe(true);
  });
});
