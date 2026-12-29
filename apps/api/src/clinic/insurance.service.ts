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
import type { ServiceKind } from './contract.js';

export interface InsurerInput {
  name?: string;
  copayPercent?: number;
  copayMax?: string | null;
  isActive?: boolean;
  approvalAbove?: string | null;
  contractNo?: string | null;
  contractFrom?: string | null;
  contractTo?: string | null;
}

export interface RateInput {
  kind: ServiceKind;
  discountPercent: string;
  covered: boolean;
  copayPercent: number | null;
  needsApproval: boolean;
}

export interface PriceInput {
  testId?: string;
  procedureId?: string;
  providerId?: string;
  price: string | null;
  covered: boolean;
  needsApproval: boolean;
}

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** The dates as the database takes them; a date left out stays as it is. */
const dated = <T extends InsurerInput>({ contractFrom, contractTo, ...rest }: T) => ({
  ...rest,
  contractFrom: contractFrom ? toDate(contractFrom) : contractFrom,
  contractTo: contractTo ? toDate(contractTo) : contractTo,
});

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
      approvalAbove: i.approvalAbove?.toFixed() ?? null,
      contractNo: i.contractNo,
      contractFrom: day(i.contractFrom),
      contractTo: day(i.contractTo),
    }));
  }

  /** The insurer gets a customer record of its own: what it owes is followed in sales. */
  async create(tx: TenantTx, ctx: Ctx, input: InsurerInput & { name: string }) {
    this.expectDates(input.contractFrom, input.contractTo);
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
        data: { ...dated(input), tenantId: ctx.tenantId, customerId: customer.id },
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
      select: { customerId: true, contractFrom: true, contractTo: true },
    });
    if (!before) throw new NotFoundException({ code: 'INSURER_NOT_FOUND' });
    this.expectDates(
      input.contractFrom === undefined ? day(before.contractFrom) : input.contractFrom,
      input.contractTo === undefined ? day(before.contractTo) : input.contractTo,
    );
    try {
      await tx.clinicInsurer.update({ where: { id }, data: dated(input) });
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

  private expectDates(from?: string | null, to?: string | null): void {
    if (from && to && from > to) throw new BadRequestException({ code: 'DATE_RANGE' });
  }

  private async expectInsurer(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.clinicInsurer.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'INSURER_NOT_FOUND' });
    }
  }

  /** The rows of one contract, each named service with its list price. */
  async contract(tx: TenantTx, id: string) {
    await this.expectInsurer(tx, id);
    const rates = await tx.clinicInsurerRate.findMany({ where: { insurerId: id } });
    const prices = await tx.clinicInsurerPrice.findMany({
      where: { insurerId: id },
      include: {
        test: { select: { name: true, price: true } },
        procedure: { select: { name: true, price: true } },
        provider: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
    });
    const fees = new Map(
      (
        await tx.clinicDoctor.findMany({
          where: { providerId: { in: prices.flatMap((p) => p.providerId ?? []) } },
          select: { providerId: true, fee: true },
        })
      ).map((d) => [d.providerId, d.fee]),
    );
    return {
      rates: rates.map((r) => ({
        kind: r.kind as ServiceKind,
        discountPercent: r.discountPercent.toFixed(),
        covered: r.covered,
        copayPercent: r.copayPercent,
        needsApproval: r.needsApproval,
      })),
      prices: prices.map((p) => ({
        id: p.id,
        testId: p.testId,
        procedureId: p.procedureId,
        providerId: p.providerId,
        name: (p.test ?? p.procedure ?? p.provider)!.name,
        listPrice:
          (p.test?.price ?? p.procedure?.price ?? fees.get(p.providerId!))?.toFixed() ?? null,
        price: p.price?.toFixed() ?? null,
        covered: p.covered,
        needsApproval: p.needsApproval,
      })),
    };
  }

  /** The kinds' rows as a whole; one that says nothing is not kept. */
  async saveRates(tx: TenantTx, ctx: Ctx, id: string, rates: RateInput[]): Promise<void> {
    await this.expectInsurer(tx, id);
    await tx.$executeRaw`SELECT 1 FROM clinic_insurers WHERE id = ${id}::uuid FOR UPDATE`;
    await tx.clinicInsurerRate.deleteMany({ where: { insurerId: id } });
    await tx.clinicInsurerRate.createMany({
      data: rates
        .filter(
          (r) =>
            !r.covered ||
            r.needsApproval ||
            r.copayPercent !== null ||
            compare(r.discountPercent, '0') > 0,
        )
        .map((r) => ({ ...r, tenantId: ctx.tenantId, insurerId: id })),
    });
    await audit(tx, ctx, 'insurer.contract', 'clinic_insurer', id);
  }

  async setPrice(tx: TenantTx, ctx: Ctx, id: string, input: PriceInput): Promise<void> {
    await this.expectInsurer(tx, id);
    const { testId, procedureId, providerId, ...rest } = input;
    const found = testId
      ? await tx.clinicTest.count({ where: { id: testId } })
      : procedureId
        ? await tx.clinicProcedure.count({ where: { id: procedureId } })
        : await tx.clinicDoctor.count({ where: { providerId } });
    if (!found) throw new BadRequestException({ code: 'CONTRACT_SERVICE_NOT_FOUND' });
    const target = testId ? { testId } : procedureId ? { procedureId } : { providerId };
    await tx.$executeRaw`SELECT 1 FROM clinic_insurers WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.clinicInsurerPrice.findFirst({
      where: { insurerId: id, ...target },
      select: { id: true },
    });
    if (old) await tx.clinicInsurerPrice.update({ where: { id: old.id }, data: rest });
    else {
      await tx.clinicInsurerPrice.create({
        data: { ...rest, ...target, tenantId: ctx.tenantId, insurerId: id },
      });
    }
    await audit(tx, ctx, 'insurer.price_set', 'clinic_insurer', id, target);
  }

  async removePrice(tx: TenantTx, ctx: Ctx, id: string, priceId: string): Promise<void> {
    const { count } = await tx.clinicInsurerPrice.deleteMany({
      where: { id: priceId, insurerId: id },
    });
    if (!count) throw new NotFoundException({ code: 'CONTRACT_SERVICE_NOT_FOUND' });
    await audit(tx, ctx, 'insurer.price_remove', 'clinic_insurer', id, { priceId });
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
