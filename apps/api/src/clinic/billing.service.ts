import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import type { BranchScope } from '../authz/branch-scope.js';
import { JournalService } from '../accounting/journal.service.js';
import { createRefund, refundedFrom } from '../accounting/refunds.js';
import { liveInvoices } from '../projects/billed.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, companyDay, type Ctx } from './common.js';

/** Exemptions that need the buyer's national id, which the walk-in customer does not have. */
const NEEDS_BUYER_ID = ['VATEX-SA-HEA', 'VATEX-SA-EDU'];

/** What the patient pays of an insured fee: the share, never above the cap. */
export function copayOf(fee: string, percent: number, max: string | null, currency: string) {
  const share = roundToCurrency(div(mul(fee, String(percent)), '100', 6), currency);
  return max !== null && compare(share, max) > 0 ? roundToCurrency(max, currency) : share;
}

/**
 * The desk works inside the appointment's branch: its warehouse, and only cash and bank accounts
 * that branch may receive into.
 */
const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

/** What a bill of orders is called: the invoice says the kind of thing, never which. */
type OrdersContent = 'tests' | 'services' | 'both';
const ORDERS_LINE: Record<OrdersContent, string> = {
  tests: 'تحاليل وأشعة',
  services: 'خدمات علاجية',
  both: 'تحاليل وأشعة وخدمات علاجية',
};

function contentOf(orders: { kind: string }[]): OrdersContent {
  const services = orders.filter((o) => o.kind === 'service').length;
  return !services ? 'tests' : services === orders.length ? 'services' : 'both';
}

/** The fee line of a visit; an emergency examination says so. */
const feeLine = (b: { emergency: unknown; provider: { name: string } }) =>
  `${b.emergency ? 'كشف طوارئ' : 'كشف'}: ${b.provider.name}`;

/** `total` is the whole bill the desk was shown; needed when it goes to an insurer. */
interface CollectInput {
  accountId?: string;
  amount: string;
  total?: string;
  insured?: boolean;
  approvalNo?: string;
}

const CUSTOMER_CODE = 'CLINIC-CASH';
const CUSTOMER = 'مرضى العيادة (نقدي)';

/**
 * Takes a visit's fee at the desk: an ordinary sales invoice and its cash receipt, to one walk-in
 * customer. The invoice carries the file number and the doctor, never the patient's name.
 */
@Injectable()
export class ClinicBillingService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  async settings(tx: TenantTx, tenantId: string) {
    const s = await tx.clinicSettings.findUnique({ where: { tenantId } });
    const items = await tx.item.findMany({
      where: { isActive: true, isStocked: false },
      select: { id: true, nameAr: true },
      orderBy: { nameAr: 'asc' },
      take: 200,
    });
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    return {
      serviceItemId: s?.serviceItemId ?? null,
      taxCodeId: s?.taxCodeId ?? null,
      emergencyFee: s?.emergencyFee?.toFixed() ?? null,
      items,
      taxCodes,
    };
  }

  /** `emergencyFee` left out: as it was. Null: an emergency is charged the doctor's fee. */
  async save(
    tx: TenantTx,
    ctx: Ctx,
    input: { serviceItemId: string; taxCodeId: string; emergencyFee?: string | null },
  ) {
    const item = await tx.item.count({
      where: { id: input.serviceItemId, isActive: true, isStocked: false },
    });
    if (!item) throw new BadRequestException({ code: 'SERVICE_ITEM_REQUIRED' });
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true, exemptionCode: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    if (tax.exemptionCode && NEEDS_BUYER_ID.includes(tax.exemptionCode)) {
      throw new BadRequestException({ code: 'TAX_NEEDS_BUYER_ID' });
    }
    await tx.clinicSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...input },
      update: input,
    });
    await audit(tx, ctx, 'settings.update', 'tenant', ctx.tenantId);
  }

  private async booking(tx: TenantTx, id: string) {
    const b = await tx.booking.findUnique({
      where: { id },
      select: {
        tenantId: true,
        status: true,
        date: true,
        branchId: true,
        invoiceId: true,
        providerId: true,
        provider: { select: { name: true } },
        patient: {
          select: {
            id: true,
            fileNo: true,
            name: true,
            memberNo: true,
            copayPercent: true,
            policyExpiry: true,
            insurer: true,
          },
        },
        claim: { select: { invoiceId: true, patientShare: true } },
        emergency: { select: { fee: true } },
      },
    });
    if (!b?.patient) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
    return { ...b, patient: b.patient };
  }

  /** What is still owed on the appointment's invoice; null when it has none that counts. */
  private async owed(tx: TenantTx, invoiceId: string | null): Promise<string | null> {
    if (!invoiceId || !(await liveInvoices(tx, [invoiceId])).size) return null;
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { customerId: true },
    });
    const [open] = await this.receipts.openInvoices(tx, { kind: 'company' }, invoice.customerId, [
      invoiceId,
    ]);
    return open?.open ?? '0';
  }

  /** The claim that still counts: one whose invoice a credit note has not taken back. */
  private async liveClaim(
    tx: TenantTx,
    claim: { invoiceId: string; patientShare: { toFixed(): string } } | null,
  ) {
    if (!claim || !(await liveInvoices(tx, [claim.invoiceId])).size) return null;
    return { invoiceId: claim.invoiceId, patientShare: claim.patientShare.toFixed() };
  }

  /**
   * Of these appointments, the ones with nothing left to take at the desk: the cash is in, or an
   * insurer was billed for all of it. A reversed receipt leaves one owing.
   */
  async paid(tx: TenantTx, bookings: { id: string; invoiceId: string | null }[]) {
    const claims = await tx.clinicClaim.findMany({
      where: { bookingId: { in: bookings.map((b) => b.id) } },
      select: { bookingId: true, invoiceId: true, patientShare: true },
    });
    const live = await liveInvoices(tx, [
      ...bookings.map((b) => b.invoiceId),
      ...claims.map((c) => c.invoiceId),
    ]);
    const cash = bookings.flatMap((b) => (b.invoiceId && live.has(b.invoiceId) ? b.invoiceId : []));
    const open = cash.length
      ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, cash)
      : [];
    const owing = new Set(open.filter((i) => compare(i.open, '0') > 0).map((i) => i.id));
    // A claim taken back by a credit note: the insurer's part is to be sent again.
    const rejected = new Set(claims.filter((c) => !live.has(c.invoiceId)).map((c) => c.bookingId));
    const covered = new Set(
      claims
        .filter((c) => live.has(c.invoiceId) && isZero(c.patientShare.toFixed()))
        .map((c) => c.bookingId),
    );
    return new Set(
      bookings
        .filter(
          (b) =>
            covered.has(b.id) ||
            (!rejected.has(b.id) &&
              b.invoiceId !== null &&
              live.has(b.invoiceId) &&
              !owing.has(b.invoiceId)),
        )
        .map((b) => b.id),
    );
  }

  /**
   * The insurer's part of a claim a credit note took back, when the patient's own part is
   * already in: what is to be claimed again.
   */
  private async resend(
    tx: TenantTx,
    claim: { invoiceId: string; patientShare: { toFixed(): string } } | null,
    owed: string | null,
  ): Promise<string | null> {
    if (!claim || owed === null || compare(owed, '0') > 0) return null;
    if ((await liveInvoices(tx, [claim.invoiceId])).size) return null;
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: claim.invoiceId },
      select: { total: true },
    });
    return total.toFixed();
  }

  /** Whether any money of this appointment is in the books. */
  async billed(tx: TenantTx, bookingId: string): Promise<boolean> {
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      select: { invoiceId: true, claim: { select: { invoiceId: true } } },
    });
    const orders = await tx.clinicOrder.findMany({
      where: { bookingId },
      select: { invoiceId: true },
    });
    const extra = await tx.clinicExtraClaim.findMany({
      where: { bookingId },
      select: { invoiceId: true },
    });
    const ids = [
      b?.invoiceId,
      b?.claim?.invoiceId,
      ...orders.map((o) => o.invoiceId),
      ...extra.map((c) => c.invoiceId),
    ];
    return (await liveInvoices(tx, ids)).size > 0;
  }

  /** What the desk shows before taking the money. */
  async preview(tx: TenantTx, id: string) {
    const b = await this.booking(tx, id);
    const doctor = await tx.clinicDoctor.findFirst({
      where: { providerId: b.providerId },
      select: { fee: true },
    });
    const owed = await this.owed(tx, b.invoiceId);
    const claim = await this.liveClaim(tx, b.claim);
    const tenant = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = await receivingAccounts(tx, deskScope(b.branchId));
    const open = owed !== null && compare(owed, '0') > 0;
    // The insurer was billed already: only the patient's own share is left.
    const share = !open && owed === null && claim ? claim.patientShare : null;
    const resend = await this.resend(tx, b.claim, owed);
    const done =
      resend === null &&
      ((owed !== null && !open) || (claim !== null && !open && isZero(claim.patientShare)));
    const p = b.patient;
    const policy =
      !claim && !open && !done && p.insurer?.isActive
        ? {
            insurer: p.insurer.name,
            memberNo: p.memberNo,
            percent: p.copayPercent ?? p.insurer.copayPercent,
            max: p.insurer.copayMax?.toFixed() ?? null,
            expired: p.policyExpiry !== null && p.policyExpiry < b.date,
          }
        : null;
    return {
      patient: p.name,
      doctor: b.provider.name,
      fee: open ? owed : (resend ?? share ?? (b.emergency?.fee ?? doctor?.fee)?.toFixed() ?? '0'),
      // What is already billed is collected whole: the amount is not typed again.
      fixed: open || resend !== null || share !== null,
      resend: resend !== null,
      collected: done,
      policy,
      accounts: accounts
        .filter((a) => a.isActive && (!a.currency || a.currency === tenant.baseCurrency))
        .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr })),
    };
  }

  private async customer(tx: TenantTx, tenantId: string, saved: string | null) {
    if (saved) {
      const c = await tx.customer.findUnique({ where: { id: saved }, select: { isActive: true } });
      if (c?.isActive) return saved;
    }
    // Saving the billing settings locks nothing: two first collections may arrive together.
    const made = await tx.customer.upsert({
      where: { tenantId_code: { tenantId, code: CUSTOMER_CODE } },
      create: { tenantId, code: CUSTOMER_CODE, nameAr: CUSTOMER, nameEn: 'Clinic cash patients' },
      update: { isActive: true },
      select: { id: true },
    });
    await tx.clinicSettings.update({ where: { tenantId }, data: { customerId: made.id } });
    return made.id;
  }

  /** A posted invoice of one visit, to the walk-in customer or to an insurer. */
  private async invoice(
    tx: TenantTx,
    ctx: Ctx,
    b: { branchId: string; patient: { fileNo: string } },
    description: string,
    customerId: string,
    amount: string,
    date: Date,
    settings: { serviceItemId: string; taxCodeId: string },
  ) {
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: b.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const scope = deskScope(b.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId,
      warehouseId: warehouse.id,
      date,
      memo: b.patient.fileNo,
      lines: [
        {
          itemId: settings.serviceItemId,
          taxCodeId: settings.taxCodeId,
          description,
          qty: '1',
          // The fee is what is paid.
          unitPrice: amount,
          priceIncludesTax: true,
        },
      ],
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id);
    // A policy that sends it for approval would leave the money taken and nothing booked.
    if (posted.status !== 'posted') throw new ConflictException({ code: 'FEE_NEEDS_APPROVAL' });
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { total: true },
    });
    return { id: doc.id, total: total.toFixed() };
  }

  /**
   * `amount` is the whole fee when an insurer is billed, and the cash taken otherwise.
   */
  async collect(
    tx: TenantTx,
    ctx: Ctx,
    bookingId: string,
    input: {
      accountId?: string;
      amount: string;
      insured?: boolean;
      approvalNo?: string;
      /** What the desk was shown: refused if the policy changed since. */
      patientShare?: string;
    },
  ) {
    // One collection per appointment: a second press waits here, then finds the invoice.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await this.booking(tx, bookingId);
    if (b.status === 'cancelled' || b.status === 'no_show') {
      throw new ConflictException({ code: 'APPOINTMENT_CLOSED' });
    }
    const owed = await this.owed(tx, b.invoiceId);
    const claim = await this.liveClaim(tx, b.claim);
    const resend = await this.resend(tx, b.claim, owed);
    if (
      resend === null &&
      (owed !== null ? compare(owed, '0') <= 0 : claim !== null && isZero(claim.patientShare))
    ) {
      throw new ConflictException({ code: 'FEE_COLLECTED' });
    }
    if (isZero(input.amount) || compare(input.amount, '0') < 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    // The company's own day, never one the desk chooses.
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const today = await companyDay(tx, ctx.tenantId);
    const date = new Date(`${today}T00:00:00.000Z`);
    // Already billed: a receipt reversed, or the insurer's part posted without the patient's.
    const fixed = resend ?? owed ?? claim?.patientShare ?? null;
    if (
      fixed !== null &&
      (Boolean(input.insured) !== (resend !== null) || compare(input.amount, fixed) !== 0)
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const settings = () => {
      if (!s?.serviceItemId || !s.taxCodeId) {
        throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
      }
      return { serviceItemId: s.serviceItemId, taxCodeId: s.taxCodeId };
    };

    let cash = input.amount;
    let claimed: { invoiceId: string; amount: string } | null = null;
    if (input.insured) {
      const p = b.patient;
      if (!p.insurer?.isActive) throw new ConflictException({ code: 'NO_POLICY' });
      // Covered or not is a matter of the day of the visit.
      if (p.policyExpiry && p.policyExpiry < b.date) {
        throw new ConflictException({ code: 'POLICY_EXPIRED' });
      }
      const fee = roundToCurrency(input.amount, baseCurrency);
      cash =
        resend !== null
          ? '0'
          : copayOf(
              fee,
              p.copayPercent ?? p.insurer.copayPercent,
              p.insurer.copayMax?.toFixed() ?? null,
              baseCurrency,
            );
      if (
        resend === null &&
        input.patientShare !== undefined &&
        compare(cash, input.patientShare) !== 0
      ) {
        throw new ConflictException({ code: 'SHARE_CHANGED' });
      }
      const rest = sub(fee, cash);
      // Taken before the invoice: two desks billing one insurer queue instead of deadlocking.
      await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${p.insurer.customerId}::uuid FOR UPDATE`;
      if (compare(rest, '0') > 0) {
        const doc = await this.invoice(
          tx,
          ctx,
          b,
          feeLine(b),
          p.insurer.customerId,
          rest,
          date,
          settings(),
        );
        const data = {
          patientId: p.id,
          insurerId: p.insurer.id,
          memberNo: p.memberNo,
          approvalNo: input.approvalNo ?? null,
          invoiceId: doc.id,
          // What the patient paid stays theirs when the insurer's part is sent again.
          patientShare: resend !== null ? b.claim!.patientShare.toFixed() : cash,
          createdBy: ctx.userId,
        };
        // A claim taken back by a credit note is replaced.
        await tx.clinicClaim.upsert({
          where: { tenantId_bookingId: { tenantId: ctx.tenantId, bookingId } },
          create: { ...data, tenantId: ctx.tenantId, bookingId },
          update: data,
          select: { id: true },
        });
        claimed = { invoiceId: doc.id, amount: doc.total };
      }
    }

    let taken: { invoiceId: string; receiptId: string; amount: string } | null = null;
    if (compare(cash, '0') > 0) {
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      let invoiceId = b.invoiceId!;
      let customerId: string;
      let total: string;
      if (owed !== null) {
        // Its receipt was reversed: take the money again against the same invoice.
        ({ customerId } = await tx.salesInvoice.findUniqueOrThrow({
          where: { id: invoiceId },
          select: { customerId: true },
        }));
        total = owed;
      } else {
        const need = settings();
        customerId = await this.customer(tx, ctx.tenantId, s!.customerId);
        const doc = await this.invoice(tx, ctx, b, feeLine(b), customerId, cash, date, need);
        invoiceId = doc.id;
        total = doc.total;
      }
      const receipt = await this.receipts.create(tx, ctx, deskScope(b.branchId), {
        requestId: randomUUID(),
        customerId,
        branchId: b.branchId,
        accountId: input.accountId,
        date,
        amount: total,
        allocations: [{ invoiceId, amount: total }],
      });
      await tx.booking.update({
        where: { id: bookingId },
        data: { invoiceId },
        select: { id: true },
      });
      taken = { invoiceId, receiptId: receipt.id, amount: total };
    }
    const doctor = await tx.clinicDoctor.findFirst({
      where: { providerId: b.providerId },
      select: { fee: true },
    });
    // The doctor's fee beside what was taken: a discount shows.
    await audit(tx, ctx, 'fee.collect', 'booking', bookingId, {
      invoiceId: taken?.invoiceId,
      amount: taken?.amount ?? '0',
      claimInvoiceId: claimed?.invoiceId,
      claimed: claimed?.amount,
      fee: (b.emergency?.fee ?? doctor?.fee)?.toFixed() ?? '0',
    });
    return {
      invoiceId: taken?.invoiceId ?? null,
      receiptId: taken?.receiptId ?? null,
      amount: taken?.amount ?? '0',
      claimed: claimed?.amount ?? '0',
    };
  }

  /**
   * What a patient's policy would carry of a bill dated `on`; null when nothing: no active
   * insurer, an expired policy, or a share that is the whole bill.
   */
  private async cover(tx: TenantTx, tenantId: string, patientId: string, total: string, on: Date) {
    const p = await tx.clinicPatient.findUniqueOrThrow({
      where: { id: patientId },
      select: { memberNo: true, copayPercent: true, policyExpiry: true, insurer: true },
    });
    if (!p.insurer?.isActive || (p.policyExpiry && p.policyExpiry < on)) return null;
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    // A price with more places than the currency would leave a crumb nobody can be billed.
    const whole = roundToCurrency(total, baseCurrency);
    const share = copayOf(
      whole,
      p.copayPercent ?? p.insurer.copayPercent,
      p.insurer.copayMax?.toFixed() ?? null,
      baseCurrency,
    );
    if (compare(share, whole) >= 0) return null;
    return { insurer: p.insurer, memberNo: p.memberNo, share, total: whole };
  }

  /** Bills the insurer's part and keeps the claim; the invoice says neither who nor why. */
  private async claimExtra(
    tx: TenantTx,
    ctx: Ctx,
    at: { branchId: string; patient: { fileNo: string } },
    input: {
      kind: 'tests' | 'stay';
      description: string;
      bookingId?: string;
      admissionId?: string;
      patientId: string;
      cover: {
        insurer: { id: string; customerId: string };
        memberNo: string | null;
        share: string;
        total: string;
      };
      approvalNo?: string;
      date: Date;
    },
  ) {
    const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!s?.serviceItemId || !s.taxCodeId) {
      throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
    }
    const doc = await this.invoice(
      tx,
      ctx,
      at,
      input.description,
      input.cover.insurer.customerId,
      sub(input.cover.total, input.cover.share),
      input.date,
      { serviceItemId: s.serviceItemId, taxCodeId: s.taxCodeId },
    );
    const claim = await tx.clinicExtraClaim.create({
      data: {
        tenantId: ctx.tenantId,
        kind: input.kind,
        bookingId: input.bookingId,
        admissionId: input.admissionId,
        patientId: input.patientId,
        insurerId: input.cover.insurer.id,
        memberNo: input.cover.memberNo,
        approvalNo: input.approvalNo ?? null,
        invoiceId: doc.id,
        patientShare: input.cover.share,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    return { id: claim.id, invoiceId: doc.id, amount: doc.total };
  }

  /**
   * What is still to be taken for tests, per appointment. First an invoice already made whose
   * receipt was reversed; otherwise the tests no counting invoice covers. The desk is told how
   * many and how much, never which: a test's name says why someone came.
   */
  private async testDebts(tx: TenantTx, bookingIds: string[]) {
    const orders = await tx.clinicOrder.findMany({
      where: { bookingId: { in: bookingIds }, status: { not: 'cancelled' } },
      select: {
        id: true,
        bookingId: true,
        price: true,
        kind: true,
        invoiceId: true,
        claim: { select: { id: true, invoiceId: true, patientShare: true } },
      },
    });
    const live = await liveInvoices(
      tx,
      orders.flatMap((o) => [o.invoiceId, o.claim?.invoiceId ?? null]),
    );
    const cash = orders.flatMap((o) => (o.invoiceId && live.has(o.invoiceId) ? o.invoiceId : []));
    const open = cash.length
      ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, cash)
      : [];
    const owing = new Map(open.filter((i) => compare(i.open, '0') > 0).map((i) => [i.id, i.open]));
    /** `shareOnly`: the insurer was billed already, so what is left is the patient's alone. */
    const debts = new Map<
      string,
      {
        ids: string[];
        total: string;
        invoiceId: string | null;
        shareOnly?: boolean;
        content?: OrdersContent;
      }
    >();
    for (const bookingId of new Set(orders.map((o) => o.bookingId!))) {
      const own = orders.filter((o) => o.bookingId === bookingId);
      const owed = own.find((o) => o.invoiceId && owing.has(o.invoiceId))?.invoiceId;
      if (owed) {
        debts.set(bookingId, {
          ids: own.filter((o) => o.invoiceId === owed).map((o) => o.id),
          total: owing.get(owed)!,
          invoiceId: owed,
        });
        continue;
      }
      const uncovered = own.filter((o) => !(o.invoiceId && live.has(o.invoiceId)));
      // A claim that still counts: its share is owed again if the patient's invoice was taken back.
      const counts = (o: (typeof own)[number]) => !!o.claim && live.has(o.claim.invoiceId);
      const again = uncovered.find((o) => counts(o) && !isZero(o.claim!.patientShare.toFixed()));
      if (again) {
        debts.set(bookingId, {
          ids: uncovered.filter((o) => o.claim?.id === again.claim!.id).map((o) => o.id),
          total: again.claim!.patientShare.toFixed(),
          invoiceId: null,
          shareOnly: true,
        });
        continue;
      }
      const due = uncovered.filter((o) => !counts(o) && !isZero(o.price.toFixed()));
      if (!due.length) continue;
      debts.set(bookingId, {
        ids: due.map((o) => o.id),
        total: add('0', ...due.map((o) => o.price.toFixed())),
        invoiceId: null,
      });
    }
    for (const debt of debts.values()) {
      debt.content = contentOf(orders.filter((o) => debt.ids.includes(o.id)));
    }
    return debts;
  }

  /** Of these appointments, the ones with tests to be paid for. */
  async testsDue(tx: TenantTx, bookingIds: string[]) {
    return new Set((await this.testDebts(tx, bookingIds)).keys());
  }

  async testsPreview(tx: TenantTx, id: string) {
    const b = await this.booking(tx, id);
    const due = (await this.testDebts(tx, [id])).get(id);
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = await receivingAccounts(tx, deskScope(b.branchId));
    const covered =
      due && !due.invoiceId && !due.shareOnly
        ? await this.cover(tx, b.tenantId, b.patient.id, due.total, b.date)
        : null;
    return {
      patient: b.patient.name,
      count: due?.ids.length ?? 0,
      content: due?.content ?? 'tests',
      total: due?.total ?? '0',
      insurance: covered && { insurer: covered.insurer.name, share: covered.share },
      accounts: accounts
        .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
        .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr })),
    };
  }

  /** One cash invoice and receipt for every test not yet paid, at the list's prices. */
  async collectTests(tx: TenantTx, ctx: Ctx, bookingId: string, input: CollectInput) {
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await this.booking(tx, bookingId);
    const due = (await this.testDebts(tx, [bookingId])).get(bookingId);
    if (!due) throw new ConflictException({ code: 'FEE_COLLECTED' });
    const date = new Date(`${await companyDay(tx, ctx.tenantId)}T00:00:00.000Z`);
    let covered = null;
    if (input.insured) {
      // A bill already made is collected as it is.
      covered =
        due.invoiceId || due.shareOnly
          ? null
          : await this.cover(tx, ctx.tenantId, b.patient.id, due.total, b.date);
      if (!covered) throw new ConflictException({ code: 'NO_POLICY' });
      // The insurer's part follows the whole bill, not only the share the desk was shown.
      if (!input.total || compare(input.total, due.total) !== 0) {
        throw new ConflictException({ code: 'TESTS_CHANGED' });
      }
    }
    // `amount` is the cash the desk was shown.
    const total = covered ? covered.share : due.total;
    if (compare(input.amount, total) !== 0) {
      throw new ConflictException({ code: covered ? 'SHARE_CHANGED' : 'TESTS_CHANGED' });
    }
    if (!isZero(total) && !input.accountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    let claimed: { amount: string; invoiceId: string } | null = null;
    if (covered) {
      const claim = await this.claimExtra(tx, ctx, b, {
        kind: 'tests',
        description: ORDERS_LINE[due.content!],
        bookingId,
        patientId: b.patient.id,
        cover: covered,
        approvalNo: input.approvalNo,
        date,
      });
      await tx.clinicOrder.updateMany({
        where: { id: { in: due.ids } },
        data: { claimId: claim.id, invoiceId: null },
      });
      claimed = claim;
    }
    let taken: { invoiceId: string; receiptId: string; amount: string } | null = null;
    if (!isZero(total)) {
      let invoiceId = due.invoiceId;
      let customerId: string;
      let amount = total;
      if (invoiceId) {
        // Its receipt was reversed: the same invoice, a new receipt.
        ({ customerId } = await tx.salesInvoice.findUniqueOrThrow({
          where: { id: invoiceId },
          select: { customerId: true },
        }));
      } else {
        const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
        if (!s?.serviceItemId || !s.taxCodeId) {
          throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
        }
        customerId = await this.customer(tx, ctx.tenantId, s.customerId);
        const line = ORDERS_LINE[due.content!];
        const doc = await this.invoice(tx, ctx, b, line, customerId, total, date, {
          serviceItemId: s.serviceItemId,
          taxCodeId: s.taxCodeId,
        });
        invoiceId = doc.id;
        amount = doc.total;
        await tx.clinicOrder.updateMany({ where: { id: { in: due.ids } }, data: { invoiceId } });
      }
      const receipt = await this.receipts.create(tx, ctx, deskScope(b.branchId), {
        requestId: randomUUID(),
        customerId,
        branchId: b.branchId,
        accountId: input.accountId!,
        date,
        amount,
        allocations: [{ invoiceId, amount }],
      });
      taken = { invoiceId, receiptId: receipt.id, amount };
    }
    await audit(tx, ctx, 'fee.collect_tests', 'booking', bookingId, {
      invoiceId: taken?.invoiceId,
      amount: taken?.amount ?? '0',
      claimInvoiceId: claimed?.invoiceId,
      claimed: claimed?.amount,
    });
    return {
      invoiceId: taken?.invoiceId ?? null,
      receiptId: taken?.receiptId ?? null,
      amount: taken?.amount ?? '0',
      claimed: claimed?.amount ?? '0',
    };
  }

  /** The stay's deposits and what is left of each to set against a bill. */
  private async held(tx: TenantTx, admissionId: string) {
    const rows = await tx.clinicDeposit.findMany({
      where: { admissionId },
      orderBy: { createdAt: 'asc' },
      select: {
        receipt: {
          select: {
            id: true,
            number: true,
            date: true,
            amount: true,
            customerId: true,
            reversal: { select: { id: true } },
            allocations: { select: { invoiceId: true, amount: true } },
          },
        },
      },
    });
    const list = [];
    for (const { receipt: r } of rows) {
      const used = add('0', ...r.allocations.map((a) => a.amount.toFixed()));
      const left = r.reversal
        ? '0'
        : sub(sub(r.amount.toFixed(), used), await refundedFrom(tx, { receiptId: r.id }));
      list.push({
        receiptId: r.id,
        number: r.number,
        date: r.date.toISOString().slice(0, 10),
        amount: r.amount.toFixed(),
        left: r.reversal ? '0' : left,
        reversed: !!r.reversal,
        customerId: r.customerId,
        invoiceIds: r.allocations.map((a) => a.invoiceId),
      });
    }
    return list;
  }

  /** Money taken for this stay that is still the patient's. */
  async depositLeft(tx: TenantTx, admissionId: string): Promise<string> {
    return add('0', ...(await this.held(tx, admissionId)).map((d) => d.left));
  }

  async deposits(tx: TenantTx, id: string) {
    const a = await tx.clinicAdmission.findUnique({ where: { id }, select: { branchId: true } });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = await receivingAccounts(tx, deskScope(a.branchId));
    return {
      rows: (await this.held(tx, id)).map(
        ({ receiptId, number, date, amount, left, reversed }) => ({
          receiptId,
          number,
          date,
          amount,
          left,
          reversed,
        }),
      ),
      accounts: accounts
        .filter((x) => x.isActive && (!x.currency || x.currency === baseCurrency))
        .map((x) => ({ id: x.id, code: x.code, nameAr: x.nameAr })),
    };
  }

  /** A receipt set against nothing yet, to the walk-in customer; the file number, never the name. */
  async takeDeposit(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { requestId: string; accountId: string; amount: string },
  ) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({
      where: { id },
      select: { status: true, branchId: true, patient: { select: { fileNo: true } } },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, clinicDeposits: { select: { admissionId: true } } },
    });
    if (sent && sent.clinicDeposits[0]?.admissionId !== id) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    if (!sent && a.status !== 'admitted') throw new ConflictException({ code: 'NOT_ADMITTED' });
    const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!s?.serviceItemId || !s.taxCodeId) {
      throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
    }
    const receipt = await this.receipts.create(tx, ctx, deskScope(a.branchId), {
      requestId: input.requestId,
      customerId: await this.customer(tx, ctx.tenantId, s.customerId),
      branchId: a.branchId,
      accountId: input.accountId,
      date: new Date(`${await companyDay(tx, ctx.tenantId)}T00:00:00.000Z`),
      amount: input.amount,
      memo: `دفعة مقدمة للقسم الداخلي، ملف ${a.patient.fileNo}`,
      allocations: [],
    });
    if (!sent) {
      await tx.clinicDeposit.create({
        data: { tenantId: ctx.tenantId, admissionId: id, receiptId: receipt.id },
        select: { id: true },
      });
      await audit(tx, ctx, 'fee.deposit', 'clinic_admission', id, {
        receiptId: receipt.id,
        amount: input.amount,
      });
    }
    return { receiptId: receipt.id, number: receipt.number };
  }

  /** Gives back what is left of one deposit, from that receipt alone. */
  async refundDeposit(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    receiptId: string,
    input: { requestId: string; accountId: string; amount: string },
  ) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const d = await tx.clinicDeposit.findFirst({
      where: { admissionId: id, receiptId },
      select: {
        admission: { select: { branchId: true, patient: { select: { fileNo: true } } } },
        receipt: { select: { customerId: true } },
      },
    });
    if (!d) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    const { branchId } = d.admission;
    const refund = await createRefund(
      tx,
      this.journal,
      ctx,
      deskScope(branchId),
      'customer',
      {
        requestId: input.requestId,
        partyId: d.receipt.customerId,
        branchId,
        accountId: input.accountId,
        date: await companyDay(tx, ctx.tenantId),
        amount: input.amount,
        memo: `رد دفعة مقدمة، ملف ${d.admission.patient.fileNo}`,
      },
      await receivingAccounts(tx, deskScope(branchId)),
      receiptId,
    );
    await audit(tx, ctx, 'fee.deposit_refund', 'clinic_admission', id, {
      receiptId,
      amount: input.amount,
    });
    return refund;
  }

  /** What each discharged stay still owes: the same invoice if its receipt was reversed. */
  private async stayDebts(tx: TenantTx, ids: string[]) {
    const rows = await tx.clinicAdmission.findMany({
      where: { id: { in: ids }, status: 'discharged' },
      select: {
        id: true,
        total: true,
        invoiceId: true,
        extraClaims: { select: { invoiceId: true, patientShare: true } },
      },
    });
    const live = await liveInvoices(
      tx,
      rows.flatMap((a) => [a.invoiceId, ...a.extraClaims.map((c) => c.invoiceId)]),
    );
    const cash = rows.flatMap((a) => (a.invoiceId && live.has(a.invoiceId) ? a.invoiceId : []));
    const open = cash.length
      ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, cash)
      : [];
    const owing = new Map(open.filter((i) => compare(i.open, '0') > 0).map((i) => [i.id, i.open]));
    const debts = new Map<
      string,
      { total: string; invoiceId: string | null; shareOnly?: boolean }
    >();
    for (const a of rows) {
      if (a.invoiceId && live.has(a.invoiceId)) {
        const left = owing.get(a.invoiceId);
        if (left) debts.set(a.id, { total: left, invoiceId: a.invoiceId });
        continue;
      }
      const claim = a.extraClaims.find((c) => live.has(c.invoiceId));
      if (claim) {
        const share = claim.patientShare.toFixed();
        if (!isZero(share)) debts.set(a.id, { total: share, invoiceId: null, shareOnly: true });
      } else if (a.total && !isZero(a.total.toFixed())) {
        debts.set(a.id, { total: a.total.toFixed(), invoiceId: null });
      }
    }
    return debts;
  }

  async staysDue(tx: TenantTx, ids: string[]) {
    return new Set((await this.stayDebts(tx, ids)).keys());
  }

  private async stay(tx: TenantTx, id: string) {
    const a = await tx.clinicAdmission.findUnique({
      where: { id },
      select: {
        tenantId: true,
        status: true,
        branchId: true,
        admittedDay: true,
        dischargedDay: true,
        patient: { select: { id: true, fileNo: true, name: true } },
      },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'discharged') throw new ConflictException({ code: 'NOT_DISCHARGED' });
    return a;
  }

  async stayPreview(tx: TenantTx, id: string) {
    const a = await this.stay(tx, id);
    const due = (await this.stayDebts(tx, [id])).get(id);
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = await receivingAccounts(tx, deskScope(a.branchId));
    // How many tests and services, and what they come to: never which.
    const orders = await tx.clinicOrder.findMany({
      where: { admissionId: id, status: { not: 'cancelled' } },
      select: { price: true },
    });
    return {
      orders: orders.length
        ? { count: orders.length, total: add('0', ...orders.map((o) => o.price.toFixed())) }
        : null,
      patient: a.patient.name,
      admittedDay: a.admittedDay.toISOString().slice(0, 10),
      dischargedDay: a.dischargedDay!.toISOString().slice(0, 10),
      total: due?.total ?? '0',
      ...(await this.split(tx, id, due)),
      insurance: await this.stayCover(tx, id, a, due),
      accounts: accounts
        .filter((x) => x.isActive && (!x.currency || x.currency === baseCurrency))
        .map((x) => ({ id: x.id, code: x.code, nameAr: x.nameAr })),
    };
  }

  /** What the desk shows if the stay goes to the insurer. */
  private async stayCover(
    tx: TenantTx,
    id: string,
    a: { tenantId: string; admittedDay: Date; patient: { id: string } },
    due: { total: string; invoiceId: string | null; shareOnly?: boolean } | undefined,
  ) {
    if (!due || due.invoiceId || due.shareOnly) return null;
    const covered = await this.cover(tx, a.tenantId, a.patient.id, due.total, a.admittedDay);
    if (!covered) return null;
    return {
      insurer: covered.insurer.name,
      share: covered.share,
      ...(await this.split(tx, id, { total: covered.share, invoiceId: null })),
    };
  }

  /** How much of the bill the deposits cover, and what is still to be paid now. */
  private async split(
    tx: TenantTx,
    id: string,
    due: { total: string; invoiceId: string | null } | undefined,
  ) {
    const total = due?.total ?? '0';
    const rows = await this.held(tx, id);
    let payer: string | null = null;
    if (due?.invoiceId) {
      ({ customerId: payer } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: due.invoiceId },
        select: { customerId: true },
      }));
    } else if (rows.length) {
      const a = await tx.clinicAdmission.findUniqueOrThrow({
        where: { id },
        select: { tenantId: true },
      });
      const s = await tx.clinicSettings.findUnique({ where: { tenantId: a.tenantId } });
      payer = s?.customerId ?? null;
    }
    // The same receipts the collection will set against the invoice.
    const usable = rows.filter(
      (d) => d.customerId === payer && !(due?.invoiceId && d.invoiceIds.includes(due.invoiceId)),
    );
    const left = add('0', ...usable.map((d) => d.left));
    const deposit = compare(left, total) > 0 ? total : left;
    return { deposit, toPay: sub(total, deposit), excess: sub(left, deposit) };
  }

  /** One cash invoice and receipt for a stay; the invoice says neither why nor what was done. */
  async collectStay(tx: TenantTx, ctx: Ctx, id: string, input: CollectInput) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await this.stay(tx, id);
    const due = (await this.stayDebts(tx, [id])).get(id);
    if (!due) throw new ConflictException({ code: 'FEE_COLLECTED' });
    const date = new Date(`${await companyDay(tx, ctx.tenantId)}T00:00:00.000Z`);
    let covered = null;
    if (input.insured) {
      covered =
        due.invoiceId || due.shareOnly
          ? null
          : await this.cover(tx, ctx.tenantId, a.patient.id, due.total, a.admittedDay);
      if (!covered) throw new ConflictException({ code: 'NO_POLICY' });
      // The insurer's part follows the whole bill, not only the share the desk was shown.
      if (!input.total || compare(input.total, due.total) !== 0) {
        throw new ConflictException({ code: 'STAY_DUE_CHANGED' });
      }
    }
    // What the patient owes, and of it the cash expected beside the deposits.
    const bill = covered ? covered.share : due.total;
    const { toPay } = await this.split(tx, id, { total: bill, invoiceId: due.invoiceId });
    if (compare(input.amount, toPay) !== 0) {
      throw new ConflictException({ code: 'STAY_DUE_CHANGED' });
    }
    if (!isZero(toPay) && !input.accountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    let claimed: { amount: string; invoiceId: string } | null = null;
    if (covered) {
      claimed = await this.claimExtra(tx, ctx, a, {
        kind: 'stay',
        description: 'القسم الداخلي والعمليات الجراحية',
        admissionId: id,
        patientId: a.patient.id,
        cover: covered,
        approvalNo: input.approvalNo,
        date,
      });
      if (isZero(bill)) {
        await audit(tx, ctx, 'fee.collect_stay', 'clinic_admission', id, {
          claimInvoiceId: claimed.invoiceId,
          claimed: claimed.amount,
        });
        return { invoiceId: null, receiptId: null, amount: '0', claimed: claimed.amount };
      }
    }
    let invoiceId = due.invoiceId;
    let customerId: string;
    let amount = bill;
    if (invoiceId) {
      ({ customerId } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: invoiceId },
        select: { customerId: true },
      }));
    } else {
      const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
      if (!s?.serviceItemId || !s.taxCodeId) {
        throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
      }
      customerId = await this.customer(tx, ctx.tenantId, s.customerId);
      const doc = await this.invoice(
        tx,
        ctx,
        a,
        'القسم الداخلي والعمليات الجراحية',
        customerId,
        bill,
        date,
        {
          serviceItemId: s.serviceItemId,
          taxCodeId: s.taxCodeId,
        },
      );
      invoiceId = doc.id;
      amount = doc.total;
      await tx.clinicAdmission.update({ where: { id }, data: { invoiceId } });
    }
    let remaining = amount;
    for (const d of await this.held(tx, id)) {
      if (d.customerId !== customerId || d.invoiceIds.includes(invoiceId)) continue;
      const part = compare(d.left, remaining) > 0 ? remaining : d.left;
      if (compare(part, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, deskScope(a.branchId), d.receiptId, [
        { invoiceId, amount: part },
      ]);
      remaining = sub(remaining, part);
    }
    // A refund or an allocation from the accounts may have slipped in since the desk looked.
    if (compare(remaining, add(input.amount, sub(amount, bill))) !== 0) {
      throw new ConflictException({ code: 'STAY_DUE_CHANGED' });
    }
    let receiptId: string | null = null;
    if (compare(remaining, '0') > 0) {
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      const receipt = await this.receipts.create(tx, ctx, deskScope(a.branchId), {
        requestId: randomUUID(),
        customerId,
        branchId: a.branchId,
        accountId: input.accountId,
        date,
        amount: remaining,
        allocations: [{ invoiceId, amount: remaining }],
      });
      receiptId = receipt.id;
    }
    await audit(tx, ctx, 'fee.collect_stay', 'clinic_admission', id, {
      invoiceId,
      amount,
      claimInvoiceId: claimed?.invoiceId,
      claimed: claimed?.amount,
    });
    return { invoiceId, receiptId, amount: remaining, claimed: claimed?.amount ?? '0' };
  }
}
