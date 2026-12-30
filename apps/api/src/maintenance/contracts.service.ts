import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { liveInvoices } from '../projects/billed.js';
import { expectMember, today } from '../projects/projects.service.js';
import { monthsAfter, schedule } from '../real-estate/schedule.js';
import { expectBranch } from '../restaurant/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, people, type Ctx } from './common.js';
import { runsOnOrAfter } from './coverage.js';
import { PlansService } from './plans.service.js';

export interface ContractInput {
  customerId: string;
  branchId: string;
  title: string;
  startDate: string;
  months: number;
  billingMonths: number;
  /** One instalment, tax included. */
  amount: string;
  visitMonths: number;
  firstVisit: string;
  includesParts?: boolean;
  taxCodeId: string;
  assigneeId?: string | null;
  notes?: string | null;
  equipmentIds: string[];
}

/** Days before a visit that its order is raised. */
const LEAD_DAYS = 7;
/** What instalments are billed as; made on first use. */
const ITEM_SKUS = ['AMC', 'AMC-2', 'AMC-3', 'AMC-4'];

const iso = (d: Date) => fmt(d);
const notFound = () => new NotFoundException({ code: 'CONTRACT_NOT_FOUND' });

type Contract = NonNullable<Awaited<ReturnType<TenantTx['maintContract']['findUnique']>>>;

/** Running, or over: ended early from that day, or past its last day. */
const stateOf = (c: Pick<Contract, 'endedOn' | 'endDate'>, day: string) =>
  c.endedOn && iso(c.endedOn) <= day ? 'ended' : iso(c.endDate) < day ? 'expired' : 'active';

/** Annual maintenance contracts: scheduled visits for a customer, paid in instalments. */
@Injectable()
export class ContractsService {
  constructor(
    private readonly plans: PlansService,
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  async options(tx: TenantTx, ctx: Ctx) {
    const [customers, equipment, branches, taxCodes, members, { baseCurrency }] = [
      await tx.customer.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { code: 'asc' },
        take: 2000,
      }),
      await tx.maintEquipment.findMany({
        where: { isActive: true, customerId: { not: null } },
        select: { id: true, code: true, name: true, customerId: true },
        orderBy: { code: 'asc' },
      }),
      await tx.branch.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { code: 'asc' },
      }),
      await tx.taxCode.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true, rate: true },
        orderBy: { code: 'asc' },
      }),
      await tx.membership.findMany({
        where: { status: 'active', expiresAt: null },
        select: { userId: true },
      }),
      // Named: the policy also shows the other companies this user belongs to.
      await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { baseCurrency: true },
      }),
    ] as const;
    const person = await people(
      tx,
      members.map((m) => m.userId),
    );
    return {
      currency: baseCurrency,
      customers,
      equipment,
      branches: branches.map((b) => ({ id: b.id, name: b.nameAr })),
      taxCodes: taxCodes.map((t) => ({ id: t.id, nameAr: t.nameAr, rate: t.rate.toFixed() })),
      people: members.map((m) => person(m.userId)!),
    };
  }

  async create(tx: TenantTx, ctx: Ctx, input: ContractInput): Promise<{ id: string }> {
    await expectBranch(tx, input.branchId);
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    if (input.assigneeId) await expectMember(tx, input.assigneeId);

    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const start = toDate(input.startDate);
    const installments = schedule({
      start,
      months: input.months,
      frequencyMonths: input.billingMonths,
      amount: input.amount,
      escalationPercent: '0',
      currency: baseCurrency,
    });
    if (!installments.length) throw new BadRequestException({ code: 'CONTRACT_PERIODS_INVALID' });
    if (installments.some((p) => compare(p.amount, '0') <= 0)) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const end = addDays(monthsAfter(start, input.months), -1);
    const firstVisit = toDate(input.firstVisit);
    if (firstVisit < start || firstVisit > end) {
      throw new BadRequestException({ code: 'VISIT_OUTSIDE_CONTRACT' });
    }

    const ids = [...new Set(input.equipmentIds.map((id) => id.toLowerCase()))].sort();
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    }
    const devices = await tx.maintEquipment.findMany({ where: { id: { in: ids } } });
    if (
      devices.length !== ids.length ||
      devices.some((d) => !d.isActive || d.customerId !== input.customerId.toLowerCase())
    ) {
      throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });
    }
    // One running contract per device for any one day.
    const taken = await tx.maintPlan.count({
      where: {
        equipmentId: { in: ids },
        contract: { startDate: { lte: end }, ...runsOnOrAfter(start) },
      },
    });
    if (taken) throw new ConflictException({ code: 'EQUIPMENT_UNDER_CONTRACT' });

    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: input.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      branch.code,
      'MCT',
      start.getUTCFullYear(),
    );
    const contract = await tx.maintContract.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        customerId: input.customerId,
        number,
        title: input.title,
        startDate: start,
        endDate: end,
        billingMonths: input.billingMonths,
        amount: installments[0]!.amount,
        visitMonths: input.visitMonths,
        includesParts: input.includesParts ?? false,
        taxCodeId: input.taxCodeId,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.installment.createMany({
      data: installments.map((p) => ({
        ...p,
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        source: 'maint_contract',
        sourceId: contract.id,
        customerId: input.customerId,
      })),
    });
    for (const d of devices) {
      const plan = await tx.maintPlan.create({
        data: {
          tenantId: ctx.tenantId,
          equipmentId: d.id,
          title: `زيارة عقد ${number}: ${input.title}`.slice(0, 200),
          every: input.visitMonths,
          unit: 'month',
          startsOn: firstVisit,
          nextDue: firstVisit,
          endsOn: end,
          contractId: contract.id,
          leadDays: LEAD_DAYS,
          fromCompletion: false,
          assigneeId: input.assigneeId ?? null,
          createdBy: ctx.userId,
        },
      });
      await this.plans.createDue(tx, ctx.tenantId, plan);
    }
    await audit(tx, ctx, 'contract.create', 'maint_contract', contract.id, { number });
    return { id: contract.id };
  }

  async list(tx: TenantTx, ctx: Ctx) {
    const rows = await tx.maintContract.findMany({
      include: { customer: { select: { nameAr: true } } },
      orderBy: [{ status: 'asc' }, { endDate: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    const day = await today(tx, ctx.tenantId);
    const paid = await this.paidOf(
      tx,
      await tx.installment.findMany({
        where: {
          source: 'maint_contract',
          sourceId: { in: rows.map((r) => r.id) },
          cancelled: false,
        },
      }),
    );
    return rows.map((c) => {
      const open = paid.rows.filter((i) => i.sourceId === c.id && i.open !== '0');
      return {
        id: c.id,
        number: c.number,
        title: c.title,
        customer: c.customer.nameAr,
        startDate: iso(c.startDate),
        endDate: iso(c.endDate),
        amount: c.amount.toFixed(),
        billingMonths: c.billingMonths,
        state: stateOf(c, day),
        overdue: open.filter((i) => iso(i.dueDate) <= day).length,
      };
    });
  }

  async get(tx: TenantTx, ctx: Ctx, id: string) {
    const c = await tx.maintContract.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, nameAr: true, phone: true } },
        branch: { select: { id: true, nameAr: true } },
        taxCode: { select: { id: true, nameAr: true } },
        plans: {
          include: {
            equipment: { select: { id: true, code: true, name: true } },
            orders: {
              select: {
                id: true,
                number: true,
                status: true,
                dueDate: true,
                finishedOn: true,
                equipmentId: true,
              },
              orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!c) throw notFound();
    const rows = await tx.installment.findMany({
      where: { source: 'maint_contract', sourceId: id },
      orderBy: { seq: 'asc' },
    });
    const paid = await this.paidOf(tx, rows);
    const day = await today(tx, ctx.tenantId);
    const person = await people(
      tx,
      c.plans.map((p) => p.assigneeId),
    );
    // What is still to be raised: the dates after each plan's next one, up to the end.
    const planned = c.plans.flatMap((p) => {
      if (!p.isActive) return [];
      const dates: { date: string; equipment: (typeof p)['equipment'] }[] = [];
      const open = p.orders.some((o) => o.status === 'open' || o.status === 'in_progress');
      for (let n = 0; ; n += 1) {
        const d = monthsAfter(p.nextDue, n * p.every);
        if (d > (p.endsOn ?? c.endDate)) break;
        if (!(n === 0 && open)) dates.push({ date: iso(d), equipment: p.equipment });
      }
      return dates;
    });
    return {
      id: c.id,
      number: c.number,
      title: c.title,
      customer: c.customer,
      branch: { id: c.branch.id, name: c.branch.nameAr },
      taxCode: c.taxCode,
      startDate: iso(c.startDate),
      endDate: iso(c.endDate),
      endedOn: c.endedOn ? iso(c.endedOn) : null,
      billingMonths: c.billingMonths,
      amount: c.amount.toFixed(),
      visitMonths: c.visitMonths,
      includesParts: c.includesParts,
      notes: c.notes,
      state: stateOf(c, day),
      equipment: c.plans.map((p) => p.equipment),
      technicians: [...new Set(c.plans.flatMap((p) => person(p.assigneeId)?.email ?? []))],
      installments: paid.rows.map((r) => ({
        id: r.id,
        seq: r.seq,
        dueDate: iso(r.dueDate),
        periodFrom: r.periodFrom ? iso(r.periodFrom) : null,
        periodTo: r.periodTo ? iso(r.periodTo) : null,
        amount: r.amount.toFixed(),
        paid: r.paid,
        credited: r.credited,
        open: r.open,
        invoiceId: r.invoiceId,
        cancelled: r.cancelled,
        overdue: !r.cancelled && r.open !== '0' && iso(r.dueDate) <= day,
      })),
      visits: c.plans.flatMap((p) =>
        p.orders.map((o) => ({
          id: o.id,
          number: o.number,
          status: o.status,
          dueDate: o.dueDate ? iso(o.dueDate) : null,
          finishedOn: o.finishedOn ? iso(o.finishedOn) : null,
          equipment: p.equipment,
        })),
      ),
      planned: planned.sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  /** Invoices one instalment; sending it twice gives the invoice made the first time. */
  async invoice(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    postScope: BranchScope,
    contractId: string,
    installmentId: string,
  ): Promise<{ invoiceId: string }> {
    const c = await this.lock(tx, contractId);
    const row = await tx.installment.findUnique({ where: { id: installmentId } });
    if (!row || row.source !== 'maint_contract' || row.sourceId !== c.id) {
      throw new NotFoundException({ code: 'INSTALLMENT_NOT_FOUND' });
    }
    if (row.invoiceId && (await liveInvoices(tx, [row.invoiceId])).size) {
      return { invoiceId: row.invoiceId };
    }
    // A period that would start after an early end is never billed, again included.
    if (row.cancelled || (c.endedOn && row.periodFrom && row.periodFrom > c.endedOn)) {
      throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    }
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: c.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'WAREHOUSE_NOT_FOUND' });
    if (!inBranchScope(postScope, c.branchId)) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'sales.invoices.post',
      });
    }
    const text = `عقد صيانة ${c.number}، قسط ${row.seq}`;
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: c.customerId,
      warehouseId: warehouse.id,
      date: toDate(await today(tx, ctx.tenantId)),
      memo: text,
      lines: [
        {
          itemId: await this.item(tx, ctx),
          qty: '1',
          unitPrice: row.amount.toFixed(),
          priceIncludesTax: true,
          taxCodeId: c.taxCodeId,
          description: text,
        },
      ],
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    await tx.installment.update({
      where: { id: row.id },
      data: { invoiceId: doc.id },
      select: { id: true },
    });
    await audit(tx, ctx, 'contract.invoice', 'maint_contract', c.id, {
      number: c.number,
      seq: row.seq,
      invoiceId: doc.id,
    });
    return { invoiceId: doc.id };
  }

  /**
   * Ends a contract on a day: no visit after it, and instalments of periods that had not started
   * are dropped unless already invoiced.
   */
  async end(tx: TenantTx, ctx: Ctx, id: string, on: string) {
    const c = await this.lock(tx, id);
    if (c.status !== 'active') throw new ConflictException({ code: 'CONTRACT_ENDED' });
    let date = toDate(on);
    // One that has not started is called off altogether, as ending the day before it.
    const before = addDays(c.startDate, -1);
    if (date < before && iso(c.startDate) > (await today(tx, ctx.tenantId))) date = before;
    if (date < before || date > c.endDate) {
      throw new BadRequestException({ code: 'END_DATE_OUTSIDE_CONTRACT' });
    }
    const later = await tx.installment.findMany({
      where: {
        source: 'maint_contract',
        sourceId: id,
        cancelled: false,
        periodFrom: { gt: date },
      },
    });
    const live = await liveInvoices(
      tx,
      later.map((r) => r.invoiceId),
    );
    const drop = later.filter((r) => !r.invoiceId || !live.has(r.invoiceId));
    await tx.installment.updateMany({
      where: { id: { in: drop.map((r) => r.id) } },
      data: { cancelled: true },
    });
    // Plans, then their orders: the order every change of an order takes them in.
    await tx.$executeRaw`
      SELECT 1 FROM maint_plans WHERE contract_id = ${id}::uuid ORDER BY id FOR UPDATE`;
    const plans = await tx.maintPlan.findMany({ where: { contractId: id } });
    const planIds = plans.map((p) => p.id);
    await tx.maintPlan.updateMany({ where: { contractId: id }, data: { endsOn: date } });
    // Visits up to the end are still owed.
    await tx.maintPlan.updateMany({
      where: { contractId: id, nextDue: { gt: date } },
      data: { isActive: false },
    });
    await tx.$executeRaw`
      SELECT 1 FROM maint_orders WHERE plan_id = ANY(${planIds}::uuid[]) ORDER BY id FOR UPDATE`;
    // Visits raised for after the end, with nothing issued to them, are called off.
    const visits = await tx.maintOrder.findMany({
      where: {
        planId: { in: planIds },
        status: 'open',
        dueDate: { gt: date },
        issues: { none: {} },
      },
      select: { id: true },
    });
    await tx.maintOrder.updateMany({
      where: { id: { in: visits.map((v) => v.id) } },
      data: { status: 'cancelled', closeReason: 'أُنهي عقد الصيانة' },
    });
    await tx.maintContract.update({
      where: { id },
      data: { status: 'ended', endedOn: date },
      select: { id: true },
    });
    await audit(tx, ctx, 'contract.end', 'maint_contract', id, {
      number: c.number,
      on: iso(date),
      dropped: drop.length,
      cancelledVisits: visits.length,
    });
    // Invoiced ahead for time that will not be used: to be credited by hand.
    return { dropped: drop.length, ahead: later.length - drop.length };
  }

  private async lock(tx: TenantTx, id: string): Promise<Contract> {
    await tx.$executeRaw`SELECT 1 FROM maint_contracts WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.maintContract.findUnique({ where: { id } });
    if (!c) throw notFound();
    return c;
  }

  /** How much of each instalment is in: what its invoice no longer owes. */
  private async paidOf(
    tx: TenantTx,
    rows: Awaited<ReturnType<TenantTx['installment']['findMany']>>,
  ) {
    const live = await liveInvoices(
      tx,
      rows.map((r) => r.invoiceId),
    );
    const open = new Map(
      (live.size
        ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, [...live])
        : []
      ).map((i) => [i.id, i.open]),
    );
    // Credit notes lower what is owed without any money having come in.
    const notes = await tx.salesCreditNote.findMany({
      where: { invoiceId: { in: [...live] }, status: 'posted' },
      select: { invoiceId: true, total: true },
    });
    const creditedOf = new Map<string, string>();
    for (const n of notes) {
      creditedOf.set(n.invoiceId, add(creditedOf.get(n.invoiceId) ?? '0', n.total.toFixed()));
    }
    const atLeastZero = (v: string) => (compare(v, '0') > 0 ? v : '0');
    return {
      rows: rows.map((r) => {
        const billed = r.invoiceId && live.has(r.invoiceId) ? r.invoiceId : null;
        const left = billed ? atLeastZero(open.get(billed) ?? '0') : r.amount.toFixed();
        const credited = billed ? (creditedOf.get(billed) ?? '0') : '0';
        const paid = billed ? atLeastZero(sub(sub(r.amount.toFixed(), left), credited)) : '0';
        return { ...r, invoiceId: billed, paid, credited, open: left };
      }),
    };
  }

  private async item(tx: TenantTx, ctx: Ctx): Promise<string> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`maint_contract_item:${ctx.tenantId}`}, 0))`;
    for (const sku of ITEM_SKUS) {
      const found = await tx.item.findFirst({
        where: { sku },
        select: { id: true, isStocked: true, isActive: true },
      });
      if (found && !found.isStocked && found.isActive) return found.id;
      if (found) continue;
      const item = await tx.item.create({
        data: {
          tenantId: ctx.tenantId,
          sku,
          nameAr: 'عقد صيانة سنوي',
          nameEn: 'Maintenance contract',
          baseUnit: 'دفعة',
          isStocked: false,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'contract_item.create', 'item', item.id, { sku });
      return item.id;
    }
    throw new ConflictException({ code: 'CONTRACT_ITEM_MISSING' });
  }
}
