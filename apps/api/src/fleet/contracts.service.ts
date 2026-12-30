// Monthly transport contracts: a fixed price a month, billed once for each month.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { requireExact } from '../real-estate/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, invoiceNets, iso, isoOrNull, requireBranch, type Ctx } from './common.js';
import { TripsService } from './trips.service.js';

export interface ContractInput {
  branchId: string;
  customerId: string;
  description: string;
  monthlyPrice: string;
  taxCodeId: string;
  startDate: string;
  endDate?: string | null;
}
export interface ContractPatch {
  description?: string;
  monthlyPrice?: string;
  taxCodeId?: string;
  endDate?: string | null;
}

const monthOf = (d: Date): string => iso(d).slice(0, 7);

@Injectable()
export class FleetContractsService {
  constructor(
    private readonly trips: TripsService,
    private readonly invoices: SalesInvoiceService,
  ) {}

  /** The bills of each contract that still count: a month credited whole can be billed again. */
  private async bills(tx: TenantTx, contractIds: string[]) {
    const rows = await tx.flContractInvoice.findMany({
      where: { contractId: { in: contractIds } },
      orderBy: [{ month: 'desc' }, { createdAt: 'desc' }],
    });
    const nets = await invoiceNets(
      tx,
      rows.map((r) => r.invoiceId),
    );
    return rows.filter((r) => compare(nets.get(r.invoiceId) ?? '0', '0') > 0);
  }

  async list(tx: TenantTx, ctx: Ctx, scope: BranchScope) {
    const rows = await tx.flContract.findMany({
      where: branchWhere(scope),
      orderBy: [{ startDate: 'desc' }, { number: 'desc' }],
    });
    const ids = rows.map((c) => c.id);
    const [customers, bills, trips] = await Promise.all([
      tx.customer.findMany({
        where: { id: { in: rows.map((c) => c.customerId) } },
        select: { id: true, nameAr: true },
      }),
      this.bills(tx, ids),
      tx.flTrip.groupBy({
        by: ['contractId'],
        where: { contractId: { in: ids }, status: { not: 'cancelled' } },
        _count: { _all: true },
      }),
    ]);
    const name = new Map(customers.map((c) => [c.id, c.nameAr]));
    const count = new Map(trips.map((t) => [t.contractId, t._count._all]));
    const thisMonth = (await companyDay(tx, ctx.tenantId)).slice(0, 7);
    return rows.map((c) => {
      const billed = bills
        .filter((b) => b.contractId === c.id)
        .map((b) => ({ month: monthOf(b.month), invoiceId: b.invoiceId }));
      // The months from its start to this month (or its end) that have no bill yet.
      const last = c.endDate && monthOf(c.endDate) < thisMonth ? monthOf(c.endDate) : thisMonth;
      const due: string[] = [];
      const d = new Date(Date.UTC(c.startDate.getUTCFullYear(), c.startDate.getUTCMonth(), 1));
      for (; monthOf(d) <= last; d.setUTCMonth(d.getUTCMonth() + 1)) {
        if (!billed.some((b) => b.month === monthOf(d))) due.push(monthOf(d));
      }
      return {
        id: c.id,
        number: c.number,
        branchId: c.branchId,
        customerId: c.customerId,
        customer: name.get(c.customerId) ?? '',
        description: c.description,
        monthlyPrice: c.monthlyPrice.toFixed(),
        taxCodeId: c.taxCodeId,
        startDate: iso(c.startDate),
        endDate: isoOrNull(c.endDate),
        trips: count.get(c.id) ?? 0,
        billed,
        due,
      };
    });
  }

  private async tax(tx: TenantTx, id: string): Promise<void> {
    const tax = await tx.taxCode.findUnique({ where: { id }, select: { isActive: true } });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: ContractInput) {
    requireBranch(scope, input.branchId, 'BRANCH_NOT_FOUND');
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { code: true },
    });
    if (!branch) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    await this.tax(tx, input.taxCodeId);
    await requireExact(tx, input.monthlyPrice);
    const start = toDate(input.startDate);
    const end = input.endDate ? toDate(input.endDate) : null;
    if (end && end < start) throw new BadRequestException({ code: 'DATES_INVALID' });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      branch.code,
      'TRC',
      start.getUTCFullYear(),
    );
    const contract = await tx.flContract.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        number,
        customerId: input.customerId,
        description: input.description,
        monthlyPrice: input.monthlyPrice,
        taxCodeId: input.taxCodeId,
        startDate: start,
        endDate: end,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'contract.create', 'fl_contract', contract.id, { number });
    return { id: contract.id, number };
  }

  private async lock(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM fl_contracts WHERE id = ${id}::uuid FOR UPDATE`;
    const contract = await tx.flContract.findUnique({ where: { id } });
    if (!contract) throw new NotFoundException({ code: 'CONTRACT_NOT_FOUND' });
    requireBranch(scope, contract.branchId, 'CONTRACT_NOT_FOUND');
    return contract;
  }

  /** A new price applies to months not yet billed. */
  async update(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, patch: ContractPatch) {
    const c = await this.lock(tx, scope, id);
    if (patch.monthlyPrice !== undefined) await requireExact(tx, patch.monthlyPrice);
    if (patch.taxCodeId !== undefined) await this.tax(tx, patch.taxCodeId);
    const end = patch.endDate === undefined ? undefined : patch.endDate && toDate(patch.endDate);
    if (end) {
      if (end < c.startDate) throw new BadRequestException({ code: 'DATES_INVALID' });
      // It cannot end before a trip made under it, or before a month already billed.
      const trips = await tx.flTrip.count({
        where: { contractId: id, status: { not: 'cancelled' }, tripDate: { gt: end } },
      });
      const billed = (await this.bills(tx, [id])).some((b) => monthOf(b.month) > monthOf(end));
      if (trips || billed) throw new ConflictException({ code: 'CONTRACT_HAS_LATER' });
    }
    await tx.flContract.update({
      where: { id },
      data: {
        description: patch.description,
        monthlyPrice: patch.monthlyPrice,
        taxCodeId: patch.taxCodeId,
        endDate: end,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'contract.update', 'fl_contract', id, patch);
  }

  /** The invoice of one month: the full monthly price, dated today. */
  async bill(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, month: string) {
    const c = await this.lock(tx, scope, id);
    const today = await companyDay(tx, ctx.tenantId);
    if (
      month < monthOf(c.startDate) ||
      month > today.slice(0, 7) ||
      (c.endDate && month > monthOf(c.endDate))
    ) {
      throw new BadRequestException({ code: 'CONTRACT_MONTH_INVALID' });
    }
    if ((await this.bills(tx, [id])).some((b) => monthOf(b.month) === month)) {
      throw new ConflictException({ code: 'CONTRACT_MONTH_BILLED' });
    }
    await this.tax(tx, c.taxCodeId);
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: c.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const itemId = await this.trips.tripItem(tx, ctx);
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: c.customerId,
      warehouseId: warehouse.id,
      date: toDate(today),
      memo: `عقد نقل ${c.number} عن شهر ${month}`,
      lines: [
        {
          itemId,
          description: `${c.number} ${c.description} (${month})`.slice(0, 500),
          qty: '1',
          unitPrice: c.monthlyPrice.toFixed(),
          taxCodeId: c.taxCodeId,
        },
      ],
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    await tx.flContractInvoice.create({
      data: {
        tenantId: ctx.tenantId,
        contractId: id,
        month: toDate(`${month}-01`),
        invoiceId: doc.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'contract.invoice', 'fl_contract', id, { month });
    return { invoiceId: doc.id };
  }
}
