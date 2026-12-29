import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { localParts } from '../src/clinic/doses.js';
import { company, get, join, send, useApp, type Sess } from './harness.js';

useApp();

// The clinic's own day: UTC is still yesterday for three hours after midnight in Riyadh.
const DAY = localParts(new Date(), 'Asia/Riyadh').date;
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

interface Bill {
  contract: boolean;
  covered: string;
  uncovered: string;
  uncoveredCount: number;
  share: string;
  patient: string;
  billed: string;
  approval: { missing: number; exceeded: unknown; emergency: boolean };
}

/** A clinic with books, one insurer at 20% and an insured patient. */
async function insured() {
  const c = await company('2026-01-01');
  const made = async (path: string, body: object, s: Sess = c.s) =>
    (await send(s, 'post', path, body).expect(201)).body.id as string;
  const dept = await made('/v1/clinic/departments', { name: 'Internal', branchId: c.branch });
  const doctor = await made('/v1/clinic/doctors', {
    name: 'Dr. Test',
    departmentId: dept,
    fee: '200',
  });
  const tax = await made('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = await made('/v1/inventory/items', {
    sku: 'VISIT',
    nameAr: 'كشف',
    nameEn: 'Visit',
    baseUnit: 'pcs',
    isStocked: false,
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(c.s, 'put', '/v1/clinic/billing-settings', {
    serviceItemId: item,
    taxCodeId: tax,
  }).expect(200);
  const insurer = await made('/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
  const test = (name: string, kind: string, price: string) =>
    made('/v1/clinic/tests', { name, kind, price });
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  const as = (key: string) =>
    join(c.s, `${key}-${randomUUID()}@example.com`, roles.find((r) => r.key === key)!.id);
  const rates = (list: Record<string, object>, of = insurer) =>
    send(c.s, 'put', `/v1/clinic/insurers/${of}/contract`, {
      rates: Object.entries(list).map(([kind, r]) => ({
        kind,
        discountPercent: '0',
        covered: true,
        copayPercent: null,
        needsApproval: false,
        ...r,
      })),
    });
  const price = (body: object) =>
    send(c.s, 'put', `/v1/clinic/insurers/${insurer}/prices`, {
      price: null,
      covered: true,
      needsApproval: false,
      ...body,
    });
  const patient = async (name: string) => {
    const id = await made('/v1/clinic/patients', { name });
    await send(c.s, 'patch', `/v1/clinic/patients/${id}`, {
      insurerId: insurer,
      memberNo: 'M-1',
    }).expect(200);
    return id;
  };
  const book = async (patientId: string) =>
    made('/v1/clinic/appointments', { patientId, doctorId: doctor, date: DAY });
  const account = c.acc['1101']!;
  const fee = (appt: string, body: object, s: Sess = c.s) =>
    send(s, 'post', `/v1/clinic/appointments/${appt}/fee`, body);
  const feePreview = async (appt: string, amount?: string) =>
    (
      await get(
        c.s,
        `/v1/clinic/appointments/${appt}/fee${amount ? `?amount=${amount}` : ''}`,
      ).expect(200)
    ).body as {
      fee: string;
      resend: boolean;
      policy: { expired: boolean; ended: boolean } | null;
      bill: (Bill & { list: string; notCovered: boolean }) | null;
    };
  const tests = (appt: string, body: object, s: Sess = c.s) =>
    send(s, 'post', `/v1/clinic/appointments/${appt}/tests-fee`, body);
  const testsPreview = async (appt: string, s: Sess = c.s) =>
    (await get(s, `/v1/clinic/appointments/${appt}/tests-fee`).expect(200)).body as {
      total: string;
      count: number;
      insurance: { share: string; bill: Bill } | null;
      refused: string | null;
    };
  const order = (appt: string, testIds: string[]) =>
    send(c.s, 'post', `/v1/clinic/appointments/${appt}/orders`, { testIds }).expect(201);
  const claims = async () =>
    (await get(c.s, '/v1/clinic/claims?from=2026-01-01&to=2099-01-01').expect(200)).body as {
      kind: string;
      amount: string;
      patientShare: string;
      approvalNo: string | null;
      invoiceId: string;
      status: string;
    }[];
  const invoice = async (id: string) =>
    Number((await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body.total);
  const takeBack = async (invoiceId: string) => {
    const note = await made('/v1/sales/credit-notes', {
      invoiceId,
      date: day(1),
      reason: 'x',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`, {}).expect((r) =>
      expect(r.body.code).toBeUndefined(),
    );
  };
  return {
    c,
    made,
    doctor,
    insurer,
    test,
    rates,
    price,
    patient,
    book,
    account,
    fee,
    feePreview,
    tests,
    testsPreview,
    order,
    claims,
    invoice,
    takeBack,
    as,
  };
}

const code = async (req: ReturnType<typeof send>, status = 409) =>
  (await req.expect(status)).body as { code: string; count?: number };

describe('clinic contracts', () => {
  it('prices a visit by the discount, a fixed fee or an exclusion', async () => {
    const h = await insured();
    await h.rates({ visit: { discountPercent: '10' } }).expect(200);
    const appt = await h.book(await h.patient('A'));
    const seen = await h.feePreview(appt);
    expect(seen.bill).toMatchObject({
      contract: true,
      list: '200',
      covered: '180.00',
      share: '36.00',
      patient: '36.00',
      billed: '144.00',
    });
    // Another typed fee, priced again by the server.
    expect((await h.feePreview(appt, '100')).bill).toMatchObject({ billed: '72.00' });
    const body = { amount: '200', insured: true, accountId: h.account };
    // A screen that never saw the contract, and one that saw another price.
    expect((await code(h.fee(appt, { ...body, patientShare: '40' }))).code).toBe('SHARE_CHANGED');
    expect((await code(h.fee(appt, { ...body, patientShare: '36' }))).code).toBe('SHARE_CHANGED');
    expect((await code(h.fee(appt, { ...body, patientShare: '36', billed: '160' }))).code).toBe(
      'SHARE_CHANGED',
    );
    await h.price({ providerId: h.doctor, price: '150' }).expect(200);
    expect((await code(h.fee(appt, { ...body, patientShare: '36', billed: '144' }))).code).toBe(
      'SHARE_CHANGED',
    );
    // The fixed price is a full visit's: a follow-up charged less goes by the kind's discount.
    expect((await h.feePreview(appt, '100')).bill).toMatchObject({ covered: '90.00' });
    const paid = (await h.fee(appt, { ...body, patientShare: '30', billed: '120' }).expect(201))
      .body;
    expect(paid).toMatchObject({ amount: '30', claimed: '120' });
    expect((await h.claims())[0]).toMatchObject({ amount: '120', patientShare: '30' });
    // The insurer's part sent again keeps its amount, whatever the contract says by then.
    await h.takeBack((await h.claims())[0]!.invoiceId);
    await h.rates({ visit: { discountPercent: '90' } }).expect(200);
    expect(await h.feePreview(appt)).toMatchObject({ resend: true, fee: '120', bill: null });
    expect((await h.fee(appt, { amount: '120', insured: true }).expect(201)).body).toMatchObject({
      amount: '0',
      claimed: '120',
    });

    await h.price({ providerId: h.doctor, covered: false }).expect(200);
    const other = await h.book(await h.patient('B'));
    expect((await h.feePreview(other)).bill).toMatchObject({ notCovered: true });
    expect((await code(h.fee(other, body))).code).toBe('NOT_COVERED');
    // Cash is as it always was: the list price.
    expect((await h.fee(other, { amount: '200', accountId: h.account }).expect(201)).body).toEqual(
      expect.objectContaining({ amount: '200', claimed: '0' }),
    );
  });

  it('gives no cover once the contract has ended', async () => {
    const h = await insured();
    await send(h.c.s, 'patch', `/v1/clinic/insurers/${h.insurer}`, {
      contractNo: 'C-9',
      contractFrom: '2020-01-01',
      contractTo: day(-1),
    }).expect(200);
    await send(h.c.s, 'patch', `/v1/clinic/insurers/${h.insurer}`, {
      contractFrom: day(5),
    }).expect(400);
    const appt = await h.book(await h.patient('A'));
    expect((await h.feePreview(appt)).policy).toMatchObject({ ended: true });
    const body = { amount: '200', insured: true, accountId: h.account };
    expect((await code(h.fee(appt, body))).code).toBe('CONTRACT_ENDED');
    await h.order(appt, [await h.test('CBC', 'lab', '100')]);
    expect(await h.testsPreview(appt)).toMatchObject({
      insurance: null,
      refused: 'CONTRACT_ENDED',
    });
    expect((await code(h.tests(appt, { ...body, amount: '20', total: '100' }))).code).toBe(
      'CONTRACT_ENDED',
    );
  });

  it('splits a mixed bill of tests, and brings both parts back after a credit note', async () => {
    const h = await insured();
    await h.rates({ lab: { discountPercent: '10' }, imaging: { copayPercent: 50 } }).expect(200);
    const cbc = await h.test('CBC', 'lab', '100');
    const fixed = await h.test('TSH', 'lab', '80');
    const out = await h.test('Vitamin D', 'lab', '60');
    const xray = await h.test('X-ray', 'imaging', '150');
    await h.price({ testId: fixed, price: '50.55' }).expect(200);
    await h.price({ testId: out, covered: false }).expect(200);
    const appt = await h.book(await h.patient('A'));
    await h.order(appt, [cbc, fixed, out, xray]);
    const desk = await h.as('std_clinic_reception');
    const seen = await h.testsPreview(appt, desk);
    // 90 + 50.55 + 150 covered; 20% of the lab lines and half the imaging.
    expect(seen).toMatchObject({
      total: '390',
      insurance: {
        share: '163.11',
        bill: {
          covered: '290.55',
          uncovered: '60.00',
          uncoveredCount: 1,
          share: '103.11',
          billed: '187.44',
        },
      },
    });
    expect(JSON.stringify(seen)).not.toMatch(/CBC|TSH|Vitamin|X-ray/);
    const body = { accountId: h.account, amount: '163.11', total: '390', insured: true };
    expect((await code(h.tests(appt, body, desk))).code).toBe('TESTS_CHANGED');
    // Two desks at once: one collection.
    const both = await Promise.all([
      h.tests(appt, { ...body, billed: '187.44' }, desk),
      h.tests(appt, { ...body, billed: '187.44' }, desk),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const paid = both.find((r) => r.status === 201)!.body as { invoiceId: string };
    const [claim] = await h.claims();
    expect(claim).toMatchObject({ amount: '187.44', patientShare: '103.11' });
    expect(await h.invoice(paid.invoiceId)).toBe(163.11);
    expect(await h.invoice(claim!.invoiceId)).toBe(187.44);
    expect((await h.testsPreview(appt)).count).toBe(0);

    // The books hold the two invoices and the cash, to the halala.
    const tb = (await get(h.c.s, `/v1/accounting/reports/trial-balance?to=2099-12-31`).expect(200))
      .body as {
      totals: { debit: string; credit: string };
      rows: { code: string; closing: string }[];
    };
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(Number(tb.rows.find((r) => r.code === '1101')!.closing)).toBe(163.11);

    // The patient's invoice taken back: share and uncovered are due together, the claim stands.
    await h.takeBack(paid.invoiceId);
    const again = await h.testsPreview(appt);
    expect(again).toMatchObject({ total: '163.11', count: 4, insurance: null });
    const second = (await h.tests(appt, { accountId: h.account, amount: '163.11' }).expect(201))
      .body as { invoiceId: string };
    expect(await h.claims()).toHaveLength(1);

    // Both invoices taken back: everything is priced again, under the contract as it is now.
    await h.takeBack(second.invoiceId);
    await h.takeBack(claim!.invoiceId);
    await h.rates({ lab: { discountPercent: '50' } }).expect(200);
    expect((await h.testsPreview(appt)).insurance!.bill).toMatchObject({
      covered: '250.55',
      uncovered: '60.00',
      share: '50.11',
      billed: '200.44',
    });
    await h.tests(appt, { ...body, amount: '110.11', billed: '200.44' }).expect(201);
  });

  it('keeps an uncovered order out of the claim when there is no share', async () => {
    const h = await insured();
    await send(h.c.s, 'patch', `/v1/clinic/insurers/${h.insurer}`, { copayPercent: 0 }).expect(200);
    const cbc = await h.test('CBC', 'lab', '100');
    const out = await h.test('Vitamin D', 'lab', '60');
    await h.price({ testId: out, covered: false }).expect(200);
    const appt = await h.book(await h.patient('A'));
    await h.order(appt, [cbc, out]);
    const paid = (
      await h
        .tests(appt, {
          accountId: h.account,
          amount: '60',
          total: '160',
          billed: '100',
          insured: true,
        })
        .expect(201)
    ).body as { invoiceId: string };
    await h.takeBack(paid.invoiceId);
    expect(await h.testsPreview(appt)).toMatchObject({
      total: '60',
      count: 1,
      insurance: null,
      refused: 'NOT_COVERED',
    });
    await h.tests(appt, { accountId: h.account, amount: '60' }).expect(201);
  });

  it('spreads a total set by hand over the parts of a stay', async () => {
    const h = await insured();
    await h.rates({ room: { discountPercent: '10' } }).expect(200);
    const bed = await h.made('/v1/clinic/beds', {
      branchId: h.c.branch,
      ward: 'A',
      name: '1',
      dailyPrice: '1000',
    });
    const id = await h.made('/v1/clinic/admissions', {
      patientId: await h.patient('A'),
      doctorId: h.doctor,
      bedId: bed,
    });
    const url = `/v1/clinic/admissions/${id}`;
    await send(h.c.s, 'post', `${url}/discharge`, {}).expect(200);
    await send(h.c.s, 'post', `${url}/total`, { total: '700', reason: 'x' }).expect(200);
    expect((await get(h.c.s, `${url}/fee`).expect(200)).body).toMatchObject({
      total: '700',
      insurance: { share: '126.00', bill: { covered: '630.00', billed: '504.00' } },
    });
  });

  it('prices a stay from its parts, with the deposits against the patient part', async () => {
    const h = await insured();
    await h.rates({ room: { discountPercent: '25' }, operation: { copayPercent: 0 } }).expect(200);
    const surgery = await h.made('/v1/clinic/procedures', { name: 'Appendix', price: '2000' });
    await h.price({ procedureId: surgery, price: '1500' }).expect(200);
    const bed = await h.made('/v1/clinic/beds', {
      branchId: h.c.branch,
      ward: 'A',
      name: '1',
      dailyPrice: '1000',
    });
    const patientId = await h.patient('A');
    const id = await h.made('/v1/clinic/admissions', {
      patientId,
      doctorId: h.doctor,
      bedId: bed,
    });
    const url = `/v1/clinic/admissions/${id}`;
    await send(h.c.s, 'post', `${url}/operations`, {
      procedureId: surgery,
      surgeonId: h.doctor,
      date: DAY,
    }).expect(201);
    const operation = (await get(h.c.s, url).expect(200)).body.operations[0].id as string;
    await send(h.c.s, 'post', `/v1/clinic/operations/${operation}/done`, {}).expect(200);
    await send(h.c.s, 'post', `${url}/deposits`, {
      requestId: randomUUID(),
      accountId: h.account,
      amount: '100',
    }).expect(201);
    await send(h.c.s, 'post', `${url}/discharge`, {}).expect(200);
    const seen = (await get(h.c.s, `${url}/fee`).expect(200)).body;
    // Room 750 at 20% and the operation 1500 at nothing.
    expect(seen).toMatchObject({
      total: '3000',
      toPay: '2900',
      insurance: {
        share: '150.00',
        deposit: '100',
        toPay: '50',
        bill: { covered: '2250.00', share: '150.00', billed: '2100.00', uncovered: '0.00' },
      },
    });
    const body = { accountId: h.account, amount: '50', total: '3000', insured: true };
    expect((await code(send(h.c.s, 'post', `${url}/fee`, body))).code).toBe('STAY_DUE_CHANGED');
    const paid = (await send(h.c.s, 'post', `${url}/fee`, { ...body, billed: '2100' }).expect(201))
      .body as { invoiceId: string };
    expect(await h.invoice(paid.invoiceId)).toBe(150);
    expect((await h.claims())[0]).toMatchObject({
      kind: 'stay',
      amount: '2100',
      patientShare: '150',
    });
    await h.takeBack(paid.invoiceId);
    expect((await get(h.c.s, `${url}/fee`).expect(200)).body).toMatchObject({
      total: '150',
      insurance: null,
    });
  });
});

describe('clinic prior approvals', () => {
  async function asked() {
    const h = await insured();
    await h.rates({ lab: { needsApproval: true } }).expect(200);
    const cbc = await h.test('CBC', 'lab', '100');
    const tsh = await h.test('TSH', 'lab', '80');
    const appt = await h.book(await h.patient('Lina'));
    await h.order(appt, [cbc, tsh]);
    const desk = await h.as('std_clinic_reception');
    const draft = async () =>
      (await get(h.c.s, `/v1/clinic/approvals/draft?appointmentId=${appt}`).expect(200)).body as {
        lines: { orderId?: string; kind?: string; name: string; needsApproval: boolean }[];
      };
    const create = async () => {
      const lines = (await draft()).lines
        .filter((l) => l.needsApproval)
        .map((l) => ({ orderId: l.orderId! }));
      return (
        await send(h.c.s, 'post', '/v1/clinic/approvals', {
          appointmentId: appt,
          lines,
          note: 'Anaemia Secret',
        }).expect(201)
      ).body as { id: string; number: number };
    };
    const view = async (id: string, s: Sess = h.c.s) =>
      (await get(s, `/v1/clinic/approvals/${id}`).expect(200)).body as {
        status: string;
        used: boolean;
        lines: { id: string; name: string | null }[];
        medical: { note: string } | null;
      };
    const reply = async (id: string, decisions: string[], extra: object = {}, s: Sess = desk) => {
      const { lines } = await view(id);
      return send(s, 'post', `/v1/clinic/approvals/${id}/reply`, {
        approvalNo: 'A-55',
        lines: lines.map((l, i) => ({ id: l.id, decision: decisions[i] })),
        ...extra,
      });
    };
    const body = { accountId: h.account, total: '180', insured: true };
    return { ...h, appt, desk, create, draft, view, reply, body };
  }

  it('waits for one, bills a refused line to the patient and keeps names from the desk', async () => {
    const h = await asked();
    expect((await h.testsPreview(h.appt, h.desk)).insurance!.bill.approval.missing).toBe(2);
    const refused = await code(h.tests(h.appt, { ...h.body, amount: '36' }, h.desk));
    expect(refused).toMatchObject({ code: 'APPROVAL_REQUIRED', count: 2 });
    expect(JSON.stringify(refused)).not.toMatch(/CBC|TSH/);
    await get(h.desk, `/v1/clinic/approvals/draft?appointmentId=${h.appt}`).expect(403);
    await send(h.desk, 'post', '/v1/clinic/approvals', {
      appointmentId: h.appt,
      lines: [{ kind: 'visit' }],
    }).expect(403);

    const { id, number } = await h.create();
    expect(number).toBe(1);
    const atDesk = await h.view(id, h.desk);
    expect(atDesk).toMatchObject({ status: 'requested', medical: null });
    expect(JSON.stringify(atDesk)).not.toMatch(/CBC|TSH|Secret/);
    const listed = (await get(h.desk, '/v1/clinic/approvals?status=requested').expect(200)).body;
    expect(listed).toEqual([expect.objectContaining({ id, lines: 2, waitingHours: 0 })]);
    expect(JSON.stringify(listed)).not.toMatch(/CBC|TSH|Secret/);
    expect((await h.view(id)).medical!.note).toBe('Anaemia Secret');

    const auditor = await h.as('auditor');
    await get(auditor, '/v1/clinic/approvals').expect(403);
    await get(auditor, `/v1/clinic/approvals/${id}`).expect(403);
    const other = await insured();
    await get(other.c.s, `/v1/clinic/approvals/${id}`).expect(404);
    await send(other.c.s, 'post', `/v1/clinic/approvals/${id}/cancel`, { reason: 'x' }).expect(404);
    await get(other.c.s, `/v1/clinic/insurers/${h.insurer}/contract`).expect(404);
    await get(h.desk, `/v1/clinic/insurers/${h.insurer}/contract`).expect(403);

    expect((await h.reply(id, ['approved', 'rejected'])).status).toBe(200);
    expect((await h.view(id)).status).toBe('partial');
    // CBC 100 approved (share 20); TSH 80 refused, so paid in full.
    expect((await h.testsPreview(h.appt)).insurance!.bill).toMatchObject({
      covered: '100.00',
      uncovered: '80.00',
      share: '20.00',
      billed: '80.00',
      approval: { missing: 0 },
    });
    await h.tests(h.appt, { ...h.body, amount: '100', billed: '80' }, h.desk).expect(201);
    expect((await h.claims())[0]).toMatchObject({ approvalNo: 'A-55', amount: '80' });
    expect((await h.view(id)).used).toBe(true);
    // Not corrected or cancelled while a claim stands on it.
    expect((await h.reply(id, ['approved', 'approved'])).body.code).toBe('APPROVAL_IN_USE');
    expect(
      (await code(send(h.c.s, 'post', `/v1/clinic/approvals/${id}/cancel`, { reason: 'x' }))).code,
    ).toBe('APPROVAL_IN_USE');
    await h.takeBack((await h.claims())[0]!.invoiceId);
    expect((await h.reply(id, ['approved', 'approved'])).status).toBe(200);
  });

  it('refuses an expired approval and a bill above the approved amount', async () => {
    const h = await asked();
    const { id } = await h.create();
    expect((await h.reply(id, ['approved', 'approved'], { validTo: day(-1) })).status).toBe(200);
    const body = { ...h.body, amount: '36', billed: '144' };
    expect((await code(h.tests(h.appt, body))).code).toBe('APPROVAL_REQUIRED');
    expect(
      (await h.reply(id, ['approved', 'approved'], { validTo: day(9), approvedAmount: '100' }))
        .status,
    ).toBe(200);
    expect(await code(h.tests(h.appt, body))).toMatchObject({
      code: 'APPROVAL_EXCEEDED',
      approved: '100',
      amount: '144',
    });
    expect((await h.reply(id, ['approved', 'approved'], { approvedAmount: '144' })).status).toBe(
      200,
    );
    await h.tests(h.appt, body).expect(201);
  });

  it('asks for one at the threshold, and never holds back an emergency', async () => {
    const h = await insured();
    await send(h.c.s, 'patch', `/v1/clinic/insurers/${h.insurer}`, {
      approvalAbove: '160',
    }).expect(200);
    const appt = await h.book(await h.patient('A'));
    const body = { amount: '200', insured: true, accountId: h.account };
    expect(await code(h.fee(appt, body))).toMatchObject({ code: 'APPROVAL_REQUIRED', count: 1 });
    // Below it, nothing is asked for.
    await h.fee(await h.book(await h.patient('B')), { ...body, amount: '199' }).expect(201);

    const e = (
      await send(h.c.s, 'post', '/v1/clinic/emergencies', {
        patientId: await h.patient('C'),
      }).expect(201)
    ).body.id as string;
    const { bookingId } = (
      await send(h.c.s, 'post', `/v1/clinic/emergencies/${e}/doctor`, {
        doctorId: h.doctor,
      }).expect(200)
    ).body as { bookingId: string };
    expect((await h.feePreview(bookingId)).bill!.approval).toMatchObject({
      missing: 1,
      emergency: true,
    });
    // Nor does the price agreed for the doctor's clinic replace the emergency fee.
    await h.price({ providerId: h.doctor, price: '50' }).expect(200);
    expect((await h.feePreview(bookingId)).bill).toMatchObject({ covered: '200.00' });
    await h.fee(bookingId, body).expect(201);
  });
});
