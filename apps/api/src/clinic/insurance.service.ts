import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { liveInvoices } from '../projects/billed.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { audit, isDuplicate, type Ctx } from './common.js';

export interface InsurerInput {
  name?: string;
  copayPercent?: number;
  copayMax?: string | null;
  isActive?: boolean;
}

/** Insurance companies and what each is claimed for. */
@Injectable()
export class InsuranceService {
  constructor(private readonly receipts: ReceiptService) {}

  async list(tx: TenantTx) {
    const rows = await tx.clinicInsurer.findMany({ orderBy: { name: 'asc' } });
    return rows.map((i) => ({
      id: i.id,
      name: i.name,
      copayPercent: i.copayPercent,
      copayMax: i.copayMax?.toFixed() ?? null,
      isActive: i.isActive,
    }));
  }

  /** The insurer gets a customer record of its own: what it owes is followed in sales. */
  async create(tx: TenantTx, ctx: Ctx, input: InsurerInput & { name: string }) {
    if (await tx.clinicInsurer.count({ where: { name: input.name } })) {
      throw new ConflictException({ code: 'INSURER_EXISTS' });
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_insurers:${ctx.tenantId}`}, 0))`;
    let n = (await tx.clinicInsurer.count()) + 1;
    while (await tx.customer.count({ where: { code: `INS-${n}` } })) n += 1;
    const customer = await tx.customer.create({
      data: {
        tenantId: ctx.tenantId,
        code: `INS-${n}`,
        nameAr: input.name,
        nameEn: input.name,
        paymentTermsDays: 30,
      },
      select: { id: true },
    });
    try {
      const row = await tx.clinicInsurer.create({
        data: { ...input, tenantId: ctx.tenantId, customerId: customer.id },
        select: { id: true },
      });
      await audit(tx, ctx, 'insurer.create', 'clinic_insurer', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'INSURER_EXISTS' });
      throw err;
    }
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: InsurerInput): Promise<void> {
    const before = await tx.clinicInsurer.findUnique({
      where: { id },
      select: { customerId: true },
    });
    if (!before) throw new NotFoundException({ code: 'INSURER_NOT_FOUND' });
    try {
      await tx.clinicInsurer.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'INSURER_EXISTS' });
      throw err;
    }
    // Its invoices and statement in sales carry the same name.
    if (input.name) {
      await tx.customer.update({
        where: { id: before.customerId },
        data: { nameAr: input.name, nameEn: input.name },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'insurer.update', 'clinic_insurer', id);
  }

  /** What was billed to insurers between two days, and how much of it is still owed. */
  async claims(tx: TenantTx, ctx: Ctx, q: { from: string; to: string; insurerId?: string }) {
    if (q.from > q.to) throw new BadRequestException({ code: 'DATE_RANGE' });
    const rows = await tx.clinicClaim.findMany({
      where: {
        insurerId: q.insurerId,
        booking: { date: { gte: toDate(q.from), lte: toDate(q.to) } },
      },
      include: {
        booking: { select: { date: true, provider: { select: { name: true } } } },
        patient: { select: { fileNo: true, name: true } },
        insurer: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'asc' }],
      take: 2001,
    });
    const extra = await tx.clinicExtraClaim.findMany({
      where: {
        insurerId: q.insurerId,
        OR: [
          { booking: { date: { gte: toDate(q.from), lte: toDate(q.to) } } },
          { admission: { dischargedDay: { gte: toDate(q.from), lte: toDate(q.to) } } },
        ],
      },
      include: {
        booking: { select: { date: true, provider: { select: { name: true } } } },
        admission: { select: { dischargedDay: true, provider: { select: { name: true } } } },
        patient: { select: { fileNo: true, name: true } },
        insurer: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'asc' }],
      take: 2001,
    });
    // Totals of a cut list would be wrong ones.
    if (rows.length + extra.length > 2000) {
      throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    }
    const all = [
      ...rows.map((r) => ({
        ...r,
        kind: 'visit',
        on: r.booking.date,
        doctor: r.booking.provider.name,
      })),
      ...extra.map((r) => ({
        ...r,
        on: r.booking?.date ?? r.admission!.dischargedDay!,
        doctor: (r.booking ?? r.admission!).provider.name,
      })),
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const ids = all.map((r) => r.invoiceId);
    const live = await liveInvoices(tx, ids);
    const invoices = await tx.salesInvoice.findMany({
      where: { id: { in: ids } },
      select: { id: true, number: true, total: true },
    });
    const byId = new Map(invoices.map((i) => [i.id, i]));
    const open = new Map(
      (live.size
        ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, [...live])
        : []
      ).map((i) => [i.id, i.open]),
    );
    // Patient names leave the screen with this list: who read it is kept.
    await audit(tx, ctx, 'claims.view', 'tenant', ctx.tenantId);
    return all.map((r) => {
      const invoice = byId.get(r.invoiceId)!;
      const amount = invoice.total.toFixed();
      const owed = live.has(r.invoiceId) ? (open.get(r.invoiceId) ?? '0') : '0';
      return {
        id: r.id,
        kind: r.kind,
        date: r.on.toISOString().slice(0, 10),
        insurer: r.insurer.name,
        patient: r.patient.name,
        fileNo: r.patient.fileNo,
        memberNo: r.memberNo,
        approvalNo: r.approvalNo,
        doctor: r.doctor,
        invoiceId: r.invoiceId,
        invoice: invoice.number,
        amount,
        patientShare: r.patientShare.toFixed(),
        owed,
        status: !live.has(r.invoiceId)
          ? ('cancelled' as const)
          : compare(owed, '0') > 0
            ? ('open' as const)
            : ('paid' as const),
      };
    });
  }
}
