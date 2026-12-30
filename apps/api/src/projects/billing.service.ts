import {
  BadRequestException,
  ConflictException,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { advances } from '../accounting/refunds.js';
import { branchWhere, COMPANY_SCOPE, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { SERVICE_SKU } from '../companies/starter.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { orderProgress, shareOfRest } from '../purchases/order-matching.js';
import { CreditNoteService } from '../sales/credit-note.service.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { SalesInvoiceService, type InvoiceLineInput } from '../sales/sales-invoice.service.js';
import { liveInvoices } from './billed.js';
import { lockProject } from './projects.service.js';

/** What every invoice made from a project needs. */
export interface BillTarget {
  date: string;
  warehouseId: string;
  /** A service item: the lines are billed as it. */
  itemId: string;
  taxCodeId: string;
}

export interface ContractInput {
  retentionPercent: string | null;
  lines: { id?: string; description: string; qty: string; unitPrice: string }[];
}

/** What an invoice from a project is written with when the person picks nothing. */
export async function billDefaults(tx: TenantTx, tenantId: string, branches: BranchScope) {
  const { vatNumber } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { vatNumber: true },
  });
  const vatRegistered = Boolean(vatNumber);
  // The warehouse decides the invoice's branch: with a choice of branches, it is the person's.
  const warehouses = await tx.warehouse.findMany({
    where: { isActive: true, ...branchWhere(branches) },
    select: { id: true, branchId: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const oneBranch = new Set(warehouses.map((w) => w.branchId)).size === 1;
  const service = { isStocked: false, isActive: true };
  const item =
    (await tx.item.findFirst({
      where: { ...service, sku: SERVICE_SKU },
      select: { id: true },
    })) ??
    (await tx.item.findFirst({
      where: service,
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }));
  // Tax codes have no creation date: their ids are time ordered.
  const codes = await tx.taxCode.findMany({
    where: { isActive: true },
    select: { id: true, rate: true, category: true },
    orderBy: { id: 'asc' },
  });
  const zeros = codes.filter((c) => c.rate.isZero());
  const zero = zeros.find((c) => c.category === 'O') ?? zeros[0];
  // A company that is not registered for VAT must not charge it.
  const tax = vatRegistered ? codes.find((c) => c.category === 'S') : zero;
  return {
    vatRegistered,
    defaults: {
      warehouseId: oneBranch ? warehouses[0]!.id : null,
      itemId: item?.id ?? null,
      taxCodeId: tax?.id ?? null,
      zeroTaxCodeId: zero?.id ?? null,
      taxRate: tax?.rate.toFixed() ?? null,
    },
  };
}

/** A line's unit cost after its quantity and price changed without changing its value. */
function restated(
  was: { qty: { toFixed(): string }; unitPrice: { toFixed(): string }; unitCost: unknown },
  next: { qty: string; unitPrice: string },
): string | null {
  const before = was.qty.toFixed();
  if (compare(before, next.qty) === 0) return null;
  const value = mul(before, was.unitPrice.toFixed());
  if (compare(value, mul(next.qty, next.unitPrice)) !== 0) return null;
  return div(mul(String(was.unitCost), before), next.qty, 6);
}

@Injectable()
export class BillingService implements OnModuleInit {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly creditNotes: CreditNoteService,
    private readonly receipts: ReceiptService,
  ) {}

  onModuleInit(): void {
    this.invoices.onPosted((tx, ctx, id) => this.invoicePosted(tx, ctx, id));
    this.creditNotes.onPosted((tx, ctx, id) => this.creditPosted(tx, ctx, id));
  }

  // ---------- milestones and hours ----------

  async setRates(
    tx: TenantTx,
    ctx: StockCtx,
    projectId: string,
    input: { billingRate: string | null; people: { userId: string; rate: string }[] },
  ): Promise<void> {
    await lockProject(tx, projectId, 'update');
    await tx.project.update({
      where: { id: projectId },
      data: { billingRate: input.billingRate },
      select: { id: true },
    });
    await tx.projectBillingRate.deleteMany({ where: { projectId } });
    await tx.projectBillingRate.createMany({
      data: input.people.map((p) => ({ ...p, projectId, tenantId: ctx.tenantId })),
    });
    await this.audit(tx, ctx, 'projects.billing.rates', projectId, {});
  }

  /** One draft invoice for the milestones named and, up to `timeUntil`, the hours not billed. */
  async bill(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    input: BillTarget & { milestoneIds: string[]; timeUntil?: string },
  ): Promise<{ id: string }> {
    // Alone on the project, so nothing is picked up by two invoices.
    const project = await lockProject(tx, projectId, 'update');
    const lines: InvoiceLineInput[] = [];
    const line = (description: string, qty: string, unitPrice: string) =>
      lines.push({
        itemId: input.itemId,
        taxCodeId: input.taxCodeId,
        description,
        qty,
        unitPrice,
      });

    const milestones = await tx.projectMilestone.findMany({
      where: { projectId, id: { in: input.milestoneIds } },
      orderBy: { createdAt: 'asc' },
    });
    if (milestones.length !== new Set(input.milestoneIds).size) {
      throw new BadRequestException({ code: 'MILESTONE_NOT_FOUND' });
    }
    const billed = await liveInvoices(
      tx,
      milestones.map((m) => m.invoiceId),
    );
    for (const m of milestones) {
      if (m.invoiceId && billed.has(m.invoiceId)) {
        throw new ConflictException({ code: 'MILESTONE_BILLED' });
      }
      if (!m.amount || isZero(m.amount.toFixed())) {
        throw new BadRequestException({ code: 'MILESTONE_NO_AMOUNT' });
      }
      line(m.name, '1', m.amount.toFixed());
    }

    const time = input.timeUntil ? await this.unbilledTime(tx, projectId, input.timeUntil) : [];
    if (time.length) {
      const own = new Map(
        (await tx.projectBillingRate.findMany({ where: { projectId } })).map((r) => [
          r.userId,
          r.rate.toFixed(),
        ]),
      );
      const people = new Map<string, number>();
      for (const t of time) people.set(t.userId, (people.get(t.userId) ?? 0) + t.minutes);
      for (const [userId, minutes] of people) {
        const rate = own.get(userId) ?? project.billingRate?.toFixed();
        if (!rate || isZero(rate)) throw new BadRequestException({ code: 'BILLING_RATE_MISSING' });
        const hours = div(String(minutes), '60', 4);
        line(`ساعات عمل حتى ${input.timeUntil}`, hours, rate);
      }
    }
    if (!lines.length) throw new BadRequestException({ code: 'NOTHING_TO_BILL' });

    const doc = await this.draft(tx, ctx, scope, project, input, lines);
    await tx.projectMilestone.updateMany({
      where: { id: { in: input.milestoneIds } },
      data: { invoiceId: doc.id },
    });
    await tx.projectTime.updateMany({
      where: { id: { in: time.map((t) => t.id) } },
      data: { invoiceId: doc.id },
    });
    await this.audit(tx, ctx, 'projects.billing.invoice', projectId, { invoiceId: doc.id });
    return doc;
  }

  async unbilledTime(tx: TenantTx, projectId: string, until?: string) {
    const rows = await tx.projectTime.findMany({
      where: { projectId, ...(until ? { date: { lte: toDate(until) } } : {}) },
      select: { id: true, userId: true, minutes: true, invoiceId: true },
    });
    const billed = await liveInvoices(
      tx,
      rows.map((r) => r.invoiceId),
    );
    return rows.filter((r) => !r.invoiceId || !billed.has(r.invoiceId));
  }

  // ---------- contract and claims ----------

  async setContract(
    tx: TenantTx,
    ctx: StockCtx,
    projectId: string,
    input: ContractInput,
  ): Promise<void> {
    await lockProject(tx, projectId, 'update');
    const old = await tx.projectContractLine.findMany({ where: { projectId } });
    const claimed = await this.claimedTotals(tx, projectId);
    const known = new Set(old.map((l) => l.id));
    if (input.lines.some((l) => l.id && !known.has(l.id))) {
      throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
    }
    const kept = new Map(input.lines.flatMap((l) => (l.id ? [[l.id, l] as const] : [])));
    // After an approved change order, quantities and prices move only through another one.
    if (await tx.projectChangeOrder.count({ where: { projectId, status: 'approved' } })) {
      const same =
        input.lines.length === old.length &&
        old.every((l) => {
          const next = kept.get(l.id);
          return (
            next &&
            compare(next.qty, l.qty.toFixed()) === 0 &&
            compare(next.unitPrice, l.unitPrice.toFixed()) === 0
          );
        });
      if (!same) throw new ConflictException({ code: 'CONTRACT_HAS_CHANGES' });
    }
    for (const l of old) {
      // A line a claim names stays, even when the claim's invoice is gone.
      const used = await tx.projectClaimLine.count({ where: { contractLineId: l.id } });
      const next = kept.get(l.id);
      const done = claimed.get(l.id)?.qty ?? '0';
      // What a standing claim billed stays billed at its price.
      const repriced =
        next && compare(done, '0') > 0 && compare(next.unitPrice, l.unitPrice.toFixed()) !== 0;
      if ((!next && used) || (next && compare(next.qty, done) < 0) || repriced) {
        throw new ConflictException({ code: 'CONTRACT_LINE_CLAIMED' });
      }
      if (!next) await tx.projectContractLine.delete({ where: { id: l.id } });
    }
    for (const [i, { id, ...fields }] of input.lines.entries()) {
      const data = { ...fields, lineNo: i + 1 };
      if (id) {
        // The same work written another way (one amount, or quantity and price) costs the same.
        const was = old.find((l) => l.id === id)!;
        const unitCost = was.unitCost && restated(was, fields);
        await tx.projectContractLine.update({
          where: { id },
          data: { ...data, ...(unitCost ? { unitCost } : {}) },
          select: { id: true },
        });
      } else {
        await tx.projectContractLine.create({
          data: { ...data, projectId, tenantId: ctx.tenantId },
          select: { id: true },
        });
      }
    }
    await tx.project.update({
      where: { id: projectId },
      data: { retentionPercent: input.retentionPercent },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.contract.update', projectId, {});
  }

  /** Claims whose invoice still stands. */
  private async liveClaims(tx: TenantTx, projectId: string) {
    const claims = await tx.projectClaim.findMany({
      where: { projectId },
      include: { lines: true },
      orderBy: { number: 'asc' },
    });
    const live = await liveInvoices(
      tx,
      claims.map((c) => c.invoiceId),
    );
    return claims.filter((c) => c.invoiceId && live.has(c.invoiceId));
  }

  /** Quantity and value that standing claims billed on each contract line. */
  async claimedTotals(tx: TenantTx, projectId: string) {
    const total = new Map<string, { qty: string; value: string }>();
    for (const c of await this.liveClaims(tx, projectId)) {
      for (const l of c.lines) {
        const was = total.get(l.contractLineId) ?? { qty: '0', value: '0' };
        total.set(l.contractLineId, {
          qty: add(was.qty, l.qty.toFixed()),
          value: add(was.value, l.value.toFixed()),
        });
      }
    }
    return total;
  }

  /**
   * A claim states the work done to date on each line. The invoice bills that less what earlier
   * claims billed, at full value with its tax; retention and the advance only change who holds
   * the money, when the invoice posts. The tax treatment needs an accountant's review.
   */
  async claim(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    input: BillTarget & {
      advance?: string;
      lines: { contractLineId: string; cumulativeQty: string }[];
    },
  ): Promise<{ id: string; invoiceId: string }> {
    const project = await lockProject(tx, projectId, 'update');
    const contract = new Map(
      (await tx.projectContractLine.findMany({ where: { projectId } })).map((l) => [l.id, l]),
    );
    const claimed = await this.claimedTotals(tx, projectId);
    if (new Set(input.lines.map((l) => l.contractLineId)).size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const currency = await this.currency(tx, ctx.tenantId);
    const due = input.lines.flatMap((l) => {
      const line = contract.get(l.contractLineId);
      if (!line) throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
      const before = claimed.get(line.id)?.qty ?? '0';
      if (compare(l.cumulativeQty, line.qty.toFixed()) > 0) {
        throw new ConflictException({ code: 'CLAIM_OVER_CONTRACT' });
      }
      const qty = sub(l.cumulativeQty, before);
      if (compare(qty, '0') < 0) throw new ConflictException({ code: 'CLAIM_BELOW_PREVIOUS' });
      if (isZero(qty)) return [];
      // The value to date, rounded, less what was billed: rounding never accumulates.
      const value = sub(
        roundToCurrency(mul(l.cumulativeQty, line.unitPrice.toFixed()), currency),
        claimed.get(line.id)?.value ?? '0',
      );
      return [{ line, qty, value, cumulative: l.cumulativeQty }];
    });
    if (!due.length) throw new BadRequestException({ code: 'NOTHING_TO_BILL' });
    due.sort((a, b) => a.line.lineNo - b.line.lineNo);

    const doc = await this.draft(
      tx,
      ctx,
      scope,
      project,
      input,
      due.map((d) => {
        const price = d.line.unitPrice.toFixed();
        const exact = compare(roundToCurrency(mul(d.qty, price), currency), d.value) === 0;
        // Where quantity times price would be a rounding unit off, the value is one unit.
        return {
          itemId: input.itemId,
          taxCodeId: input.taxCodeId,
          description: `${d.line.description} (${exact ? '' : `كمية ${d.qty}، `}تراكمي ${d.cumulative})`,
          qty: exact ? d.qty : '1',
          unitPrice: exact ? price : d.value,
        };
      }),
    );
    const { netTotal, total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { netTotal: true, total: true },
    });
    // Retention is on the value of the work, before tax.
    const retention = roundToCurrency(
      div(mul(netTotal.toFixed(), project.retentionPercent?.toFixed() ?? '0'), '100', 10),
      currency,
    );
    const advance = input.advance ?? '0';
    if (!isZero(advance)) {
      if (compare(advance, roundToCurrency(advance, currency)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
      if (compare(add(advance, retention), total.toFixed()) > 0) {
        throw new ConflictException({ code: 'ADVANCE_OVER_CLAIM' });
      }
      const { available } = await this.advanceMoney(tx, project.customerId!);
      // Claims still waiting to post have their share spoken for.
      const waiting = await tx.projectClaim.findMany({
        where: { advance: { gt: 0 }, invoiceId: { not: null } },
        select: { invoiceId: true, advance: true },
      });
      const open = await tx.salesInvoice.findMany({
        where: {
          id: { in: waiting.map((w) => w.invoiceId!) },
          customerId: project.customerId!,
          status: { in: ['draft', 'pending_approval'] },
        },
        select: { id: true },
      });
      const held = add(
        '0',
        ...waiting
          .filter((w) => open.some((o) => o.id === w.invoiceId))
          .map((w) => w.advance.toFixed()),
      );
      if (compare(add(advance, held), available) > 0) {
        throw new ConflictException({ code: 'ADVANCE_NOT_AVAILABLE' });
      }
    }
    const last = await tx.projectClaim.aggregate({ where: { projectId }, _max: { number: true } });
    const claim = await tx.projectClaim.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        number: (last._max.number ?? 0) + 1,
        date: toDate(input.date),
        invoiceId: doc.id,
        retention,
        advance,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.projectClaimLine.createMany({
      data: due.map((d) => ({
        tenantId: ctx.tenantId,
        claimId: claim.id,
        contractLineId: d.line.id,
        qty: d.qty,
        value: d.value,
      })),
    });
    await this.audit(tx, ctx, 'projects.claim.create', projectId, { invoiceId: doc.id });
    return { id: claim.id, invoiceId: doc.id };
  }

  /** The customer's money not yet set against an invoice, oldest first. */
  private async advanceMoney(tx: TenantTx, customerId: string) {
    const rows = (await advances(tx, 'customer', customerId)).filter(
      // A patient's or a hotel guest's deposit stays with its stay.
      (r) => !r.pending && !r.held && compare(r.left, '0') > 0,
    );
    return { rows, available: add('0', ...rows.map((r) => r.left)) };
  }

  /** Retention still held: what claims set aside, less what releases ask back. */
  async held(tx: TenantTx, projectId: string): Promise<string> {
    const claims = await tx.projectClaim.findMany({
      where: { projectId, retentionReceiptId: { not: null } },
      select: { retention: true, retentionReceiptId: true },
    });
    const reversed = new Set(
      (
        await tx.salesReceiptReversal.findMany({
          where: { receiptId: { in: claims.map((c) => c.retentionReceiptId!) } },
          select: { receiptId: true },
        })
      ).map((r) => r.receiptId),
    );
    const releases = await tx.projectRetentionRelease.findMany({ where: { projectId } });
    const live = await liveInvoices(
      tx,
      releases.map((r) => r.invoiceId),
    );
    return sub(
      add(
        '0',
        ...claims
          .filter((c) => !reversed.has(c.retentionReceiptId!))
          .map((c) => c.retention.toFixed()),
      ),
      add(
        '0',
        ...releases
          .filter((r) => r.invoiceId && live.has(r.invoiceId))
          .map((r) => r.amount.toFixed()),
      ),
    );
  }

  /** A draft invoice that hands held retention back to the customer's debt. No tax, no revenue. */
  async release(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    input: BillTarget & { amount: string },
  ): Promise<{ id: string }> {
    const project = await lockProject(tx, projectId, 'update');
    const currency = await this.currency(tx, ctx.tenantId);
    if (
      compare(input.amount, '0') <= 0 ||
      compare(input.amount, roundToCurrency(input.amount, currency)) !== 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    if (compare(input.amount, await this.held(tx, projectId)) > 0) {
      throw new ConflictException({ code: 'RETENTION_EXCEEDS_HELD' });
    }
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { rate: true },
    });
    // The tax was charged on the claim.
    if (!tax || !isZero(tax.rate.toFixed())) {
      throw new BadRequestException({ code: 'RETENTION_TAX_MUST_BE_ZERO' });
    }
    const doc = await this.draft(tx, ctx, scope, project, input, [
      {
        itemId: input.itemId,
        taxCodeId: input.taxCodeId,
        description: 'الإفراج عن محتجز ضمان',
        qty: '1',
        unitPrice: input.amount,
      },
    ]);
    await tx.salesInvoice.update({
      where: { id: doc.id },
      data: { retentionAccountId: await this.retentionAccount(tx, ctx.tenantId) },
      select: { id: true },
    });
    await tx.projectRetentionRelease.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        invoiceId: doc.id,
        amount: input.amount,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.retention.release', projectId, { invoiceId: doc.id });
    return doc;
  }

  // ---------- after posting ----------

  private async invoicePosted(tx: TenantTx, ctx: StockCtx, invoiceId: string): Promise<void> {
    const claim = await tx.projectClaim.findFirst({ where: { invoiceId } });
    if (!claim) return;
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { customerId: true, branchId: true, date: true },
    });
    const retention = claim.retention.toFixed();
    if (!isZero(retention)) {
      // A receipt into the retention account: what is open on the invoice drops by it.
      const receipt = await this.receipts.create(tx, ctx, COMPANY_SCOPE, {
        requestId: claim.id,
        customerId: invoice.customerId,
        branchId: invoice.branchId,
        accountId: await this.retentionAccount(tx, ctx.tenantId),
        date: invoice.date,
        amount: retention,
        memo: `محتجز ضمان المستخلص ${claim.number}`,
        allocations: [{ invoiceId, amount: retention }],
        held: true,
      });
      await tx.projectClaim.update({
        where: { id: claim.id },
        data: { retentionReceiptId: receipt.id },
        select: { id: true },
      });
    }
    let left = claim.advance.toFixed();
    if (isZero(left)) return;
    for (const r of (await this.advanceMoney(tx, invoice.customerId)).rows) {
      const amount = compare(r.left, left) < 0 ? r.left : left;
      await this.receipts.allocate(tx, ctx, COMPANY_SCOPE, r.id, [{ invoiceId, amount }]);
      left = sub(left, amount);
      if (isZero(left)) return;
    }
    throw new ConflictException({ code: 'ADVANCE_NOT_AVAILABLE' });
  }

  /**
   * Taking a whole claim back takes its retention back with it, and frees the money set against
   * its invoice as an advance again. Part of one is refused while retention is held on it.
   */
  private async creditPosted(tx: TenantTx, ctx: StockCtx, noteId: string): Promise<void> {
    const note = await tx.salesCreditNote.findUniqueOrThrow({
      where: { id: noteId },
      select: { invoiceId: true, customerId: true, date: true, reason: true },
    });
    const claim = await tx.projectClaim.findFirst({ where: { invoiceId: note.invoiceId } });
    if (!claim) return;
    // Before what is held is read, so that a release cannot slip in between.
    await lockProject(tx, claim.projectId, 'update');
    const receiptId = claim.retentionReceiptId;
    const holding =
      receiptId && !(await tx.salesReceiptReversal.count({ where: { receiptId } }))
        ? receiptId
        : null;
    if ((await liveInvoices(tx, [note.invoiceId])).size) {
      if (holding) throw new ConflictException({ code: 'CLAIM_PARTIAL_CREDIT' });
      return;
    }
    if (holding) {
      if (compare(await this.held(tx, claim.projectId), claim.retention.toFixed()) < 0) {
        throw new ConflictException({ code: 'RETENTION_RELEASED' });
      }
      await this.receipts.reverse(
        tx,
        ctx,
        COMPANY_SCOPE,
        holding,
        { date: note.date, reason: note.reason },
        true,
      );
    }
    // Receipts and refunds of one customer queue up on the customer row.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${note.customerId}::uuid FOR UPDATE`;
    const [freed] = await tx.$queryRaw<{ n: number }[]>`
      SELECT release_claim_allocations(${note.invoiceId}::uuid) AS n`;
    if (freed!.n) {
      await this.audit(tx, ctx, 'projects.claim.release_advance', claim.projectId, {
        invoiceId: note.invoiceId,
      });
    }
  }

  // ---------- reading ----------

  async overview(tx: TenantTx, tenantId: string, projectId: string, sales: BranchScope) {
    const project = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { billingRate: true, retentionPercent: true, customerId: true },
    });
    const milestones = await tx.projectMilestone.findMany({
      where: { projectId },
      select: { id: true, invoiceId: true },
    });
    const live = await liveInvoices(
      tx,
      milestones.map((m) => m.invoiceId),
    );
    const unbilled = await this.unbilledTime(tx, projectId);
    const claimed = await this.claimedTotals(tx, projectId);
    const claims = await this.liveClaims(tx, projectId);
    const invoices = new Map(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: claims.map((c) => c.invoiceId!) } },
          select: { id: true, number: true, status: true, total: true },
        })
      ).map((i) => [i.id, i]),
    );
    return {
      billingRate: project.billingRate?.toFixed() ?? null,
      retentionPercent: project.retentionPercent?.toFixed() ?? null,
      people: (await tx.projectBillingRate.findMany({ where: { projectId } })).map((r) => ({
        userId: r.userId,
        rate: r.rate.toFixed(),
      })),
      billedMilestoneIds: milestones
        .filter((m) => m.invoiceId && live.has(m.invoiceId))
        .map((m) => m.id),
      unbilledMinutes: unbilled.reduce((n, t) => n + t.minutes, 0),
      contractLocked:
        (await tx.projectChangeOrder.count({ where: { projectId, status: 'approved' } })) > 0,
      contract: (
        await tx.projectContractLine.findMany({ where: { projectId }, orderBy: { lineNo: 'asc' } })
      ).map((l) => ({
        id: l.id,
        description: l.description,
        qty: l.qty.toFixed(),
        unitPrice: l.unitPrice.toFixed(),
        claimedQty: claimed.get(l.id)?.qty ?? '0',
      })),
      claims: claims.map((c) => ({
        id: c.id,
        number: c.number,
        date: fmt(c.date),
        invoiceId: c.invoiceId,
        invoiceNumber: invoices.get(c.invoiceId!)?.number ?? null,
        status: invoices.get(c.invoiceId!)!.status,
        total: invoices.get(c.invoiceId!)!.total.toFixed(),
        retention: c.retention.toFixed(),
        advance: c.advance.toFixed(),
      })),
      retentionHeld: await this.held(tx, projectId),
      advanceAvailable: project.customerId
        ? (await this.advanceMoney(tx, project.customerId)).available
        : '0',
      ...(await billDefaults(tx, tenantId, sales)),
    };
  }

  /**
   * Claims of the projects in `scope` whose invoice still stands, newest first, with what is
   * still to collect on each posted invoice.
   */
  async claims(
    tx: TenantTx,
    scope: Prisma.ProjectWhereInput,
    page: { limit: number; offset: number },
  ) {
    const projects = new Map(
      (
        await tx.project.findMany({ where: scope, select: { id: true, code: true, name: true } })
      ).map((p) => [p.id, p]),
    );
    const all = await tx.projectClaim.findMany({
      where: { projectId: { in: [...projects.keys()] } },
      select: {
        id: true,
        projectId: true,
        number: true,
        date: true,
        invoiceId: true,
        retention: true,
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    const live = await liveInvoices(
      tx,
      all.map((c) => c.invoiceId),
    );
    const standing = all.filter((c) => c.invoiceId && live.has(c.invoiceId));
    const claims = standing.slice(page.offset, page.offset + page.limit);
    const ids = claims.map((c) => c.invoiceId!);
    const invoices = new Map(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: ids } },
          select: { id: true, number: true, status: true, total: true, customerId: true },
        })
      ).map((i) => [i.id, i]),
    );
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: [...invoices.values()].map((i) => i.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    // The same figure the receipt form shows; a paid invoice is not in the list.
    const open = new Map(
      (await this.receipts.openInvoices(tx, COMPANY_SCOPE, null, ids)).map((i) => [i.id, i.open]),
    );
    const rows = claims.map((c) => {
      const invoice = invoices.get(c.invoiceId!)!;
      const project = projects.get(c.projectId)!;
      return {
        id: c.id,
        projectId: c.projectId,
        projectCode: project.code,
        projectName: project.name,
        customerName: customers.get(invoice.customerId) ?? null,
        number: c.number,
        date: fmt(c.date),
        invoiceId: c.invoiceId,
        invoiceNumber: invoice.number,
        status: invoice.status,
        total: invoice.total.toFixed(),
        retention: c.retention.toFixed(),
        open: invoice.status === 'posted' ? (open.get(invoice.id) ?? '0') : null,
      };
    });
    return { rows, total: standing.length };
  }

  // ---------- internals ----------

  private async draft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    project: { id: string; customerId: string | null },
    target: BillTarget,
    lines: InvoiceLineInput[],
  ) {
    if (!project.customerId) throw new BadRequestException({ code: 'PROJECT_NO_CUSTOMER' });
    if (await tx.item.count({ where: { id: target.itemId, isStocked: true } })) {
      throw new BadRequestException({ code: 'ITEM_NOT_SERVICE' });
    }
    return this.invoices.createDraft(
      tx,
      ctx,
      scope,
      {
        customerId: project.customerId,
        warehouseId: target.warehouseId,
        date: toDate(target.date),
        projectId: project.id,
        lines,
      },
      // A finished project is still billed.
      project.id,
    );
  }

  private async currency(tx: TenantTx, tenantId: string): Promise<string> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return tenant.baseCurrency;
  }

  /** «محتجزات لدى العملاء», made on first use. Not under 1101 or 1102: it is not money. */
  private async retentionAccount(tx: TenantTx, tenantId: string): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO retention_settings (tenant_id) VALUES (${tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM retention_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const settings = await tx.retentionSettings.findUniqueOrThrow({ where: { tenantId } });
    if (settings.accountId) return settings.accountId;
    const group = await tx.account.findFirst({
      where: { code: '11', type: 'asset', isPostable: false },
      select: { id: true },
    });
    if (!group) throw new ConflictException({ code: 'CHART_GROUP_MISSING', group: '11' });
    let code = 1140;
    while (await tx.account.count({ where: { code: String(code) } })) code += 1;
    const account = await tx.account.create({
      data: {
        tenantId,
        code: String(code),
        nameAr: 'محتجزات لدى العملاء',
        nameEn: 'Retention receivable',
        type: 'asset',
        parentId: group.id,
      },
      select: { id: true },
    });
    await tx.retentionSettings.update({
      where: { tenantId },
      data: { accountId: account.id },
      select: { tenantId: true },
    });
    return account.id;
  }

  private audit(
    tx: TenantTx,
    ctx: StockCtx,
    action: string,
    entityId: string,
    after: Record<string, string>,
  ) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project',
      entityId,
      after,
    });
  }
}

/** What confirmed purchase orders of a project still have to be billed, before tax. */
export async function committedCost(
  tx: TenantTx,
  tenantId: string,
  projectId: string,
): Promise<string> {
  const orders = await tx.purchaseOrder.findMany({
    where: { projectId, status: 'confirmed' },
    select: { id: true, lines: { select: { id: true, qty: true, net: true } } },
  });
  const done = await orderProgress(
    tx,
    orders.map((o) => o.id),
  );
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  let total = '0';
  for (const l of orders.flatMap((o) => o.lines)) {
    const rest = sub(l.qty.toFixed(), done.get(l.id)?.billed ?? '0');
    if (compare(rest, '0') > 0) {
      total = add(total, shareOfRest(l.net.toFixed(), l.qty.toFixed(), rest, baseCurrency));
    }
  }
  return total;
}
