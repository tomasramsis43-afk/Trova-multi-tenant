import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import {
  add,
  compare,
  currencyDecimals,
  div,
  mul,
  roundToCurrency,
  shareOf,
  sub,
} from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import type { JournalService } from '../accounting/journal.service.js';
import { refundedFrom } from '../accounting/refunds.js';
import { findOrCreate } from '../accounting/template-accounts.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { eInvoiceOf, queueEInvoice } from '../e-invoicing/queue.js';
import { controlAccount, nextSalesNumber } from './posting.js';

/*
 * Saudi VAT on customer advances: money received before the supply is taxed the day it is
 * received, on its own invoice, and that tax is released as the money is used. The receipt
 * itself stays as it is. Every caller holds the customer's row lock.
 */

interface Ctx {
  tenantId: string;
  userId: string;
}

const tenantOf = (tx: TenantTx, tenantId: string) =>
  tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { countryCode: true, baseCurrency: true, timezone: true },
  });

/** The receipt, what of its money is unallocated, its advance invoices and what is still taxed. */
async function stateOf(tx: TenantTx, receiptId: string) {
  const receipt = await tx.salesReceipt.findUniqueOrThrow({
    where: { id: receiptId },
    select: {
      branchId: true,
      date: true,
      amount: true,
      withheld: true,
      currency: true,
      allocations: { select: { amount: true } },
      reversal: { select: { id: true } },
    },
  });
  const left = receipt.reversal
    ? '0'
    : sub(
        sub(
          add(receipt.amount.toFixed(), receipt.withheld.toFixed()),
          add('0', ...receipt.allocations.map((a) => a.amount.toFixed())),
        ),
        await refundedFrom(tx, { receiptId }),
      );
  const invoices = await tx.salesAdvanceInvoice.findMany({
    where: { receiptId },
    orderBy: [{ createdAt: 'asc' }, { number: 'asc' }],
  });
  const releases = await tx.salesAdvanceRelease.findMany({
    where: { advanceId: { in: invoices.map((a) => a.id) } },
    orderBy: [{ createdAt: 'asc' }, { number: 'asc' }],
  });
  const advances = invoices.map((a) => {
    const own = releases.filter((r) => r.advanceId === a.id);
    return {
      ...a,
      releases: own,
      releasedGross: add('0', ...own.map((r) => r.gross.toFixed())),
      releasedTax: add('0', ...own.map((r) => r.tax.toFixed())),
    };
  });
  const taxed = add('0', ...advances.map((a) => sub(a.gross.toFixed(), a.releasedGross)));
  return { receipt, left, taxed, advances };
}

/** Why this receipt's money cannot be on an advance invoice, or null. */
async function blocker(tx: TenantTx, countryCode: string, receiptId: string) {
  if (countryCode !== 'SA') return new BadRequestException({ code: 'ADVANCE_TAX_SAUDI_ONLY' });
  const r = await tx.salesReceipt.findUniqueOrThrow({
    where: { id: receiptId },
    select: { currency: true, reversal: { select: { id: true } } },
  });
  if (r.reversal) return new ConflictException({ code: 'RECEIPT_REVERSED' });
  if (r.currency) return new BadRequestException({ code: 'FX_ADVANCE_UNSUPPORTED' });
  if (await tx.cheque.count({ where: { receiptId, clearedDate: null } })) {
    return new ConflictException({ code: 'ADVANCE_CHEQUE_PENDING' });
  }
  if (await tx.projectClaim.count({ where: { retentionReceiptId: receiptId } })) {
    return new ConflictException({ code: 'RECEIPT_IS_RETENTION' });
  }
  return null;
}

/** Tax codes an advance invoice may be issued at: none outside Saudi Arabia. */
export async function advanceTaxCodes(tx: TenantTx, tenantId: string) {
  if ((await tenantOf(tx, tenantId)).countryCode !== 'SA') return [];
  const codes = await tx.taxCode.findMany({
    where: { isActive: true, rate: { gt: 0 } },
    select: { id: true, nameAr: true, nameEn: true, rate: true },
    orderBy: { code: 'asc' },
  });
  return codes.map((c) => ({ ...c, rate: c.rate.toFixed() }));
}

/** Invoices all of the receipt's unallocated money that is not taxed yet, on the receipt's date. */
export async function issueAdvance(
  tx: TenantTx,
  journal: JournalService,
  ctx: Ctx,
  receiptId: string,
  taxCodeId: string,
): Promise<{ id: string; number: string }> {
  const tenant = await tenantOf(tx, ctx.tenantId);
  const blocked = await blocker(tx, tenant.countryCode, receiptId);
  if (blocked) throw blocked;
  const code = await tx.taxCode.findUnique({
    where: { id: taxCodeId },
    select: { rate: true, isActive: true },
  });
  if (!code?.isActive || compare(code.rate.toFixed(), '0') <= 0) {
    throw new BadRequestException({ code: 'ADVANCE_TAX_CODE_INVALID' });
  }
  const { receipt, left, taxed } = await stateOf(tx, receiptId);
  const gross = sub(left, taxed);
  const rate = code.rate.toFixed();
  const tax =
    compare(gross, '0') > 0
      ? roundToCurrency(div(mul(gross, rate), add('100', rate), 10), tenant.baseCurrency)
      : '0';
  if (compare(tax, '0') <= 0) throw new ConflictException({ code: 'ADVANCE_NOTHING_TO_TAX' });

  const id = crypto.randomUUID();
  const { date, branchId } = receipt;
  const branch = await tx.branch.findUniqueOrThrow({
    where: { id: branchId },
    select: { code: true },
  });
  const description = 'VAT on advance';
  const entry = await journal.postSystemEntry(tx, ctx, {
    date,
    branchId,
    sourceType: 'sales.advance',
    sourceId: id,
    lines: [
      {
        accountId: await findOrCreate(tx, ctx.tenantId, '2117', 'liability'),
        debit: tax,
        description,
      },
      { accountId: await controlAccount(tx, 'vat_output'), credit: tax, description },
    ],
  });
  const number = await nextSalesNumber(
    tx,
    ctx.tenantId,
    branchId,
    branch.code,
    'ADV',
    date.getUTCFullYear(),
  );
  await tx.salesAdvanceInvoice.create({
    data: {
      id,
      tenantId: ctx.tenantId,
      receiptId,
      branchId,
      number,
      date,
      taxCodeId,
      rate,
      gross,
      net: sub(gross, tax),
      tax,
      journalEntryId: entry.id,
      createdBy: ctx.userId,
    },
    select: { id: true },
  });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: 'sales.advance.post',
    entity: 'sales_advance_invoice',
    entityId: id,
    after: { number, gross, tax, journalNumber: entry.number },
  });
  await queueEInvoice(tx, ctx.tenantId, { advanceId: id });
  return { id, number };
}

/**
 * The invariant: never more taxed than is still unallocated. Called wherever that money falls,
 * it releases the difference from the oldest advance invoice first.
 */
export async function settleAdvances(
  tx: TenantTx,
  journal: JournalService,
  ctx: Ctx,
  receiptId: string,
  why: { date: Date; reason: 'allocation' | 'refund' | 'reversal'; invoiceId?: string },
): Promise<void> {
  const { left, taxed, advances } = await stateOf(tx, receiptId);
  let excess = sub(taxed, compare(left, '0') > 0 ? left : '0');
  if (compare(excess, '0') <= 0) return;
  const tenant = await tenantOf(tx, ctx.tenantId);

  for (const a of advances) {
    if (compare(excess, '0') <= 0) break;
    const open = sub(a.gross.toFixed(), a.releasedGross);
    if (compare(open, '0') <= 0) continue;
    const gross = compare(open, excess) < 0 ? open : excess;
    excess = sub(excess, gross);
    // Cumulative rounding: releasing all of it gives back exactly the tax charged.
    const tax = shareOf(
      a.tax.toFixed(),
      a.gross.toFixed(),
      a.releasedGross,
      gross,
      currencyDecimals(tenant.baseCurrency),
    );
    // Never before the advance. An allocation falls in the invoice's month, which declares the
    // whole tax; if that month is closed, today.
    let date = why.date > a.date ? why.date : a.date;
    if (why.reason === 'allocation') {
      const closed = await tx.fiscalPeriod.count({
        where: {
          startDate: { lte: date },
          endDate: { gte: date },
          status: { in: ['closed', 'soft_closed'] },
        },
      });
      if (closed) {
        const [now] = await tx.$queryRaw<{ day: string }[]>`
          SELECT to_char(now() AT TIME ZONE ${tenant.timezone}, 'YYYY-MM-DD') AS day`;
        const today = toDate(now!.day);
        date = today > a.date ? today : a.date;
      }
    }

    const id = crypto.randomUUID();
    let entry: { id: string; number: string } | null = null;
    if (compare(tax, '0') > 0) {
      const description = 'VAT on advance released';
      entry = await journal.postSystemEntry(tx, ctx, {
        date,
        branchId: a.branchId,
        sourceType: 'sales.advance_release',
        sourceId: id,
        lines: [
          { accountId: await controlAccount(tx, 'vat_output'), debit: tax, description },
          {
            accountId: await findOrCreate(tx, ctx.tenantId, '2117', 'liability'),
            credit: tax,
            description,
          },
        ],
      });
    }
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: a.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      a.branchId,
      branch.code,
      'ADC',
      date.getUTCFullYear(),
    );
    await tx.salesAdvanceRelease.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        advanceId: a.id,
        number,
        date,
        reason: why.reason,
        invoiceId: why.invoiceId,
        gross,
        net: sub(gross, tax),
        tax,
        journalEntryId: entry?.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.advance.release',
      entity: 'sales_advance_release',
      entityId: id,
      after: { number, gross, tax, reason: why.reason, journalNumber: entry?.number ?? null },
    });
    await queueEInvoice(tx, ctx.tenantId, { advanceReleaseId: id });
  }
}

/** What the receipt's page shows: its advance invoices and what could still be taxed. */
export async function advanceView(
  tx: TenantTx,
  tenantId: string,
  scope: BranchScope,
  receiptId: string,
) {
  const { countryCode } = await tenantOf(tx, tenantId);
  const { left, taxed, advances } = await stateOf(tx, receiptId);
  const untaxed = sub(left, taxed);
  const allowed = compare(untaxed, '0') > 0 && !(await blocker(tx, countryCode, receiptId));
  // A branch user is not told which invoice of another branch used the money.
  const ids = advances.flatMap((a) => a.releases.flatMap((r) => r.invoiceId ?? []));
  const hidden = new Set(
    scope.kind === 'company'
      ? []
      : (
          await tx.salesInvoice.findMany({
            where: { id: { in: ids } },
            select: { id: true, branchId: true },
          })
        )
          .filter((i) => !inBranchScope(scope, i.branchId))
          .map((i) => i.id),
  );
  const shown = [];
  for (const a of advances) {
    shown.push({
      id: a.id,
      number: a.number,
      date: fmt(a.date),
      taxCodeId: a.taxCodeId,
      rate: a.rate.toFixed(),
      gross: a.gross.toFixed(),
      net: a.net.toFixed(),
      tax: a.tax.toFixed(),
      releasedGross: a.releasedGross,
      releasedTax: a.releasedTax,
      releases: a.releases.map((r) => ({
        id: r.id,
        number: r.number,
        date: fmt(r.date),
        reason: r.reason,
        invoiceId: r.invoiceId && !hidden.has(r.invoiceId) ? r.invoiceId : null,
        gross: r.gross.toFixed(),
        net: r.net.toFixed(),
        tax: r.tax.toFixed(),
      })),
      eInvoice: await eInvoiceOf(tx, { advanceId: a.id }),
    });
  }
  return { untaxedAdvance: allowed ? untaxed : '0', advances: shown };
}
