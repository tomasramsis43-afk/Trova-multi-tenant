import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { effectivePrice, listPrices } from '../sales/list-prices.js';
import { offersFrom } from '../sales/offers.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { companyDay } from './common.js';
import { LoadsService } from './loads.service.js';
import { VisitsService } from './visits.service.js';

/** How far back a sale from this van can still be returned from the phone. */
const RETURN_DAYS = 30;

type Rep = { id: string; name: string; vanWarehouseId: string };

/** What the rep's phone keeps, so that it can sell, collect and take back without a network. */
@Injectable()
export class PhoneService {
  constructor(
    private readonly visits: VisitsService,
    private readonly loads: LoadsService,
    private readonly receipts: ReceiptService,
  ) {}

  async snapshot(tx: TenantTx, tenantId: string, rep: Rep) {
    const date = await companyDay(tx, tenantId);
    const company = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true, legalName: true, tradeName: true, vatNumber: true },
    });
    const { baseCurrency } = company;
    const round = await this.visits.round(tx, rep.id, date);
    const ids = round.map((r) => r.customer.id);
    const stock = await this.loads.stock(tx, rep.id);
    const items = await tx.item.findMany({
      where: {
        id: { in: stock.map((s) => s.itemId) },
        isActive: true,
        salePrice: { not: null },
        saleTaxCode: { is: { isActive: true } },
      },
      select: {
        id: true,
        salePrice: true,
        salePriceGross: true,
        saleTaxCode: { select: { id: true, rate: true } },
      },
    });
    const sale = new Map(items.map((i) => [i.id, i]));
    const offers = await offersFrom(tx, new Date(date));
    const sellable = [];
    for (const s of stock) {
      const item = sale.get(s.itemId);
      if (!item) continue;
      const price = effectivePrice(undefined, item)!;
      sellable.push({
        ...s,
        unitPrice: price.unitPrice,
        priceWithTax: price.gross,
        taxCodeId: item.saleTaxCode!.id,
        taxRate: item.saleTaxCode!.rate.toFixed(),
        offers: offers.get(s.itemId) ?? [],
        ...(s.tracking === 'none'
          ? {}
          : { lots: await this.loads.lots(tx, rep.vanWarehouseId, s.itemId) }),
      });
    }

    const since = new Date(`${date}T00:00:00Z`);
    since.setUTCDate(since.getUTCDate() - RETURN_DAYS);
    const invoices = await tx.salesInvoice.findMany({
      where: {
        warehouseId: rep.vanWarehouseId,
        customerId: { in: ids },
        status: 'posted',
        currency: null,
        date: { gte: since },
      },
      select: {
        id: true,
        number: true,
        date: true,
        customerId: true,
        lines: {
          orderBy: { lineNo: 'asc' },
          select: { lineNo: true, qty: true, itemId: true, lotCode: true },
        },
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
    });
    const returned = await tx.salesCreditNoteLine.findMany({
      where: { creditNote: { invoiceId: { in: invoices.map((i) => i.id) }, status: 'posted' } },
      select: { invoiceLineNo: true, qty: true, creditNote: { select: { invoiceId: true } } },
    });
    const back = new Map<string, string>();
    for (const r of returned) {
      const key = `${r.creditNote.invoiceId}:${r.invoiceLineNo}`;
      back.set(key, add(back.get(key) ?? '0', r.qty.toFixed()));
    }
    const names = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: invoices.flatMap((i) => i.lines.map((l) => l.itemId)) } },
          select: { id: true, nameAr: true },
        })
      ).map((i) => [i.id, i.nameAr]),
    );

    const assets = await tx.distAsset.findMany({
      where: { customerId: { in: ids } },
      select: { customerId: true, code: true, kind: true, description: true },
      orderBy: { code: 'asc' },
    });

    const customers = [];
    for (const stop of round) {
      const open = (await this.receipts.openInvoices(tx, COMPANY_SCOPE, stop.customer.id)).filter(
        (i) => !i.currency,
      );
      const listed = await listPrices(tx, stop.customer.id, [...sale.keys()]);
      customers.push({
        ...stop.customer,
        visit: stop.visit?.outcome ?? null,
        assets: assets
          .filter((a) => a.customerId === stop.customer.id)
          .map(({ code, kind, description }) => ({ code, kind, description })),
        balance: add('0', ...open.map((i) => i.open)),
        prices: Object.fromEntries(listed),
        invoices: invoices
          .filter((i) => i.customerId === stop.customer.id)
          .map((i) => ({
            id: i.id,
            number: i.number!,
            date: i.date.toISOString().slice(0, 10),
            lines: i.lines
              .map((l) => ({
                lineNo: l.lineNo,
                name: names.get(l.itemId) ?? '',
                itemId: l.itemId,
                lotCode: l.lotCode,
                left: sub(l.qty.toFixed(), back.get(`${i.id}:${l.lineNo}`) ?? '0'),
              }))
              .filter((l) => compare(l.left, '0') > 0),
          }))
          .filter((i) => i.lines.length),
      });
    }
    return {
      date,
      currency: baseCurrency,
      company: { name: company.tradeName ?? company.legalName, vatNumber: company.vatNumber },
      rep: { id: rep.id, name: rep.name },
      items: sellable,
      customers,
    };
  }
}
