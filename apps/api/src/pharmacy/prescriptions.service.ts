import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { requireWarehouse } from '../authz/branch-docs.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { allergyHit } from '../clinic/allergy.js';
import { companyDay } from '../clinic/common.js';
import { dispensedOf, dispenseState, type DispenseState } from '../clinic/dispensed.js';
import { walkInCustomer } from '../clinic/walk-in.js';
import { writeAudit } from '../common/audit.js';
import { sellableLots } from '../pos/pos.service.js';
import { liveInvoices } from '../projects/billed.js';
import type { Ctx } from '../restaurant/common.js';
import { DispenseService, type SellInput } from './dispense.service.js';
import type { Rx } from './rx.js';
import { itemWarnings } from './interactions.js';
import { linkPatient } from './patient-link.js';

export interface PrescriptionInput {
  warehouseId: string;
  insured: boolean;
  lines: { lineId: string; itemId: string; qty: string; allergyAck?: boolean }[];
}

export interface PrescriptionSale extends PrescriptionInput {
  requestId: string;
  accountId?: string;
  total: string;
  patientShare: string;
  picked: SellInput['picked'];
  approvalNo?: string;
  /** Required when a line is a controlled medicine. */
  rx?: Rx;
}

/** What a pharmacist may read of a visit: never the complaint, the diagnosis or the notes. */
const VISIT = {
  id: true,
  weight: true,
  lines: { where: { removedAt: null }, orderBy: { lineNo: 'asc' } },
  booking: {
    select: {
      id: true,
      date: true,
      status: true,
      branchId: true,
      provider: { select: { name: true } },
    },
  },
  patient: {
    select: {
      fileNo: true,
      name: true,
      phone: true,
      birthDate: true,
      gender: true,
      allergies: true,
      chronic: true,
      memberNo: true,
      copayPercent: true,
      policyExpiry: true,
      insurer: true,
    },
  },
} satisfies Prisma.ClinicVisitSelect;

/** The longest stretch the list looks at, and the most prescriptions it shows of it. */
const MAX_DAYS = 92;
const MAX_ROWS = 200;
const MAX_SCANNED = 2000;

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

function visitState(states: DispenseState[]): DispenseState {
  if (states.every((s) => s === 'done')) return 'done';
  return states.every((s) => s === 'none') ? 'none' : 'partial';
}

/** The clinic's prescriptions as the pharmacy dispenses them. */
@Injectable()
export class PrescriptionsService {
  constructor(private readonly dispense: DispenseService) {}

  private async audit(tx: TenantTx, ctx: Ctx, action: string, visitId: string | null, after = {}) {
    // Ids only: no name and nothing medical goes into the log.
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `pharmacy.${action}`,
      entity: visitId ? 'clinic_visit' : 'tenant',
      entityId: visitId ?? ctx.tenantId,
      after,
    });
  }

  async list(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    q: { from: string; to: string; state: 'open' | 'done' | 'all'; q?: string },
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (from > to || to.getTime() - from.getTime() >= MAX_DAYS * 86_400_000) {
      throw new BadRequestException({ code: 'DATE_RANGE' });
    }
    const like = q.q ? { contains: q.q, mode: 'insensitive' as const } : null;
    const visits = await tx.clinicVisit.findMany({
      where: {
        lines: { some: { removedAt: null } },
        booking: {
          is: {
            date: { gte: from, lte: to },
            status: { notIn: ['cancelled', 'no_show'] },
            ...branchWhere(scope),
          },
        },
        ...(like
          ? { patient: { is: { OR: [{ name: like }, { fileNo: like }, { phone: like }] } } }
          : {}),
      },
      select: VISIT,
      orderBy: [{ booking: { date: 'desc' } }, { createdAt: 'desc' }],
      take: MAX_SCANNED + 1,
    });
    if (visits.length > MAX_SCANNED) throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    const given = (
      await dispensedOf(
        tx,
        visits.map((v) => v.id),
      )
    ).qty;
    const rows = visits
      .map((v) => ({
        visitId: v.id,
        date: day(v.booking.date)!,
        patient: v.patient.name,
        fileNo: v.patient.fileNo,
        doctor: v.booking.provider.name,
        lines: v.lines.length,
        state: visitState(
          v.lines.map((l) => dispenseState(l.qty?.toFixed() ?? null, given.get(l.id)).state),
        ),
      }))
      .filter((r) => q.state === 'all' || (r.state === 'done') === (q.state === 'done'));
    if (rows.length > MAX_ROWS) throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    await this.audit(tx, ctx, 'prescriptions.view', null);
    return rows;
  }

  /** A visit of a branch outside the scope answers exactly like a missing one. */
  private async visit(tx: TenantTx, scope: BranchScope, visitId: string) {
    const v = await tx.clinicVisit.findUnique({ where: { id: visitId }, select: VISIT });
    if (!v || !inBranchScope(scope, v.booking.branchId) || !v.lines.length) {
      throw new NotFoundException({ code: 'PRESCRIPTION_NOT_FOUND' });
    }
    if (v.booking.status === 'cancelled' || v.booking.status === 'no_show') {
      throw new ConflictException({ code: 'APPOINTMENT_CLOSED' });
    }
    return v;
  }

  private async items(tx: TenantTx, where: Prisma.ItemWhereInput) {
    return tx.item.findMany({
      where,
      select: {
        id: true,
        nameAr: true,
        tracking: true,
        isActive: true,
        salePrice: true,
        saleTaxCode: { select: { isActive: true } },
        drugInfo: {
          select: { ingredient: true, ingredientKey: true, strength: true, form: true },
        },
      },
      orderBy: { nameAr: 'asc' },
    });
  }

  async detail(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    visitId: string,
    warehouseId: string | undefined,
  ) {
    const v = await this.visit(tx, scope, visitId);
    const p = v.patient;
    const options = await this.dispense.options(tx, scope);
    let warehouse = warehouseId;
    if (warehouse) await requireWarehouse(tx, scope, warehouse);
    else {
      const own = await tx.warehouse.findMany({
        where: { branchId: v.booking.branchId },
        select: { id: true },
      });
      // The appointment's branch first.
      warehouse = (
        options.warehouses.find((w) => own.some((o) => o.id === w.id)) ?? options.warehouses[0]
      )?.id;
    }
    const today = await companyDay(tx, ctx.tenantId);

    const prescribed = await this.items(tx, {
      id: { in: v.lines.flatMap((l) => l.itemId ?? []) },
    });
    const keys = prescribed.flatMap((i) => i.drugInfo?.ingredientKey ?? []);
    const same = await this.items(tx, { drugInfo: { is: { ingredientKey: { in: keys } } } });
    const known = new Map([...same, ...prescribed].map((i) => [i.id, i]));
    const lots = warehouse ? await sellableLots(tx, warehouse) : new Map();
    const balances = new Map(
      (
        await tx.stockBalance.findMany({
          where: { warehouseId: warehouse, itemId: { in: [...known.keys()] } },
          select: { itemId: true, qty: true },
        })
      ).map((b) => [b.itemId, b.qty.toFixed()]),
    );
    type Item = (typeof prescribed)[number];
    /** What can be handed over today: an expired batch does not count. */
    const stock = (i: Item): string =>
      i.tracking === 'batch'
        ? add(
            '0',
            ...(lots.get(i.id) ?? [])
              .filter((l: { expiryDate: string | null }) => !l.expiryDate || l.expiryDate >= today)
              .map((l: { qty: string }) => l.qty),
          )
        : (balances.get(i.id) ?? '0');
    const sellable = (i: Item) =>
      i.isActive && i.tracking !== 'serial' && i.salePrice !== null && !!i.saleTaxCode?.isActive;

    const given = (await dispensedOf(tx, [v.id])).qty;
    const lines = v.lines.map((l) => {
      const own = l.itemId ? known.get(l.itemId) : undefined;
      const key = own?.drugInfo?.ingredientKey;
      const choices = own
        ? [own, ...same.filter((i) => i.id !== own.id && i.drugInfo!.ingredientKey === key)]
        : [];
      const qty = l.qty?.toFixed() ?? null;
      return {
        lineId: l.id,
        drug: l.drug,
        dose: l.dose,
        frequency: l.frequency,
        duration: l.duration,
        note: l.note,
        qty,
        ...dispenseState(qty, given.get(l.id)),
        itemId: l.itemId,
        itemName: own?.nameAr ?? null,
        allergyHit: allergyHit(p.allergies, l.drug, own?.nameAr, own?.drugInfo?.ingredient),
        options: choices
          .filter((i) => i.id === l.itemId || sellable(i))
          .map((i) => ({
            itemId: i.id,
            name: i.nameAr,
            strength: i.drugInfo?.strength ?? null,
            form: i.drugInfo?.form ?? null,
            qty: stock(i),
            sellable: sellable(i),
            allergyHit: allergyHit(p.allergies, l.drug, i.nameAr, i.drugInfo?.ingredient),
          })),
      };
    });

    const past = await tx.clinicDispense.findMany({
      where: { visitId: v.id },
      include: { lines: true },
      orderBy: { createdAt: 'asc' },
    });
    const invoiceIds = past.map((d) => d.invoiceId);
    const live = await liveInvoices(tx, invoiceIds);
    const numbers = new Map(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: invoiceIds } },
          select: { id: true, number: true, date: true },
        })
      ).map((i) => [i.id, i]),
    );
    const names = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: past.flatMap((d) => d.lines.map((l) => l.itemId)) } },
          select: { id: true, nameAr: true },
        })
      ).map((i) => [i.id, i.nameAr]),
    );
    await this.audit(tx, ctx, 'prescriptions.view', v.id);
    return {
      visitId: v.id,
      date: day(v.booking.date)!,
      doctor: v.booking.provider.name,
      patient: {
        name: p.name,
        fileNo: p.fileNo,
        phone: p.phone,
        birthDate: day(p.birthDate),
        gender: p.gender,
        allergies: p.allergies,
        chronic: p.chronic,
        weight: v.weight?.toNumber() ?? null,
      },
      policy: p.insurer && {
        insurer: p.insurer.name,
        copayPercent: p.copayPercent ?? p.insurer.copayPercent,
        valid: p.insurer.isActive && !(p.policyExpiry && day(p.policyExpiry)! < today),
        expired: !!p.policyExpiry && day(p.policyExpiry)! < today,
      },
      lines,
      dispenses: past.map((d) => ({
        id: d.id,
        date: day(numbers.get(d.invoiceId)!.date)!,
        invoiceId: d.invoiceId,
        number: numbers.get(d.invoiceId)!.number,
        live: live.has(d.invoiceId),
        insured: d.insured,
        items: d.lines.map((l) => ({ name: names.get(l.itemId)!, qty: l.qty.toFixed() })),
      })),
      warehouseId: warehouse ?? null,
      warehouses: options.warehouses,
      currency: options.currency,
    };
  }

  /**
   * The lines as asked for, checked against what is left, what was prescribed and the patient's
   * allergies, then priced to whoever pays.
   */
  private async build(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    v: Awaited<ReturnType<PrescriptionsService['visit']>>,
    input: PrescriptionInput,
  ) {
    const given = (await dispensedOf(tx, [v.id])).qty;
    const wanted = input.lines.map((l) => l.lineId);
    if (new Set(wanted).size !== wanted.length) {
      throw new BadRequestException({ code: 'RX_LINE_REPEATED' });
    }
    const written = new Map(v.lines.map((l) => [l.id, l]));
    const known = new Map(
      (
        await this.items(tx, {
          id: {
            in: [...input.lines.map((l) => l.itemId), ...v.lines.flatMap((l) => l.itemId ?? [])],
          },
        })
      ).map((i) => [i.id, i]),
    );
    const merged = new Map<string, string>();
    for (const asked of input.lines) {
      const line = written.get(asked.lineId);
      if (!line) throw new BadRequestException({ code: 'RX_LINE_NOT_FOUND' });
      const { state, remaining } = dispenseState(line.qty?.toFixed() ?? null, given.get(line.id));
      if (state === 'done') throw new ConflictException({ code: 'RX_LINE_DISPENSED' });
      if (remaining !== null && compare(asked.qty, remaining) > 0) {
        throw new ConflictException({ code: 'RX_QTY_EXCEEDED' });
      }
      const item = known.get(asked.itemId);
      if (!item) throw new ConflictException({ code: 'ITEM_NOT_SELLABLE' });
      if (line.itemId && line.itemId !== asked.itemId) {
        const key = known.get(line.itemId)?.drugInfo?.ingredientKey;
        if (!key || item.drugInfo?.ingredientKey !== key) {
          throw new ConflictException({ code: 'RX_SUBSTITUTE' });
        }
      }
      if (
        !asked.allergyAck &&
        allergyHit(v.patient.allergies, line.drug, item.nameAr, item.drugInfo?.ingredient)
      ) {
        throw new ConflictException({
          code: 'ALLERGY_WARNING',
          match: true,
          allergies: v.patient.allergies,
          lineId: line.id,
          drug: item.nameAr,
        });
      }
      merged.set(asked.itemId, add(merged.get(asked.itemId) ?? '0', asked.qty));
    }

    const p = v.patient;
    let insurer = null;
    if (input.insured) {
      if (!p.insurer?.isActive) throw new ConflictException({ code: 'NO_POLICY' });
      // Covered or not is a matter of the day the medicine is handed over.
      if (p.policyExpiry && day(p.policyExpiry)! < (await companyDay(tx, ctx.tenantId))) {
        throw new ConflictException({ code: 'POLICY_EXPIRED' });
      }
      insurer = p.insurer;
    }
    const settings = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const customerId =
      insurer?.customerId ?? (await walkInCustomer(tx, ctx.tenantId, settings?.customerId ?? null));
    // Taken before pricing: two counters billing one customer queue instead of deadlocking,
    // and pick their batches one after the other.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`;
    const lines = [...merged].map(([itemId, qty]) => ({ itemId, qty }));
    const request = { warehouseId: input.warehouseId, lines };
    let quote;
    if (insurer) {
      quote = await this.dispense.quote(tx, ctx, scope, {
        ...request,
        insurerId: insurer.id,
        copayPercent: p.copayPercent ?? undefined,
      });
    } else {
      const priced = await this.dispense.priced(tx, ctx, scope, customerId, request);
      quote = { ...priced, copayPercent: null, patientShare: priced.total };
    }
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    return {
      lines: quote.lines,
      total: quote.total,
      copayPercent: quote.copayPercent,
      patientShare: quote.patientShare,
      insurerShare: sub(quote.total, quote.patientShare),
      currency: baseCurrency,
      customerId,
      insurer,
    };
  }

  async quote(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    visitId: string,
    input: PrescriptionInput,
  ) {
    const v = await this.visit(tx, scope, visitId);
    const q = await this.build(tx, ctx, scope, v, input);
    // The customer records stay on the server.
    return {
      warnings: await itemWarnings(
        tx,
        q.lines.map((l) => l.itemId),
      ),
      lines: q.lines,
      total: q.total,
      copayPercent: q.copayPercent,
      patientShare: q.patientShare,
      insurerShare: q.insurerShare,
    };
  }

  async sell(tx: TenantTx, ctx: Ctx, scope: BranchScope, visitId: string, input: PrescriptionSale) {
    // A second press waits here, then finds the first sale.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pharmacy_claim:${ctx.tenantId}:${input.requestId}`}, 0))`;
    const earlier = await tx.clinicDispense.findUnique({
      where: { id: input.requestId },
      select: { visitId: true, branchId: true, invoiceId: true },
    });
    if (earlier) {
      if (earlier.visitId !== visitId || !inBranchScope(scope, earlier.branchId)) {
        throw new ConflictException({ code: 'CLAIM_REQUEST_REUSED' });
      }
      const { number } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: earlier.invoiceId },
        select: { number: true },
      });
      return { invoiceId: earlier.invoiceId, number, replayed: true };
    }
    if (await tx.pharmacyClaim.count({ where: { id: input.requestId } })) {
      throw new ConflictException({ code: 'CLAIM_REQUEST_REUSED' });
    }
    const found = await this.visit(tx, scope, visitId);
    // The lock a save of the visit takes: what is left is read, and sold, by one at a time.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${found.booking.id}::uuid FOR UPDATE`;
    const v = await this.visit(tx, scope, visitId);
    const quote = await this.build(tx, ctx, scope, v, input);
    this.dispense.expectAsShown(quote, input);
    const memo = input.approvalNo
      ? `${v.patient.fileNo} تأمين ${input.approvalNo}`
      : v.patient.fileNo;
    const sale = await this.dispense.post(tx, ctx, scope, quote, {
      customerId: quote.customerId,
      warehouseId: input.warehouseId,
      accountId: input.accountId,
      memo,
      rx: input.rx,
    });
    if (quote.insurer) {
      await tx.pharmacyClaim.create({
        data: {
          id: input.requestId,
          tenantId: ctx.tenantId,
          branchId: sale.branchId,
          insurerId: quote.insurer.id,
          invoiceId: sale.invoiceId,
          patientName: v.patient.name,
          memberNo: v.patient.memberNo,
          approvalNo: input.approvalNo ?? null,
          patientShare: quote.patientShare,
          receiptId: sale.receiptId,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
    }
    await linkPatient(tx, ctx.tenantId, sale.invoiceId, v.patient.phone);
    await tx.clinicDispense.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        visitId: v.id,
        branchId: sale.branchId,
        warehouseId: input.warehouseId,
        invoiceId: sale.invoiceId,
        receiptId: sale.receiptId,
        insured: !!quote.insurer,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.clinicDispenseLine.createMany({
      data: input.lines.map((l) => ({
        tenantId: ctx.tenantId,
        dispenseId: input.requestId,
        lineId: l.lineId,
        itemId: l.itemId,
        qty: l.qty,
      })),
    });
    await this.audit(tx, ctx, 'prescription.dispense', v.id, { invoiceId: sale.invoiceId });
    return { invoiceId: sale.invoiceId, number: sale.number };
  }
}
