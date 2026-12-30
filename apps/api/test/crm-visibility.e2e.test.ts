import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { company, db, get, member, send, useApp } from './harness.js';

useApp();

describe('own opportunities and projects', () => {
  it('without view_all shows only what is one’s own', async () => {
    const c = await company();
    const rep = await member(c, 'rep@crm.example.com', [
      'crm.leads.view',
      'crm.leads.manage',
      'projects.projects.view',
      'projects.tasks.manage',
    ]);
    const lead = async (s: typeof rep, title: string) =>
      (await send(s, 'post', '/v1/crm/leads', { title, expectedValue: '100' }).expect(201)).body
        .id as string;
    const theirs = await lead(c.s, 'فرصة المدير');
    const mine = await lead(rep, 'فرصتي');
    const titles = async (s: typeof rep) =>
      (await get(s, '/v1/crm/leads').expect(200)).body.rows.map((r: { title: string }) => r.title);
    expect(await titles(rep)).toEqual(['فرصتي']);
    expect(await titles(c.s)).toHaveLength(2);
    await get(rep, `/v1/crm/leads/${theirs}`).expect(404);
    await send(rep, 'patch', `/v1/crm/leads/${theirs}`, { title: 'x' }).expect(404);
    await send(rep, 'post', `/v1/crm/leads/${theirs}/close`, { status: 'won' }).expect(404);
    await send(rep, 'post', `/v1/crm/leads/${mine}/close`, { status: 'won' }).expect(200);
    await send(c.s, 'post', `/v1/crm/leads/${theirs}/close`, {
      status: 'lost',
      reason: 'السعر',
    }).expect(200);

    const report = '/v1/crm/reports/win-rate?from=2020-01-01&to=2099-01-01';
    expect((await get(c.s, report).expect(200)).body.total).toMatchObject({
      won: 1,
      lost: 1,
      rate: 50,
      wonValue: '100',
    });
    expect((await get(rep, report).expect(200)).body.total).toMatchObject({
      won: 1,
      lost: 0,
      rate: 100,
    });

    const project = async (name: string) =>
      (await send(c.s, 'post', '/v1/projects', { name }).expect(201)).body.id as string;
    const hidden = await project('خفي');
    const shared = await project('مشترك');
    expect((await get(rep, '/v1/projects').expect(200)).body).toEqual([]);
    await get(rep, `/v1/projects/${hidden}`).expect(404);
    await get(rep, `/v1/projects/${hidden}/tasks`).expect(404);
    await send(rep, 'post', `/v1/projects/${hidden}/tasks`, { title: 'x' }).expect(404);
    const me = (await get(rep, '/v1/me').expect(200)).body.user.id;
    await send(c.s, 'post', `/v1/projects/${shared}/tasks`, {
      title: 'مهمة',
      assigneeId: me,
    }).expect(201);
    expect((await get(rep, '/v1/projects').expect(200)).body).toMatchObject([{ id: shared }]);
  });

  it('the migration gives view_all to every role that viewed', async () => {
    const c = await company();
    await member(c, 'old@crm.example.com', ['crm.leads.view', 'projects.projects.view']);
    const admin = new pg.Client({ connectionString: db.migratorUrl });
    await admin.connect();
    const { readFile } = await import('node:fs/promises');
    const sql = await readFile(
      new URL(
        '../../../packages/db/prisma/migrations/20261229020000_crm_view_all/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );
    await admin.query(sql);
    await admin.query('ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY');
    await admin.query('ALTER TABLE roles NO FORCE ROW LEVEL SECURITY');
    const rows = await admin.query(
      `SELECT p.permission_key FROM role_permissions p JOIN roles r ON r.id = p.role_id
        WHERE p.permission_key IN ('crm.leads.view_all', 'projects.projects.view_all')
          AND p.tenant_id = $1
          AND r.key NOT LIKE 'std\\_%'`,
      [c.o.companyId],
    );
    await admin.query('ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY');
    await admin.query('ALTER TABLE roles FORCE ROW LEVEL SECURITY');
    await admin.end();
    // The auditor made with the company and the role above, both keys each (ready roles aside).
    expect(rows.rows).toHaveLength(4);
  });

  it('imports opportunities, checking stage and owner', async () => {
    const c = await company();
    const values = {
      title: 'توريد',
      phone: '0500000000',
      source: 'معرض',
      expectedValue: '1500',
      expectedClose: '2027-03-01',
    };
    const body = (dryRun: boolean, extra: object = {}) => ({
      dryRun,
      rows: [{ row: 2, values: { ...values, ...extra } }],
    });
    const bad = await send(
      c.s,
      'post',
      '/v1/imports/leads',
      body(true, { stage: 'لا توجد', owner: 'x@y.z' }),
    ).expect(200);
    expect(bad.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'owner',
      'stage',
    ]);
    await send(c.s, 'post', '/v1/imports/leads', body(false, { stage: 'مؤهل' })).expect(200);
    expect((await get(c.s, '/v1/crm/leads').expect(200)).body.rows).toMatchObject([
      { title: 'توريد', source: 'exhibition', expectedValue: '1500' },
    ]);
    const again = await send(c.s, 'post', '/v1/imports/leads', body(true)).expect(200);
    expect(again.body.errors).toMatchObject([{ code: 'ALREADY_EXISTS' }]);
  });
});
