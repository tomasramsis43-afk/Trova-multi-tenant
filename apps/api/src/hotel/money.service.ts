import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { createRefund, refundedFrom } from '../accounting/refunds.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import {
  audit,
  billOf,
  deskScope,
  lockReservation,
  nightsBetween,
  plusDays,
  type Ctx,
} from './common.js';
import {
  listRates,
  monthEnd,
  priceList,
  rateRuns,
  ratesOfStay,
  rentFor,
  rentNights,
  type NightRates,
} from './pricing.js';

type Reservation = Awaited<ReturnType<typeof lockReservation>>;

export interface CheckoutInput {
  departure: string;
  /** The whole bill the desk was shown; refused if it changed since. */
  total: string;
  /** Cash or bank; needed when `amount` is above zero. */
  accountId?: string;
  amount: string;
  /** The rest stays on the guest's account. */
  onAccount?: boolean;
}

const rentLabel = (from: Date, to: Date) =>
  `إيجار من ${from.toISOString().slice(0, 10)} إلى ${to.toISOString().slice(0, 10)}`;

/** The money of a stay: what is held for it, its invoice and what is still to be paid. */
@Injectable()
export class StayMoneyService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  /** Each receipt taken for this stay, with what is left of it. */
  private async held(tx: TenantTx, reservationId: string) {
    const rows = await tx.htlPayment.findMany({
      where: { reservationId },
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
        left,
        reversed: !!r.reversal,
        customerId: r.customerId,
        invoiceIds: r.allocations.map((a) => a.invoiceId),
      });
    }
    return list;
  }

  async holdsMoney(tx: TenantTx, reservationId: string): Promise<boolean> {
    const left = add('0', ...(await this.held(tx, reservationId)).map((h) => h.left));
    return compare(left, '0') > 0;
  }

  /** Sets the money held for a stay against one of its invoices, as far as that invoice is open. */
  private async applyHeld(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    r: Reservation,
    invoiceId: string,
  ) {
    let open = await this.owed(tx, invoiceId);
    for (const h of await this.held(tx, r.id)) {
      if (h.customerId !== r.customerId) continue;
      const part = compare(h.left, open) > 0 ? open : h.left;
      if (compare(part, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, scope, h.receiptId, [{ invoiceId, amount: part }]);
      open = sub(open, part);
    }
  }

  /** Money held goes to the months of rent still open, oldest first. */
  private async applyToRent(tx: TenantTx, ctx: Ctx, r: Reservation) {
    if (!r.monthlyRate) return;
    const rows = await tx.htlRentInvoice.findMany({
      where: { reservationId: r.id },
      orderBy: { fromDay: 'asc' },
      select: { invoiceId: true },
    });
    for (const row of rows) {
      await this.applyHeld(tx, ctx, deskScope(r.branchId), r, row.invoiceId);
    }
  }

  private async rates(tx: TenantTx, r: Reservation, departure: Date): Promise<string[]> {
    const stored = r.nightRates as NightRates | null;
    const room = await tx.htlRoom.findUniqueOrThrow({
      where: { id: r.roomId },
      select: { typeId: true },
    });
    return ratesOfStay(
      stored,
      r.nightlyRate.toFixed(),
      r.arrival,
      nightsBetween(r.arrival, departure),
      stored ? await priceList(tx) : null,
      room.typeId,
    );
  }

  private async bill(tx: TenantTx, r: Reservation, departure: Date) {
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const settings = await tx.htlSettings.findFirst();
    const charges = await tx.htlCharge.findMany({
      where: { reservationId: r.id, voided: false },
    });
    return billOf({
      rates: await this.rates(tx, r, departure),
      ...(r.monthlyRate
        ? {
            rent: rentFor(
              r.monthlyRate.toFixed(),
              r.arrival,
              r.billedUntil ?? r.arrival,
              departure,
              baseCurrency,
            ),
          }
        : {}),
      charges: charges.map((c) => ({ qty: c.qty.toFixed(), unitPrice: c.unitPrice.toFixed() })),
      feePercent: settings?.feePercent.toFixed() ?? '0',
      currency: baseCurrency,
    });
  }

  private async owed(tx: TenantTx, invoiceId: string | null): Promise<string> {
    if (!invoiceId || !(await liveInvoices(tx, [invoiceId])).size) return '0';
    const [open] = await this.receipts.openInvoices(tx, { kind: 'company' }, null, [invoiceId]);
    return open?.open ?? '0';
  }

  /** The months of rent already invoiced, oldest first. */
  private async rentInvoices(tx: TenantTx, reservationId: string) {
    const rows = await tx.htlRentInvoice.findMany({
      where: { reservationId },
      orderBy: { fromDay: 'asc' },
    });
    const out = [];
    for (const row of rows) {
      const i = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: row.invoiceId },
        select: { number: true, total: true },
      });
      out.push({
        invoiceId: row.invoiceId,
        number: i.number,
        from: row.fromDay.toISOString().slice(0, 10),
        to: row.toDay.toISOString().slice(0, 10),
        total: i.total.toFixed(),
        owed: await this.owed(tx, row.invoiceId),
      });
    }
    return out;
  }

  /** The bill so far, the money held and the balance. */
  async folio(tx: TenantTx, ctx: Ctx, r: Reservation) {
    const rent = r.monthlyRate ? await this.rentInvoices(tx, r.id) : [];
    const rows = await this.held(tx, r.id);
    const deposits = add('0', ...rows.map((h) => h.left));
    const payments = rows.map(({ receiptId, number, date, amount, left, reversed }) => ({
      receiptId,
      number,
      date,
      amount,
      left,
      reversed,
    }));
    // A stay left, or one closed with a fee, shows its invoice; a plain cancellation owes nothing.
    if (r.status === 'checked_out' || r.invoiceId) {
      const invoice = r.invoiceId
        ? await tx.salesInvoice.findUnique({
            where: { id: r.invoiceId },
            select: { total: true, number: true },
          })
        : null;
      return {
        bill: null,
        invoiceId: r.invoiceId,
        invoiceNumber: invoice?.number ?? null,
        invoiceTotal: invoice?.total.toFixed() ?? null,
        cancelled: Boolean(r.invoiceId) && !(await liveInvoices(tx, [r.invoiceId])).size,
        owed: await this.owed(tx, r.invoiceId),
        rent,
        deposits,
        payments,
      };
    }
    if (r.status === 'cancelled' || r.status === 'no_show') {
      return { bill: null, invoiceId: null, rent, deposits, payments };
    }
    // Leaving early is billed up to today; staying on is billed up to today too.
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const earliest = plusDays(r.arrival, 1);
    // Gone the day they came still pays that night.
    let early = r.status === 'checked_in' ? (today > earliest ? today : earliest) : null;
    // Rent already invoiced is not given back by leaving early.
    if (early && r.billedUntil && early < r.billedUntil) early = r.billedUntil;
    const departure = early && early > r.departure ? early : r.departure;
    const bill = await this.bill(tx, r, departure);
    const now = early && early < r.departure ? await this.bill(tx, r, early) : null;
    return {
      bill: { ...bill, departure: departure.toISOString().slice(0, 10) },
      leaveNow: now ? { ...now, departure: early!.toISOString().slice(0, 10) } : null,
      nextRent: await this.nextRent(tx, r, today),
      rent,
      invoiceId: null,
      deposits,
      payments,
    };
  }

  /** The month of rent that may be invoiced now: it has started and is not invoiced yet. */
  private async nextRent(tx: TenantTx, r: Reservation, today: Date) {
    if (!r.monthlyRate || r.status !== 'checked_in') return null;
    const from = r.billedUntil ?? r.arrival;
    if (from >= r.departure || from > today) return null;
    const end = monthEnd(r.arrival, from);
    const to = end < r.departure ? end : r.departure;
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const settings = await tx.htlSettings.findFirst();
    const amount = rentFor(r.monthlyRate.toFixed(), r.arrival, from, to, baseCurrency);
    const fee = billOf({
      rates: [],
      rent: amount,
      charges: [],
      feePercent: settings?.feePercent.toFixed() ?? '0',
      currency: baseCurrency,
    });
    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      total: fee.total,
    };
  }

  /**
   * Everything a guest is handed on paper: the room, the nights and extras, the money received and
   * what is left. A stay already invoiced reads its invoice, so the paper matches it.
   */
  async statement(tx: TenantTx, ctx: Ctx, r: Reservation) {
    const room = await tx.htlRoom.findUniqueOrThrow({
      where: { id: r.roomId },
      select: { number: true, typeId: true },
    });
    const type = await tx.htlRoomType.findUniqueOrThrow({
      where: { id: room.typeId },
      select: { name: true },
    });
    const folio = await this.folio(tx, ctx, r);
    const lines: { description: string; qty: string; unitPrice: string; total: string }[] = [];
    let total = '0';
    let departure = r.departure;
    // Months of rent, then the invoice of the stay, then what is not invoiced yet.
    const rent = r.monthlyRate ? await this.rentInvoices(tx, r.id) : [];
    const ids = [...rent.map((i) => i.invoiceId), ...(r.invoiceId ? [r.invoiceId] : [])];
    /** Debit notes are money owed beside those invoices. */
    const extraIds: string[] = [];
    for (const invoiceId of ids) {
      const invoice = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: invoiceId },
        select: {
          total: true,
          lines: {
            orderBy: { lineNo: 'asc' },
            select: {
              description: true,
              qty: true,
              unitPrice: true,
              grossUnitPrice: true,
              net: true,
              tax: true,
            },
          },
        },
      });
      lines.push(
        ...invoice.lines.map((l) => ({
          description: l.description ?? '',
          qty: l.qty.toFixed(),
          // Hotel prices are typed with the tax inside: show them that way.
          unitPrice: (l.grossUnitPrice ?? l.unitPrice).toFixed(),
          total: add(l.net.toFixed(), l.tax.toFixed()),
        })),
      );
      total = add(total, invoice.total.toFixed());
      // Credit and debit notes raised on it from the sales screens.
      const credits = await tx.salesCreditNote.findMany({
        where: { invoiceId, status: 'posted' },
        select: { number: true, total: true },
      });
      const debits = await tx.salesInvoice.findMany({
        where: { correctsInvoiceId: invoiceId, status: 'posted' },
        select: { id: true, number: true, total: true },
      });
      const note = (description: string, amount: string) => ({
        description,
        qty: '1',
        unitPrice: amount,
        total: amount,
      });
      for (const n of credits) {
        lines.push(note(`إشعار دائن ${n.number ?? ''}`, sub('0', n.total.toFixed())));
        total = sub(total, n.total.toFixed());
      }
      for (const n of debits) {
        lines.push(note(`إشعار مدين ${n.number ?? ''}`, n.total.toFixed()));
        total = add(total, n.total.toFixed());
      }
      extraIds.push(...debits.map((n) => n.id));
    }
    let open = '0';
    if (!r.invoiceId && folio.bill && !isZero(folio.bill.total)) {
      departure = toDate(folio.bill.departure);
      const { baseCurrency } = await tx.tenant.findFirstOrThrow({
        select: { baseCurrency: true },
      });
      const line = (description: string, qty: string, unitPrice: string) => ({
        description,
        qty,
        unitPrice,
        total: roundToCurrency(mul(unitPrice, qty), baseCurrency),
      });
      const charges = await tx.htlCharge.findMany({
        where: { reservationId: r.id, voided: false },
        orderBy: { createdAt: 'asc' },
      });
      const settings = await tx.htlSettings.findFirst();
      lines.push(
        ...(r.monthlyRate
          ? isZero(folio.bill.room)
            ? []
            : [line(rentLabel(r.billedUntil ?? r.arrival, departure), '1', folio.bill.room)]
          : rateRuns(await this.rates(tx, r, departure)).map((run) =>
              line(`إقامة غرفة ${room.number}`, String(run.nights), run.rate),
            )),
        ...charges.map((c) => line(c.description, c.qty.toFixed(), c.unitPrice.toFixed())),
        ...(isZero(folio.bill.fee)
          ? []
          : [line(settings?.feeName || 'رسم على الإقامة', '1', folio.bill.fee)]),
      );
      total = add(total, folio.bill.total);
      open = folio.bill.total;
    }
    // Deposits of the stay and the money received against its invoice, each receipt once.
    const receipts = await tx.salesReceipt.findMany({
      where: {
        reversal: null,
        OR: [
          { htlPayments: { some: { reservationId: r.id } } },
          ...(ids.length
            ? [{ allocations: { some: { invoiceId: { in: [...ids, ...extraIds] } } } }]
            : []),
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        number: true,
        date: true,
        amount: true,
        htlPayments: { select: { reservationId: true } },
        allocations: { select: { invoiceId: true, amount: true } },
      },
    });
    const payments = [];
    for (const p of receipts) {
      // A receipt of the desk for this stay counts in full less refunds; another one only by what
      // it paid of this invoice.
      const own = p.htlPayments.some((h) => h.reservationId === r.id);
      const returned = own ? await refundedFrom(tx, { receiptId: p.id }) : '0';
      const amount = own
        ? sub(p.amount.toFixed(), returned)
        : add(
            '0',
            ...p.allocations
              .filter((a) => ids.includes(a.invoiceId) || extraIds.includes(a.invoiceId))
              .map((a) => a.amount.toFixed()),
          );
      if (compare(amount, '0') > 0) {
        payments.push({ number: p.number, date: p.date.toISOString().slice(0, 10), amount });
      }
    }
    const paid = add('0', ...payments.map((p) => p.amount));
    // What the invoices still owe, plus what is not invoiced less the deposits still held.
    let balance = '0';
    if (r.status !== 'cancelled' && r.status !== 'no_show') {
      for (const id of [...ids, ...extraIds]) balance = add(balance, await this.owed(tx, id));
      if (!r.invoiceId) balance = sub(add(balance, open), folio.deposits);
    }
    return {
      type: type.name,
      room: room.number,
      departure: departure.toISOString().slice(0, 10),
      invoiceNumber: ('invoiceNumber' in folio ? folio.invoiceNumber : null) ?? null,
      lines,
      total,
      paid,
      balance,
      payments,
    };
  }

  async takePayment(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { requestId: string; accountId: string; amount: string },
  ) {
    const r = await lockReservation(tx, scope, id);
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { htlPayments: { select: { reservationId: true } } },
    });
    if (sent && sent.htlPayments[0]?.reservationId !== id) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    if (!sent && r.status !== 'booked' && r.status !== 'checked_in') {
      throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    }
    const receipt = await this.receipts.create(tx, ctx, deskScope(r.branchId), {
      requestId: input.requestId,
      customerId: r.customerId,
      branchId: r.branchId,
      accountId: input.accountId,
      date: toDate(await companyDay(tx, ctx.tenantId)),
      amount: input.amount,
      memo: `دفعة مقدمة، حجز ${r.number}`,
      allocations: [],
    });
    if (!sent) {
      await tx.htlPayment.create({
        data: { tenantId: ctx.tenantId, reservationId: id, receiptId: receipt.id },
        select: { id: true },
      });
      await audit(tx, ctx, 'payment.take', 'htl_reservation', id, {
        receiptId: receipt.id,
        amount: input.amount,
      });
      await this.applyToRent(tx, ctx, r);
    }
    return { receiptId: receipt.id, number: receipt.number };
  }

  /** Gives back what is left of one payment, from that receipt alone. */
  async refundPayment(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    receiptId: string,
    input: { requestId: string; accountId: string; amount: string },
  ) {
    const r = await lockReservation(tx, scope, id);
    const p = await tx.htlPayment.findFirst({
      where: { reservationId: id, receiptId },
      select: { receipt: { select: { customerId: true } } },
    });
    if (!p) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    const refund = await createRefund(
      tx,
      this.journal,
      ctx,
      deskScope(r.branchId),
      'customer',
      {
        requestId: input.requestId,
        partyId: p.receipt.customerId,
        branchId: r.branchId,
        accountId: input.accountId,
        date: await companyDay(tx, ctx.tenantId),
        amount: input.amount,
        memo: `رد دفعة، حجز ${r.number}`,
      },
      await receivingAccounts(tx, deskScope(r.branchId)),
      receiptId,
    );
    await audit(tx, ctx, 'payment.refund', 'htl_reservation', id, {
      receiptId,
      amount: input.amount,
    });
    return refund;
  }

  private async item(
    tx: TenantTx,
    ctx: Ctx,
    field: 'roomItemId' | 'serviceItemId',
  ): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO htl_settings (tenant_id) VALUES (${ctx.tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM htl_settings WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
    const s = await tx.htlSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    if (s[field]) return s[field];
    const [base, nameAr, nameEn, unit] =
      field === 'roomItemId'
        ? ['ROOM', 'إقامة', 'Accommodation', 'ليلة']
        : ['HOTEL-SRV', 'خدمات النزيل', 'Guest services', 'خدمة'];
    let sku = base!;
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `${base}-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: nameAr!,
        nameEn: nameEn!,
        baseUnit: unit!,
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.htlSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { [field]: item.id },
      select: { tenantId: true },
    });
    return item.id;
  }

  /** The nights, each extra, and the fee on the room price of one stay, as invoice lines. */
  private async stayLines(tx: TenantTx, ctx: Ctx, r: Reservation, departure: Date) {
    const room = await tx.htlRoom.findUniqueOrThrow({
      where: { id: r.roomId },
      select: { number: true },
    });
    const charges = await tx.htlCharge.findMany({
      where: { reservationId: r.id, voided: false },
      orderBy: { createdAt: 'asc' },
    });
    const bill = await this.bill(tx, r, departure);
    const settings = await tx.htlSettings.findFirst();
    const roomItem = await this.item(tx, ctx, 'roomItemId');
    const serviceItem =
      charges.length || !isZero(bill.fee) ? await this.item(tx, ctx, 'serviceItemId') : null;
    const line = (itemId: string, description: string, qty: string, unitPrice: string) => ({
      itemId,
      description,
      qty,
      unitPrice,
      priceIncludesTax: true as const,
      taxCodeId: r.taxCodeId,
    });
    return {
      room: room.number,
      lines: [
        ...(r.monthlyRate
          ? isZero(bill.room)
            ? []
            : [line(roomItem, rentLabel(r.billedUntil ?? r.arrival, departure), '1', bill.room)]
          : rateRuns(await this.rates(tx, r, departure)).map((run) =>
              line(roomItem, `إقامة غرفة ${room.number}`, String(run.nights), run.rate),
            )),
        // Goods bill as themselves, so they leave the store with the invoice.
        ...charges.map((c) =>
          line(c.itemId ?? serviceItem!, c.description, c.qty.toFixed(), c.unitPrice.toFixed()),
        ),
        ...(isZero(bill.fee)
          ? []
          : [line(serviceItem!, settings?.feeName || 'رسم على الإقامة', '1', bill.fee)]),
      ],
    };
  }

  /** A draft invoice for stays of one guest or company in one branch. */
  private async invoice(
    tx: TenantTx,
    ctx: Ctx,
    stays: { r: Reservation; departure: Date }[],
    memo?: string,
  ) {
    const first = stays[0]!.r;
    const warehouse = await this.warehouse(tx, first.branchId);
    const parts = [];
    for (const s of stays) parts.push(await this.stayLines(tx, ctx, s.r, s.departure));
    const scope = deskScope(first.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: first.customerId,
      warehouseId: warehouse,
      date: toDate(await companyDay(tx, ctx.tenantId)),
      memo: memo ?? `حجز ${first.number}، غرفة ${parts[0]!.room}`,
      // Extras of several rooms name their room.
      lines: parts.flatMap((p) =>
        stays.length === 1
          ? p.lines
          : p.lines.map((l) =>
              l.description.startsWith('إقامة غرفة')
                ? l
                : { ...l, description: `${l.description} (غرفة ${p.room})` },
            ),
      ),
    });
    return { id: doc.id, scope };
  }

  /**
   * A booking that will not happen: keeps `fee` out of the deposit on its own invoice and gives the
   * rest back in the same step. A fee of zero gives everything back.
   */
  async settleClosed(
    tx: TenantTx,
    ctx: Ctx,
    r: Reservation,
    input: { fee: string; accountId?: string },
  ): Promise<string | null> {
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${r.customerId}::uuid FOR UPDATE`;
    const held = (await this.held(tx, r.id)).filter((h) => h.customerId === r.customerId);
    const deposits = add('0', ...held.map((h) => h.left));
    if (compare(input.fee, deposits) > 0)
      throw new ConflictException({ code: 'FEE_ABOVE_DEPOSIT' });
    const rest = sub(deposits, input.fee);
    if (compare(rest, '0') > 0 && !input.accountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const scope = deskScope(r.branchId);
    const today = await companyDay(tx, ctx.tenantId);
    let invoiceId: string | null = null;
    let remaining = input.fee;
    if (compare(input.fee, '0') > 0) {
      const warehouse = await this.warehouse(tx, r.branchId);
      const doc = await this.invoices.createDraft(tx, ctx, scope, {
        customerId: r.customerId,
        warehouseId: warehouse,
        date: toDate(today),
        memo: `حجز ${r.number}`,
        lines: [
          {
            itemId: await this.item(tx, ctx, 'serviceItemId'),
            description: 'رسم إلغاء الحجز',
            qty: '1',
            unitPrice: input.fee,
            priceIncludesTax: true,
            taxCodeId: r.taxCodeId,
          },
        ],
      });
      const { total } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: doc.id },
        select: { total: true },
      });
      const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id, total.toFixed());
      if (posted.status !== 'posted') throw new ConflictException({ code: 'FEE_NEEDS_APPROVAL' });
      invoiceId = doc.id;
      remaining = total.toFixed();
    }
    for (const h of held) {
      let left = h.left;
      const part = compare(left, remaining) > 0 ? remaining : left;
      if (invoiceId && compare(part, '0') > 0) {
        await this.receipts.allocate(tx, ctx, scope, h.receiptId, [{ invoiceId, amount: part }]);
        remaining = sub(remaining, part);
        left = sub(left, part);
      }
      if (compare(left, '0') <= 0) continue;
      await createRefund(
        tx,
        this.journal,
        ctx,
        scope,
        'customer',
        {
          requestId: randomUUID(),
          partyId: r.customerId,
          branchId: r.branchId,
          accountId: input.accountId!,
          date: today,
          amount: left,
          memo: `رد دفعة، حجز ${r.number}`,
        },
        await receivingAccounts(tx, scope),
        h.receiptId,
      );
    }
    return invoiceId;
  }

  private async warehouse(tx: TenantTx, branchId: string): Promise<string> {
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    return warehouse.id;
  }

  /** The last night billed must not be before today or the first night, nor past what was booked. */
  private async expectDeparture(tx: TenantTx, ctx: Ctx, r: Reservation, departure: Date) {
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const earliest = plusDays(r.arrival, 1);
    const least = today > earliest ? today : earliest;
    const most = r.departure > least ? r.departure : least;
    if (departure < least || departure > most) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
    if (r.billedUntil && departure < r.billedUntil) {
      throw new ConflictException({ code: 'RENT_BILLED' });
    }
  }

  /**
   * One invoice for stays of one customer, the money held set against it, the rest taken now or
   * left on their account. The rooms go to cleaning.
   */
  private async settle(
    tx: TenantTx,
    ctx: Ctx,
    stays: { r: Reservation; departure: Date }[],
    input: Omit<CheckoutInput, 'departure'>,
    memo?: string,
  ) {
    const first = stays[0]!.r;
    let expected = '0';
    for (const s of stays) expected = add(expected, (await this.bill(tx, s.r, s.departure)).total);
    if (compare(input.total, expected) !== 0) {
      throw new ConflictException({ code: 'STAY_CHANGED' });
    }
    if (compare(input.amount, '0') < 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    // Desks billing one guest queue on the customer.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${first.customerId}::uuid FOR UPDATE`;
    const held = [];
    for (const s of stays) {
      held.push(...(await this.held(tx, s.r.id)).filter((h) => h.customerId === first.customerId));
    }
    const deposits = add('0', ...held.map((h) => h.left));
    if (isZero(expected)) {
      // Rent invoiced to the end and no extras: the guest leaves with nothing left to invoice.
      if (compare(input.amount, '0') !== 0) throw new ConflictException({ code: 'STAY_CHANGED' });
      for (const s of stays) await this.applyToRent(tx, ctx, s.r);
      await this.depart(tx, ctx, stays, null, { total: '0', paid: '0', onAccount: '0' });
      return { invoiceId: null, receiptId: null };
    }
    const draft = await this.invoice(tx, ctx, stays, memo);
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: draft.id },
      select: { total: true },
    });
    const invoiceTotal = total.toFixed();
    const fromDeposits = compare(deposits, invoiceTotal) > 0 ? invoiceTotal : deposits;
    const rest = sub(invoiceTotal, fromDeposits);
    if (
      compare(input.amount, rest) > 0 ||
      (!input.onAccount && compare(input.amount, rest) !== 0)
    ) {
      throw new ConflictException({ code: 'STAY_CHANGED' });
    }
    const posted = await this.invoices.postOrSubmit(
      tx,
      ctx,
      draft.scope,
      draft.id,
      // What stays on account counts against the credit limit; deposits are in the balance.
      compare(input.amount, rest) < 0 ? input.amount : add(fromDeposits, input.amount),
    );
    // A policy that sends it for approval would leave the guest gone with nothing booked.
    if (posted.status !== 'posted') throw new ConflictException({ code: 'FEE_NEEDS_APPROVAL' });
    let remaining = fromDeposits;
    for (const h of held) {
      const part = compare(h.left, remaining) > 0 ? remaining : h.left;
      if (compare(part, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, draft.scope, h.receiptId, [
        { invoiceId: draft.id, amount: part },
      ]);
      remaining = sub(remaining, part);
    }
    let receiptId: string | null = null;
    if (compare(input.amount, '0') > 0) {
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      const receipt = await this.receipts.create(tx, ctx, draft.scope, {
        requestId: randomUUID(),
        customerId: first.customerId,
        branchId: first.branchId,
        accountId: input.accountId,
        date: toDate(await companyDay(tx, ctx.tenantId)),
        amount: input.amount,
        allocations: [{ invoiceId: draft.id, amount: input.amount }],
      });
      receiptId = receipt.id;
    }
    for (const s of stays) await this.applyToRent(tx, ctx, s.r);
    await this.depart(tx, ctx, stays, draft.id, {
      total: invoiceTotal,
      paid: input.amount,
      onAccount: sub(rest, input.amount),
    });
    return { invoiceId: draft.id, receiptId };
  }

  /** Marks the stays left and sends their rooms to cleaning. */
  private async depart(
    tx: TenantTx,
    ctx: Ctx,
    stays: { r: Reservation; departure: Date }[],
    invoiceId: string | null,
    money: { total: string; paid: string; onAccount: string },
  ) {
    for (const { r, departure } of stays) {
      // A listed booking keeps the nights that were billed, so reports read them as invoiced.
      let nightRates: NightRates | undefined;
      let left = departure;
      if (r.monthlyRate) {
        const today = toDate(await companyDay(tx, ctx.tenantId));
        const earliest = plusDays(r.arrival, 1);
        const now = today > earliest ? today : earliest;
        if (now < left) left = now;
        nightRates = rentNights(r.monthlyRate.toFixed(), r.arrival, left);
      } else if (r.nightRates) {
        const { typeId } = await tx.htlRoom.findUniqueOrThrow({
          where: { id: r.roomId },
          select: { typeId: true },
        });
        nightRates = listRates(
          await priceList(tx),
          typeId,
          r.arrival,
          nightsBetween(r.arrival, departure),
          r.nightRates as NightRates,
        );
      }
      await tx.htlReservation.update({
        where: { id: r.id },
        data: {
          status: 'checked_out',
          checkedOutAt: new Date(),
          departure: left,
          invoiceId,
          ...(nightRates ? { nightRates } : {}),
        },
        select: { id: true },
      });
      await tx.htlRoom.update({
        where: { id: r.roomId },
        data: { state: 'dirty' },
        select: { id: true },
      });
      await audit(tx, ctx, 'check_out', 'htl_reservation', r.id, { invoiceId, ...money });
    }
  }

  /** Invoices the next month of rent while the tenant stays; it goes on their account. */
  async billRent(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: { from: string }) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'checked_in') throw new ConflictException({ code: 'NOT_CHECKED_IN' });
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const next = await this.nextRent(tx, r, today);
    if (!next) throw new ConflictException({ code: 'NO_RENT_DUE' });
    // Named by its first day, so a second click does not bill the month after.
    if (next.from !== input.from) throw new ConflictException({ code: 'STAY_CHANGED' });
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${r.customerId}::uuid FOR UPDATE`;
    const from = toDate(next.from);
    const to = toDate(next.to);
    const room = await tx.htlRoom.findUniqueOrThrow({
      where: { id: r.roomId },
      select: { number: true },
    });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const settings = await tx.htlSettings.findFirst();
    const bill = billOf({
      rates: [],
      rent: rentFor(r.monthlyRate!.toFixed(), r.arrival, from, to, baseCurrency),
      charges: [],
      feePercent: settings?.feePercent.toFixed() ?? '0',
      currency: baseCurrency,
    });
    const roomItem = await this.item(tx, ctx, 'roomItemId');
    const line = (itemId: string, description: string, unitPrice: string) => ({
      itemId,
      description,
      qty: '1',
      unitPrice,
      priceIncludesTax: true as const,
      taxCodeId: r.taxCodeId,
    });
    const own = deskScope(r.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, own, {
      customerId: r.customerId,
      warehouseId: await this.warehouse(tx, r.branchId),
      date: today,
      memo: `حجز ${r.number}، غرفة ${room.number}`,
      lines: [
        line(roomItem, `${rentLabel(from, to)}، غرفة ${room.number}`, bill.room),
        ...(isZero(bill.fee)
          ? []
          : [
              line(
                await this.item(tx, ctx, 'serviceItemId'),
                settings?.feeName || 'رسم على الإقامة',
                bill.fee,
              ),
            ]),
      ],
    });
    // Only an advance counts as paid now: the rest goes against the credit limit.
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { total: true },
    });
    const advance = add(
      '0',
      ...(await this.held(tx, id)).filter((h) => h.customerId === r.customerId).map((h) => h.left),
    );
    const paid = compare(advance, total.toFixed()) > 0 ? total.toFixed() : advance;
    const posted = await this.invoices.postOrSubmit(tx, ctx, own, doc.id, paid);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'FEE_NEEDS_APPROVAL' });
    await tx.htlRentInvoice.create({
      data: {
        tenantId: ctx.tenantId,
        reservationId: id,
        invoiceId: doc.id,
        fromDay: from,
        toDay: to,
      },
      select: { id: true },
    });
    await this.applyHeld(tx, ctx, own, r, doc.id);
    await tx.htlReservation.update({
      where: { id },
      data: { billedUntil: to },
      select: { id: true },
    });
    await audit(tx, ctx, 'rent.invoice', 'htl_reservation', id, {
      invoiceId: doc.id,
      from: next.from,
      to: next.to,
    });
    return { invoiceId: doc.id };
  }

  /** The guest leaves; a room of a group leaves with the group. */
  async checkout(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: CheckoutInput) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'checked_in') throw new ConflictException({ code: 'NOT_CHECKED_IN' });
    if (r.groupId) throw new ConflictException({ code: 'IN_GROUP' });
    const departure = toDate(input.departure);
    await this.expectDeparture(tx, ctx, r, departure);
    return this.settle(tx, ctx, [{ r, departure }], input);
  }

  /**
   * Every room of the group leaves on one invoice. A room still only booked must be cancelled or
   * taken out of the group first. `leaveNow` bills each room to today.
   */
  async checkoutGroup(
    tx: TenantTx,
    ctx: Ctx,
    reservations: Reservation[],
    input: Omit<CheckoutInput, 'departure'> & { leaveNow?: boolean },
    memo: string,
  ) {
    if (reservations.some((r) => r.status === 'booked')) {
      throw new ConflictException({ code: 'GROUP_NOT_ARRIVED' });
    }
    const inside = reservations.filter((r) => r.status === 'checked_in');
    if (!inside.length) throw new ConflictException({ code: 'NOT_CHECKED_IN' });
    const stays = [];
    for (const r of inside) {
      const folio = await this.folio(tx, ctx, r);
      const departure = toDate(((input.leaveNow && folio.leaveNow) || folio.bill!).departure);
      stays.push({ r, departure });
    }
    return this.settle(tx, ctx, stays, input, memo);
  }

  /** Money against a month of rent, or against the invoice of a stay already left. */
  async collect(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { requestId: string; accountId: string; amount: string; invoiceId?: string },
  ) {
    const r = await lockReservation(tx, scope, id);
    const rent = input.invoiceId
      ? await tx.htlRentInvoice.findFirst({
          where: { reservationId: id, invoiceId: input.invoiceId },
          select: { invoiceId: true },
        })
      : null;
    const target = input.invoiceId ?? r.invoiceId;
    if (!rent && (r.status !== 'checked_out' || !target || target !== r.invoiceId)) {
      throw new ConflictException({ code: 'NOT_CHECKED_OUT' });
    }
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, number: true, allocations: { select: { invoiceId: true } } },
    });
    if (sent) {
      if (!sent.allocations.some((a) => a.invoiceId === target)) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { receiptId: sent.id, number: sent.number };
    }
    const owed = await this.owed(tx, target);
    if (compare(input.amount, '0') <= 0 || compare(input.amount, owed) > 0) {
      throw new ConflictException({ code: 'STAY_CHANGED' });
    }
    const receipt = await this.receipts.create(tx, ctx, deskScope(r.branchId), {
      requestId: input.requestId,
      customerId: r.customerId,
      branchId: r.branchId,
      accountId: input.accountId,
      date: toDate(await companyDay(tx, ctx.tenantId)),
      amount: input.amount,
      allocations: [{ invoiceId: target!, amount: input.amount }],
    });
    await audit(tx, ctx, 'collect', 'htl_reservation', id, { amount: input.amount });
    return { receiptId: receipt.id, number: receipt.number };
  }
}
