import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, isZero } from '@trova/money';
import type { BranchScope } from '../authz/branch-scope.js';
import { liveInvoices } from '../projects/billed.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, type Ctx } from './common.js';

/** Exemptions that need the buyer's national id, which the walk-in customer does not have. */
const NEEDS_BUYER_ID = ['VATEX-SA-HEA', 'VATEX-SA-EDU'];

/**
 * The desk works inside the appointment's branch: its warehouse, and only cash and bank accounts
 * that branch may receive into.
 */
const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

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
      items,
      taxCodes,
    };
  }

  async save(tx: TenantTx, ctx: Ctx, input: { serviceItemId: string; taxCodeId: string }) {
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
        status: true,
        date: true,
        branchId: true,
        invoiceId: true,
        providerId: true,
        provider: { select: { name: true } },
        patient: { select: { fileNo: true, name: true } },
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

  /** Of these invoices, the ones whose money is in: a reversed receipt leaves one owing. */
  async paid(tx: TenantTx, invoiceIds: (string | null)[]): Promise<Set<string>> {
    const live = [...(await liveInvoices(tx, invoiceIds))];
    if (!live.length) return new Set();
    const open = await this.receipts.openInvoices(tx, { kind: 'company' }, null, live);
    const owing = new Set(open.filter((i) => compare(i.open, '0') > 0).map((i) => i.id));
    return new Set(live.filter((id) => !owing.has(id)));
  }

  /** What the desk shows before taking the money. */
  async preview(tx: TenantTx, id: string) {
    const b = await this.booking(tx, id);
    const doctor = await tx.clinicDoctor.findFirst({
      where: { providerId: b.providerId },
      select: { fee: true },
    });
    const owed = await this.owed(tx, b.invoiceId);
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = await receivingAccounts(tx, deskScope(b.branchId));
    const open = owed !== null && compare(owed, '0') > 0;
    return {
      patient: b.patient.name,
      doctor: b.provider.name,
      fee: open ? owed : (doctor?.fee.toFixed() ?? '0'),
      // An invoice still owing is collected whole: the amount is not typed again.
      fixed: open,
      invoiceId: owed !== null && !open ? b.invoiceId : null,
      accounts: accounts
        .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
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

  async collect(
    tx: TenantTx,
    ctx: Ctx,
    bookingId: string,
    input: { accountId: string; amount: string },
  ) {
    // One collection per appointment: a second press waits here, then finds the invoice.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await this.booking(tx, bookingId);
    if (b.status === 'cancelled' || b.status === 'no_show') {
      throw new ConflictException({ code: 'APPOINTMENT_CLOSED' });
    }
    const owed = await this.owed(tx, b.invoiceId);
    if (owed !== null && compare(owed, '0') <= 0) {
      throw new ConflictException({ code: 'FEE_COLLECTED' });
    }
    if (isZero(input.amount) || compare(input.amount, '0') < 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    // The company's own day, never one the desk chooses.
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const date = new Date(`${today}T00:00:00.000Z`);
    const scope = deskScope(b.branchId);
    let invoiceId = b.invoiceId!;
    let customerId: string;
    let total: string;
    if (owed !== null) {
      // Its receipt was reversed: take the money again against the same invoice.
      if (compare(input.amount, owed) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
      ({ customerId } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: invoiceId },
        select: { customerId: true },
      }));
      total = owed;
    } else {
      const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
      if (!s?.serviceItemId || !s.taxCodeId) {
        throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
      }
      const warehouse = await tx.warehouse.findFirst({
        where: { branchId: b.branchId, isActive: true },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
      customerId = await this.customer(tx, ctx.tenantId, s.customerId);
      const doc = await this.invoices.createDraft(tx, ctx, scope, {
        customerId,
        warehouseId: warehouse.id,
        date,
        memo: b.patient.fileNo,
        lines: [
          {
            itemId: s.serviceItemId,
            taxCodeId: s.taxCodeId,
            description: `كشف: ${b.provider.name}`,
            qty: '1',
            // The fee is what the patient pays.
            unitPrice: input.amount,
            priceIncludesTax: true,
          },
        ],
      });
      const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id);
      // A policy that sends it for approval would leave the money taken and nothing booked.
      if (posted.status !== 'posted') throw new ConflictException({ code: 'FEE_NEEDS_APPROVAL' });
      const made = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: doc.id },
        select: { total: true },
      });
      invoiceId = doc.id;
      total = made.total.toFixed();
    }
    const receipt = await this.receipts.create(tx, ctx, scope, {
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
    const doctor = await tx.clinicDoctor.findFirst({
      where: { providerId: b.providerId },
      select: { fee: true },
    });
    // The doctor's fee beside what was taken: a discount shows.
    await audit(tx, ctx, 'fee.collect', 'booking', bookingId, {
      invoiceId,
      amount: total,
      fee: doctor?.fee.toFixed() ?? '0',
    });
    return { invoiceId, receiptId: receipt.id, amount: total };
  }
}
