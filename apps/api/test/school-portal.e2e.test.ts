import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, company, get, send, useApp } from './harness.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );

async function setup() {
  const c = await company('2026-01-01');
  const post = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const tax = await post('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'ضريبة 15',
    nameEn: 'VAT 15',
    rate: '15',
    category: 'S',
  });
  const family = (code: string, child: string, groupId: string) => async () => {
    const payer = await post('/v1/sales/customers', { code, nameAr: `ولي ${code}`, nameEn: code });
    const student = await post('/v1/school/students', { name: child, customerId: payer });
    const enrollment = await post('/v1/school/enrollments', {
      groupId,
      studentId: student,
      count: 2,
      frequencyMonths: 1,
      taxCodeId: tax,
    });
    return { payer, student, enrollment };
  };
  const group = (name: string) =>
    post('/v1/school/groups', { branchId: c.branch, name, fee: '1000', startsOn: day(-30) });
  const link = async (payer: string) =>
    (await send(c.s, 'post', `/v1/school/guardians/${payer}/portal`, {}).expect(201)).body
      .token as string;
  const open = (token: string) =>
    request(app.getHttpServer()).get('/v1/public/guardian-portal').set('x-guardian-token', token);
  const write = (token: string, body: string) =>
    request(app.getHttpServer())
      .post('/v1/public/guardian-portal/messages')
      .set('x-guardian-token', token)
      .send({ body });
  return { c, post, group, family, link, open, write };
}

describe("a guardian's page", () => {
  it('shows their own children and messages only, and stops with the link', async () => {
    const x = await setup();
    const a = await x.group('أ');
    const b = await x.group('ب');
    const one = await x.family('P1', 'أحمد', a)();
    const two = await x.family('P2', 'سارة', b)();
    const say = (body: object) => send(x.c.s, 'post', '/v1/school/messages', body).expect(201);
    await say({ body: 'للجميع' });
    await say({ groupId: a, body: 'لفصل أ' });
    await say({ groupId: b, body: 'لفصل ب' });
    await say({ customerId: two.payer, body: 'خاص بالثاني' });
    await send(x.c.s, 'post', '/v1/school/messages', {
      groupId: a,
      customerId: one.payer,
      body: 'x',
    }).expect(400);

    const token = await x.link(one.payer);
    const page = (await x.open(token).expect(200)).body;
    expect(page.places).toHaveLength(1);
    expect(page.places[0]).toMatchObject({ student: 'أحمد', group: 'أ', kind: 'class' });
    expect(page.places[0].installments).toHaveLength(2);
    expect(page.messages.map((m: { body: string }) => m.body).sort()).toEqual(['لفصل أ', 'للجميع']);
    expect(JSON.stringify(page)).not.toContain('سارة');

    await x.open('x'.repeat(43)).expect(404);
    const newer = await x.link(one.payer);
    await x.open(token).expect(404);
    await x.open(newer).expect(200);
    await send(x.c.s, 'delete', `/v1/school/guardians/${one.payer}/portal`).expect(200);
    await x.open(newer).expect(404);
  });

  it('takes a few messages from the guardian until the desk reads them', async () => {
    const x = await setup();
    const g = await x.group('أ');
    const one = await x.family('P1', 'أحمد', g)();
    const token = await x.link(one.payer);
    for (let i = 0; i < 5; i++) await x.write(token, `رسالة ${i}`).expect(201);
    const inbox = (await get(x.c.s, '/v1/school/messages').expect(200)).body;
    expect(inbox.unread).toBe(5);
    expect(inbox.messages[0]).toMatchObject({ direction: 'in', guardian: 'ولي P1', read: false });
    await send(x.c.s, 'post', `/v1/school/messages/${inbox.messages[0].id}/read`, {}).expect(200);
    expect((await get(x.c.s, '/v1/school/messages').expect(200)).body.unread).toBe(4);
    const other = await company('2026-01-01');
    await send(other.s, 'post', `/v1/school/messages/${inbox.messages[1].id}/read`, {}).expect(404);
    await send(other.s, 'post', `/v1/school/guardians/${one.payer}/portal`, {}).expect(404);
  });
});
