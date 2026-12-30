import { describe, expect, it } from 'vitest';
import { PROJECTS_REPORTS } from '../src/reports/projects.js';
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

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const ago = (days: number) =>
  new Date(Date.parse(DAY) - days * 86_400_000).toISOString().slice(0, 10);
const RANGE = `from=${DAY}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string): Promise<Answer> => {
  const period = PROJECTS_REPORTS.find((r) => r.id === id)!.period;
  return (await get(s, `/v1/reports/${id}${period === 'range' ? `?${RANGE}` : ''}`).expect(200))
    .body as Answer;
};

const post = async (s: Sess, path: string, body: object = {}) =>
  (
    await send(s, 'post', path, body).expect((r) =>
      expect([r.status < 300, path, r.body.code]).toEqual([true, path, r.body.code]),
    )
  ).body as {
    id: string;
    invoiceId?: string;
  };

/** One working day of a small contractor, every step through the screens' own calls. */
async function contractor(engineerEmail = 'engineer@example.com') {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: c.pick('expense') }).expect(
    200,
  );
  const taxCode = async (code: string, rate: string, category: string) =>
    (await post(s, '/v1/sales/tax-codes', { code, nameAr: code, nameEn: code, rate, category })).id;
  const tax = await taxCode('S15', '15', 'S');
  const zero = await taxCode('O0', '0', 'O');
  const customerId = (
    await post(s, '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'شركة الإعمار',
      nameEn: 'Builder',
      phone: '0500000001',
    })
  ).id;
  const service = (
    await post(s, '/v1/inventory/items', {
      sku: 'SVC',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    })
  ).id;
  const project = (
    await post(s, '/v1/projects', {
      name: 'برج',
      customerId,
      startDate: ago(30),
      dueDate: ago(3),
      contractValue: '20000',
      budget: '5000',
    })
  ).id;
  const path = `/v1/projects/${project}`;
  const target = { date: DAY, warehouseId: c.wh, itemId: service, taxCodeId: tax };
  const posted = (kind: string, id: string) => post(s, `/v1/${kind}/${id}/post`);

  // An engineer who logs time and owns a late task.
  const engineer = await member(c, engineerEmail, ['projects.projects.view', 'projects.time.log']);
  const people = (await get(s, '/v1/projects/people').expect(200)).body as {
    userId: string;
    email: string;
  }[];
  const engineerId = people.find((p) => p.email === engineerEmail)!.userId;

  const milestone = async (name: string, more: object) =>
    (await post(s, `${path}/milestones`, { name, ...more })).id;
  const billedStage = await milestone('الدراسة', { amount: '400' });
  const reached = await milestone('التصميم', { amount: '1000' });
  await milestone('الأساسات', { amount: '2000', dueDate: ago(5) });
  await milestone('التسليم', {});
  for (const id of [billedStage, reached]) {
    await send(s, 'patch', `/v1/projects/milestones/${id}`, { reached: true }).expect(200);
  }
  await post(s, `${path}/tasks`, { title: 'رفع المساحة', assigneeId: engineerId, dueDate: ago(2) });
  await post(s, `${path}/tasks`, { title: 'العقد', status: 'done', dueDate: ago(2) });
  await post(s, `${path}/time`, { date: DAY, minutes: 90 });
  await post(engineer, `${path}/time`, { date: DAY, minutes: 150 });
  await send(s, 'put', `${path}/billing/rates`, {
    billingRate: '100',
    people: [{ userId: engineerId, rate: '200' }],
  }).expect(200);
  // Invoiced as a draft: in nobody's books, and no longer waiting to be billed.
  await post(s, `${path}/billing/invoice`, { ...target, milestoneIds: [billedStage] });

  // Cost: a supplier's bill, and an order not billed yet.
  const supplierId = (
    await post(s, '/v1/purchases/suppliers', { code: 'S1', nameAr: 'مورد', nameEn: 'Supplier' })
  ).id;
  const line = { itemId: service, qty: '2', unitPrice: '150', taxCodeId: tax };
  const bill = await post(s, '/v1/purchases/invoices', {
    supplierId,
    supplierRef: 'B-1',
    warehouseId: c.wh,
    date: DAY,
    projectId: project,
    lines: [line],
  });
  await posted('purchases/invoices', bill.id);
  const order = await post(s, '/v1/purchases/orders', {
    supplierId,
    warehouseId: c.wh,
    date: DAY,
    projectId: project,
    lines: [line],
  });
  await post(s, `/v1/purchases/orders/${order.id}/confirm`);

  // Contract, two claims (the second taken back in full), a collection and a release.
  await send(s, 'put', `${path}/contract`, {
    retentionPercent: '10',
    lines: [{ description: 'خرسانة', qty: '100', unitPrice: '100' }],
  }).expect(200);
  const contractLine = (await get(s, `${path}/billing`).expect(200)).body.contract[0].id as string;
  const receipt = (amount: string, allocations: object[] = []) =>
    post(s, '/v1/sales/receipts', {
      requestId: crypto.randomUUID(),
      customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount,
      allocations,
    });
  await receipt('500');
  const claim = async (cumulativeQty: string, advance?: string) =>
    (
      await post(s, `${path}/claims`, {
        ...target,
        advance,
        lines: [{ contractLineId: contractLine, cumulativeQty }],
      })
    ).invoiceId!;
  const first = await claim('30', '200');
  await posted('sales/invoices', first);
  await receipt('1000', [{ invoiceId: first, amount: '1000' }]);
  const second = await claim('50');
  await posted('sales/invoices', second);
  const note = await post(s, '/v1/sales/credit-notes', {
    invoiceId: second,
    date: DAY,
    reason: 'خطأ',
    lines: [{ invoiceLineNo: 1, qty: '20' }],
  });
  await posted('sales/credit-notes', note.id);
  const release = (amount: string) =>
    post(s, `${path}/retention/release`, { ...target, taxCodeId: zero, amount });
  await posted('sales/invoices', (await release('100')).id);
  await release('50');

  return { c, s, project, path, customerId, supplierId, service, target, tax, zero, first };
}

const IDS = PROJECTS_REPORTS.map((r) => r.id);

describe('project reports', () => {
  it('reports the day, to the right people only', async () => {
    const { c, s, project } = await contractor();

    expect((await read(s, 'proj-progress')).rows).toMatchObject([
      {
        projectId: project,
        status: 'active',
        late: 3,
        tasks: 2,
        done: 1,
        progress: '50.0',
        overdue: 1,
        milestones: 4,
        reached: 2,
        hours: '4.00',
      },
    ]);
    expect((await read(s, 'proj-milestones')).rows).toMatchObject([
      { milestone: 'الأساسات', state: 'late', late: 5, remaining: null },
      { milestone: 'التسليم', state: 'undated', late: null },
    ]);
    expect((await read(s, 'proj-overdue-tasks')).rows).toMatchObject([
      { task: 'رفع المساحة', member: 'engineer@example.com', late: 2, priority: 'normal' },
    ]);
    const hours = await read(s, 'proj-hours');
    expect(hours.rows).toMatchObject([
      { member: 'engineer@example.com', days: 1, entries: 1, hours: '2.50', share: '62.5' },
      { days: 1, entries: 1, hours: '1.50', share: '37.5' },
    ]);
    expect(hours.totals).toMatchObject({ entries: '2', hours: '4' });

    const profit = await read(s, 'proj-profit');
    expect(profit.rows).toMatchObject([
      {
        contract: '20000.00',
        invoiced: '3000.00',
        invoicedShare: '15.0',
        revenue: '3000.00',
        cost: '300.00',
        profit: '2700.00',
        margin: '90.0',
        budget: '5000.00',
        committed: '300',
        budgetLeft: '4400',
        budgetUsed: '6.0',
      },
    ]);
    expect(profit.figures).toEqual({ contract: '20000.00', margin: '90.0' });
    // The same figures as the project's own page.
    const page = (await get(s, `/v1/projects/${project}`).expect(200)).body.finance;
    expect([Number(page.revenue), Number(page.cost)]).toEqual([3000, 300]);

    expect((await read(s, 'proj-costs')).rows).toMatchObject([
      { amount: '300.00', share: '100.0' },
    ]);
    expect((await read(s, 'proj-claims')).rows).toMatchObject([
      {
        claims: 1,
        lastDate: DAY,
        net: '3000.00',
        total: '3450.00',
        retention: '300.00',
        advance: '200.00',
        collected: '1200.00',
        open: '1950.00',
        rate: '38.1',
      },
    ]);
    expect((await read(s, 'proj-retention')).rows).toMatchObject([
      {
        status: 'active',
        closedDate: null,
        setAside: '300.00',
        released: '100.00',
        held: '200.00',
        pending: '50.00',
        uncollected: '100.00',
      },
    ]);
    const contract = await read(s, 'proj-contract');
    expect(contract.rows).toMatchObject([
      {
        line: 'خرسانة',
        value: '10000.00',
        doneQty: '30.0000',
        doneValue: '3000.00',
        leftQty: '70.0000',
        leftValue: '7000.00',
        progress: '30.0',
      },
    ]);
    expect(contract.figures).toEqual({ progress: '30.0' });

    const unbilled = await read(s, 'proj-unbilled');
    expect(unbilled.rows).toMatchObject([
      { kind: 'milestone', subject: 'التصميم', since: DAY, hours: null, value: '1000.00' },
      { kind: 'time', subject: 'engineer@example.com', rate: '200.00', value: '500.00' },
      { kind: 'time', hours: '1.50', rate: '100.00', value: '150.00' },
    ]);
    expect(unbilled.totals).toMatchObject({ hours: '4', value: '1650' });

    expect((await read(s, 'proj-receivables')).rows).toEqual([
      {
        customer: 'شركة الإعمار',
        phone: '0500000001',
        projects: 1,
        invoices: 2,
        open: '2050.00',
        overdue: '0.00',
        oldestDue: DAY,
      },
    ]);

    // Another company sees none of it.
    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    for (const id of IDS) expect((await read(other.s, id)).rows).toEqual([]);

    const listed = async (who: Sess) =>
      ((await get(who, '/v1/reports').expect(200)).body as { reports: { id: string }[] }).reports
        .map((r) => r.id)
        .filter((id) => id.startsWith('proj-'))
        .sort();
    const lead = await member(c, 'lead@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
    ]);
    const open = ['proj-milestones', 'proj-overdue-tasks', 'proj-progress', 'proj-site-resources'];
    expect(await listed(lead)).toEqual(open);
    for (const id of IDS.filter((i) => !open.includes(i))) {
      await get(lead, `/v1/reports/${id}?${RANGE}`).expect(403);
    }
    // Money without the customers' names.
    const finance = await member(c, 'finance@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.finance.view',
    ]);
    await get(finance, '/v1/reports/proj-receivables').expect(403);
    await get(finance, '/v1/reports/proj-profit').expect(200);
    // Who sees only their own projects reads no report of all of them.
    const own = await member(c, 'own@example.com', ['projects.projects.view']);
    expect(await listed(own)).toEqual([]);

    // A member of another branch: only the invoice reports, and only that branch's invoices.
    const second = await post(s, '/v1/branches', { nameAr: 'جدة', nameEn: 'Jeddah', code: 'JED' });
    const role = await post(s, '/v1/roles', {
      key: 'r_branch_finance',
      nameAr: 'مالية الفرع',
      nameEn: 'Branch finance',
      permissions: [
        'projects.projects.view',
        'projects.projects.view_all',
        'projects.finance.view',
        'sales.customers.view',
      ],
    });
    const scoped = async (email: string, branchId: string) => {
      await send(s, 'post', '/v1/invitations', {
        email,
        roleId: role.id,
        scopeType: 'branch',
        scopeId: branchId,
      }).expect(201);
      const token = tokenFromLastMail(email);
      const who = await signUpAndIn(email);
      await send(who, 'post', '/v1/invitations/accept', { token }).expect(200);
      return who;
    };
    const local = await scoped('jeddah@example.com', second.id);
    expect(await listed(local)).toEqual(['proj-claims', 'proj-receivables']);
    expect((await read(local, 'proj-claims')).rows).toEqual([]);
    expect((await read(local, 'proj-receivables')).rows).toEqual([]);
    const main = await scoped('main@example.com', c.branch);
    expect((await read(main, 'proj-claims')).rows).toMatchObject([{ total: '3450.00' }]);
    expect((await read(main, 'proj-receivables')).rows).toMatchObject([{ open: '2050.00' }]);
    await get(local, '/v1/reports/proj-profit').expect(403);
  });

  it('counts debit notes, tax withheld, cancelled projects and subcontracts', async () => {
    const x = await contractor('foreman@example.com');
    const { c, s, project, path, customerId, supplierId, service, target, tax, zero } = x;

    const cancelled = (await post(s, '/v1/projects', { name: 'ملغى', contractValue: '7000' })).id;
    await send(s, 'post', `/v1/projects/${cancelled}/status`, { status: 'cancelled' }).expect(200);

    const debit = await post(s, '/v1/sales/invoices', {
      customerId,
      warehouseId: c.wh,
      date: DAY,
      correction: { invoiceId: x.first, reason: 'فرق سعر' },
      lines: [{ itemId: service, qty: '1', unitPrice: '100', taxCodeId: tax }],
    });
    await post(s, `/v1/sales/invoices/${debit.id}/post`);
    const account = async (code: string, type: string, parent: string) =>
      (
        await post(s, '/v1/accounting/accounts', {
          code,
          nameAr: code,
          nameEn: code,
          type,
          parentId: c.acc[parent],
        })
      ).id;
    await send(s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: await account('2199', 'liability', '2100'),
      receivableAccountId: await account('1199', 'asset', '1100'),
    }).expect(200);
    const rate = (await post(s, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '2' }))
      .id;
    await post(s, '/v1/sales/receipts', {
      requestId: crypto.randomUUID(),
      customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount: '99',
      withholding: { rateId: rate, base: '50' },
      allocations: [{ invoiceId: x.first, amount: '100' }],
    });
    expect((await read(s, 'proj-claims')).rows).toMatchObject([
      {
        claims: 1,
        net: '3100.00',
        total: '3565.00',
        collected: '1299.00',
        withheld: '1.00',
        open: '1965.00',
        rate: '39.8',
      },
    ]);

    // An order billed in part: what is left is what the project's page says.
    const order = await post(s, '/v1/purchases/orders', {
      supplierId,
      warehouseId: c.wh,
      date: DAY,
      projectId: project,
      lines: [{ itemId: service, qty: '3', unitPrice: '33.335', taxCodeId: tax }],
    });
    await post(s, `/v1/purchases/orders/${order.id}/confirm`);
    const line = (await get(s, `/v1/purchases/orders/${order.id}`).expect(200)).body.lines[0];
    const part = await post(s, '/v1/purchases/invoices', {
      supplierId,
      supplierRef: 'B-2',
      warehouseId: c.wh,
      date: DAY,
      projectId: project,
      orderId: order.id,
      lines: [
        { itemId: service, qty: '1', unitPrice: '33.335', taxCodeId: tax, orderLineId: line.id },
      ],
    });
    await post(s, `/v1/purchases/invoices/${part.id}/post`);
    const page = (await get(s, `/v1/projects/${project}`).expect(200)).body.finance;
    const profit = await read(s, 'proj-profit');
    const row = profit.rows.find((r) => r.projectId === project)!;
    expect(row.committed).toBe(page.committed);
    expect(row.committed).toBe('366.67');
    expect(profit.figures.contract).toBe('20000.00');

    // A subcontract: advance, a claim, one returned in full, a payment and two releases.
    const subs = `${path}/subcontracts`;
    const sid = (
      await post(s, subs, {
        supplierId,
        date: DAY,
        title: 'أعمال البلاط',
        retentionPercent: '10',
        lines: [{ description: 'بلاط', qty: '100', unitPrice: '100' }],
      })
    ).id;
    const pay = (amount: string, allocations: object[], more: object = {}) =>
      post(s, '/v1/purchases/payments', {
        requestId: crypto.randomUUID(),
        supplierId,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: DAY,
        amount,
        allocations,
        ...more,
      });
    await pay('500', []);
    const overview = async () => (await get(s, subs).expect(200)).body.rows[0];
    const lineId = (await overview()).lines[0].id as string;
    let ref = 0;
    const bill = () => ({ ...target, supplierRef: `R${++ref}` });
    const claim = async (cumulativeQty: string, advance?: string) => {
      const { invoiceId } = await post(s, `${subs}/${sid}/claims`, {
        ...bill(),
        advance,
        lines: [{ lineId, cumulativeQty }],
      });
      await post(s, `/v1/purchases/invoices/${invoiceId}/post`);
      return invoiceId!;
    };
    const kept = await claim('30', '200');
    const returned = await claim('50');
    const back = await post(s, '/v1/purchases/returns', {
      invoiceId: returned,
      date: DAY,
      reason: 'خطأ',
      lines: [{ invoiceLineNo: 1, qty: '20' }],
    });
    await post(s, `/v1/purchases/returns/${back.id}/post`);
    await pay('990', [{ invoiceId: kept, amount: '1000' }], {
      withholding: { rateId: rate, base: '500' },
    });
    const release = (amount: string) =>
      post(s, `${subs}/${sid}/retention/release`, { ...bill(), taxCodeId: zero, amount });
    const freed = (await release('100')).id;
    await post(s, `/v1/purchases/invoices/${freed}/post`);
    await pay('40', [{ invoiceId: freed, amount: '40' }]);
    await release('50');

    expect((await read(s, 'proj-subcontracts')).rows).toMatchObject([
      {
        projectId: project,
        subcontractor: 'مورد',
        title: 'أعمال البلاط',
        value: '10000.00',
        claimed: '3000.00',
        remaining: '7000.00',
        held: '200.00',
        released: '100.00',
        paid: '1230.00',
        due: '2010.00',
      },
    ]);
    // The screen's own figures; it already takes the draft release off the retention.
    const screen = await overview();
    expect(screen.lines[0].claimedQty).toBe('30');
    expect(screen.claims).toMatchObject([{ open: '1950' }]);
    expect(screen.retentionHeld).toBe('150');

    const unpaid = await member(c, 'site@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.finance.view',
    ]);
    await get(unpaid, '/v1/reports/proj-subcontracts').expect(403);
    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    expect((await read(other.s, 'proj-subcontracts')).rows).toEqual([]);
  });

  it('reports item budgets, estimates, change orders, guarantees and the site diary', async () => {
    const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
    const { s } = c;
    const customerId = (
      await post(s, '/v1/sales/customers', { code: 'OWN', nameAr: 'المالك', nameEn: 'Owner' })
    ).id;
    const estimate = (title: string, date: string, validUntil: string | undefined) =>
      post(s, '/v1/projects/estimates', {
        customerId,
        title,
        date,
        validUntil,
        lines: [
          { description: 'بلاط', unit: 'م2', qty: '100', unitCost: '60', unitPrice: '100' },
          { description: 'دهان', qty: '50', unitCost: '10', unitPrice: '20' },
        ],
      });
    const won = (await estimate('تشطيب', DAY, undefined)).id;
    await estimate('ملحق', ago(5), ago(1));
    const { projectId } = (await post(s, `/v1/projects/estimates/${won}/convert`)) as unknown as {
      projectId: string;
    };
    const base = `/v1/projects/${projectId}`;
    const [tiles, paint] = (await get(s, `${base}/billing`).expect(200)).body.contract as {
      id: string;
    }[];

    // Stock issued to an item, to the project alone, and once more and taken back.
    const move = async (body: object) => {
      const doc = (
        await post(s, '/v1/inventory/adjustments', { warehouseId: c.wh, date: DAY, ...body })
      ).id;
      await send(s, 'post', `/v1/inventory/adjustments/${doc}/post`).expect(200);
      return doc;
    };
    await move({
      kind: 'opening',
      offsetAccountId: c.pick('equity'),
      lines: [{ itemId: c.itemA, qty: '10', unitCost: '100' }],
    });
    const issue = (qty: string, contractLineId?: string) =>
      move({
        kind: 'adjustment',
        offsetAccountId: c.pick('expense'),
        projectId,
        contractLineId,
        lines: [{ itemId: c.itemA, qty }],
      });
    await issue('-3', tiles!.id);
    await issue('-2');
    const undone = await issue('-1', tiles!.id);
    await send(s, 'post', `/v1/inventory/adjustments/${undone}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    }).expect(200);

    // One approved order (a new item) and one still a draft (less paint).
    const change = (title: string, lines: object[]) =>
      post(s, `${base}/changes`, { date: DAY, title, reference: title, lines });
    const approved = (await change('سور', [{ description: 'سور', qty: '1', unitPrice: '2000' }]))
      .id;
    await send(s, 'post', `${base}/changes/${approved}/approve`).expect(200);
    await change('تخفيض', [{ contractLineId: paint!.id, qty: '40' }]);

    const letter = (number: string, more: object) =>
      post(s, '/v1/projects/guarantees', {
        projectId,
        type: 'performance',
        bank: 'البنك الأهلي',
        number,
        beneficiary: 'المالك',
        issueDate: ago(60),
        expiryDate: ago(-10),
        ...more,
      });
    await letter('LG-1', { amount: '5000' });
    await letter('LG-2', { amount: '1000', expiryDate: ago(1) });
    const back = (await letter('LG-3', { amount: '700', type: 'bid', projectId: null })).id;
    await send(s, 'post', `/v1/projects/guarantees/${back}/status`, { status: 'released' }).expect(
      200,
    );

    for (const [date, count] of [
      [ago(1), 4],
      [DAY, 2],
    ] as const) {
      await post(s, `${base}/diary`, {
        date,
        work: 'أعمال',
        lines: [
          { kind: 'labour', name: 'نجار', count, hours: '8' },
          { kind: 'equipment', name: 'خلاطة', count: 1 },
        ],
      });
    }

    const items = await read(s, 'proj-budget-items');
    expect(items.rows).toMatchObject([
      { kind: 'item', budget: '6000.00', actual: '300.00', remaining: '5700.00', used: '5.0' },
      { kind: 'item', budget: '500.00', actual: '0.00', remaining: '500.00', used: '0.0' },
      { kind: 'item', budget: null, actual: '0.00', remaining: null },
      { kind: 'unallocated', item: null, budget: null, actual: '200.00' },
    ]);
    // The same figures as the project's budget screen.
    const screen = (await get(s, `${base}/budget`).expect(200)).body.totals;
    expect([Number(screen.budget), Number(screen.actual), Number(screen.unallocated)]).toEqual([
      6500, 300, 200,
    ]);
    expect((await read(s, 'proj-estimate-actual')).rows).toMatchObject([
      {
        projectId,
        number: 1,
        customer: 'المالك',
        estimatedCost: '6500.00',
        actual: '500.00',
        remaining: '6000.00',
        used: '7.7',
        estimatedValue: '11000.00',
        contract: '13000.00',
      },
    ]);
    const register = await get(s, `/v1/reports/proj-estimates?from=${ago(10)}&to=${DAY}`).expect(
      200,
    );
    expect((register.body as Answer).rows).toMatchObject([
      { number: 2, status: 'expired', cost: '6500.00', value: '11000.00', margin: '4500.00' },
      { number: 1, status: 'converted', marginRate: '40.9' },
    ]);
    const orders = await read(s, 'proj-changes');
    expect(orders.rows).toMatchObject([
      { number: 1, status: 'approved', approvedOn: DAY, value: '2000.00' },
      { number: 2, status: 'draft', approvedOn: null, value: '-200.00' },
    ]);
    expect(Number(orders.figures.approved)).toBe(2000);
    expect(Number(orders.figures.draft)).toBe(-200);
    expect((await read(s, 'proj-contract-changes')).rows).toMatchObject([
      {
        original: '11000.00',
        approvedCount: 1,
        approved: '2000.00',
        revised: '13000.00',
        change: '18.2',
        draftCount: 1,
        draft: '-200.00',
      },
    ]);
    const letters = await read(s, 'proj-guarantees');
    expect(letters.rows).toMatchObject([
      { number: 'LG-2', state: 'expired', daysLeft: -1 },
      { number: 'LG-1', state: 'expiring', daysLeft: 10 },
      { number: 'LG-3', state: 'released', daysLeft: null, projectId: null },
    ]);
    expect(Object.values(letters.figures).map(Number)).toEqual([6000, 5000, 1000]);
    const diary = await get(s, `/v1/reports/proj-site-resources?from=${ago(10)}&to=${DAY}`).expect(
      200,
    );
    expect((diary.body as Answer).rows).toMatchObject([
      { kind: 'labour', resource: 'نجار', days: 2, total: 6, average: '3.00', hours: '16.00' },
      { kind: 'equipment', resource: 'خلاطة', days: 2, total: 2, average: '1.00', hours: null },
    ]);

    // Another company sees none of it.
    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    for (const id of IDS) expect((await read(other.s, id)).rows).toEqual([]);
    // Money without the customers' names: no report that names them.
    const finance = await member(c, 'finance2@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.finance.view',
    ]);
    await get(finance, `/v1/reports/proj-estimates?${RANGE}`).expect(403);
    await get(finance, '/v1/reports/proj-estimate-actual').expect(403);
    await get(finance, '/v1/reports/proj-guarantees').expect(200);
  });
});
