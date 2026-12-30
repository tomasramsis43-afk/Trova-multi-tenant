import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { createExpenseVoucher } from '../accounting/expense-voucher.js';
import { JournalService } from '../accounting/journal.service.js';
import { AuthzService, type Grants } from '../authz/authz.service.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import type { Ctx } from '../restaurant/common.js';
import { addCharge, audit, lockLease, requireExact } from './common.js';
import { OwnersService } from './owners.service.js';

export interface RequestInput {
  unitId: string;
  title: string;
  details?: string | null;
  date?: string;
}

export interface CloseInput {
  /** Chosen by the caller: sending the same one again pays once. */
  requestId: string;
  date?: string;
  cost?: string;
  /** Where the money left from; required with a cost. */
  accountId?: string;
  /** Company-owned property only: which expense it is, and its tax. */
  expenseAccountId?: string;
  taxCodeId?: string;
  /** Asked from the tenant on the running contract. */
  recharge?: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class RequestsService {
  constructor(
    private readonly owners: OwnersService,
    private readonly journal: JournalService,
  ) {}

  private async unit(tx: TenantTx, scope: BranchScope, id: string) {
    const unit = await tx.reUnit.findUnique({ where: { id } });
    const property = unit
      ? await tx.reProperty.findUnique({ where: { id: unit.propertyId } })
      : null;
    if (!unit || !property || !inBranchScope(scope, property.branchId)) {
      throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    }
    return { unit, property };
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: RequestInput) {
    const { unit, property } = await this.unit(tx, scope, input.unitId);
    const today = await companyDay(tx, ctx.tenantId);
    const day = toDate(input.date ?? today);
    if (day > toDate(today)) throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    // Who lives there now, if anyone.
    const lease = await tx.reLease.findFirst({
      where: {
        unitId: unit.id,
        status: 'active',
        startDate: { lte: day },
        endDate: { gte: day },
      },
      select: { id: true },
    });
    const row = await tx.reRequest.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        unitId: unit.id,
        leaseId: lease?.id ?? null,
        title: input.title,
        details: input.details ?? null,
        reportedOn: day,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.create', 're_request', row.id, { title: input.title });
    return { id: row.id };
  }

  async list(tx: TenantTx, scope: BranchScope, status?: 'open' | 'done' | 'cancelled') {
    const rows = await tx.reRequest.findMany({
      where: { ...(status ? { status } : {}), ...branchWhere(scope) },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const units = await tx.reUnit.findMany({
      where: { id: { in: rows.map((r) => r.unitId) } },
      select: { id: true, code: true, propertyId: true },
    });
    const properties = new Map(
      (
        await tx.reProperty.findMany({
          where: { id: { in: units.map((u) => u.propertyId) } },
          select: { id: true, name: true, ownerId: true },
        })
      ).map((p) => [p.id, p]),
    );
    const unit = new Map(units.map((u) => [u.id, u]));
    const leases = await tx.reLease.findMany({
      where: { id: { in: rows.flatMap((r) => r.leaseId ?? []) } },
      select: { id: true, customerId: true, status: true },
    });
    const names = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: leases.map((l) => l.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const lease = new Map(leases.map((l) => [l.id, l]));
    return rows.map((r) => {
      const u = unit.get(r.unitId)!;
      const p = properties.get(u.propertyId)!;
      const l = r.leaseId ? lease.get(r.leaseId) : undefined;
      return {
        id: r.id,
        branchId: r.branchId,
        title: r.title,
        details: r.details,
        status: r.status,
        reportedOn: iso(r.reportedOn),
        closedOn: r.closedOn ? iso(r.closedOn) : null,
        cost: r.cost?.toFixed() ?? null,
        recharged: r.chargeId !== null,
        unit: u.code,
        property: p.name,
        managed: p.ownerId !== null,
        tenant: l ? (names.get(l.customerId) ?? null) : null,
        chargeable: l?.status === 'active',
      };
    });
  }

  /** The accounts a company-paid repair may be booked to. */
  async expenseAccounts(tx: TenantTx) {
    const rows = await tx.account.findMany({
      where: { type: 'expense', isActive: true, isPostable: true, controlKind: null },
      select: { id: true, code: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    return rows;
  }

  private async open(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM re_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.reRequest.findUnique({ where: { id } });
    if (!row || !inBranchScope(scope, row.branchId)) {
      throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    }
    if (row.status !== 'open') throw new ConflictException({ code: 'REQUEST_CLOSED' });
    return row;
  }

  /** The same payment cannot close two requests. */
  private async unused(tx: TenantTx, link: { ownerMoveId?: string; expenseEntryId?: string }) {
    if (await tx.reRequest.count({ where: link })) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
  }

  /**
   * The work is done. A cost is booked as the company's expense, or taken out of the owner's money
   * for a managed property; and what the tenant must pay of it becomes a charge on their contract.
   */
  async done(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    grants: Grants,
    payouts: BranchScope,
    id: string,
    input: CloseInput,
  ) {
    const row = await this.open(tx, scope, id);
    const day = input.date ?? (await companyDay(tx, ctx.tenantId));
    const { property } = await this.unit(tx, scope, row.unitId);
    let expenseEntryId: string | null = null;
    let ownerMoveId: string | null = null;
    if (input.cost) {
      await requireExact(tx, input.cost);
      if (compare(input.cost, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      if (property.ownerId) {
        if (!inBranchScope(payouts, row.branchId)) {
          throw new ForbiddenException({
            code: 'PERMISSION_DENIED',
            permission: 'realestate.payouts',
          });
        }
        ownerMoveId = (
          await this.owners.pay(tx, ctx, payouts, property.ownerId, 'expense', {
            requestId: input.requestId,
            branchId: row.branchId,
            accountId: input.accountId,
            date: day,
            amount: input.cost,
            note: row.title,
          })
        ).id;
        await this.unused(tx, { ownerMoveId });
      } else {
        if (!AuthzService.allows(grants, 'accounting.journal.post')) {
          throw new ForbiddenException({
            code: 'PERMISSION_DENIED',
            permission: 'accounting.journal.post',
          });
        }
        if (!input.expenseAccountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
        const voucher = await createExpenseVoucher(tx, this.journal, ctx, grants, {
          requestId: input.requestId,
          date: day,
          branchId: row.branchId,
          payee: row.title.slice(0, 160),
          cashAccountId: input.accountId,
          expenseAccountId: input.expenseAccountId,
          total: input.cost,
          taxCodeId: input.taxCodeId,
          memo: `صيانة ${property.name}: ${row.title}`.slice(0, 500),
        });
        // A voucher waiting for approval is not yet a cost; refusing it would strand the request.
        if (voucher.status === 'pending_approval') {
          throw new ConflictException({ code: 'EXPENSE_NEEDS_APPROVAL' });
        }
        expenseEntryId = voucher.entryId;
        await this.unused(tx, { expenseEntryId });
      }
    }
    let chargeId: string | null = null;
    if (input.recharge) {
      await requireExact(tx, input.recharge);
      if (!row.leaseId) throw new ConflictException({ code: 'NO_TENANT_TO_CHARGE' });
      const lease = await lockLease(tx, scope, row.leaseId);
      if (lease.status !== 'active') throw new ConflictException({ code: 'NO_TENANT_TO_CHARGE' });
      chargeId = await addCharge(tx, ctx.tenantId, lease, {
        amount: input.recharge,
        dueDate: toDate(day),
        note: `صيانة: ${row.title}`.slice(0, 200),
      });
    }
    await tx.reRequest.update({
      where: { id },
      data: {
        status: 'done',
        closedOn: toDate(day),
        cost: input.cost ?? null,
        expenseEntryId,
        ownerMoveId,
        chargeId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.done', 're_request', id, {
      cost: input.cost ?? null,
      recharge: input.recharge ?? null,
    });
    return { id };
  }

  async cancel(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    await this.open(tx, scope, id);
    await tx.reRequest.update({
      where: { id },
      data: { status: 'cancelled' },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.cancel', 're_request', id, {});
    return { id };
  }
}
