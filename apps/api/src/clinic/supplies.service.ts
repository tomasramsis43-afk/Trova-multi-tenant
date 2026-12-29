import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { StockService } from '../inventory/stock.service.js';
import { controlAccount, costAdjustmentLines } from '../sales/posting.js';
import { audit, companyDay, type Ctx } from './common.js';

const SOURCE = 'clinic.supplies';

/**
 * Medicines and supplies given to an inpatient: out of stock at once, their cost to cost of
 * sales, their price on the stay's one-line bill. Neither the entry nor the stock move names
 * the patient, so accounting and the store never learn who took what.
 */
@Injectable()
export class SuppliesService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  /** What the branch's warehouses can give. */
  async items(tx: TenantTx, admissionId: string, q: string | undefined) {
    const a = await this.stay(tx, admissionId);
    const warehouses = await tx.warehouse.findMany({
      where: { branchId: a.branchId, isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { createdAt: 'asc' },
    });
    const contains = { contains: q ?? '', mode: 'insensitive' } as const;
    const items = await tx.item.findMany({
      where: {
        isStocked: true,
        isActive: true,
        OR: [
          { sku: contains },
          { nameAr: contains },
          { barcode: contains },
          { extraBarcodes: { some: { code: contains } } },
        ],
      },
      select: { id: true, nameAr: true, baseUnit: true, tracking: true },
      orderBy: { nameAr: 'asc' },
      take: 20,
    });
    return { warehouses, items };
  }

  private async stay(tx: TenantTx, id: string) {
    const a = await tx.clinicAdmission.findUnique({
      where: { id },
      select: { status: true, branchId: true },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    return a;
  }

  /** The stay, locked: a discharge in progress is waited for. */
  private async open(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    return this.stay(tx, id);
  }

  /**
   * Tax-inclusive, like every price the desk quotes: what the item's card says the customer
   * pays, or its price before tax plus the clinic's tax (the stay is one line under it).
   */
  private async price(
    tx: TenantTx,
    ctx: Ctx,
    item: { salePrice: { toFixed(): string } | null; salePriceGross: { toFixed(): string } | null },
  ): Promise<string> {
    if (item.salePriceGross) return item.salePriceGross.toFixed();
    if (!item.salePrice) throw new ConflictException({ code: 'SUPPLY_NO_PRICE' });
    const settings = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const tax = settings?.taxCodeId
      ? await tx.taxCode.findUnique({ where: { id: settings.taxCodeId } })
      : null;
    if (!tax) throw new ConflictException({ code: 'CLINIC_BILLING_NOT_SET' });
    return div(mul(item.salePrice.toFixed(), add('100', tax.rate.toFixed())), '100', 6);
  }

  private async currency(tx: TenantTx, tenantId: string) {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  private async cogs(tx: TenantTx, tenantId: string): Promise<string> {
    const s = await tx.salesSettings.findUnique({
      where: { tenantId },
      select: { cogsAccountId: true },
    });
    if (!s) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
    return s.cogsAccountId;
  }

  async give(
    tx: TenantTx,
    ctx: Ctx,
    admissionId: string,
    input: {
      requestId: string;
      itemId: string;
      warehouseId: string;
      qty: string;
      lotCode?: string;
      medOrderId?: string;
    },
  ): Promise<void> {
    const a = await this.open(tx, admissionId);
    // The same request sent twice (a lost answer, a second press) gives once.
    const earlier = await tx.clinicSupply.findUnique({ where: { id: input.requestId } });
    if (earlier) {
      const same =
        earlier.admissionId === admissionId &&
        earlier.itemId === input.itemId &&
        compare(earlier.qty.toFixed(), input.qty) === 0;
      if (!same) throw new ConflictException({ code: 'SUPPLY_REQUEST_REUSED' });
      return;
    }
    const warehouse = await tx.warehouse.findFirst({
      where: { id: input.warehouseId, branchId: a.branchId, isActive: true },
    });
    if (!warehouse) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    const item = await tx.item.findFirst({
      where: { id: input.itemId, isStocked: true, isActive: true },
    });
    if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    if (
      input.medOrderId &&
      !(await tx.clinicMedOrder.count({ where: { id: input.medOrderId, admissionId } }))
    ) {
      throw new BadRequestException({ code: 'MED_ORDER_NOT_FOUND' });
    }
    const unitPrice = await this.price(tx, ctx, item);
    const currency = await this.currency(tx, ctx.tenantId);
    const date = toDate(await companyDay(tx, ctx.tenantId));
    if (input.lotCode) {
      const expired = await tx.stockMove.count({
        where: { itemId: item.id, lotCode: input.lotCode, expiryDate: { lt: date } },
      });
      if (expired) throw new ConflictException({ code: 'LOT_EXPIRED' });
    }
    const row = await tx.clinicSupply.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        admissionId,
        itemId: item.id,
        warehouseId: warehouse.id,
        lotCode: input.lotCode ?? null,
        medOrderId: input.medOrderId ?? null,
        name: item.nameAr,
        qty: input.qty,
        unitPrice,
        amount: roundToCurrency(mul(input.qty, unitPrice), currency),
        cost: '0',
        date,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    const r = await this.stock.issue(tx, ctx, {
      kind: 'internal_use',
      itemId: item.id,
      warehouseId: warehouse.id,
      date,
      sourceType: SOURCE,
      sourceId: row.id,
      qty: input.qty,
      lotCode: input.lotCode,
      idempotencyKey: `clinic:${row.id}:out`,
    });
    const cost = roundToCurrency(r.totalCost, currency);
    await tx.clinicSupply.update({ where: { id: row.id }, data: { cost: r.totalCost } });
    if (!isZero(cost)) {
      await this.journal.postSystemEntry(tx, ctx, {
        date,
        branchId: a.branchId,
        sourceType: SOURCE,
        sourceId: row.id,
        memo: 'مستلزمات القسم الداخلي',
        lines: [
          { accountId: await this.cogs(tx, ctx.tenantId), debit: cost },
          { accountId: await controlAccount(tx, 'inventory'), credit: cost },
        ],
      });
    }
    // On the supply alone: the audit log must not tie a stock move to a stay.
    await audit(tx, ctx, 'supply.give', 'clinic_supply', row.id);
  }

  /** Not used after all: back to the shelf at what it cost, while the patient is still in. */
  async takeBack(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const found = await tx.clinicSupply.findUnique({
      where: { id },
      select: { admissionId: true },
    });
    if (!found) throw new NotFoundException({ code: 'SUPPLY_NOT_FOUND' });
    const a = await this.open(tx, found.admissionId);
    const s = await tx.clinicSupply.findUniqueOrThrow({ where: { id } });
    if (s.returned) throw new ConflictException({ code: 'SUPPLY_RETURNED' });
    const date = toDate(await companyDay(tx, ctx.tenantId));
    const currency = await this.currency(tx, ctx.tenantId);
    const r = await this.stock.receive(tx, ctx, {
      kind: 'return_in',
      itemId: s.itemId,
      warehouseId: s.warehouseId,
      date,
      sourceType: SOURCE,
      sourceId: s.id,
      qty: s.qty.toFixed(),
      totalCost: s.cost.toFixed(),
      lotCode: s.lotCode ?? undefined,
      idempotencyKey: `clinic:${s.id}:back`,
    });
    await tx.clinicSupply.update({ where: { id }, data: { returned: true } });
    const cost = roundToCurrency(s.cost.toFixed(), currency);
    // Stock taken below zero and received since: that difference goes with the return.
    const lines = await costAdjustmentLines(tx, ctx.tenantId, r.costAdjustment, currency);
    if (!isZero(cost)) {
      // The account the issue debited, whatever the settings say now.
      const debited = await tx.journalLine.findFirst({
        where: {
          debitBase: { gt: 0 },
          entry: { sourceType: SOURCE, sourceId: s.id, purpose: 'main' },
        },
        select: { accountId: true },
      });
      lines.push(
        { accountId: await controlAccount(tx, 'inventory'), debit: cost },
        { accountId: debited!.accountId, credit: cost },
      );
    }
    if (lines.length) {
      await this.journal.postSystemEntry(tx, ctx, {
        date,
        branchId: a.branchId,
        sourceType: SOURCE,
        sourceId: s.id,
        purpose: 'reverse',
        memo: 'مستلزمات القسم الداخلي',
        lines,
      });
    }
    await audit(tx, ctx, 'supply.return', 'clinic_supply', s.id);
  }
}
