// Enrolment and the fee: split into instalments, each billed as an ordinary sales invoice when
// it is collected (or on demand), as the leases' rent is.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, allocate, compare, currencyDecimals, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import { requireExact } from '../real-estate/common.js';
import { MAX_INSTALLMENTS, monthsAfter } from '../real-estate/schedule.js';
import type { Ctx } from '../restaurant/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import {
  audit,
  deskScope,
  findGroup,
  iso,
  lockEnrollment,
  lockGroup,
  requireClassKind,
} from './common.js';
import { siblingsOf } from './family-rules.js';

export interface EnrollInput {
  groupId: string;
  studentId: string;
  date?: string;
  /** The fee before the discount; the class's fee when left out. */
  total?: string;
  discount?: string;
  count: number;
  frequencyMonths: number;
  firstDue?: string;
  taxCodeId: string;
  notes?: string | null;
}
export interface PromoteInput {
  targetGroupId: string;
  studentIds: string[];
  count: number;
  frequencyMonths: number;
  firstDue?: string;
  taxCodeId: string;
  closeSource: boolean;
}
export interface FeeCollectInput {
  /** Chosen by the caller: sending the same one again takes the money once. */
  requestId: string;
  accountId: string;
  amount: string;
  date?: string;
}

type Row = {
  id: string;
  sourceId: string;
  amount: { toFixed(): string };
  invoiceId: string | null;
};

@Injectable()
export class FeesService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  /** What the forms need. */
  async options(tx: TenantTx, scope: BranchScope, cashier: boolean) {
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
      const accounts = (cashier ? await receivingAccounts(tx, deskScope(b.id)) : [])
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

  async enroll(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: EnrollInput) {
    // Two enrolments of one class queue here, so the last place is taken once.
    const group = await lockGroup(tx, scope, input.groupId);
    if (!group.isActive) throw new ConflictException({ code: 'GROUP_CLOSED' });
    const student = await tx.scStudent.findUnique({ where: { id: input.studentId } });
    if (!student?.isActive) throw new NotFoundException({ code: 'STUDENT_NOT_FOUND' });
    const already = await tx.scEnrollment.count({
      where: { groupId: group.id, studentId: student.id, status: 'active' },
    });
    if (already) throw new ConflictException({ code: 'ALREADY_ENROLLED' });
    if (group.capacity !== null) {
      const taken = await tx.scEnrollment.count({ where: { groupId: group.id, status: 'active' } });
      if (taken >= group.capacity) throw new ConflictException({ code: 'GROUP_FULL' });
    }
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });

    const today = await companyDay(tx, ctx.tenantId);
    const date = toDate(input.date ?? today);
    if (date > toDate(today)) throw new BadRequestException({ code: 'ENROLL_IN_FUTURE' });
    const total = input.total ?? group.fee.toFixed();
    // Left out, a brother's or sister's discount applies.
    const discount =
      input.discount ??
      (group.kind === 'class' ? (await siblingsOf(tx, student, group, total)).discount : '0');
    await requireExact(tx, total);
    await requireExact(tx, discount);
    const net = sub(total, discount);
    if (compare(net, '0') < 0) throw new BadRequestException({ code: 'DISCOUNT_ABOVE_FEE' });
    // A standalone upper bound, so the array below is visibly limited (CodeQL reads this form).
    if (input.count > MAX_INSTALLMENTS) throw new BadRequestException({ code: 'PLAN_INVALID' });
    const count = compare(net, '0') === 0 ? 0 : input.count;
    if (compare(net, '0') > 0 && count < 1) {
      throw new BadRequestException({ code: 'PLAN_INVALID' });
    }
    const first = toDate(input.firstDue ?? iso(date));
    if (first < date) throw new BadRequestException({ code: 'DUE_BEFORE_ENROLL' });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const parts = count
      ? allocate(net, Array<string>(count).fill('1'), currencyDecimals(baseCurrency))
      : [];
    if (parts.some((p) => compare(p, '0') <= 0)) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: group.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      group.branchId,
      branch.code,
      'ENR',
      date.getUTCFullYear(),
    );
    const enrollment = await tx.scEnrollment.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: group.branchId,
        studentId: student.id,
        groupId: group.id,
        customerId: student.customerId,
        number,
        date,
        total,
        discount,
        taxCodeId: input.taxCodeId,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.installment.createMany({
      data: parts.map((amount, n) => ({
        tenantId: ctx.tenantId,
        branchId: group.branchId,
        source: 'enrollment',
        sourceId: enrollment.id,
        customerId: student.customerId,
        seq: n + 1,
        dueDate: monthsAfter(first, n * input.frequencyMonths),
        amount,
      })),
    });
    await audit(tx, ctx, 'enrollment.create', 'sc_enrollment', enrollment.id, { number });
    return { id: enrollment.id, number };
  }

  /** What a new enrolment of this student in this class would take off for a sibling. */
  async sibling(tx: TenantTx, scope: BranchScope, groupId: string, studentId: string) {
    const group = await findGroup(tx, scope, groupId);
    const student = await tx.scStudent.findUnique({ where: { id: studentId } });
    if (!student) throw new NotFoundException({ code: 'STUDENT_NOT_FOUND' });
    if (group.kind !== 'class') return { names: [], percent: '0', discount: '0' };
    return siblingsOf(tx, student, group, group.fee.toFixed());
  }

  /**
   * Moves students to another class for the new year in one step: each is enrolled there with its
   * fee and the sibling discount, on the same plan. All or none. Their old places and what they
   * owe stay; the old class can be switched off.
   */
  async promote(tx: TenantTx, ctx: Ctx, scope: BranchScope, fromId: string, input: PromoteInput) {
    // Both classes are locked in one order, so two promotions cannot wait on each other.
    const first = fromId < input.targetGroupId ? fromId : input.targetGroupId;
    const second = first === fromId ? input.targetGroupId : fromId;
    requireClassKind(await lockGroup(tx, scope, first));
    requireClassKind(await lockGroup(tx, scope, second));
    if (fromId === input.targetGroupId) throw new BadRequestException({ code: 'SAME_GROUP' });
    const places = await tx.scEnrollment.findMany({
      where: { groupId: fromId, status: 'active', studentId: { in: input.studentIds } },
      select: { studentId: true },
    });
    if (places.length !== input.studentIds.length) {
      throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
    }
    const there = new Set(
      (
        await tx.scEnrollment.findMany({
          where: {
            groupId: input.targetGroupId,
            status: 'active',
            studentId: { in: input.studentIds },
          },
          select: { studentId: true },
        })
      ).map((e) => e.studentId),
    );
    const moving = input.studentIds.filter((id) => !there.has(id));
    for (const studentId of moving) {
      await this.enroll(tx, ctx, scope, {
        groupId: input.targetGroupId,
        studentId,
        count: input.count,
        frequencyMonths: input.frequencyMonths,
        firstDue: input.firstDue,
        taxCodeId: input.taxCodeId,
      });
    }
    if (input.closeSource) {
      await tx.scGroup.update({
        where: { id: fromId },
        data: { isActive: false },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'group.promote', 'sc_group', fromId, {
      to: input.targetGroupId,
      moved: moving.length,
    });
    return { moved: moving.length, already: there.size };
  }

  /**
   * For each instalment: what receipts have put in, and what is still owed (a credit note lowers
   * that without counting as money). An invoice credited in full counts as none, so the instalment
   * is owed again, except for a student who has left: there the credit note forgave it.
   */
  private async moneyOf(tx: TenantTx, rows: Row[]) {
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
    const received = new Map(
      (live.size
        ? await tx.salesReceiptAllocation.groupBy({
            by: ['invoiceId'],
            where: { invoiceId: { in: [...live] }, receipt: { reversal: { is: null } } },
            _sum: { amount: true },
          })
        : []
      ).map((r) => [r.invoiceId, r._sum.amount?.toFixed() ?? '0']),
    );
    const credited = rows.filter((r) => r.invoiceId && !live.has(r.invoiceId));
    const left = new Set(
      credited.length
        ? (
            await tx.scEnrollment.findMany({
              where: { id: { in: credited.map((r) => r.sourceId) }, status: 'withdrawn' },
              select: { id: true },
            })
          ).map((e) => e.id)
        : [],
    );
    return new Map(
      rows.map((r) => {
        const billed = r.invoiceId && live.has(r.invoiceId) ? r.invoiceId : null;
        const forgiven = !billed && !!r.invoiceId && left.has(r.sourceId);
        return [
          r.id,
          {
            paid: billed ? (received.get(billed) ?? '0') : '0',
            open: billed ? (open.get(billed) ?? '0') : forgiven ? '0' : r.amount.toFixed(),
            invoiceId: billed,
            forgiven,
          },
        ] as const;
      }),
    );
  }

  /** One enrolment with its instalments. */
  async get(tx: TenantTx, scope: BranchScope, id: string) {
    const e = await tx.scEnrollment.findUnique({ where: { id } });
    if (!e || (scope.kind !== 'company' && !scope.ids.has(e.branchId))) {
      throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
    }
    const student = await tx.scStudent.findUnique({
      where: { id: e.studentId },
      select: { name: true },
    });
    const group = await tx.scGroup.findUnique({ where: { id: e.groupId }, select: { name: true } });
    const payer = await tx.customer.findUnique({
      where: { id: e.customerId },
      select: { nameAr: true, phone: true },
    });
    const rows = await tx.installment.findMany({
      where: { source: 'enrollment', sourceId: id },
      orderBy: { seq: 'asc' },
    });
    const paid = await this.moneyOf(tx, rows);
    return {
      id: e.id,
      number: e.number,
      branchId: e.branchId,
      studentId: e.studentId,
      student: student?.name ?? '',
      groupId: e.groupId,
      group: group?.name ?? '',
      customerId: e.customerId,
      payer: payer?.nameAr ?? '',
      phone: payer?.phone ?? null,
      date: iso(e.date),
      total: e.total.toFixed(),
      discount: e.discount.toFixed(),
      status: e.status,
      withdrawnOn: e.withdrawnOn ? iso(e.withdrawnOn) : null,
      notes: e.notes,
      installments: rows.map((r) => ({
        id: r.id,
        seq: r.seq,
        dueDate: iso(r.dueDate),
        amount: r.amount.toFixed(),
        paid: paid.get(r.id)!.paid,
        open: r.cancelled ? '0' : paid.get(r.id)!.open,
        invoiceId: paid.get(r.id)!.invoiceId,
        cancelled: r.cancelled || paid.get(r.id)!.forgiven,
      })),
    };
  }

  /** Still owed and due by `days` from today. */
  async due(tx: TenantTx, ctx: Ctx, scope: BranchScope, days: number) {
    const today = await companyDay(tx, ctx.tenantId);
    const horizon = new Date(toDate(today).getTime() + days * 86_400_000);
    const rows = await tx.installment.findMany({
      where: {
        source: 'enrollment',
        cancelled: false,
        dueDate: { lte: horizon },
        ...branchWhere(scope),
      },
      orderBy: { dueDate: 'asc' },
    });
    const paid = await this.moneyOf(tx, rows);
    const owed = rows.filter((r) => compare(paid.get(r.id)!.open, '0') > 0);
    const { enrollments, students, groups, payers } = await this.names(
      tx,
      owed.map((r) => r.sourceId),
    );
    return owed.map((r) => {
      const e = enrollments.get(r.sourceId)!;
      return {
        id: r.id,
        enrollmentId: e.id,
        number: e.number,
        branchId: e.branchId,
        student: students.get(e.studentId) ?? '',
        group: groups.get(e.groupId) ?? '',
        payer: payers.get(e.customerId)?.nameAr ?? '',
        phone: payers.get(e.customerId)?.phone ?? null,
        seq: r.seq,
        dueDate: iso(r.dueDate),
        amount: r.amount.toFixed(),
        open: paid.get(r.id)!.open,
        overdue: iso(r.dueDate) < today,
      };
    });
  }

  private async names(tx: TenantTx, ids: string[]) {
    const list = await tx.scEnrollment.findMany({ where: { id: { in: ids } } });
    const students = new Map(
      (
        await tx.scStudent.findMany({
          where: { id: { in: list.map((e) => e.studentId) } },
          select: { id: true, name: true },
        })
      ).map((s) => [s.id, s.name]),
    );
    const groups = new Map(
      (
        await tx.scGroup.findMany({
          where: { id: { in: list.map((e) => e.groupId) } },
          select: { id: true, name: true },
        })
      ).map((g) => [g.id, g.name]),
    );
    const payers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: list.map((e) => e.customerId) } },
          select: { id: true, nameAr: true, phone: true },
        })
      ).map((c) => [c.id, c]),
    );
    return { enrollments: new Map(list.map((e) => [e.id, e])), students, groups, payers };
  }

  /** Fees of each class: agreed, collected and still owed. */
  async report(tx: TenantTx, ctx: Ctx, scope: BranchScope) {
    const today = await companyDay(tx, ctx.tenantId);
    const groups = await tx.scGroup.findMany({
      where: branchWhere(scope),
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const places = await tx.scEnrollment.findMany({
      where: { groupId: { in: groups.map((g) => g.id) } },
      select: { id: true, groupId: true },
    });
    const rows = await tx.installment.findMany({
      where: {
        source: 'enrollment',
        cancelled: false,
        sourceId: { in: places.map((p) => p.id) },
      },
    });
    const paid = await this.moneyOf(tx, rows);
    const groupOf = new Map(places.map((p) => [p.id, p.groupId]));
    const sums = new Map<string, { agreed: string; collected: string; overdue: string }>();
    for (const r of rows) {
      const key = groupOf.get(r.sourceId)!;
      const s = sums.get(key) ?? { agreed: '0', collected: '0', overdue: '0' };
      const money = paid.get(r.id)!;
      // What was credited is neither agreed any more nor collected.
      s.agreed = add(s.agreed, money.paid, money.open);
      s.collected = add(s.collected, money.paid);
      if (iso(r.dueDate) < today) s.overdue = add(s.overdue, money.open);
      sums.set(key, s);
    }
    return groups.map((g) => {
      const s = sums.get(g.id) ?? { agreed: '0', collected: '0', overdue: '0' };
      return { id: g.id, name: g.name, ...s, open: sub(s.agreed, s.collected) };
    });
  }

  private async installment(tx: TenantTx, scope: BranchScope, id: string) {
    const first = await tx.installment.findUnique({
      where: { id },
      select: { source: true, sourceId: true },
    });
    if (!first || first.source !== 'enrollment') {
      throw new NotFoundException({ code: 'INSTALLMENT_NOT_FOUND' });
    }
    const enrollment = await lockEnrollment(tx, scope, first.sourceId);
    const row = await tx.installment.findUniqueOrThrow({ where: { id } });
    if (row.cancelled) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    return { enrollment, row };
  }

  /** The fee item, made the first time an invoice needs it. */
  private async feeItem(tx: TenantTx, ctx: Ctx): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO sc_settings (tenant_id) VALUES (${ctx.tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM sc_settings WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
    const s = await tx.scSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    if (s.feeItemId) return s.feeItemId;
    let sku = 'TUITION';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `TUITION-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'رسوم دراسية',
        nameEn: 'Tuition fee',
        baseUnit: 'دفعة',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.scSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { feeItemId: item.id },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'fee_item.create', 'item', item.id, { sku });
    return item.id;
  }

  private async bill(
    tx: TenantTx,
    ctx: Ctx,
    enrollment: {
      branchId: string;
      customerId: string;
      taxCodeId: string;
      number: string;
      groupId: string;
      studentId: string;
    },
    row: { id: string; seq: number; amount: { toFixed(): string } },
    paidNow?: string,
    on?: Date,
  ): Promise<string> {
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: enrollment.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'WAREHOUSE_NOT_FOUND' });
    const student = await tx.scStudent.findUniqueOrThrow({
      where: { id: enrollment.studentId },
      select: { name: true },
    });
    const group = await tx.scGroup.findUniqueOrThrow({
      where: { id: enrollment.groupId },
      select: { name: true },
    });
    const scope = deskScope(enrollment.branchId);
    const what = `رسوم ${group.name}، الطالب ${student.name}، قسط ${row.seq}`;
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: enrollment.customerId,
      warehouseId: warehouse.id,
      date: on ?? toDate(await companyDay(tx, ctx.tenantId)),
      memo: `تسجيل ${enrollment.number}، ${what}`,
      lines: [
        {
          itemId: await this.feeItem(tx, ctx),
          qty: '1',
          unitPrice: row.amount.toFixed(),
          priceIncludesTax: true,
          taxCodeId: enrollment.taxCodeId,
          description: what,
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
    const { enrollment, row } = await this.installment(tx, scope, id);
    const money = (await this.moneyOf(tx, [row])).get(row.id)!;
    if (money.forgiven) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    if (money.invoiceId) return { invoiceId: money.invoiceId };
    return { invoiceId: await this.bill(tx, ctx, enrollment, row) };
  }

  /** Takes all or part of an instalment: a receipt on its invoice, made now if not yet billed. */
  async collect(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: FeeCollectInput) {
    const { enrollment, row } = await this.installment(tx, scope, id);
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
    const before = (await this.moneyOf(tx, [row])).get(row.id)!;
    if (before.forgiven) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    const open = before.open;
    await requireExact(tx, input.amount);
    if (compare(input.amount, '0') <= 0 || compare(input.amount, open) > 0) {
      throw new ConflictException({ code: 'AMOUNT_ABOVE_DUE', open });
    }
    const desk = deskScope(enrollment.branchId);
    const accounts = await receivingAccounts(tx, desk, input.accountId);
    if (!accounts.some((a) => a.isActive)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const date = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    const invoiceId =
      before.invoiceId ?? (await this.bill(tx, ctx, enrollment, row, input.amount, date));
    const receipt = await this.receipts.create(tx, ctx, desk, {
      requestId: input.requestId,
      customerId: enrollment.customerId,
      branchId: enrollment.branchId,
      accountId: input.accountId,
      date,
      amount: input.amount,
      reference: enrollment.number,
      allocations: [{ invoiceId, amount: input.amount }],
    });
    return { id: receipt.id };
  }

  /**
   * A student leaves. Instalments not yet due and not billed are dropped; what is billed or
   * already due stays owed (a credit note in Sales forgives it).
   */
  async withdraw(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, on: string) {
    const e = await lockEnrollment(tx, scope, id);
    if (e.status !== 'active') throw new ConflictException({ code: 'ENROLLMENT_CLOSED' });
    const date = toDate(on);
    if (date < e.date || date > toDate(await companyDay(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
    const rows = await tx.installment.findMany({
      where: { source: 'enrollment', sourceId: id, cancelled: false, dueDate: { gt: date } },
    });
    const paid = await this.moneyOf(tx, rows);
    const drop = rows.filter((r) => !paid.get(r.id)!.invoiceId);
    await tx.installment.updateMany({
      where: { id: { in: drop.map((r) => r.id) } },
      data: { cancelled: true },
    });
    await tx.scEnrollment.update({
      where: { id },
      data: { status: 'withdrawn', withdrawnOn: date },
      select: { id: true },
    });
    await audit(tx, ctx, 'enrollment.withdraw', 'sc_enrollment', id, {
      on,
      dropped: drop.length,
    });
    // Billed ahead for time that will not be used: to be credited or returned by hand.
    return { dropped: drop.length, ahead: rows.length - drop.length };
  }
}
