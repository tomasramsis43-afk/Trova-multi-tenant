import type { TenantTx } from '@trova/db';
import { add, compare, currencyDecimals, div, mul, round } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';

export interface IncomeRow {
  id: string;
  name: string;
  owner: string | null;
  /** The company's own: rent of its units, and what buyers paid for units it sold. */
  rent: string;
  sales: string;
  /** Rent collected for the property's owner, and the management fee agreed on it. */
  forOwner: string;
  fee: string;
}

/**
 * Money that came in for each property between two days: rent collected and receipts on unit
 * sales. Deposits are held, not earned, so they are left out.
 */
export async function propertyIncome(
  tx: TenantTx,
  rentScope: BranchScope,
  saleScope: BranchScope,
  range: { from?: string; to?: string },
): Promise<IncomeRow[]> {
  const date = {
    ...(range.from ? { gte: toDate(range.from) } : {}),
    ...(range.to ? { lte: toDate(range.to) } : {}),
  };
  const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
  const decimals = currencyDecimals(baseCurrency);
  const sums = new Map<string, Record<'rent' | 'sales' | 'forOwner' | 'fee', string>>();
  const put = (unitId: string, key: 'rent' | 'sales' | 'forOwner' | 'fee', amount: string) => {
    const row = sums.get(unitId) ?? { rent: '0', sales: '0', forOwner: '0', fee: '0' };
    row[key] = add(row[key], amount);
    sums.set(unitId, row);
  };

  // Money for another owner is kept as collections; the company's own goes through invoices.
  const collections = await tx.reCollection.findMany({
    where: { reversedAt: null, date, ...branchWhere(rentScope) },
    select: { installmentId: true, amount: true, feePercent: true },
  });
  const collected = await tx.installment.findMany({
    where: { id: { in: collections.map((c) => c.installmentId) } },
    select: { id: true, sourceId: true },
  });
  const leaseOf = new Map(collected.map((r) => [r.id, r.sourceId]));
  const leases = new Map(
    (
      await tx.reLease.findMany({
        where: { id: { in: collected.map((r) => r.sourceId) } },
        select: { id: true, unitId: true, ownerId: true },
      })
    ).map((l) => [l.id, l]),
  );
  const paidFor = new Map<string, Set<string>>();
  for (const c of collections) {
    const lease = leases.get(leaseOf.get(c.installmentId)!)!;
    const amount = c.amount.toFixed();
    put(lease.unitId, 'forOwner', amount);
    put(lease.unitId, 'fee', round(div(mul(amount, c.feePercent.toFixed()), '100', 6), decimals));
    // Whose money it was when the contract was signed, whoever owns the property now.
    paidFor.set(lease.unitId, (paidFor.get(lease.unitId) ?? new Set()).add(lease.ownerId!));
  }

  /** What was received on these invoices in the range, added to each one's unit. */
  const receipts = async (key: 'rent' | 'sales', unitOf: Map<string, string>) => {
    const got = await tx.salesReceiptAllocation.groupBy({
      by: ['invoiceId'],
      where: {
        invoiceId: { in: [...unitOf.keys()] },
        receipt: { date, reversal: { is: null } },
      },
      _sum: { amount: true },
    });
    for (const r of got) put(unitOf.get(r.invoiceId)!, key, r._sum.amount?.toFixed() ?? '0');
  };
  await receipts('rent', await rentInvoices(tx, rentScope));
  const sales = await tx.reSale.findMany({
    where: branchWhere(saleScope),
    select: { unitId: true, invoiceId: true },
  });
  await receipts('sales', new Map(sales.map((s) => [s.invoiceId, s.unitId])));

  const units = await tx.reUnit.findMany({
    where: { id: { in: [...sums.keys()] } },
    select: { id: true, propertyId: true },
  });
  const properties = await tx.reProperty.findMany({
    where: { id: { in: units.map((u) => u.propertyId) } },
    select: { id: true, name: true },
  });
  const owners = new Map(
    (await tx.reOwner.findMany({ select: { id: true, name: true } })).map((o) => [o.id, o.name]),
  );
  const zero = { rent: '0', sales: '0', forOwner: '0', fee: '0' };
  return properties
    .map((p) => {
      const mine = units.filter((u) => u.propertyId === p.id).map((u) => sums.get(u.id)!);
      const total = mine.reduce(
        (a, b) => ({
          rent: add(a.rent, b.rent),
          sales: add(a.sales, b.sales),
          forOwner: add(a.forOwner, b.forOwner),
          fee: add(a.fee, b.fee),
        }),
        zero,
      );
      const ids = new Set(
        units.filter((u) => u.propertyId === p.id).flatMap((u) => [...(paidFor.get(u.id) ?? [])]),
      );
      return {
        id: p.id,
        name: p.name,
        owner: [...ids].map((id) => owners.get(id)).join('، ') || null,
        ...total,
      };
    })
    .sort((a, b) => compare(add(b.rent, b.sales, b.forOwner), add(a.rent, a.sales, a.forOwner)));
}

/**
 * Every rent invoice of the company's own units and the unit it was for. An instalment keeps only
 * its latest invoice, and money taken on one since credited is still money that came in, so they
 * are found by the rent item and the contract number written on them.
 */
async function rentInvoices(tx: TenantTx, scope: BranchScope): Promise<Map<string, string>> {
  const settings = await tx.reSettings.findFirst({ select: { rentItemId: true } });
  if (!settings?.rentItemId) return new Map();
  const leases = new Map(
    (
      await tx.reLease.findMany({
        where: { ownerId: null, ...branchWhere(scope) },
        select: { number: true, unitId: true, customerId: true },
      })
    ).map((l) => [l.number, l]),
  );
  const lines = await tx.salesInvoiceLine.findMany({
    where: { itemId: settings.rentItemId },
    select: { invoiceId: true },
  });
  const invoices = await tx.salesInvoice.findMany({
    where: { id: { in: lines.map((l) => l.invoiceId) } },
    select: { id: true, memo: true, customerId: true },
  });
  return new Map(
    invoices.flatMap((i) => {
      const lease = leases.get(/^عقد (.+?)،/.exec(i.memo ?? '')?.[1] ?? '');
      return lease?.customerId === i.customerId ? [[i.id, lease.unitId] as const] : [];
    }),
  );
}
