import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';

useApp();

async function setup() {
  const c = await company();
  const customerId = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'OWN1',
      nameAr: 'المالك',
      nameEn: 'Owner',
    }).expect(201)
  ).body.id as string;
  const estimate = (patch: Record<string, unknown> = {}) => ({
    customerId,
    title: 'تشطيب فيلا',
    date: '2027-01-05',
    lines: [
      { description: 'بلاط', unit: 'م2', qty: '100', unitCost: '60', unitPrice: '100' },
      { description: 'دهان', qty: '50', unitCost: '10', unitPrice: '20' },
    ],
    ...patch,
  });
  return { ...c, customerId, estimate };
}

describe('estimates', () => {
  it('prices items, then becomes a project whose contract is those items', async () => {
    const c = await setup();
    expect(
      (await send(c.s, 'post', '/v1/projects/estimates', c.estimate({ validUntil: '2027-01-01' })))
        .body.code,
    ).toBe('VALID_BEFORE_DATE');
    const id = (await send(c.s, 'post', '/v1/projects/estimates', c.estimate()).expect(201)).body
      .id as string;
    const listed = (await get(c.s, '/v1/projects/estimates').expect(200)).body;
    expect(listed[0]).toMatchObject({ number: 1, cost: '6500', price: '11000', status: 'open' });

    await send(c.s, 'post', `/v1/projects/estimates/${id}/status`, { status: 'rejected' }).expect(
      200,
    );
    expect((await send(c.s, 'post', `/v1/projects/estimates/${id}/convert`, {})).body.code).toBe(
      'ESTIMATE_NOT_OPEN',
    );
    await send(c.s, 'post', `/v1/projects/estimates/${id}/status`, { status: 'open' }).expect(200);

    const { projectId } = (
      await send(c.s, 'post', `/v1/projects/estimates/${id}/convert`, {
        retentionPercent: '5',
      }).expect(200)
    ).body;
    const project = (await get(c.s, `/v1/projects/${projectId}`).expect(200)).body;
    expect(project).toMatchObject({ name: 'تشطيب فيلا', contractValue: '11000', budget: '6500' });
    const billing = (await get(c.s, `/v1/projects/${projectId}/billing`).expect(200)).body;
    expect(billing.retentionPercent).toBe('5');
    expect(billing.contract).toMatchObject([
      { description: 'بلاط (م2)', qty: '100', unitPrice: '100' },
      { description: 'دهان', qty: '50', unitPrice: '20' },
    ]);
    // Once a project, it is a record: no edit, no second project.
    expect((await send(c.s, 'put', `/v1/projects/estimates/${id}`, c.estimate())).body.code).toBe(
      'ESTIMATE_NOT_OPEN',
    );
    // Deleting that project frees the estimate again.
    await send(c.s, 'delete', `/v1/projects/${projectId}`).expect(204);
    expect((await get(c.s, `/v1/projects/estimates/${id}`).expect(200)).body).toMatchObject({
      status: 'open',
      projectId: null,
    });
  });

  it('is closed to another company', async () => {
    const c = await setup();
    const id = (await send(c.s, 'post', '/v1/projects/estimates', c.estimate()).expect(201)).body
      .id as string;
    const other = await company();
    await get(other.s, `/v1/projects/estimates/${id}`).expect(404);
    expect((await get(other.s, '/v1/projects/estimates').expect(200)).body).toEqual([]);
  });
});

describe('change orders', () => {
  it('moves the contract only when approved, never below what was claimed', async () => {
    const c = await setup();
    const id = (await send(c.s, 'post', '/v1/projects/estimates', c.estimate()).expect(201)).body
      .id as string;
    const { projectId } = (
      await send(c.s, 'post', `/v1/projects/estimates/${id}/convert`, {}).expect(200)
    ).body;
    const base = `/v1/projects/${projectId}`;
    const contract = async () => (await get(c.s, `${base}/billing`).expect(200)).body.contract;
    const [tiles, paint] = await contract();
    const change = (lines: unknown[]) =>
      send(c.s, 'post', `${base}/changes`, { date: '2027-02-01', title: 'إضافة', lines });

    expect((await change([{ contractLineId: tiles.id, qty: '100' }])).body.code).toBe(
      'CHANGE_LINE_UNCHANGED',
    );
    const cid = (
      await change([
        { contractLineId: tiles.id, qty: '120' },
        { contractLineId: paint.id, qty: '0' },
        { description: 'سور', qty: '1', unitPrice: '3000' },
      ]).expect(201)
    ).body.id as string;
    // A draft changes nothing: +2000, -1000, +3000.
    expect(await contract()).toHaveLength(2);
    let list = (await get(c.s, `${base}/changes`).expect(200)).body;
    expect(list).toMatchObject({ original: '11000', approved: '0', revised: '11000' });
    expect(list.rows[0]).toMatchObject({ number: 1, value: '4000', status: 'draft' });

    await send(c.s, 'post', `${base}/changes/${cid}/approve`).expect(200);
    expect(await contract()).toMatchObject([
      { description: 'بلاط (م2)', qty: '120' },
      { description: 'سور', qty: '1', unitPrice: '3000' },
    ]);
    list = (await get(c.s, `${base}/changes`).expect(200)).body;
    expect(list).toMatchObject({ original: '11000', approved: '4000', revised: '15000' });
    expect((await get(c.s, base).expect(200)).body.contractValue).toBe('15000');

    // Approved ones are history; the contract moves only by another order.
    expect((await send(c.s, 'delete', `${base}/changes/${cid}`)).body.code).toBe(
      'CHANGE_ORDER_APPROVED',
    );
    const now = await contract();
    const edit = await send(c.s, 'put', `${base}/contract`, {
      retentionPercent: '5',
      lines: now.map((l: { id: string; description: string; unitPrice: string }) => ({
        id: l.id,
        description: l.description,
        qty: '1',
        unitPrice: l.unitPrice,
      })),
    });
    expect(edit.body.code).toBe('CONTRACT_HAS_CHANGES');
    // The retention can still be set.
    await send(c.s, 'put', `${base}/contract`, {
      retentionPercent: '5',
      lines: now.map((l: { id: string; description: string; qty: string; unitPrice: string }) => ({
        id: l.id,
        description: l.description,
        qty: l.qty,
        unitPrice: l.unitPrice,
      })),
    }).expect(200);
  });

  it('refuses an approval the contract has moved under, or one that empties it', async () => {
    const c = await setup();
    const id = (await send(c.s, 'post', '/v1/projects/estimates', c.estimate()).expect(201)).body
      .id as string;
    const { projectId } = (
      await send(c.s, 'post', `/v1/projects/estimates/${id}/convert`, {}).expect(200)
    ).body;
    const base = `/v1/projects/${projectId}`;
    const [tiles, paint] = (await get(c.s, `${base}/billing`).expect(200)).body.contract;
    const draft = async (lines: unknown[]) =>
      (
        await send(c.s, 'post', `${base}/changes`, {
          date: '2027-02-01',
          title: 'تعديل',
          lines,
        }).expect(201)
      ).body.id as string;
    const approve = (cid: string) => send(c.s, 'post', `${base}/changes/${cid}/approve`);
    const empty = await draft([
      { contractLineId: tiles.id, qty: '0' },
      { contractLineId: paint.id, qty: '0' },
    ]);
    expect((await approve(empty)).body.code).toBe('CHANGE_EMPTIES_CONTRACT');
    const first = await draft([{ contractLineId: tiles.id, qty: '120' }]);
    const second = await draft([{ contractLineId: tiles.id, qty: '130' }]);
    await approve(first).expect(200);
    expect((await approve(second)).body.code).toBe('CHANGE_ORDER_STALE');
    await send(c.s, 'patch', base, { contractValue: '100' }).expect(200);
    const down = await draft([{ contractLineId: tiles.id, qty: '10' }]);
    expect((await approve(down)).body.code).toBe('CHANGE_BELOW_ZERO');
  });
});

describe('item budgets', () => {
  it('puts issued materials and other costs on items, and takes back what is reversed', async () => {
    const c = await setup();
    const id = (await send(c.s, 'post', '/v1/projects/estimates', c.estimate()).expect(201)).body
      .id as string;
    const { projectId } = (
      await send(c.s, 'post', `/v1/projects/estimates/${id}/convert`, {}).expect(200)
    ).body;
    const base = `/v1/projects/${projectId}`;
    const budget = async () => (await get(c.s, `${base}/budget`).expect(200)).body;
    const [tiles, paint] = (await budget()).lines;
    expect(tiles).toMatchObject({ budget: '6000', actual: '0', remaining: '6000' });

    const move = async (body: Record<string, unknown>) => {
      const doc = (
        await send(c.s, 'post', '/v1/inventory/adjustments', {
          warehouseId: c.wh,
          date: '2027-02-01',
          ...body,
        }).expect(201)
      ).body.id as string;
      await send(c.s, 'post', `/v1/inventory/adjustments/${doc}/post`).expect(200);
      return doc;
    };
    await move({
      kind: 'opening',
      offsetAccountId: c.pick('equity'),
      lines: [{ itemId: c.itemA, qty: '10', unitCost: '100' }],
    });
    const issue = {
      kind: 'adjustment',
      offsetAccountId: c.pick('expense'),
      projectId,
      contractLineId: tiles.id,
      lines: [{ itemId: c.itemA, qty: '-3' }],
    };
    // Only stock going out, to an expense account, to an item of this project.
    for (const [patch, code] of [
      [{ lines: [{ itemId: c.itemA, qty: '1', unitCost: '1' }] }, 'ISSUE_ONLY_OUT'],
      [{ offsetAccountId: c.pick('revenue') }, 'ISSUE_NEEDS_EXPENSE_ACCOUNT'],
      [{ projectId: null }, 'CONTRACT_LINE_NOT_FOUND'],
    ] as const) {
      const res = await send(c.s, 'post', '/v1/inventory/adjustments', {
        warehouseId: c.wh,
        date: '2027-02-01',
        ...issue,
        ...patch,
      });
      expect(res.body.code).toBe(code);
    }
    const doc = await move(issue);
    let b = await budget();
    expect(b.lines[0]).toMatchObject({ actual: '300', remaining: '5700' });
    expect(b.unallocated).toEqual([]);

    // A cost from anywhere else waits until it is put on an item, in parts if need be.
    await move({
      kind: 'adjustment',
      offsetAccountId: c.pick('expense'),
      projectId,
      lines: [{ itemId: c.itemA, qty: '-2' }],
    });
    const free = (await budget()).unallocated[0];
    expect(free.amount).toBe('200');
    const put = (contractLineId: string, amount?: string) =>
      send(c.s, 'post', `${base}/budget/costs`, {
        journalLineId: free.journalLineId,
        contractLineId,
        amount,
      });
    expect((await put(paint.id, '250')).body.code).toBe('COST_OVER_AMOUNT');
    await put(paint.id, '50').expect(200);
    await put(tiles.id).expect(200);
    b = await budget();
    expect(b.totals).toMatchObject({ actual: '500', unallocated: '0' });
    await send(c.s, 'post', `${base}/budget/costs/remove`, {
      journalLineId: free.journalLineId,
      contractLineId: tiles.id,
    }).expect(200);
    expect((await budget()).totals).toMatchObject({ actual: '350', unallocated: '150' });

    await send(c.s, 'post', `/v1/inventory/adjustments/${doc}/reverse`, {
      date: '2027-02-02',
      reason: 'خطأ',
    }).expect(200);
    b = await budget();
    expect(b.lines[0]).toMatchObject({ actual: '0' });
    expect(b.totals).toMatchObject({ actual: '50', unallocated: '150' });

    await send(c.s, 'put', `${base}/budget/lines/${paint.id}`, { unitCost: '12' }).expect(200);
    expect((await budget()).lines[1]).toMatchObject({ budget: '600', remaining: '550' });
    // The same work written as one amount keeps its expected cost.
    await send(c.s, 'put', `${base}/contract`, {
      retentionPercent: null,
      lines: [
        { id: tiles.id, description: tiles.description, qty: '1', unitPrice: '10000' },
        { id: paint.id, description: paint.description, qty: '50', unitPrice: '20' },
      ],
    }).expect(200);
    expect((await budget()).lines[0].budget).toBe('6000');
    const other = await company();
    await get(other.s, `${base}/budget`).expect(404);
  });
});
