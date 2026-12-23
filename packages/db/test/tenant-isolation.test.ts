import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import {
  createPrismaClient,
  withContext,
  withTenant,
  TenantContextError,
  type PrismaClient,
} from '../src/index.js';
import { createTestDb, type TestDb } from './setup-db.js';

// Release-blocking tests: one company must never read or write another's data.
// docs/MULTI_TENANCY.md section 5.

let db: TestDb;
let prisma: PrismaClient;
const A = randomUUID();
const B = randomUUID();
let branchA = '';
let branchB = '';

async function seedTenant(url: string, tenantId: string, name: string): Promise<string> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await c.query(
      `INSERT INTO tenants (id, legal_name, country_code, base_currency, timezone, updated_at)
       VALUES ($1, $2, 'SA', 'SAR', 'Asia/Riyadh', now())`,
      [tenantId, name],
    );
    const branchId = randomUUID();
    await c.query(
      `INSERT INTO branches (id, tenant_id, code, name_ar, name_en, updated_at)
       VALUES ($1, $2, 'HQ', 'الرئيسي', 'Head office', now())`,
      [branchId, tenantId],
    );
    await c.query('COMMIT');
    return branchId;
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  db = await createTestDb();
  branchA = await seedTenant(db.appUrl, A, 'Company A');
  branchB = await seedTenant(db.appUrl, B, 'Company B');
  prisma = createPrismaClient(db.appUrl);
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await db?.drop();
});

describe('tenant isolation (RLS)', () => {
  it('a tenant sees only its own branches', async () => {
    const rows = await withTenant(prisma, A, (tx) => tx.branch.findMany());
    expect(rows.map((r) => r.id)).toEqual([branchA]);
  });

  it("reading another tenant's record by its real id returns nothing", async () => {
    const row = await withTenant(prisma, A, (tx) =>
      tx.branch.findUnique({ where: { id: branchB } }),
    );
    expect(row).toBeNull();
  });

  it("updating another tenant's record by id changes nothing", async () => {
    const res = await withTenant(prisma, A, (tx) =>
      tx.branch.updateMany({ where: { id: branchB }, data: { nameEn: 'hacked' } }),
    );
    expect(res.count).toBe(0);
    const still = await withTenant(prisma, B, (tx) =>
      tx.branch.findUnique({ where: { id: branchB } }),
    );
    expect(still?.nameEn).toBe('Head office');
  });

  it("deleting another tenant's record by id changes nothing", async () => {
    const res = await withTenant(prisma, A, (tx) =>
      tx.branch.deleteMany({ where: { id: branchB } }),
    );
    expect(res.count).toBe(0);
  });

  it("inserting a row tagged with another tenant's id is rejected", async () => {
    await expect(
      withTenant(prisma, A, (tx) =>
        tx.branch.create({ data: { tenantId: B, code: 'X', nameAr: 'س', nameEn: 'X' } }),
      ),
    ).rejects.toThrow();
  });

  it('a tenant sees only its own tenant row', async () => {
    const rows = await withTenant(prisma, B, (tx) => tx.tenant.findMany());
    expect(rows.map((r) => r.id)).toEqual([B]);
  });

  it('without a tenant context the app role sees nothing', async () => {
    const rows = await prisma.branch.findMany();
    expect(rows).toEqual([]);
    const tenants = await prisma.tenant.findMany();
    expect(tenants).toEqual([]);
  });

  it('the tenant setting does not leak to the next transaction', async () => {
    await withTenant(prisma, A, (tx) => tx.branch.findMany());
    const rows = await prisma.branch.findMany();
    expect(rows).toEqual([]);
  });

  it('rejects a malformed tenant id before touching the database', async () => {
    await expect(
      withTenant(prisma, "x' OR 1=1 --", (tx) => tx.branch.findMany()),
    ).rejects.toBeInstanceOf(TenantContextError);
  });

  it('the app role cannot bypass RLS', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      const r = await c.query(
        'SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user',
      );
      expect(r.rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
    } finally {
      await c.end();
    }
  });

  it('a tenant cannot see users who are not its members', async () => {
    const userA = randomUUID();
    const userB = randomUUID();
    await withTenant(prisma, A, async (tx) => {
      // createMany: INSERT without RETURNING, since the row is invisible until the membership exists.
      await tx.user.createMany({
        data: [{ id: userA, email: `a-${userA}@example.com`, passwordHash: 'x' }],
      });
      await tx.membership.create({ data: { tenantId: A, userId: userA, status: 'active' } });
    });
    await withTenant(prisma, B, async (tx) => {
      await tx.user.createMany({
        data: [{ id: userB, email: `b-${userB}@example.com`, passwordHash: 'x' }],
      });
      await tx.membership.create({ data: { tenantId: B, userId: userB, status: 'active' } });
    });

    const seenByA = await withTenant(prisma, A, (tx) => tx.user.findMany({ select: { id: true } }));
    expect(seenByA.map((u) => u.id)).toEqual([userA]);

    const leak = await withTenant(prisma, A, (tx) =>
      tx.user.findUnique({ where: { email: `b-${userB}@example.com` } }),
    );
    expect(leak).toBeNull();

    const upd = await withTenant(prisma, A, (tx) =>
      tx.user.updateMany({ where: { id: userB }, data: { phone: '000' } }),
    );
    expect(upd.count).toBe(0);

    expect(await prisma.user.findMany()).toEqual([]);
  });

  it('the app role cannot delete users', async () => {
    await expect(withTenant(prisma, A, (tx) => tx.user.deleteMany({}))).rejects.toThrow();
  });

  it('the app role cannot read sessions or email tokens directly', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await expect(c.query('SELECT * FROM sessions')).rejects.toThrow(/permission denied/);
      await expect(c.query('SELECT * FROM email_verification_tokens')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await c.end();
    }
  });

  it('a user context alone sees only that user and their own memberships', async () => {
    const userX = randomUUID();
    await withTenant(prisma, A, async (tx) => {
      await tx.user.createMany({
        data: [{ id: userX, email: `x-${userX}@example.com`, passwordHash: 'x' }],
      });
      await tx.membership.create({ data: { tenantId: A, userId: userX, status: 'active' } });
    });
    const seen = await withContext(prisma, { userId: userX }, async (tx) => ({
      users: await tx.user.findMany({ select: { id: true } }),
      memberships: await tx.membership.findMany({ select: { tenantId: true } }),
      tenants: await tx.tenant.findMany({ select: { id: true } }),
      branches: await tx.branch.findMany(),
    }));
    expect(seen.users.map((u) => u.id)).toEqual([userX]);
    expect(seen.memberships.map((m) => m.tenantId)).toEqual([A]);
    expect(seen.tenants.map((t) => t.id)).toEqual([A]);
    // Company data still needs the company context, not just membership.
    expect(seen.branches).toEqual([]);
  });

  it('the app role cannot rewrite the audit log', async () => {
    await withTenant(prisma, A, (tx) =>
      tx.auditLog.create({
        data: { tenantId: A, actorType: 'system', action: 'test', entity: 'branch' },
      }),
    );
    await expect(
      withTenant(prisma, A, (tx) => tx.auditLog.deleteMany({ where: { tenantId: A } })),
    ).rejects.toThrow();
  });

  it('roles, role permissions and invitations stay inside their company', async () => {
    const roleA = await withTenant(prisma, A, (tx) =>
      tx.role.create({
        data: { tenantId: A, key: 'clerk', nameAr: 'كاتب', nameEn: 'Clerk' },
        select: { id: true },
      }),
    );
    await withTenant(prisma, A, (tx) =>
      tx.rolePermission.create({
        data: { tenantId: A, roleId: roleA.id, permissionKey: 'branches.view' },
      }),
    );
    await withTenant(prisma, A, (tx) =>
      tx.invitation.create({
        data: {
          tenantId: A,
          email: 'a-invite@example.com',
          roleId: roleA.id,
          tokenHash: 'a'.repeat(64),
          invitedBy: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      }),
    );

    const seenByB = await withTenant(prisma, B, async (tx) => ({
      roles: await tx.role.count(),
      perms: await tx.rolePermission.count(),
      invites: await tx.invitation.count(),
    }));
    expect(seenByB).toEqual({ roles: 0, perms: 0, invites: 0 });

    // B cannot attach A's role to anything in B: the composite key ties a role to its company.
    await expect(
      withTenant(prisma, B, (tx) =>
        tx.rolePermission.create({ data: { tenantId: B, roleId: roleA.id, permissionKey: 'x' } }),
      ),
    ).rejects.toThrow();
    // Nor write a row tagged with A's id.
    await expect(
      withTenant(prisma, B, (tx) =>
        tx.role.create({
          data: { tenantId: A, key: 'evil', nameAr: 'x', nameEn: 'x' },
          select: { id: true },
        }),
      ),
    ).rejects.toThrow();
  });

  it('the owner-panel switch alone opens nothing: the user must also be a platform admin', async () => {
    const userId = randomUUID();
    const c = new pg.Client({ connectionString: db.migratorUrl });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO users (id, email, password_hash, updated_at) VALUES ($1, $2, 'x', now())`,
        [userId, `staff-${userId}@example.com`],
      );
      const asStaff = () =>
        withContext(prisma, { userId, platform: true }, (tx) => tx.tenant.count());
      expect(await asStaff()).toBe(0);

      await c.query('INSERT INTO platform_admins (user_id) VALUES ($1)', [userId]);
      expect(await asStaff()).toBe(0); // no MFA yet

      await c.query('UPDATE users SET mfa_enabled_at = now() WHERE id = $1', [userId]);
      expect(await asStaff()).toBe(2);
      // Without the switch, the same admin sees no company.
      expect(await withContext(prisma, { userId }, (tx) => tx.tenant.count())).toBe(0);
    } finally {
      await c.end();
    }
  });

  it('the app role cannot read or write the platform admin list', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await expect(c.query('SELECT * FROM platform_admins')).rejects.toThrow(/permission denied/);
      await expect(
        c.query('INSERT INTO platform_admins (user_id) VALUES ($1)', [randomUUID()]),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await c.end();
    }
  });

  it('a company cannot write its own subscription history', async () => {
    await expect(
      withTenant(prisma, A, (tx) =>
        tx.subscriptionEvent.create({
          data: {
            tenantId: A,
            action: 'activate',
            toStatus: 'active',
            reason: 'self',
            actorId: randomUUID(),
          },
          select: { id: true },
        }),
      ),
    ).rejects.toThrow();
  });

  it("the app role cannot read the job queue or another user's notifications directly", async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await expect(c.query('SELECT * FROM jobs')).rejects.toThrow(/permission denied/);
      await expect(c.query("UPDATE notifications SET title_en = 'x'")).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await c.end();
    }
    const other = randomUUID();
    const seen = await withContext(prisma, { tenantId: A, userId: other }, (tx) =>
      tx.notification.count(),
    );
    expect(seen).toBe(0);
  });
});

describe('transaction options', () => {
  it('stops a transaction at the timeout it was given', async () => {
    const slow = (timeout: number) =>
      withContext(
        prisma,
        {},
        async (tx) => {
          await new Promise((r) => setTimeout(r, 400));
          return tx.tenant.count();
        },
        { timeout },
      );
    await expect(slow(100)).rejects.toMatchObject({ code: 'P2028' });
    expect(await slow(5_000)).toBe(0);
  });
});
