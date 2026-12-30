import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { allocate, compare, currencyDecimals } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import type { Grants } from '../authz/authz.service.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import type { Ctx } from '../restaurant/common.js';
import { addCharge, audit, lockLease, requireExact } from './common.js';
import { payCost, unusedPayment } from './costs.js';
import { OwnersService } from './owners.service.js';

export type BillKind = 'water' | 'electricity' | 'service';

const KINDS: Record<BillKind, string> = {
  water: 'فاتورة مياه',
  electricity: 'فاتورة كهرباء',
  service: 'خدمات مشتركة',
};

export interface SplitInput {
  propertyId: string;
  date?: string;
  total: string;
  /** A bill of one unit alone; otherwise it is split among the property's units. */
  unitId?: string;
  method?: 'equal' | 'area';
  /** Split among rented units only, so that no part falls on the owner. */
  occupiedOnly?: boolean;
}

export interface BillInput extends SplitInput {
  requestId: string;
  kind: BillKind;
  dueDate: string;
  note?: string | null;
  /** Where the bill was paid from, if it was paid now. */
  accountId?: string;
  expenseAccountId?: string;
  taxCodeId?: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class BillsService {
  constructor(
    private readonly owners: OwnersService,
    private readonly journal: JournalService,
  ) {}

  private async property(tx: TenantTx, scope: BranchScope, id: string) {
    const p = await tx.reProperty.findUnique({ where: { id } });
    if (!p || !inBranchScope(scope, p.branchId)) {
      throw new NotFoundException({ code: 'PROPERTY_NOT_FOUND' });
    }
    return p;
  }

  /** Who pays which part: each unit's amount, and the running contract it is asked from. */
  private async split(tx: TenantTx, propertyId: string, day: Date, input: SplitInput) {
    await requireExact(tx, input.total);
    if (compare(input.total, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    const all = await tx.reUnit.findMany({
      where: { propertyId, ...(input.unitId ? { id: input.unitId } : {}) },
      orderBy: { code: 'asc' },
    });
    if (input.unitId && !all.length) throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    const leases = await tx.reLease.findMany({
      where: {
        unitId: { in: all.map((u) => u.id) },
        // Who rented on the bill's date, even if the contract has ended since.
        startDate: { lte: day },
        OR: [
          { status: 'active', endDate: { gte: day } },
          { status: 'ended', endedOn: { gte: day } },
        ],
      },
      select: { id: true, unitId: true, customerId: true, ownerId: true },
    });
    const lease = new Map(leases.map((l) => [l.unitId, l]));
    // A sold or vacant unit keeps its part, charged to no one, so the tenants do not pay it.
    const units = all.filter((u) =>
      input.occupiedOnly ? lease.has(u.id) : !!input.unitId || u.isActive || lease.has(u.id),
    );
    if (!units.length) throw new ConflictException({ code: 'NO_UNITS_TO_SHARE' });
    let weights = units.map(() => '1');
    if (!input.unitId && input.method === 'area') {
      const missing = units.filter((u) => !u.area || u.area.lte(0));
      if (missing.length) {
        throw new ConflictException({
          code: 'AREA_MISSING',
          units: missing.map((u) => u.code).join('، '),
        });
      }
      weights = units.map((u) => u.area!.toFixed());
    }
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const amounts = allocate(input.total, weights, currencyDecimals(baseCurrency));
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: leases.map((l) => l.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    return units.map((u, i) => {
      const l = lease.get(u.id);
      return {
        unitId: u.id,
        unit: u.code,
        leaseId: l?.id ?? null,
        ownerId: l?.ownerId ?? null,
        tenant: l ? (customers.get(l.customerId) ?? null) : null,
        amount: amounts[i]!,
      };
    });
  }

  async preview(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: SplitInput) {
    const property = await this.property(tx, scope, input.propertyId);
    const day = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    const shares = await this.split(tx, property.id, day, input);
    return shares.map(({ unit, tenant, amount }) => ({ unit, tenant, amount }));
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    grants: Grants,
    payouts: BranchScope,
    input: BillInput,
  ) {
    const property = await this.property(tx, scope, input.propertyId);
    // The same request sent twice makes one bill.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.requestId}))`;
    const earlier = await tx.reBill.findUnique({ where: { id: input.requestId } });
    if (earlier) {
      if (
        earlier.propertyId !== property.id ||
        earlier.kind !== input.kind ||
        compare(earlier.total.toFixed(), input.total)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    const today = await companyDay(tx, ctx.tenantId);
    const day = toDate(input.date ?? today);
    if (day > toDate(today)) throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    const due = toDate(input.dueDate);
    if (due < day) throw new BadRequestException({ code: 'DUE_BEFORE_DATE' });
    const shares = await this.split(tx, property.id, day, input);
    const title = input.note ? `${KINDS[input.kind]}: ${input.note}` : KINDS[input.kind];
    let paid: { expenseEntryId: string | null; ownerMoveId: string | null } = {
      expenseEntryId: null,
      ownerMoveId: null,
    };
    const charged = shares.filter((s) => s.leaseId && compare(s.amount, '0') > 0);
    // The tenant's money goes to whoever owned the property when they signed.
    if (input.accountId && charged.some((s) => s.ownerId !== property.ownerId)) {
      throw new ConflictException({ code: 'BILL_OWNER_CHANGED' });
    }
    // Contracts before the owner, in one order, as everywhere else.
    const leases = new Map<string, Awaited<ReturnType<typeof lockLease>>>();
    for (const id of charged.map((s) => s.leaseId!).sort()) {
      const lease = await lockLease(tx, scope, id);
      if (lease.status === 'cancelled') throw new ConflictException({ code: 'LEASE_ENDED' });
      leases.set(id, lease);
    }
    if (input.accountId) {
      paid = await payCost(
        tx,
        ctx,
        { owners: this.owners, journal: this.journal },
        grants,
        payouts,
        property.ownerId,
        {
          requestId: input.requestId,
          date: iso(day),
          amount: input.total,
          branchId: property.branchId,
          accountId: input.accountId,
          expenseAccountId: input.expenseAccountId,
          taxCodeId: input.taxCodeId,
          title: title.slice(0, 160),
          memo: `${title} - ${property.name}`,
        },
      );
      await unusedPayment(tx, paid);
    }
    await tx.reBill.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        propertyId: property.id,
        kind: input.kind,
        billDate: day,
        dueDate: due,
        total: input.total,
        method: input.unitId ? 'unit' : (input.method ?? 'equal'),
        occupiedOnly: input.occupiedOnly ?? false,
        note: input.note ?? null,
        ...paid,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    for (const s of shares) {
      let chargeId: string | null = null;
      const lease = s.leaseId ? leases.get(s.leaseId) : undefined;
      if (lease) {
        chargeId = await addCharge(tx, ctx.tenantId, lease, {
          amount: s.amount,
          dueDate: due,
          note: `${title} بتاريخ ${iso(day).split('-').reverse().join('/')}`.slice(0, 200),
        });
      }
      await tx.reBillShare.create({
        data: {
          tenantId: ctx.tenantId,
          billId: input.requestId,
          unitId: s.unitId,
          leaseId: s.leaseId,
          chargeId,
          amount: s.amount,
        },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'bill.create', 're_bill', input.requestId, {
      kind: input.kind,
      total: input.total,
    });
    return { id: input.requestId };
  }

  async list(tx: TenantTx, scope: BranchScope) {
    const bills = await tx.reBill.findMany({
      where: branchWhere(scope),
      orderBy: [{ billDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
    const shares = await tx.reBillShare.findMany({
      where: { billId: { in: bills.map((b) => b.id) } },
    });
    const units = new Map(
      (
        await tx.reUnit.findMany({
          where: { id: { in: shares.map((s) => s.unitId) } },
          select: { id: true, code: true },
        })
      ).map((u) => [u.id, u.code]),
    );
    const properties = new Map(
      (
        await tx.reProperty.findMany({
          where: { id: { in: bills.map((b) => b.propertyId) } },
          select: { id: true, name: true, ownerId: true },
        })
      ).map((p) => [p.id, p]),
    );
    const leases = await tx.reLease.findMany({
      where: { id: { in: shares.flatMap((s) => s.leaseId ?? []) } },
      select: { id: true, customerId: true },
    });
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: leases.map((l) => l.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const tenant = new Map(leases.map((l) => [l.id, customers.get(l.customerId) ?? null]));
    // A payment taken back from the owner's statement is no longer paid.
    const reversed = new Set(
      (
        await tx.reOwnerMove.findMany({
          where: {
            id: { in: bills.flatMap((b) => b.ownerMoveId ?? []) },
            reversedAt: { not: null },
          },
          select: { id: true },
        })
      ).map((m) => m.id),
    );
    return bills.map((b) => ({
      id: b.id,
      branchId: b.branchId,
      property: properties.get(b.propertyId)?.name ?? '',
      managed: !!properties.get(b.propertyId)?.ownerId,
      kind: b.kind,
      note: b.note,
      date: iso(b.billDate),
      dueDate: iso(b.dueDate),
      total: b.total.toFixed(),
      paid:
        b.ownerMoveId && !reversed.has(b.ownerMoveId)
          ? 'owner'
          : b.expenseEntryId
            ? 'company'
            : null,
      cancelled: !!b.cancelledAt,
      shares: shares
        .filter((s) => s.billId === b.id)
        .map((s) => ({
          unit: units.get(s.unitId) ?? '',
          tenant: s.leaseId ? (tenant.get(s.leaseId) ?? null) : null,
          amount: s.amount.toFixed(),
          charged: s.chargeId !== null,
        }))
        .sort((a, z) => a.unit.localeCompare(z.unit)),
    }));
  }

  /**
   * Takes the charges off the contracts, as long as none was billed or collected. The owner's money
   * comes back; a company expense voucher is reversed from the accounts, where it was recorded.
   */
  async cancel(tx: TenantTx, ctx: Ctx, scope: BranchScope, payouts: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM re_bills WHERE id = ${id}::uuid FOR UPDATE`;
    const bill = await tx.reBill.findUnique({ where: { id } });
    if (!bill || !inBranchScope(scope, bill.branchId)) {
      throw new NotFoundException({ code: 'BILL_NOT_FOUND' });
    }
    if (bill.cancelledAt) throw new ConflictException({ code: 'BILL_CANCELLED' });
    const shares = await tx.reBillShare.findMany({
      where: { billId: id, chargeId: { not: null } },
      orderBy: { leaseId: 'asc' },
    });
    for (const s of shares) await lockLease(tx, scope, s.leaseId!);
    const ids = shares.map((s) => s.chargeId!);
    const rows = await tx.installment.findMany({
      where: { id: { in: ids } },
      select: { invoiceId: true },
    });
    const billed = await liveInvoices(
      tx,
      rows.map((r) => r.invoiceId),
    );
    const collected = await tx.reCollection.count({
      where: { installmentId: { in: ids }, reversedAt: null },
    });
    if (billed.size || collected) throw new ConflictException({ code: 'CHARGE_HAS_MONEY' });
    if (bill.ownerMoveId) {
      if (!inBranchScope(payouts, bill.branchId)) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'realestate.payouts',
        });
      }
      const move = await tx.reOwnerMove.findUniqueOrThrow({ where: { id: bill.ownerMoveId } });
      if (!move.reversedAt) await this.owners.reverseMove(tx, ctx, payouts, move.id);
    }
    // Kept as cancelled: a reversed collection still points at them.
    await tx.installment.updateMany({ where: { id: { in: ids } }, data: { cancelled: true } });
    await tx.reBill.update({
      where: { id },
      data: { cancelledAt: new Date() },
      select: { id: true },
    });
    await audit(tx, ctx, 'bill.cancel', 're_bill', id, {});
    return { id };
  }
}
