import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { advances } from '../accounting/refunds.js';
import { COMPANY_SCOPE, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { PaymentService } from '../purchases/payment.service.js';
import { PurchaseInvoiceService } from '../purchases/purchase-invoice.service.js';
import { PurchaseReturnService } from '../purchases/purchase-return.service.js';
import { billDefaults } from './billing.service.js';
import { lockProject } from './projects.service.js';

export interface SubcontractInput {
  title: string;
  retentionPercent: string | null;
  notes?: string | null;
  lines: { id?: string; description: string; qty: string; unitPrice: string }[];
}

export interface SubTarget {
  date: string;
  warehouseId: string;
  /** A service item: the lines are billed as it. */
  itemId: string;
  taxCodeId: string;
  /** The subcontractor's own invoice number. */
  supplierRef: string;
}

/**
 * Which of these purchase invoices still bill what points at them. A rejected one does not, and
 * neither does one that returns took back in full.
 */
async function liveBills(tx: TenantTx, ids: (string | null | undefined)[]): Promise<Set<string>> {
  const wanted = [...new Set(ids.flatMap((i) => i ?? []))];
  if (!wanted.length) return new Set();
  const invoices = await tx.purchaseInvoice.findMany({
    where: { id: { in: wanted }, status: { not: 'rejected' } },
    select: { id: true, total: true },
  });
  const returns = await tx.purchaseReturn.findMany({
    where: { invoiceId: { in: wanted }, status: 'posted' },
    select: { invoiceId: true, total: true },
  });
  return new Set(
    invoices
      .filter((i) => {
        const back = add(
          '0',
          ...returns.filter((r) => r.invoiceId === i.id).map((r) => r.total.toFixed()),
        );
        return isZero(i.total.toFixed()) || compare(back, i.total.toFixed()) < 0;
      })
      .map((i) => i.id),
  );
}

/**
 * Subcontracts of a project: the work we give out. Their claims become purchase invoices, so the
 * cost reaches the project like any other; retention moves part of what we owe to a liability
 * until it is released. The tax treatment needs an accountant's review.
 */
@Injectable()
export class SubcontractService implements OnModuleInit {
  constructor(
    private readonly invoices: PurchaseInvoiceService,
    private readonly returns: PurchaseReturnService,
    private readonly payments: PaymentService,
  ) {}

  onModuleInit(): void {
    this.invoices.onPosted((tx, ctx, id) => this.invoicePosted(tx, ctx, id));
    this.returns.onPosted((tx, ctx, id) => this.returnPosted(tx, ctx, id));
  }

  // ---------- contracts ----------

  async create(
    tx: TenantTx,
    ctx: StockCtx,
    projectId: string,
    input: SubcontractInput & { supplierId: string; date: string },
  ): Promise<{ id: string }> {
    await lockProject(tx, projectId, 'update');
    const supplier = await tx.supplier.findUnique({
      where: { id: input.supplierId },
      select: { isActive: true },
    });
    if (!supplier?.isActive) throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });
    if (!input.lines.length) throw new BadRequestException({ code: 'SUBCONTRACT_NO_LINES' });
    const last = await tx.projectSubcontract.aggregate({
      where: { projectId },
      _max: { number: true },
    });
    const doc = await tx.projectSubcontract.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        supplierId: input.supplierId,
        number: (last._max.number ?? 0) + 1,
        title: input.title,
        date: toDate(input.date),
        retentionPercent: input.retentionPercent,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.projectSubcontractLine.createMany({
      data: input.lines.map(({ id: _id, ...l }, i) => ({
        ...l,
        tenantId: ctx.tenantId,
        subcontractId: doc.id,
        lineNo: i + 1,
      })),
    });
    await this.audit(tx, ctx, 'projects.subcontract.create', projectId, { subcontractId: doc.id });
    return doc;
  }

  async update(
    tx: TenantTx,
    ctx: StockCtx,
    projectId: string,
    id: string,
    input: SubcontractInput & { status: 'active' | 'closed' },
  ): Promise<void> {
    await this.contract(tx, projectId, id, 'update');
    if (!input.lines.length) throw new BadRequestException({ code: 'SUBCONTRACT_NO_LINES' });
    const old = await tx.projectSubcontractLine.findMany({ where: { subcontractId: id } });
    const claimed = await this.claimedTotals(tx, id);
    const known = new Set(old.map((l) => l.id));
    if (input.lines.some((l) => l.id && !known.has(l.id))) {
      throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
    }
    const kept = new Map(input.lines.flatMap((l) => (l.id ? [[l.id, l] as const] : [])));
    for (const l of old) {
      const used = await tx.projectSubClaimLine.count({ where: { lineId: l.id } });
      const next = kept.get(l.id);
      const done = claimed.get(l.id)?.qty ?? '0';
      const repriced =
        next && compare(done, '0') > 0 && compare(next.unitPrice, l.unitPrice.toFixed()) !== 0;
      if ((!next && used) || (next && compare(next.qty, done) < 0) || repriced) {
        throw new ConflictException({ code: 'CONTRACT_LINE_CLAIMED' });
      }
      if (!next) await tx.projectSubcontractLine.delete({ where: { id: l.id } });
    }
    for (const [i, { id: lineId, ...fields }] of input.lines.entries()) {
      const data = { ...fields, lineNo: i + 1 };
      if (lineId) {
        await tx.projectSubcontractLine.update({
          where: { id: lineId },
          data,
          select: { id: true },
        });
      } else {
        await tx.projectSubcontractLine.create({
          data: { ...data, subcontractId: id, tenantId: ctx.tenantId },
          select: { id: true },
        });
      }
    }
    await tx.projectSubcontract.update({
      where: { id },
      data: {
        title: input.title,
        retentionPercent: input.retentionPercent,
        notes: input.notes ?? null,
        status: input.status,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.subcontract.update', projectId, { subcontractId: id });
  }

  async remove(tx: TenantTx, ctx: StockCtx, projectId: string, id: string): Promise<void> {
    await this.contract(tx, projectId, id, 'update');
    const used =
      (await tx.projectSubClaim.count({ where: { subcontractId: id } })) +
      (await tx.projectSubRelease.count({ where: { subcontractId: id } }));
    if (used) throw new ConflictException({ code: 'SUBCONTRACT_HAS_CLAIMS' });
    await tx.projectSubcontract.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.subcontract.delete', projectId, { subcontractId: id });
  }

  // ---------- claims ----------

  async claim(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    id: string,
    input: SubTarget & { advance?: string; lines: { lineId: string; cumulativeQty: string }[] },
  ): Promise<{ id: string; invoiceId: string }> {
    const contract = await this.contract(tx, projectId, id, 'update');
    if (contract.status === 'closed') {
      throw new ConflictException({ code: 'SUBCONTRACT_CLOSED' });
    }
    const terms = new Map(
      (await tx.projectSubcontractLine.findMany({ where: { subcontractId: id } })).map((l) => [
        l.id,
        l,
      ]),
    );
    const claimed = await this.claimedTotals(tx, id);
    if (new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const currency = await this.currency(tx, ctx.tenantId);
    const due = input.lines.flatMap((l) => {
      const line = terms.get(l.lineId);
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
    const number =
      ((
        await tx.projectSubClaim.aggregate({ where: { subcontractId: id }, _max: { number: true } })
      )._max.number ?? 0) + 1;

    const doc = await this.draft(
      tx,
      ctx,
      scope,
      projectId,
      contract.supplierId,
      input,
      `مستخلص مقاول باطن ${number} - ${contract.title}`,
      due.map((d) => {
        const price = d.line.unitPrice.toFixed();
        const exact = compare(roundToCurrency(mul(d.qty, price), currency), d.value) === 0;
        return {
          itemId: input.itemId,
          taxCodeId: input.taxCodeId,
          description: `${d.line.description} (${exact ? '' : `كمية ${d.qty}، `}تراكمي ${d.cumulative})`,
          qty: exact ? d.qty : '1',
          unitPrice: exact ? price : d.value,
        };
      }),
    );
    const { netTotal, total } = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { netTotal: true, total: true },
    });
    const retention = roundToCurrency(
      div(mul(netTotal.toFixed(), contract.retentionPercent?.toFixed() ?? '0'), '100', 10),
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
      const { available } = await this.advanceMoney(tx, contract.supplierId);
      // Claims still waiting to post have their share spoken for.
      const waiting = await tx.projectSubClaim.findMany({
        where: { advance: { gt: 0 }, invoiceId: { not: null } },
        select: { invoiceId: true, advance: true },
      });
      const open = await tx.purchaseInvoice.findMany({
        where: {
          id: { in: waiting.map((w) => w.invoiceId!) },
          supplierId: contract.supplierId,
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
        throw new ConflictException({ code: 'SUB_ADVANCE_NOT_AVAILABLE' });
      }
    }
    const claim = await tx.projectSubClaim.create({
      data: {
        tenantId: ctx.tenantId,
        subcontractId: id,
        number,
        date: toDate(input.date),
        invoiceId: doc.id,
        retention,
        advance,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.projectSubClaimLine.createMany({
      data: due.map((d) => ({
        tenantId: ctx.tenantId,
        claimId: claim.id,
        lineId: d.line.id,
        qty: d.qty,
        value: d.value,
      })),
    });
    await this.audit(tx, ctx, 'projects.subcontract.claim', projectId, { invoiceId: doc.id });
    return { id: claim.id, invoiceId: doc.id };
  }

  /** A draft invoice that moves held retention back to what we owe. No tax, no cost. */
  async release(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    id: string,
    input: SubTarget & { amount: string },
  ): Promise<{ id: string }> {
    const contract = await this.contract(tx, projectId, id, 'update');
    const currency = await this.currency(tx, ctx.tenantId);
    if (
      compare(input.amount, '0') <= 0 ||
      compare(input.amount, roundToCurrency(input.amount, currency)) !== 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    if (compare(input.amount, await this.held(tx, id)) > 0) {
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
    const doc = await this.draft(
      tx,
      ctx,
      scope,
      projectId,
      contract.supplierId,
      input,
      `الإفراج عن محتجز ${contract.title}`,
      [
        {
          itemId: input.itemId,
          taxCodeId: input.taxCodeId,
          description: 'الإفراج عن محتجز ضمان',
          qty: '1',
          unitPrice: input.amount,
        },
      ],
    );
    await tx.purchaseInvoice.update({
      where: { id: doc.id },
      data: { retentionAccountId: await this.retentionAccount(tx, ctx.tenantId) },
      select: { id: true },
    });
    await tx.projectSubRelease.create({
      data: {
        tenantId: ctx.tenantId,
        subcontractId: id,
        invoiceId: doc.id,
        amount: input.amount,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.subcontract.release', projectId, { invoiceId: doc.id });
    return doc;
  }

  // ---------- reading ----------

  async list(tx: TenantTx, tenantId: string, projectId: string, purchases: BranchScope) {
    const contracts = await tx.projectSubcontract.findMany({
      where: { projectId },
      orderBy: { number: 'asc' },
    });
    const suppliers = new Map(
      (
        await tx.supplier.findMany({
          where: { id: { in: contracts.map((c) => c.supplierId) } },
          select: { id: true, nameAr: true },
        })
      ).map((s) => [s.id, s.nameAr]),
    );
    const out = [];
    for (const c of contracts) {
      const lines = await tx.projectSubcontractLine.findMany({
        where: { subcontractId: c.id },
        orderBy: { lineNo: 'asc' },
      });
      const claims = await this.liveClaims(tx, c.id);
      const claimed = await this.claimedTotals(tx, c.id);
      const invoices = new Map(
        (
          await tx.purchaseInvoice.findMany({
            where: { id: { in: claims.map((x) => x.invoiceId!) } },
            select: { id: true, number: true, status: true, total: true },
          })
        ).map((i) => [i.id, i]),
      );
      const open = new Map(
        (
          await this.payments.openInvoices(tx, COMPANY_SCOPE, c.supplierId, [...invoices.keys()])
        ).map((i) => [i.id, i.open]),
      );
      const last = await tx.projectSubClaim.aggregate({
        where: { subcontractId: c.id },
        _max: { number: true },
      });
      out.push({
        id: c.id,
        nextClaimNumber: (last._max.number ?? 0) + 1,
        number: c.number,
        title: c.title,
        date: fmt(c.date),
        status: c.status,
        notes: c.notes,
        supplierId: c.supplierId,
        supplierName: suppliers.get(c.supplierId) ?? null,
        retentionPercent: c.retentionPercent?.toFixed() ?? null,
        lines: lines.map((l) => ({
          id: l.id,
          description: l.description,
          qty: l.qty.toFixed(),
          unitPrice: l.unitPrice.toFixed(),
          claimedQty: claimed.get(l.id)?.qty ?? '0',
        })),
        claims: claims.map((x) => {
          const i = invoices.get(x.invoiceId!)!;
          return {
            id: x.id,
            number: x.number,
            date: fmt(x.date),
            invoiceId: i.id,
            invoiceNumber: i.number,
            status: i.status,
            total: i.total.toFixed(),
            retention: x.retention.toFixed(),
            advance: x.advance.toFixed(),
            open: i.status === 'posted' ? (open.get(i.id) ?? '0') : null,
          };
        }),
        retentionHeld: await this.held(tx, c.id),
        advanceAvailable: (await this.advanceMoney(tx, c.supplierId)).available,
      });
    }
    return { rows: out, ...(await billDefaults(tx, tenantId, purchases)) };
  }

  /** Retention still held: what claims set aside, less what releases give back. */
  async held(tx: TenantTx, subcontractId: string): Promise<string> {
    const claims = await tx.projectSubClaim.findMany({
      where: { subcontractId, retentionPaymentId: { not: null } },
      select: { retention: true, retentionPaymentId: true },
    });
    const reversed = new Set(
      (
        await tx.supplierPaymentReversal.findMany({
          where: { paymentId: { in: claims.map((c) => c.retentionPaymentId!) } },
          select: { paymentId: true },
        })
      ).map((r) => r.paymentId),
    );
    const releases = await tx.projectSubRelease.findMany({ where: { subcontractId } });
    const live = await liveBills(
      tx,
      releases.map((r) => r.invoiceId),
    );
    return sub(
      add(
        '0',
        ...claims
          .filter((c) => !reversed.has(c.retentionPaymentId!))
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

  // ---------- after posting ----------

  private async invoicePosted(tx: TenantTx, ctx: StockCtx, invoiceId: string): Promise<void> {
    const claim = await tx.projectSubClaim.findFirst({ where: { invoiceId } });
    if (!claim) return;
    const invoice = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { supplierId: true, branchId: true, date: true },
    });
    const retention = claim.retention.toFixed();
    if (!isZero(retention)) {
      // A payment from the retention account: what is open on the invoice drops by it.
      const paid = await this.payments.create(tx, ctx, COMPANY_SCOPE, {
        requestId: claim.id,
        supplierId: invoice.supplierId,
        branchId: invoice.branchId,
        accountId: await this.retentionAccount(tx, ctx.tenantId),
        date: invoice.date,
        amount: retention,
        memo: `محتجز ضمان مستخلص مقاول الباطن ${claim.number}`,
        allocations: [{ invoiceId, amount: retention }],
        held: true,
      });
      await tx.projectSubClaim.update({
        where: { id: claim.id },
        data: { retentionPaymentId: paid.id },
        select: { id: true },
      });
    }
    let left = claim.advance.toFixed();
    if (isZero(left)) return;
    for (const r of (await this.advanceMoney(tx, invoice.supplierId)).rows) {
      const amount = compare(r.left, left) < 0 ? r.left : left;
      await this.payments.allocate(tx, ctx, COMPANY_SCOPE, r.id, [{ invoiceId, amount }]);
      left = sub(left, amount);
      if (isZero(left)) return;
    }
    throw new ConflictException({ code: 'SUB_ADVANCE_NOT_AVAILABLE' });
  }

  /**
   * Returning a whole claim takes its retention back with it and frees the money set against its
   * invoice as an advance again. Returning part of one is refused.
   */
  private async returnPosted(tx: TenantTx, ctx: StockCtx, returnId: string): Promise<void> {
    const note = await tx.purchaseReturn.findUniqueOrThrow({
      where: { id: returnId },
      select: { invoiceId: true, date: true, reason: true },
    });
    const claim = await tx.projectSubClaim.findFirst({ where: { invoiceId: note.invoiceId } });
    if (!claim) return;
    const contract = await tx.projectSubcontract.findUniqueOrThrow({
      where: { id: claim.subcontractId },
      select: { projectId: true, supplierId: true },
    });
    await lockProject(tx, contract.projectId, 'update');
    // A claim is cancelled whole: part of one would stay counted as claimed work.
    if ((await liveBills(tx, [note.invoiceId])).size) {
      throw new ConflictException({ code: 'SUB_CLAIM_PARTIAL_RETURN' });
    }
    const paymentId = claim.retentionPaymentId;
    const holding =
      paymentId && !(await tx.supplierPaymentReversal.count({ where: { paymentId } }))
        ? paymentId
        : null;
    if (holding) {
      if (compare(await this.held(tx, claim.subcontractId), claim.retention.toFixed()) < 0) {
        throw new ConflictException({ code: 'RETENTION_RELEASED' });
      }
      await this.payments.reverse(
        tx,
        ctx,
        COMPANY_SCOPE,
        holding,
        { date: note.date, reason: note.reason },
        true,
      );
    }
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${contract.supplierId}::uuid FOR UPDATE`;
    const [freed] = await tx.$queryRaw<{ n: number }[]>`
      SELECT release_sub_claim_allocations(${note.invoiceId}::uuid) AS n`;
    if (freed!.n) {
      await this.audit(tx, ctx, 'projects.subcontract.release_advance', contract.projectId, {
        invoiceId: note.invoiceId,
      });
    }
  }

  // ---------- internals ----------

  private async contract(tx: TenantTx, projectId: string, id: string, mode: 'share' | 'update') {
    await lockProject(tx, projectId, mode);
    const contract = await tx.projectSubcontract.findFirst({ where: { id, projectId } });
    if (!contract) throw new NotFoundException({ code: 'SUBCONTRACT_NOT_FOUND' });
    return contract;
  }

  private async liveClaims(tx: TenantTx, subcontractId: string) {
    const claims = await tx.projectSubClaim.findMany({
      where: { subcontractId },
      include: { lines: true },
      orderBy: { number: 'asc' },
    });
    const live = await liveBills(
      tx,
      claims.map((c) => c.invoiceId),
    );
    return claims.filter((c) => c.invoiceId && live.has(c.invoiceId));
  }

  private async claimedTotals(tx: TenantTx, subcontractId: string) {
    const total = new Map<string, { qty: string; value: string }>();
    for (const c of await this.liveClaims(tx, subcontractId)) {
      for (const l of c.lines) {
        const was = total.get(l.lineId) ?? { qty: '0', value: '0' };
        total.set(l.lineId, {
          qty: add(was.qty, l.qty.toFixed()),
          value: add(was.value, l.value.toFixed()),
        });
      }
    }
    return total;
  }

  private async advanceMoney(tx: TenantTx, supplierId: string) {
    const rows = (await advances(tx, 'supplier', supplierId)).filter(
      (r) => !r.pending && compare(r.left, '0') > 0,
    );
    return { rows, available: add('0', ...rows.map((r) => r.left)) };
  }

  private async draft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    projectId: string,
    supplierId: string,
    target: SubTarget,
    memo: string,
    lines: {
      itemId: string;
      taxCodeId: string;
      description: string;
      qty: string;
      unitPrice: string;
    }[],
  ) {
    if (await tx.item.count({ where: { id: target.itemId, isStocked: true } })) {
      throw new BadRequestException({ code: 'ITEM_NOT_SERVICE' });
    }
    const wh = await tx.warehouse.findUnique({
      where: { id: target.warehouseId },
      select: { branchId: true },
    });
    if (!wh || !inBranchScope(scope, wh.branchId)) {
      throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    }
    return this.invoices.createDraft(
      tx,
      ctx,
      {
        supplierId,
        supplierRef: target.supplierRef,
        warehouseId: target.warehouseId,
        date: toDate(target.date),
        memo,
        projectId,
        lines,
      },
      projectId,
    );
  }

  private async currency(tx: TenantTx, tenantId: string): Promise<string> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return tenant.baseCurrency;
  }

  /** «محتجزات مقاولي الباطن», made on first use. A liability: it is owed, not yet due. */
  private async retentionAccount(tx: TenantTx, tenantId: string): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO retention_settings (tenant_id) VALUES (${tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM retention_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const settings = await tx.retentionSettings.findUniqueOrThrow({ where: { tenantId } });
    if (settings.payableAccountId) return settings.payableAccountId;
    const group = await tx.account.findFirst({
      where: { code: '21', type: 'liability', isPostable: false },
      select: { id: true },
    });
    if (!group) throw new ConflictException({ code: 'CHART_GROUP_MISSING', group: '21' });
    let code = 2140;
    while (await tx.account.count({ where: { code: String(code) } })) code += 1;
    const account = await tx.account.create({
      data: {
        tenantId,
        code: String(code),
        nameAr: 'محتجزات مقاولي الباطن',
        nameEn: 'Retention payable',
        type: 'liability',
        parentId: group.id,
      },
      select: { id: true },
    });
    await tx.retentionSettings.update({
      where: { tenantId },
      data: { payableAccountId: account.id },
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
