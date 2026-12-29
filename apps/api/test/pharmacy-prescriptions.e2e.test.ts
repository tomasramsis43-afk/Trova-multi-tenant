/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  company,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** The company's day, not UTC's: the two differ for three hours each night in Riyadh. */
const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );
const BASE = '/v1/pharmacy/prescriptions';

async function setup() {
  const c = await company('2026-01-01');
  const post = (path: string, body: object = {}, s: Sess = c.s) => send(s, 'post', path, body);
  const made = async (path: string, body: object) =>
    (await post(path, body).expect(201)).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await made('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'ضريبة 15',
    nameEn: 'VAT 15',
    rate: '15',
    category: 'S',
  });
  /** A medicine in batches, with its ingredient. */
  const med = async (sku: string, ingredient: string) => {
    const id = await made('/v1/inventory/items', {
      sku: sku.replace(' ', '-'),
      nameAr: sku,
      nameEn: sku,
      baseUnit: 'box',
      tracking: 'batch',
      salePriceGross: '115',
      saleTaxCodeId: tax,
    });
    await send(c.s, 'put', `/v1/pharmacy/drugs/${id}`, { ingredient }).expect(200);
    return id;
  };
  const brand = await med('Amoxil 500', 'Amoxicillin');
  const generic = await med('E-Mox 500', 'amoxicillin');
  const pain = await med('Panadol', 'Paracetamol');
  const draft = await made('/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: day(0),
    offsetAccountId: c.pick('expense'),
    lines: [brand, generic, pain].flatMap((itemId) => [
      { itemId, qty: '2', unitCost: '50', lotCode: 'SOON', expiryDate: day(20) },
      { itemId, qty: '10', unitCost: '50', lotCode: 'LATE', expiryDate: day(300) },
      { itemId, qty: '9', unitCost: '50', lotCode: 'DEAD', expiryDate: day(-3) },
    ]),
  });
  await post(`/v1/inventory/adjustments/${draft}/post`).expect(200);
  const dept = await made('/v1/clinic/departments', { name: 'GP', branchId: c.branch });
  const doctor = await made('/v1/clinic/doctors', { name: 'Dr Rx', departmentId: dept });

  /** A patient here and now, and a save of their visit. */
  const visit = async (patient: object = {}) => {
    const patientId = await made('/v1/clinic/patients', { name: 'Sara Secret', ...patient });
    const appointmentId = await made('/v1/clinic/appointments', {
      patientId,
      doctorId: doctor,
      date: day(0),
    });
    const url = `/v1/clinic/appointments/${appointmentId}/visit`;
    const read = async () => (await get(c.s, url).expect(200)).body;
    const save = async (lines: object[], extra: object = {}, s: Sess = c.s) =>
      send(s, 'put', url, {
        updatedAt: (await read()).visit?.updatedAt ?? null,
        diagnosis: 'TOPSECRET diagnosis',
        complaint: 'TOPSECRET complaint',
        notes: 'TOPSECRET notes',
        weight: 70,
        lines,
        ...extra,
      });
    return { patientId, appointmentId, url, read, save };
  };
  const list = async (query = '', s: Sess = c.s) =>
    (await get(s, `${BASE}?from=${day(-6)}&to=${day(0)}${query}`).expect(200)).body as any[];
  const visitId = async () => (await list('&state=all'))[0]!.visitId as string;
  const detail = async (id: string, s: Sess = c.s) =>
    (await get(s, `${BASE}/${id}?warehouseId=${c.wh}`).expect(200)).body;
  const quote = (id: string, lines: object[], insured = false, s: Sess = c.s) =>
    post(`${BASE}/${id}/quote`, { warehouseId: c.wh, insured, lines }, s);
  /** Quotes, then sends back exactly what was shown. */
  const dispense = async (
    id: string,
    lines: object[],
    { insured = false, requestId = randomUUID(), s = c.s } = {},
  ) => {
    const q = await quote(id, lines, insured, s);
    if (q.status !== 200) return q;
    return post(
      `${BASE}/${id}/dispense`,
      {
        warehouseId: c.wh,
        insured,
        lines,
        requestId,
        accountId: c.acc['1101'],
        total: q.body.total,
        patientShare: q.body.patientShare,
        picked: q.body.lines.map((l: any) => ({
          itemId: l.itemId,
          qty: l.qty,
          ...(l.lotCode ? { lotCode: l.lotCode } : {}),
        })),
      },
      s,
    );
  };
  /** A full credit note: the invoice stops counting. */
  const cancel = async (invoiceId: string) => {
    const lines = (await get(c.s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body.lines;
    const note = await made('/v1/sales/credit-notes', {
      invoiceId,
      date: day(0),
      reason: 'returned',
      lines: lines.map((l: any) => ({ invoiceLineNo: l.lineNo, qty: l.qty })),
    });
    await post(`/v1/sales/credit-notes/${note}/post`).expect(200);
  };
  const stock = async (itemId: string) => {
    const rows = (await get(c.s, '/v1/pharmacy/drugs').expect(200)).body as any[];
    return Number(rows.find((r) => r.itemId === itemId)!.qty);
  };
  return {
    c,
    post,
    made,
    med,
    brand,
    generic,
    pain,
    visit,
    list,
    visitId,
    detail,
    quote,
    dispense,
    cancel,
    stock,
  };
}

const ids = (r: { body: { lines: string[] } }) => r.body.lines;

describe('prescription lines', () => {
  it('keep their ids, and a dispensed one is locked until its sale is cancelled', async () => {
    const h = await setup();
    const v = await h.visit();
    const first = await v.save([
      { drug: 'Amoxil 500', itemId: h.brand, qty: '4', note: 'after food' },
      { drug: 'Vitamin C' },
    ]);
    expect(first.status).toBe(200);
    const [a, b] = ids(first) as [string, string];
    const lineA = { id: a, drug: 'Amoxil 500', itemId: h.brand, qty: '4', note: 'after food' };
    // Reordered and resent: the same ids, in the order sent.
    const swapped = await v.save([{ id: b, drug: 'Vitamin C' }, lineA]);
    expect(ids(swapped)).toEqual([b, a]);
    expect((await v.read()).visit.lines.map((l: any) => [l.id, l.qty, l.itemName])).toEqual([
      [b, null, null],
      [a, '4', 'Amoxil 500'],
    ]);
    expect((await v.save([{ id: randomUUID(), drug: 'x' }])).body.code).toBe('RX_LINE_NOT_FOUND');
    expect((await v.save([{ drug: 'x', itemId: randomUUID() }])).body.code).toBe('ITEM_NOT_FOUND');

    const id = await h.visitId();
    const sold = await h.dispense(id, [{ lineId: a, itemId: h.brand, qty: '1' }]);
    expect(sold.status).toBe(201);
    expect((await v.read()).visit.lines[1]).toMatchObject({
      state: 'partial',
      dispensed: '1',
      remaining: '3',
    });
    // Unchanged is fine; anything else is refused.
    expect((await v.save([lineA, { id: b, drug: 'Vitamin C', dose: '1' }])).status).toBe(200);
    for (const lines of [
      [{ ...lineA, note: 'before food' }],
      [{ ...lineA, qty: '5' }],
      [{ drug: 'Vitamin C' }],
    ]) {
      const r = await v.save(lines);
      expect([r.status, r.body.code]).toEqual([409, 'RX_LINE_DISPENSED']);
    }
    expect((await v.read()).visit.lines).toHaveLength(2);

    await h.cancel(sold.body.invoiceId);
    expect((await v.read()).visit.lines[0]).toMatchObject({ state: 'none', remaining: '4' });
    // Changed now: the old line is retired, so the cancelled sale still points at what it was.
    const changed = await v.save([{ ...lineA, qty: '2' }]);
    expect(changed.status).toBe(200);
    expect(ids(changed)[0]).not.toBe(a);
    const detail = await h.detail(id);
    expect(detail.lines.map((l: any) => l.qty)).toEqual(['2']);
    expect(detail.dispenses).toMatchObject([{ live: false, items: [{ name: 'Amoxil 500' }] }]);
    expect((await v.save([])).status).toBe(200);
    expect(await h.list('&state=all')).toEqual([]);
  });

  it('warn of an allergy by ingredient and family, at the doctor and at the counter', async () => {
    const h = await setup();
    const v = await h.visit({ allergies: 'بنسلين' });
    const warned = await v.save([{ drug: 'Panadol' }, { drug: 'the usual', itemId: h.brand }]);
    expect(warned.status).toBe(409);
    expect(warned.body).toMatchObject({
      code: 'ALLERGY_WARNING',
      line: 1,
      drug: 'the usual',
      allergies: 'بنسلين',
    });
    expect((await v.save([{ drug: 'Cefalexin' }])).body.code).toBe('ALLERGY_WARNING');
    const saved = await v.save([
      { drug: 'the usual', itemId: h.brand, qty: '1', allergyAck: true },
      { drug: 'Panadol' },
    ]);
    expect(saved.status).toBe(200);
    const [a, b] = ids(saved) as [string, string];
    const id = await h.visitId();
    const seen = await h.detail(id);
    expect(seen.patient.allergies).toBe('بنسلين');
    expect(seen.lines.map((l: any) => l.allergyHit)).toEqual([true, false]);
    // The doctor's word does not stand for the pharmacist's.
    const asked = { lineId: a, itemId: h.brand, qty: '1' };
    expect((await h.quote(id, [asked]).expect(409)).body).toMatchObject({
      code: 'ALLERGY_WARNING',
      lineId: a,
    });
    // A free line: what is actually handed is checked.
    expect(
      (await h.quote(id, [{ lineId: b, itemId: h.generic, qty: '1' }]).expect(409)).body.code,
    ).toBe('ALLERGY_WARNING');
    expect((await h.dispense(id, [{ ...asked, allergyAck: true }])).status).toBe(201);
  });

  it('search the medicines with what the branch holds, only with the pharmacy app', async () => {
    const h = await setup();
    const v = await h.visit();
    const url = `/v1/clinic/drugs?q=amoxic&appointmentId=${v.appointmentId}`;
    const found = (await get(h.c.s, url).expect(200)).body;
    expect(found.map((d: any) => [d.name, Number(d.qty)])).toEqual([
      ['Amoxil 500', 21],
      ['E-Mox 500', 21],
    ]);
    const viewer = await member(h.c, 'view@example.com', ['clinic.records.view']);
    await get(viewer, url).expect(403);
    await send(h.c.s, 'put', '/v1/subscription/modules', {
      modules: ['clinic', 'sales', 'accounting', 'inventory'],
    }).expect(200);
    expect((await get(h.c.s, url).expect(200)).body).toEqual([]);
    expect((await get(h.c.s, `${BASE}?from=${day(0)}&to=${day(0)}`).expect(403)).body.code).toBe(
      'MODULE_DISABLED',
    );
  });
});

describe('dispensing a prescription', () => {
  async function prescribed(qty = '6') {
    const h = await setup();
    const v = await h.visit({ phone: '0500000001' });
    const saved = await v.save([
      { drug: 'Amoxil 500', itemId: h.brand, qty },
      { drug: 'something for pain' },
    ]);
    const [a, b] = ids(saved) as [string, string];
    return { h, v, a, b, id: await h.visitId() };
  }

  it('sells for cash part by part, from the batch that expires first', async () => {
    const { h, a, b, id } = await prescribed();
    const q = (await h.quote(id, [{ lineId: a, itemId: h.brand, qty: '3' }]).expect(200)).body;
    expect(q.lines.map((l: any) => [l.lotCode, l.qty])).toEqual([
      ['SOON', '2'],
      ['LATE', '1'],
    ]);
    expect([q.total, q.patientShare, q.insurerShare]).toEqual(['345', '345', '0']);
    const sold = await h.dispense(id, [{ lineId: a, itemId: h.brand, qty: '3' }]);
    expect(sold.status).toBe(201);
    expect(await h.stock(h.brand)).toBe(18);
    const invoice = (await get(h.c.s, `/v1/sales/invoices/${sold.body.invoiceId}`).expect(200))
      .body;
    expect(invoice.memo).toBe('P-00001');
    expect(JSON.stringify(invoice)).not.toContain('Sara');
    // Correcting it would leave the prescription saying something else was handed over.
    const corrected = await h.post(`/v1/sales/invoices/${sold.body.invoiceId}/correct`, {
      date: day(0),
      reason: 'سعر',
    });
    expect(corrected.body.code).toBe('INVOICE_FROM_DOCUMENT');
    const receipts = (await get(h.c.s, '/v1/sales/receipts').expect(200)).body;
    const list = Array.isArray(receipts) ? receipts : receipts.rows;
    expect(Number(list[0].amount)).toBe(345);
    expect((await h.list()).map((r) => r.state)).toEqual(['partial']);

    expect(
      (await h.quote(id, [{ lineId: a, itemId: h.brand, qty: '4' }]).expect(409)).body.code,
    ).toBe('RX_QTY_EXCEEDED');
    // Two lines may be given the same medicine: one bill line, two records.
    const rest = await h.dispense(id, [
      { lineId: a, itemId: h.brand, qty: '3' },
      { lineId: b, itemId: h.brand, qty: '1' },
    ]);
    expect(rest.status).toBe(201);
    expect((await h.detail(id)).lines.map((l: any) => [l.state, l.dispensed])).toEqual([
      ['done', '6'],
      ['done', '1'],
    ]);
    for (const lineId of [a, b]) {
      expect(
        (await h.quote(id, [{ lineId, itemId: h.brand, qty: '1' }]).expect(409)).body.code,
      ).toBe('RX_LINE_DISPENSED');
    }
    expect(await h.list()).toEqual([]);
    expect((await h.list('&state=done')).map((r) => r.visitId)).toEqual([id]);
  });

  it('sells once for two counters at once, and once for the same request', async () => {
    const { h, a, id } = await prescribed('2');
    const lines = [{ lineId: a, itemId: h.brand, qty: '2' }];
    const both = await Promise.all([h.dispense(id, lines), h.dispense(id, lines)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await h.stock(h.brand)).toBe(19);
    const won = both.find((r) => r.status === 201)!;
    await h.cancel(won.body.invoiceId);

    const requestId = randomUUID();
    const body = {
      warehouseId: h.c.wh,
      insured: false,
      lines,
      requestId,
      accountId: h.c.acc['1101'],
      total: '230',
      patientShare: '230',
      picked: (await h.quote(id, lines).expect(200)).body.lines.map((l: any) => ({
        itemId: l.itemId,
        qty: l.qty,
        lotCode: l.lotCode,
      })),
    };
    const send1 = () => h.post(`${BASE}/${id}/dispense`, body);
    const two = await Promise.all([send1(), send1()]);
    expect(two.map((r) => r.status)).toEqual([201, 201]);
    expect(two[0]!.body.invoiceId).toBe(two[1]!.body.invoiceId);
    expect(two.map((r) => Boolean(r.body.replayed)).sort()).toEqual([false, true]);
    // A share other than the one shown.
    const other = await h.post(`${BASE}/${id}/dispense`, { ...body, requestId: randomUUID() });
    expect(other.body.code).toBe('RX_LINE_DISPENSED');
  });

  it('takes a substitute of the same ingredient only', async () => {
    const { h, a, b, id } = await prescribed();
    const line = (await h.detail(id)).lines[0];
    expect(line.options.map((o: any) => [o.name, Number(o.qty)])).toEqual([
      ['Amoxil 500', 12],
      ['E-Mox 500', 12],
    ]);
    expect(
      (await h.quote(id, [{ lineId: a, itemId: h.pain, qty: '1' }]).expect(409)).body.code,
    ).toBe('RX_SUBSTITUTE');
    expect((await h.dispense(id, [{ lineId: a, itemId: h.generic, qty: '1' }])).status).toBe(201);
    const found = (await get(h.c.s, `${BASE}/items?warehouseId=${h.c.wh}&q=Pana`).expect(200)).body;
    expect(found.map((i: any) => i.itemId)).toEqual([h.pain]);
    expect((await h.dispense(id, [{ lineId: b, itemId: h.pain, qty: '1' }])).status).toBe(201);
    // More than the batches in date hold.
    expect(
      (await h.quote(id, [{ lineId: a, itemId: h.generic, qty: '5' }]).expect(200)).body.total,
    ).toBe('575');
  });

  it('splits an insured sale by the patient policy and files the claim', async () => {
    const h = await setup();
    const insurer = await h.made('/v1/pharmacy/insurers', { name: 'Care', copayPercent: 50 });
    const v = await h.visit({
      insurerId: insurer,
      memberNo: 'M-9',
      copayPercent: 20,
      policyExpiry: day(30),
    });
    const saved = await v.save([{ drug: 'Amoxil 500', itemId: h.brand, qty: '4' }]);
    const [a] = ids(saved) as [string];
    const id = await h.visitId();
    expect((await h.detail(id)).policy).toEqual({
      insurer: 'Care',
      copayPercent: 20,
      valid: true,
      expired: false,
    });
    const lines = [{ lineId: a, itemId: h.brand, qty: '2' }];
    const q = (await h.quote(id, lines, true).expect(200)).body;
    expect([q.total, q.patientShare, q.insurerShare]).toEqual(['230', '46.00', '184']);
    expect((await h.dispense(id, lines, { insured: true })).status).toBe(201);
    const claims = (
      await get(h.c.s, `/v1/pharmacy/claims?from=${day(-1)}&to=${day(1)}`).expect(200)
    ).body;
    expect(claims).toMatchObject([
      { patient: 'Sara Secret', memberNo: 'M-9', patientShare: '46', status: 'open' },
    ]);
    expect(Number(claims[0].owed)).toBe(184);

    await send(h.c.s, 'patch', `/v1/clinic/patients/${v.patientId}`, {
      policyExpiry: day(-1),
    }).expect(200);
    expect((await h.detail(id)).policy).toMatchObject({ valid: false, expired: true });
    expect((await h.quote(id, lines, true).expect(409)).body.code).toBe('POLICY_EXPIRED');
    await send(h.c.s, 'patch', `/v1/clinic/patients/${v.patientId}`, { insurerId: null }).expect(
      200,
    );
    expect((await h.detail(id)).policy).toBeNull();
    expect((await h.quote(id, lines, true).expect(409)).body.code).toBe('NO_POLICY');
  });

  it('never tells the pharmacy the diagnosis, and logs ids only', async () => {
    const { h, a, id } = await prescribed();
    await h.dispense(id, [{ lineId: a, itemId: h.brand, qty: '1' }]);
    const detail = await h.detail(id);
    for (const body of [detail, await h.list('&state=all')]) {
      expect(JSON.stringify(body)).not.toMatch(/TOPSECRET|diagnosis|complaint|notes/i);
    }
    expect(detail.patient).toMatchObject({ name: 'Sara Secret', weight: 70 });
    expect((await h.list('&q=0500000001')).length).toBe(1);
    expect((await h.list('&q=nobody')).length).toBe(0);
    const audit = (await get(h.c.s, '/v1/audit-log?limit=100').expect(200)).body;
    const rows = audit.items.filter((r: any) => r.action.startsWith('pharmacy.prescription'));
    expect(rows.map((r: any) => r.action)).toContain('pharmacy.prescription.dispense');
    expect(JSON.stringify(rows)).not.toMatch(/Sara|Amoxil|TOPSECRET/);
    expect((await get(h.c.s, `${BASE}?from=${day(-100)}&to=${day(0)}`).expect(400)).body.code).toBe(
      'DATE_RANGE',
    );
  });

  it('is closed without the permission, to other branches and to other companies', async () => {
    const { h, a, id } = await prescribed();
    const lines = [{ lineId: a, itemId: h.brand, qty: '1' }];
    const without = await member(h.c, 'no-rx@example.com', [
      'pharmacy.drugs.view',
      'pharmacy.insurance.sell',
    ]);
    await get(without, `${BASE}?from=${day(0)}&to=${day(0)}`).expect(403);
    await get(without, `${BASE}/${id}`).expect(403);
    await h.quote(id, lines, false, without).expect(403);

    const branch = await h.made('/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' });
    const far = await branchPharmacist(h.c, branch);
    expect(await h.list('&state=all', far)).toEqual([]);
    await get(far, `${BASE}/${id}`).expect(404);
    await h.quote(id, lines, false, far).expect(404);
    const near = await branchPharmacist(h.c, h.c.branch);
    expect(await h.list('', near)).toHaveLength(1);
    expect((await h.dispense(id, lines, { s: near })).status).toBe(201);

    const other = await setup();
    expect(await other.list('&state=all')).toEqual([]);
    await get(other.c.s, `${BASE}/${id}`).expect(404);
    await other.quote(id, lines).expect(404);
  });

  it('refuses a cancelled appointment', async () => {
    const { h, v, a, id } = await prescribed();
    await send(h.c.s, 'post', `/v1/clinic/appointments/${v.appointmentId}/status`, {
      status: 'cancelled',
    }).expect(200);
    expect(
      (await h.quote(id, [{ lineId: a, itemId: h.brand, qty: '1' }]).expect(409)).body.code,
    ).toBe('APPOINTMENT_CLOSED');
    expect(await h.list('&state=all')).toEqual([]);
  });
});

/** A ready pharmacist of one branch only. */
async function branchPharmacist(c: Co, branchId: string): Promise<Sess> {
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { id: string; key: string }[];
  const email = `ph-${randomUUID().slice(0, 8)}@example.com`;
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId: roles.find((r) => r.key === 'std_pharmacist')!.id,
    scopeType: 'branch',
    scopeId: branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}
