import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { reversalLines } from '../accounting/reversal-lines.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import type { Ctx } from '../restaurant/common.js';
import { CreditNoteService } from '../sales/credit-note.service.js';
import { nextSalesNumber } from '../sales/posting.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import {
  audit,
  lockLease,
  lockOwner,
  lockSettings,
  ownerFunds,
  requireActive,
  requireExact,
  soldUnits,
  tenantDeposits,
  voided,
} from './common.js';
import { schedule } from './schedule.js';

export interface LeaseInput {
  unitId: string;
  customerId: string;
  startDate: string;
  months: number;
  frequencyMonths: number;
  amount: string;
  escalationPercent?: string;
  deposit?: string;
  taxCodeId: string;
  externalNo?: string | null;
  notes?: string | null;
  renewedFromId?: string;
}

/** A renewal keeps the unit and the tenant; the rest is agreed again. */
export type RenewInput = Omit<LeaseInput, 'unitId' | 'customerId' | 'renewedFromId'>;

export interface LeaseEdit {
  externalNo?: string | null;
  notes?: string | null;
  deposit?: string;
  taxCodeId?: string;
}

export interface RepriceInput {
  /** The first period that costs the new amount. */
  from: string;
  amount: string;
}

export interface CollectInput {
  /** Chosen by the caller: sending the same one again takes the money once. */
  requestId: string;
  accountId: string;
  amount: string;
  date?: string;
}

export interface DepositInput {
  requestId: string;
  kind: 'receive' | 'refund' | 'deduct';
  amount: string;
  accountId?: string;
  date?: string;
}

/** The desk works inside the contract's branch: its warehouse and its cash accounts. */
const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

const iso = (d: Date) => d.toISOString().slice(0, 10);

type InstallmentRow = {
  id: string;
  sourceId: string;
  amount: { toFixed(): string };
  invoiceId: string | null;
  cancelled: boolean;
};

@Injectable()
export class LeasesService {
  constructor(
    private readonly creditNotes: CreditNoteService,
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  /** What the forms need. */
  async options(tx: TenantTx, scope: BranchScope) {
    const branches = await tx.branch.findMany({
      where: {
        isActive: true,
        ...(scope.kind === 'company' ? {} : { id: { in: [...scope.ids] } }),
      },
      select: { id: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const out = [];
    for (const b of branches) {
      const accounts = (await receivingAccounts(tx, deskScope(b.id)))
        .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
        .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr }));
      out.push({ ...b, accounts });
    }
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true, rate: true },
      orderBy: { code: 'asc' },
    });
    return {
      currency: baseCurrency,
      branches: out,
      taxCodes: taxCodes.map((t) => ({ id: t.id, nameAr: t.nameAr, rate: t.rate.toFixed() })),
    };
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: LeaseInput) {
    // Two contracts for one unit queue here, so their dates cannot both pass the check.
    await tx.$executeRaw`SELECT 1 FROM re_units WHERE id = ${input.unitId}::uuid FOR UPDATE`;
    const unit = await tx.reUnit.findUnique({ where: { id: input.unitId } });
    const property = unit
      ? await tx.reProperty.findUnique({ where: { id: unit.propertyId } })
      : null;
    if (
      !unit?.isActive ||
      !property?.isActive ||
      (scope.kind !== 'company' && !scope.ids.has(property.branchId))
    ) {
      throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    }
    if ((await soldUnits(tx, [unit.id])).size) {
      throw new ConflictException({ code: 'UNIT_SOLD' });
    }
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    await requireExact(tx, input.deposit ?? '0');
    const start = toDate(input.startDate);
    const plan = schedule({
      start,
      months: input.months,
      frequencyMonths: input.frequencyMonths,
      amount: input.amount,
      escalationPercent: input.escalationPercent ?? '0',
      currency: baseCurrency,
    });
    if (!plan.length) throw new BadRequestException({ code: 'LEASE_PERIODS_INVALID' });
    if (plan.some((p) => compare(p.amount, '0') <= 0)) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const end = plan[plan.length - 1]!.periodTo;
    const overlap = await tx.reLease.findMany({
      where: { unitId: unit.id, startDate: { lte: end }, endDate: { gte: start } },
      select: { status: true, endedOn: true },
    });
    // An ended contract holds the unit only up to the day it ended.
    if (overlap.some((l) => l.status === 'active' || (l.endedOn && l.endedOn >= start))) {
      throw new ConflictException({ code: 'UNIT_ALREADY_LEASED' });
    }
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: property.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      property.branchId,
      branch.code,
      'LSE',
      start.getUTCFullYear(),
    );
    const lease = await tx.reLease.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        unitId: unit.id,
        customerId: input.customerId,
        ownerId: property.ownerId,
        feePercent: property.ownerId ? property.feePercent : 0,
        number,
        startDate: start,
        endDate: end,
        frequencyMonths: input.frequencyMonths,
        amount: input.amount,
        escalationPercent: input.escalationPercent ?? '0',
        deposit: input.deposit ?? '0',
        taxCodeId: input.taxCodeId,
        externalNo: input.externalNo ?? null,
        notes: input.notes ?? null,
        renewedFromId: input.renewedFromId ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.installment.createMany({
      data: plan.map((p) => ({
        ...p,
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        source: 'lease',
        sourceId: lease.id,
        customerId: input.customerId,
      })),
    });
    await audit(tx, ctx, 'lease.create', 're_lease', lease.id, { number });
    return { id: lease.id, number };
  }

  /**
   * The next contract for the same unit and tenant. The deposit held moves to it, up to what the
   * new contract asks; anything above stays on the old one to be returned.
   */
  async renew(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: RenewInput) {
    const old = await lockLease(tx, scope, id);
    if (old.status === 'cancelled') throw new ConflictException({ code: 'LEASE_ENDED' });
    if (await tx.reLease.count({ where: { renewedFromId: id } })) {
      throw new ConflictException({ code: 'LEASE_ALREADY_RENEWED' });
    }
    const last = old.endedOn ?? old.endDate;
    if (toDate(input.startDate) <= last) {
      throw new BadRequestException({ code: 'RENEWAL_STARTS_TOO_EARLY' });
    }
    const made = await this.create(tx, ctx, scope, {
      ...input,
      unitId: old.unitId,
      customerId: old.customerId,
      renewedFromId: id,
    });
    const held = this.held(await tx.reDepositMove.findMany({ where: { leaseId: id } }));
    const wanted = input.deposit ?? '0';
    const carried = compare(held, wanted) < 0 ? held : wanted;
    if (compare(carried, '0') > 0) {
      const date = toDate(await companyDay(tx, ctx.tenantId));
      for (const [leaseId, kind] of [
        [id, 'carry_out'],
        [made.id, 'carry_in'],
      ] as const) {
        await tx.reDepositMove.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            branchId: old.branchId,
            leaseId,
            kind,
            date,
            amount: carried,
            createdBy: ctx.userId,
          },
          select: { id: true },
        });
      }
    }
    await audit(tx, ctx, 'lease.renew', 're_lease', id, { renewal: made.number, carried });
    return made;
  }

  /** The parts of a contract that may change without touching its instalments. */
  async edit(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: LeaseEdit) {
    const lease = await lockLease(tx, scope, id);
    requireActive(lease);
    if (input.taxCodeId) {
      const tax = await tx.taxCode.findUnique({
        where: { id: input.taxCodeId },
        select: { isActive: true },
      });
      if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    }
    if (input.deposit !== undefined) {
      await requireExact(tx, input.deposit);
      const held = this.held(await tx.reDepositMove.findMany({ where: { leaseId: id } }));
      if (compare(input.deposit, held) < 0) {
        throw new ConflictException({ code: 'DEPOSIT_BELOW_HELD', held });
      }
    }
    await tx.reLease.update({ where: { id }, data: input, select: { id: true } });
    await audit(tx, ctx, 'lease.update', 're_lease', id, {
      before: {
        externalNo: lease.externalNo,
        notes: lease.notes,
        deposit: lease.deposit.toFixed(),
        taxCodeId: lease.taxCodeId,
      },
      after: input,
    });
    return { id };
  }

  /**
   * A new rent from a period on. Only periods nothing was billed or collected for change; the
   * contract's yearly raise still applies to the years after.
   */
  async reprice(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: RepriceInput) {
    const lease = await lockLease(tx, scope, id);
    requireActive(lease);
    await requireExact(tx, input.amount);
    if (compare(input.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    const rows = await tx.installment.findMany({
      where: {
        source: 'lease',
        sourceId: id,
        cancelled: false,
        periodFrom: { gte: toDate(input.from) },
      },
      orderBy: { seq: 'asc' },
    });
    const paid = await this.paidOf(tx, rows, new Set(lease.ownerId ? [id] : []));
    const open = rows.filter((r) => {
      const p = paid.get(r.id)!;
      return !p.invoiceId && compare(p.paid, '0') === 0;
    });
    if (!open.length) throw new ConflictException({ code: 'NO_INSTALLMENTS_TO_CHANGE' });
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const factor = add('1', div(lease.escalationPercent.toFixed(), '100', 6));
    const yearOf = (seq: number) => Math.floor(((seq - 1) * lease.frequencyMonths) / 12);
    const base = yearOf(open[0]!.seq);
    let first = '';
    for (const r of open) {
      let amount = input.amount;
      for (let y = base; y < yearOf(r.seq); y += 1) amount = mul(amount, factor);
      amount = roundToCurrency(amount, baseCurrency);
      first ||= amount;
      await tx.installment.update({
        where: { id: r.id },
        data: { amount },
        select: { id: true },
      });
    }
    // The contract's quoted amount follows only a change that has taken effect.
    if (open[0]!.periodFrom! <= toDate(await companyDay(tx, ctx.tenantId))) {
      await tx.reLease.update({ where: { id }, data: { amount: first }, select: { id: true } });
    }
    await audit(tx, ctx, 'lease.reprice', 're_lease', id, {
      from: input.from,
      before: lease.amount.toFixed(),
      after: first,
      changed: open.length,
    });
    return { changed: open.length, kept: rows.length - open.length };
  }

  /** The company's clauses printed on its contracts. */
  async terms(tx: TenantTx) {
    const s = await tx.reSettings.findFirst({ select: { contractTerms: true } });
    return { contractTerms: s?.contractTerms ?? null };
  }

  async saveTerms(tx: TenantTx, ctx: Ctx, contractTerms: string | null) {
    await lockSettings(tx, ctx.tenantId);
    await tx.reSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { contractTerms },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'terms.update', 're_settings', ctx.tenantId, {});
    return { contractTerms };
  }

  /**
   * How much of each instalment is in: for the company's own property what its invoice no longer
   * owes, for another owner's the rent collected and not reversed.
   */
  private async paidOf(
    tx: TenantTx,
    rows: InstallmentRow[],
    managed: ReadonlySet<string>,
  ): Promise<Map<string, { paid: string; invoiceId: string | null }>> {
    const out = new Map<string, { paid: string; invoiceId: string | null }>();
    const own = rows.filter((r) => !managed.has(r.sourceId));
    const live = await liveInvoices(
      tx,
      own.map((r) => r.invoiceId),
    );
    const open = new Map(
      (live.size
        ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, [...live])
        : []
      ).map((i) => [i.id, i.open]),
    );
    for (const r of own) {
      const billed = r.invoiceId && live.has(r.invoiceId) ? r.invoiceId : null;
      out.set(r.id, {
        paid: billed ? sub(r.amount.toFixed(), open.get(billed) ?? '0') : '0',
        invoiceId: billed,
      });
    }
    const ids = rows.filter((r) => managed.has(r.sourceId)).map((r) => r.id);
    const taken = ids.length
      ? await tx.reCollection.groupBy({
          by: ['installmentId'],
          where: { installmentId: { in: ids }, reversedAt: null },
          _sum: { amount: true },
        })
      : [];
    const got = new Map(taken.map((t) => [t.installmentId, t._sum.amount?.toFixed() ?? '0']));
    for (const id of ids) out.set(id, { paid: got.get(id) ?? '0', invoiceId: null });
    return out;
  }

  private async names(tx: TenantTx, leases: { customerId: string; unitId: string }[]) {
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: leases.map((l) => l.customerId) } },
          select: { id: true, nameAr: true, phone: true, vatNumber: true },
        })
      ).map((c) => [c.id, c]),
    );
    const units = await tx.reUnit.findMany({
      where: { id: { in: leases.map((l) => l.unitId) } },
      select: { id: true, code: true, propertyId: true, kind: true, floor: true, area: true },
    });
    const properties = new Map(
      (
        await tx.reProperty.findMany({
          where: { id: { in: units.map((u) => u.propertyId) } },
          select: { id: true, name: true, address: true },
        })
      ).map((p) => [p.id, p]),
    );
    const unit = new Map(
      units.map((u) => [
        u.id,
        {
          code: u.code,
          kind: u.kind,
          floor: u.floor,
          area: u.area?.toFixed() ?? null,
          property: properties.get(u.propertyId)?.name ?? '',
          address: properties.get(u.propertyId)?.address ?? null,
        },
      ]),
    );
    return { customers, unit };
  }

  /** `endingWithin`: only those running out in that many days, the soonest first. */
  async list(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    status?: 'active' | 'ended',
    endingWithin?: number,
  ) {
    let ending = {};
    if (endingWithin !== undefined) {
      const from = toDate(await companyDay(tx, ctx.tenantId));
      const to = new Date(from.getTime() + endingWithin * 86_400_000);
      // A contract already renewed needs no one's attention.
      const renewed = await tx.reLease.findMany({
        where: { renewedFromId: { not: null } },
        select: { renewedFromId: true },
      });
      ending = {
        endDate: { gte: from, lte: to },
        id: { notIn: renewed.map((r) => r.renewedFromId!) },
      };
    }
    const leases = await tx.reLease.findMany({
      where: { ...(status ? { status } : {}), ...ending, ...branchWhere(scope) },
      orderBy: endingWithin === undefined ? { createdAt: 'desc' } : { endDate: 'asc' },
      take: 500,
    });
    const { customers, unit } = await this.names(tx, leases);
    return leases.map((l) => ({
      id: l.id,
      number: l.number,
      tenant: customers.get(l.customerId)?.nameAr ?? '',
      property: unit.get(l.unitId)?.property ?? '',
      unit: unit.get(l.unitId)?.code ?? '',
      startDate: iso(l.startDate),
      endDate: iso(l.endDate),
      amount: l.amount.toFixed(),
      frequencyMonths: l.frequencyMonths,
      status: l.status,
      managed: l.ownerId !== null,
    }));
  }

  /** The owner of the property a contract was signed for, if not the company's own. */
  private async ownerName(tx: TenantTx, ownerId: string | null): Promise<string | null> {
    if (!ownerId) return null;
    return (await tx.reOwner.findUnique({ where: { id: ownerId } }))?.name ?? null;
  }

  async get(tx: TenantTx, scope: BranchScope, id: string) {
    const l = await tx.reLease.findUnique({ where: { id } });
    if (!l || (scope.kind !== 'company' && !scope.ids.has(l.branchId))) {
      throw new NotFoundException({ code: 'LEASE_NOT_FOUND' });
    }
    const { customers, unit } = await this.names(tx, [l]);
    const rows = await tx.installment.findMany({
      where: { source: 'lease', sourceId: id },
      orderBy: { seq: 'asc' },
    });
    const paid = await this.paidOf(tx, rows, new Set(l.ownerId ? [id] : []));
    const renewal = await tx.reLease.findFirst({
      where: { renewedFromId: id },
      select: { id: true, number: true },
    });
    const from = l.renewedFromId
      ? await tx.reLease.findUnique({
          where: { id: l.renewedFromId },
          select: { id: true, number: true },
        })
      : null;
    const collections = await tx.reCollection.findMany({
      where: { installmentId: { in: rows.map((r) => r.id) } },
      orderBy: { createdAt: 'asc' },
    });
    const accounts = new Map(
      (
        await tx.account.findMany({
          where: { id: { in: collections.map((c) => c.accountId) } },
          select: { id: true, code: true, nameAr: true },
        })
      ).map((a) => [a.id, `${a.code} ${a.nameAr}`]),
    );
    const moves = await tx.reDepositMove.findMany({
      where: { leaseId: id },
      orderBy: { createdAt: 'asc' },
    });
    return {
      id: l.id,
      number: l.number,
      branchId: l.branchId,
      tenant: customers.get(l.customerId)?.nameAr ?? '',
      phone: customers.get(l.customerId)?.phone ?? null,
      tenantVat: customers.get(l.customerId)?.vatNumber ?? null,
      property: unit.get(l.unitId)?.property ?? '',
      address: unit.get(l.unitId)?.address ?? null,
      unit: unit.get(l.unitId)?.code ?? '',
      unitKind: unit.get(l.unitId)?.kind,
      floor: unit.get(l.unitId)?.floor ?? null,
      area: unit.get(l.unitId)?.area ?? null,
      startDate: iso(l.startDate),
      endDate: iso(l.endDate),
      frequencyMonths: l.frequencyMonths,
      amount: l.amount.toFixed(),
      escalationPercent: l.escalationPercent.toFixed(),
      deposit: l.deposit.toFixed(),
      depositHeld: this.held(moves),
      externalNo: l.externalNo,
      notes: l.notes,
      status: l.status,
      endedOn: l.endedOn ? iso(l.endedOn) : null,
      managed: l.ownerId !== null,
      owner: await this.ownerName(tx, l.ownerId),
      taxCodeId: l.taxCodeId,
      renewal,
      renewedFrom: from,
      installments: rows.map((r) => ({
        id: r.id,
        seq: r.seq,
        dueDate: iso(r.dueDate),
        periodFrom: r.periodFrom ? iso(r.periodFrom) : null,
        periodTo: r.periodTo ? iso(r.periodTo) : null,
        amount: r.amount.toFixed(),
        paid: paid.get(r.id)!.paid,
        invoiceId: paid.get(r.id)!.invoiceId,
        cancelled: r.cancelled || voided(l, r, paid.get(r.id)!),
        collections: collections
          .filter((c) => c.installmentId === r.id)
          .map((c) => ({
            id: c.id,
            date: iso(c.date),
            amount: c.amount.toFixed(),
            number: c.number,
            account: accounts.get(c.accountId) ?? '',
            reversed: c.reversedAt !== null,
          })),
      })),
      deposits: moves.map((m) => ({ kind: m.kind, date: iso(m.date), amount: m.amount.toFixed() })),
    };
  }

  private held(moves: { kind: string; amount: { toFixed(): string } }[]): string {
    return moves.reduce(
      (held, m) =>
        m.kind === 'receive' || m.kind === 'carry_in'
          ? add(held, m.amount.toFixed())
          : sub(held, m.amount.toFixed()),
      '0',
    );
  }

  /** Still owed and due by `days` from today: what to chase and what is coming. */
  async due(tx: TenantTx, ctx: Ctx, scope: BranchScope, days: number) {
    const today = await companyDay(tx, ctx.tenantId);
    const horizon = new Date(toDate(today).getTime() + days * 86_400_000);
    const rows = await tx.installment.findMany({
      where: {
        source: 'lease',
        cancelled: false,
        dueDate: { lte: horizon },
        ...branchWhere(scope),
      },
      orderBy: { dueDate: 'asc' },
    });
    const leases = await tx.reLease.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.sourceId))] } },
    });
    const byId = new Map(leases.map((l) => [l.id, l]));
    const paid = await this.paidOf(
      tx,
      rows,
      new Set(leases.filter((l) => l.ownerId).map((l) => l.id)),
    );
    const { customers, unit } = await this.names(tx, leases);
    return rows.flatMap((r) => {
      const l = byId.get(r.sourceId)!;
      const open = sub(r.amount.toFixed(), paid.get(r.id)!.paid);
      if (compare(open, '0') <= 0 || voided(l, r, paid.get(r.id)!)) return [];
      return [
        {
          id: r.id,
          leaseId: l.id,
          invoiceId: r.invoiceId,
          number: l.number,
          branchId: l.branchId,
          tenant: customers.get(l.customerId)?.nameAr ?? '',
          phone: customers.get(l.customerId)?.phone ?? null,
          property: unit.get(l.unitId)?.property ?? '',
          unit: unit.get(l.unitId)?.code ?? '',
          seq: r.seq,
          dueDate: iso(r.dueDate),
          amount: r.amount.toFixed(),
          open,
          overdue: iso(r.dueDate) < today,
        },
      ];
    });
  }

  private async installment(tx: TenantTx, scope: BranchScope, id: string) {
    const first = await tx.installment.findUnique({
      where: { id },
      select: { source: true, sourceId: true },
    });
    if (!first || first.source !== 'lease') {
      throw new NotFoundException({ code: 'INSTALLMENT_NOT_FOUND' });
    }
    const lease = await lockLease(tx, scope, first.sourceId);
    const row = await tx.installment.findUniqueOrThrow({ where: { id } });
    if (row.cancelled) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    return { lease, row };
  }

  /** The rent item, made the first time an invoice needs it. */
  private async rentItem(tx: TenantTx, ctx: Ctx): Promise<string> {
    const s = await lockSettings(tx, ctx.tenantId);
    if (s.rentItemId) return s.rentItemId;
    let sku = 'RENT';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `RENT-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'إيجار',
        nameEn: 'Rent',
        baseUnit: 'دفعة',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.reSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { rentItemId: item.id },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'rent_item.create', 'item', item.id, { sku });
    return item.id;
  }

  /** An ordinary sales invoice for one instalment of the company's own property. */
  private async bill(
    tx: TenantTx,
    ctx: Ctx,
    lease: {
      branchId: string;
      customerId: string;
      taxCodeId: string;
      number: string;
      unitId: string;
    },
    row: { id: string; seq: number; amount: { toFixed(): string } },
    paidNow?: string,
    on?: Date,
  ): Promise<string> {
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: lease.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'WAREHOUSE_NOT_FOUND' });
    const itemId = await this.rentItem(tx, ctx);
    const unit = await tx.reUnit.findUniqueOrThrow({
      where: { id: lease.unitId },
      select: { code: true },
    });
    const scope = deskScope(lease.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: lease.customerId,
      warehouseId: warehouse.id,
      date: on ?? toDate(await companyDay(tx, ctx.tenantId)),
      memo: `عقد ${lease.number}، وحدة ${unit.code}، قسط ${row.seq}`,
      lines: [
        {
          itemId,
          qty: '1',
          unitPrice: row.amount.toFixed(),
          priceIncludesTax: true,
          taxCodeId: lease.taxCodeId,
          description: `إيجار وحدة ${unit.code}، قسط ${row.seq}`,
        },
      ],
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id, paidNow);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    await tx.installment.update({
      where: { id: row.id },
      data: { invoiceId: doc.id },
      select: { id: true },
    });
    return doc.id;
  }

  async invoiceOne(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const { lease, row } = await this.installment(tx, scope, id);
    if (lease.ownerId) throw new ConflictException({ code: 'LEASE_MANAGED' });
    if (row.invoiceId && (await liveInvoices(tx, [row.invoiceId])).size) {
      return { invoiceId: row.invoiceId };
    }
    if (
      voided(lease, row, {
        paid: (await this.paidOf(tx, [row], new Set())).get(row.id)!.paid,
        invoiceId: null,
      })
    ) {
      throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    }
    return { invoiceId: await this.bill(tx, ctx, lease, row) };
  }

  /** Takes rent for an instalment; all of what is open, or part of it. */
  async collect(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: CollectInput) {
    const { lease, row } = await this.installment(tx, scope, id);
    const day = await companyDay(tx, ctx.tenantId);
    const date = toDate(input.date ?? day);
    const managed = new Set(lease.ownerId ? [lease.id] : []);
    const before = (await this.paidOf(tx, [row], managed)).get(row.id)!;
    const open = sub(row.amount.toFixed(), before.paid);
    if (lease.ownerId) {
      const earlier = await tx.reCollection.findUnique({ where: { id: input.requestId } });
      if (earlier) {
        if (earlier.installmentId !== id || compare(earlier.amount.toFixed(), input.amount) !== 0) {
          throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
        }
        return { id: earlier.id };
      }
    } else {
      const earlier = await tx.salesReceipt.findFirst({
        where: { requestId: input.requestId },
        select: { id: true, amount: true, allocations: { select: { invoiceId: true } } },
      });
      if (earlier) {
        if (
          compare(earlier.amount.toFixed(), input.amount) !== 0 ||
          !earlier.allocations.some((a) => a.invoiceId === row.invoiceId)
        ) {
          throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
        }
        return { id: earlier.id };
      }
    }
    if (voided(lease, row, before)) {
      throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    }
    await requireExact(tx, input.amount);
    if (compare(input.amount, '0') <= 0 || compare(input.amount, open) > 0) {
      throw new ConflictException({ code: 'AMOUNT_ABOVE_DUE', open });
    }
    const accounts = await receivingAccounts(tx, deskScope(lease.branchId), input.accountId);
    if (!accounts.some((a) => a.isActive)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    if (lease.ownerId) {
      await this.collectForOwner(tx, ctx, lease, row, {
        requestId: input.requestId,
        accountId: input.accountId,
        amount: input.amount,
        date,
        feePercent: lease.feePercent!.toFixed(),
      });
      return { id: input.requestId };
    }
    const invoiceId =
      before.invoiceId ?? (await this.bill(tx, ctx, lease, row, input.amount, date));
    const receipt = await this.receipts.create(tx, ctx, deskScope(lease.branchId), {
      requestId: input.requestId,
      customerId: lease.customerId,
      branchId: lease.branchId,
      accountId: input.accountId,
      date,
      amount: input.amount,
      reference: lease.number,
      allocations: [{ invoiceId, amount: input.amount }],
    });
    return { id: receipt.id };
  }

  /** Books rent taken for an owner: cash in, owed to them, with its own receipt number. */
  private async collectForOwner(
    tx: TenantTx,
    ctx: Ctx,
    lease: { branchId: string; number: string },
    row: { id: string; seq: number },
    input: {
      requestId: string;
      accountId: string;
      amount: string;
      date: Date;
      feePercent: string;
    },
  ) {
    const funds = await ownerFunds(tx, ctx.tenantId);
    const back = compare(input.amount, '0') < 0;
    const money = back ? sub('0', input.amount) : input.amount;
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: lease.branchId,
      sourceType: 'realestate.collection',
      sourceId: input.requestId,
      memo: `${back ? 'رد إيجار للمستأجر' : 'تحصيل إيجار لحساب المالك'}، عقد ${lease.number}، قسط ${row.seq}`,
      lines: [
        { accountId: back ? funds : input.accountId, debit: money },
        { accountId: back ? input.accountId : funds, credit: money },
      ],
    });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: lease.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      lease.branchId,
      branch.code,
      'RCL',
      input.date.getUTCFullYear(),
    );
    await tx.reCollection.create({
      data: {
        number,
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: lease.branchId,
        installmentId: row.id,
        accountId: input.accountId,
        date: input.date,
        amount: input.amount,
        journalEntryId: entry.id,
        feePercent: input.feePercent,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'collection.create', 're_collection', input.requestId, {
      amount: input.amount,
    });
  }

  private async reverse(
    tx: TenantTx,
    ctx: Ctx,
    row: { id: string; branchId: string; journalEntryId: string },
    date: Date,
  ) {
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: row.branchId,
      sourceType: 'realestate.collection_reversal',
      sourceId: row.id,
      lines: await reversalLines(tx, ctx.tenantId, row.journalEntryId, 'Collection reversal'),
    });
    await tx.reCollection.update({
      where: { id: row.id },
      data: { reversedAt: new Date(), reversalEntryId: entry.id },
      select: { id: true },
    });
    await audit(tx, ctx, 'collection.reverse', 're_collection', row.id, {});
  }

  /** Takes back rent collected for an owner. Our own invoices' receipts are reversed in Sales. */
  async reverseCollection(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const c = await tx.reCollection.findUnique({ where: { id }, select: { installmentId: true } });
    if (!c) throw new NotFoundException({ code: 'COLLECTION_NOT_FOUND' });
    const { lease } = await this.installment(tx, scope, c.installmentId);
    if (lease.ownerId) await lockOwner(tx, lease.ownerId);
    const row = await tx.reCollection.findUniqueOrThrow({ where: { id } });
    if (row.reversedAt) throw new ConflictException({ code: 'COLLECTION_REVERSED' });
    // A refund is not undone, and nor is money it has already given back.
    const rest = await tx.reCollection.aggregate({
      where: { installmentId: row.installmentId, reversedAt: null, id: { not: id } },
      _sum: { amount: true },
    });
    if (
      compare(row.amount.toFixed(), '0') < 0 ||
      compare(rest._sum.amount?.toFixed() ?? '0', '0') < 0
    ) {
      throw new ConflictException({ code: 'REFUND_NOT_REVERSIBLE' });
    }
    await this.reverse(tx, ctx, row, toDate(await companyDay(tx, ctx.tenantId)));
  }

  /** The security deposit: taken, given back, or kept against damage. Arrears are collected on their instalments. */
  async deposit(tx: TenantTx, ctx: Ctx, scope: BranchScope, leaseId: string, input: DepositInput) {
    const lease = await lockLease(tx, scope, leaseId);
    const earlier = await tx.reDepositMove.findUnique({ where: { id: input.requestId } });
    if (earlier) {
      if (
        earlier.leaseId !== leaseId ||
        earlier.kind !== input.kind ||
        compare(earlier.amount.toFixed(), input.amount) !== 0
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    if (compare(input.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    await requireExact(tx, input.amount);
    const held = this.held(await tx.reDepositMove.findMany({ where: { leaseId } }));
    if (input.kind === 'receive') {
      requireActive(lease);
      if (await tx.reLease.count({ where: { renewedFromId: leaseId } })) {
        throw new ConflictException({ code: 'LEASE_ALREADY_RENEWED' });
      }
      if (compare(add(held, input.amount), lease.deposit.toFixed()) > 0) {
        throw new ConflictException({ code: 'DEPOSIT_ABOVE_CONTRACT' });
      }
    } else if (compare(input.amount, held) > 0) {
      throw new ConflictException({ code: 'DEPOSIT_NOT_HELD', held });
    }
    const deposits = await tenantDeposits(tx, ctx.tenantId);
    let other: string;
    if (input.kind === 'deduct') {
      if (lease.ownerId) {
        other = await ownerFunds(tx, ctx.tenantId);
      } else {
        const s = await tx.salesSettings.findUnique({ where: { tenantId: ctx.tenantId } });
        if (!s) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
        other = s.revenueAccountId;
      }
    } else {
      const accounts = await receivingAccounts(tx, deskScope(lease.branchId), input.accountId);
      if (!input.accountId || !accounts.some((a) => a.isActive)) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      other = input.accountId;
    }
    const date = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    const amount = input.amount;
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: lease.branchId,
      sourceType: 'realestate.deposit',
      sourceId: input.requestId,
      memo: `مبلغ ضمان العقد ${lease.number}`,
      lines:
        input.kind === 'receive'
          ? [
              { accountId: other, debit: amount },
              { accountId: deposits, credit: amount },
            ]
          : [
              { accountId: deposits, debit: amount },
              { accountId: other, credit: amount },
            ],
    });
    await tx.reDepositMove.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: lease.branchId,
        leaseId,
        kind: input.kind,
        accountId: input.kind === 'deduct' ? null : other,
        date,
        amount,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, `deposit.${input.kind}`, 're_lease', leaseId, { amount });
    return { id: input.requestId };
  }

  /**
   * Calls off a contract that has not started and on which nothing was billed or received. A
   * deposit carried into it goes back to the contract it came from, which may then be renewed again.
   */
  async cancel(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const lease = await lockLease(tx, scope, id);
    requireActive(lease);
    const today = toDate(await companyDay(tx, ctx.tenantId));
    if (lease.startDate <= today) throw new ConflictException({ code: 'LEASE_STARTED' });
    const rows = await tx.installment.findMany({ where: { source: 'lease', sourceId: id } });
    const paid = await this.paidOf(tx, rows, new Set(lease.ownerId ? [id] : []));
    if (rows.some((r) => paid.get(r.id)!.invoiceId || compare(paid.get(r.id)!.paid, '0') > 0)) {
      throw new ConflictException({ code: 'LEASE_HAS_MONEY' });
    }
    const moves = await tx.reDepositMove.findMany({ where: { leaseId: id } });
    const held = this.held(moves);
    const carried = this.held(moves.filter((m) => m.kind.startsWith('carry')));
    if (compare(held, carried) > 0) {
      throw new ConflictException({ code: 'LEASE_HAS_MONEY' });
    }
    if (lease.renewedFromId && compare(held, '0') > 0) {
      for (const [leaseId, kind] of [
        [id, 'carry_out'],
        [lease.renewedFromId, 'carry_in'],
      ] as const) {
        await tx.reDepositMove.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            branchId: lease.branchId,
            leaseId,
            kind,
            date: today,
            amount: held,
            createdBy: ctx.userId,
          },
          select: { id: true },
        });
      }
    }
    await tx.installment.updateMany({
      where: { source: 'lease', sourceId: id },
      data: { cancelled: true },
    });
    await tx.reLease.update({
      where: { id },
      data: { status: 'cancelled', renewedFromId: null },
      select: { id: true },
    });
    await audit(tx, ctx, 'lease.cancel', 're_lease', id, {
      renewedFrom: lease.renewedFromId,
    });
    return { id };
  }

  /**
   * What ending on `date` does: the periods dropped, what the part of the current one already used
   * costs, and what was billed or collected for time that will not be used.
   */
  private async settlement(
    tx: TenantTx,
    lease: {
      id: string;
      ownerId: string | null;
      startDate: Date;
      endDate: Date;
    },
    on: string,
    prorate: boolean,
  ) {
    const date = toDate(on);
    if (date < lease.startDate || date > lease.endDate) {
      throw new BadRequestException({ code: 'END_DATE_OUTSIDE_CONTRACT' });
    }
    const rows = await tx.installment.findMany({
      where: { source: 'lease', sourceId: lease.id, cancelled: false },
      orderBy: { seq: 'asc' },
    });
    const paid = await this.paidOf(tx, rows, new Set(lease.ownerId ? [lease.id] : []));
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const days = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
    const changes = [];
    let ahead = 0;
    for (const r of rows) {
      if (!r.periodFrom || !r.periodTo || r.periodTo <= date) continue;
      const p = paid.get(r.id)!;
      const money = !!p.invoiceId || compare(p.paid, '0') > 0;
      const amount = r.amount.toFixed();
      let used: string;
      if (r.periodFrom > date) {
        if (money && !prorate) {
          ahead += 1;
          continue;
        }
        used = '0';
      } else {
        if (!prorate) continue;
        used = roundToCurrency(
          div(
            mul(amount, String(days(r.periodFrom, date))),
            String(days(r.periodFrom, r.periodTo)),
            10,
          ),
          baseCurrency,
        );
      }
      if (compare(used, amount) >= 0) continue;
      changes.push({
        row: r,
        used,
        paid: p.paid,
        invoiceId: p.invoiceId,
        // What the invoice still asks beyond the days used, whatever it was already credited.
        credit: p.invoiceId ? await this.uncredited(tx, p.invoiceId, used) : '0',
      });
    }
    return { date, changes, ahead };
  }

  private async uncredited(tx: TenantTx, invoiceId: string, used: string): Promise<string> {
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { total: true },
    });
    const earlier = await tx.salesCreditNote.aggregate({
      where: { invoiceId, status: 'posted' },
      _sum: { total: true },
    });
    const over = sub(sub(total.toFixed(), earlier._sum.total?.toFixed() ?? '0'), used);
    return compare(over, '0') > 0 ? over : '0';
  }

  /** What an ending would do, without doing it. */
  async endPreview(
    tx: TenantTx,
    scope: BranchScope,
    id: string,
    input: { date: string; prorate: boolean },
  ) {
    const lease = await lockLease(tx, scope, id);
    requireActive(lease);
    const { changes, ahead } = await this.settlement(tx, lease, input.date, input.prorate);
    const sum = (v: string[]) => v.reduce((a, b) => add(a, b), '0');
    return {
      dropped: changes.filter((c) => compare(c.used, '0') === 0).length,
      ahead,
      // What the tenant no longer owes, of which what was already billed or taken comes back.
      relieved: sum(changes.map((c) => sub(c.row.amount.toFixed(), c.used))),
      creditedOnInvoices: sum(changes.map((c) => c.credit)),
      returnedFromCollections: sum(
        lease.ownerId
          ? changes.filter((c) => compare(c.paid, c.used) > 0).map((c) => sub(c.paid, c.used))
          : [],
      ),
      depositHeld: this.held(await tx.reDepositMove.findMany({ where: { leaseId: id } })),
    };
  }

  /**
   * Ends a contract on a day. Periods that had not started by then and nothing was billed or
   * collected on are dropped. With `prorate` the period that day falls in costs only the days
   * used, and anything billed or collected beyond that is credited or returned here. A penalty
   * agreed for leaving early is added as one more instalment.
   */
  async end(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { date: string; prorate?: boolean; fee?: string; refundAccountId?: string },
    collects: BranchScope,
  ) {
    const lease = await lockLease(tx, scope, id);
    requireActive(lease);
    const { date, changes, ahead } = await this.settlement(
      tx,
      lease,
      input.date,
      input.prorate ?? false,
    );
    const refunds = lease.ownerId ? changes.filter((c) => compare(c.paid, c.used) > 0) : [];
    // Money moves with it: the same right as taking or returning it by hand.
    if (
      !inBranchScope(collects, lease.branchId) &&
      (refunds.length || changes.some((c) => compare(c.credit, '0') > 0))
    ) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
    }
    if (refunds.length) {
      const accounts = await receivingAccounts(
        tx,
        deskScope(lease.branchId),
        input.refundAccountId,
      );
      if (!input.refundAccountId || !accounts.some((a) => a.isActive)) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      await lockOwner(tx, lease.ownerId!);
    }
    for (const c of changes) {
      if (lease.ownerId) {
        if (compare(c.paid, c.used) > 0) {
          await this.refundCollected(
            tx,
            ctx,
            lease,
            c.row,
            sub(c.paid, c.used),
            input.refundAccountId!,
          );
        }
      } else if (compare(c.credit, '0') > 0) {
        await this.creditUnused(tx, ctx, lease, c.invoiceId!, c.credit, input.date);
      }
      await tx.installment.update({
        where: { id: c.row.id },
        data: compare(c.used, '0') === 0 ? { cancelled: true } : { amount: c.used },
        select: { id: true },
      });
    }
    if (input.fee && compare(input.fee, '0') > 0) {
      await requireExact(tx, input.fee);
      const last = await tx.installment.aggregate({
        where: { source: 'lease', sourceId: id },
        _max: { seq: true },
      });
      await tx.installment.create({
        data: {
          tenantId: ctx.tenantId,
          branchId: lease.branchId,
          source: 'lease',
          sourceId: id,
          customerId: lease.customerId,
          seq: (last._max.seq ?? 0) + 1,
          dueDate: date,
          amount: input.fee,
        },
        select: { id: true },
      });
    }
    await tx.reLease.update({
      where: { id },
      data: { status: 'ended', endedOn: date },
      select: { id: true },
    });
    const dropped = changes.filter((c) => compare(c.used, '0') === 0).length;
    await audit(tx, ctx, 'lease.end', 're_lease', id, {
      on: input.date,
      dropped,
      prorate: input.prorate ?? false,
      fee: input.fee ?? null,
    });
    // Billed or paid ahead for time that will not be used: to be credited or returned by hand.
    return { dropped, ahead };
  }

  /** A price credit note on a rent invoice for the part of the period that will not be used. */
  private async creditUnused(
    tx: TenantTx,
    ctx: Ctx,
    lease: { branchId: string; number: string },
    invoiceId: string,
    amount: string,
    on: string,
  ) {
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { date: true, lines: { select: { lineNo: true } } },
    });
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const scope = deskScope(lease.branchId);
    const doc = await this.creditNotes.createDraft(tx, ctx, scope, {
      invoiceId,
      date: today < invoice.date ? invoice.date : today,
      reason: `إنهاء العقد ${lease.number} بتاريخ ${on}`,
      lines: [{ invoiceLineNo: invoice.lines[0]!.lineNo, amount }],
    });
    const posted = await this.creditNotes.postOrSubmit(tx, ctx, scope, doc.id);
    if (posted.status !== 'posted') {
      throw new ConflictException({ code: 'CREDIT_NEEDS_APPROVAL' });
    }
  }

  /** Gives back from the chosen account what was collected beyond the days used. */
  private async refundCollected(
    tx: TenantTx,
    ctx: Ctx,
    lease: { branchId: string; number: string },
    row: { id: string; seq: number },
    amount: string,
    accountId: string,
  ) {
    const last = await tx.reCollection.findFirstOrThrow({
      where: { installmentId: row.id, reversedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { feePercent: true },
    });
    await this.collectForOwner(tx, ctx, lease, row, {
      requestId: randomUUID(),
      accountId,
      amount: sub('0', amount),
      date: toDate(await companyDay(tx, ctx.tenantId)),
      feePercent: last.feePercent.toFixed(),
    });
  }
}
