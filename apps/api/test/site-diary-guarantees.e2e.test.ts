import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';

useApp();

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000',
  'hex',
).toString('base64');

async function setup() {
  const c = await company();
  const projectId = (
    await send(c.s, 'post', '/v1/projects', { code: 'S1', name: 'برج' }).expect(201)
  ).body.id as string;
  const log = (patch: Record<string, unknown> = {}) => ({
    date: '2026-01-05',
    work: 'صب القواعد',
    lines: [
      { kind: 'labour', name: 'نجار', count: 4, hours: '8' },
      { kind: 'equipment', name: 'خلاطة', count: 1 },
    ],
    ...patch,
  });
  const guarantee = (patch: Record<string, unknown> = {}) => ({
    projectId,
    type: 'performance',
    bank: 'البنك الأهلي',
    number: 'LG-1',
    beneficiary: 'المالك',
    amount: '5000',
    issueDate: '2026-01-01',
    expiryDate: '2026-02-01',
    ...patch,
  });
  return { ...c, projectId, log, guarantee };
}

describe('site diary', () => {
  it('keeps one entry a day, with its labour, equipment and photos', async () => {
    const c = await setup();
    const base = `/v1/projects/${c.projectId}/diary`;
    expect((await send(c.s, 'post', base, c.log({ work: null, lines: [] }))).body.code).toBe(
      'SITE_LOG_EMPTY',
    );
    expect((await send(c.s, 'post', base, c.log({ date: '2999-01-01' }))).body.code).toBe(
      'DATE_IN_FUTURE',
    );
    const id = (await send(c.s, 'post', base, c.log()).expect(201)).body.id as string;
    expect((await send(c.s, 'post', base, c.log())).body.code).toBe('SITE_LOG_EXISTS');
    await send(c.s, 'put', `${base}/${id}`, c.log({ weather: 'حار' })).expect(200);
    const rows = (await get(c.s, `${base}?month=2026-01`).expect(200)).body;
    expect(rows).toMatchObject([
      {
        date: '2026-01-05',
        weather: 'حار',
        lines: [
          { kind: 'labour', name: 'نجار', count: 4, hours: '8' },
          { kind: 'equipment', name: 'خلاطة', count: 1, hours: null },
        ],
      },
    ]);
    expect((await get(c.s, `${base}?month=2026-02`).expect(200)).body).toEqual([]);

    const files = `/v1/attachments/site-logs/${id}`;
    await send(c.s, 'post', files, { fileName: 'a.png', data: PNG }).expect(201);
    expect((await get(c.s, files).expect(200)).body).toHaveLength(1);
    // A project with a diary is not thrown away.
    expect((await send(c.s, 'delete', `/v1/projects/${c.projectId}`)).body.code).toBe(
      'PROJECT_IN_USE',
    );
    await send(c.s, 'delete', `${base}/${id}`).expect(200);
    await get(c.s, files).expect(404);
    await send(c.s, 'delete', `/v1/projects/${c.projectId}`).expect(204);
  });

  it('is closed to another company', async () => {
    const c = await setup();
    const base = `/v1/projects/${c.projectId}/diary`;
    const id = (await send(c.s, 'post', base, c.log()).expect(201)).body.id as string;
    const other = await company();
    await get(other.s, base).expect(404);
    await get(other.s, `/v1/attachments/site-logs/${id}`).expect(404);
    await send(other.s, 'delete', `${base}/${id}`).expect(404);
  });
});

describe('letters of guarantee', () => {
  it('follows each one until it is released, and flags what is running out', async () => {
    const c = await setup();
    const base = '/v1/projects/guarantees';
    expect(
      (await send(c.s, 'post', base, c.guarantee({ expiryDate: '2025-12-01' }))).body.code,
    ).toBe('EXPIRY_BEFORE_ISSUE');
    const id = (await send(c.s, 'post', base, c.guarantee()).expect(201)).body.id as string;
    expect((await send(c.s, 'post', base, c.guarantee())).body.code).toBe('GUARANTEE_EXISTS');

    let list = (await get(c.s, base).expect(200)).body;
    expect(list).toMatchObject({ outstanding: '5000', expired: 1, expiring: 0 });
    expect(list.items[0]).toMatchObject({ warning: 'expired', project: { code: 'S1' } });
    // Extended by the bank.
    await send(c.s, 'put', `${base}/${id}`, c.guarantee({ expiryDate: '2999-01-01' })).expect(200);
    list = (await get(c.s, base).expect(200)).body;
    expect(list).toMatchObject({ expired: 0 });
    expect(list.items[0].warning).toBeNull();

    // A finished project can still be named on a letter.
    await send(c.s, 'post', `/v1/projects/${c.projectId}/status`, { status: 'done' }).expect(200);
    expect((await get(c.s, '/v1/projects/options').expect(200)).body).toEqual([]);
    expect((await get(c.s, '/v1/projects/options?closed=true').expect(200)).body).toHaveLength(1);
    expect((await send(c.s, 'delete', `/v1/projects/${c.projectId}`)).body.code).toBe(
      'PROJECT_IN_USE',
    );
    expect(
      (await send(c.s, 'post', `${base}/${id}/status`, { status: 'released', date: '2025-01-01' }))
        .body.code,
    ).toBe('CLOSED_BEFORE_ISSUE');
    await send(c.s, 'post', `${base}/${id}/status`, { status: 'released' }).expect(200);
    expect((await send(c.s, 'put', `${base}/${id}`, c.guarantee())).body.code).toBe(
      'GUARANTEE_CLOSED',
    );
    expect((await send(c.s, 'delete', `${base}/${id}`)).body.code).toBe('GUARANTEE_CLOSED');
    expect((await get(c.s, base).expect(200)).body.outstanding).toBe('0');
    await send(c.s, 'post', `${base}/${id}/status`, { status: 'active' }).expect(200);
    await send(c.s, 'delete', `${base}/${id}`).expect(200);

    const other = await company();
    expect((await get(other.s, base).expect(200)).body.items).toEqual([]);
  });
});
