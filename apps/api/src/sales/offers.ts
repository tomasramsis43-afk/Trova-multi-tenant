import type { TenantTx } from '@trova/db';
import type { Offer } from '@trova/money';

type Named = Offer & { name: string };

const day = (d: Date) => d.toISOString().slice(0, 10);

function byItem(rows: Awaited<ReturnType<TenantTx['salesOffer']['findMany']>>) {
  const result = new Map<string, Named[]>();
  for (const r of rows) {
    const list = result.get(r.itemId) ?? [];
    list.push({
      name: r.name,
      kind: r.kind as Offer['kind'],
      minQty: r.minQty.toFixed(),
      ...(r.percent ? { percent: r.percent.toFixed() } : {}),
      ...(r.freeQty ? { freeQty: r.freeQty.toFixed() } : {}),
      startsOn: day(r.startsOn),
      endsOn: r.endsOn ? day(r.endsOn) : null,
    });
    result.set(r.itemId, list);
  }
  return result;
}

/**
 * The offers of a sale made on `date` at the moment `at`, by item: one stopped since still
 * counts, and one made after the sale does not (a phone's clock may run a little behind).
 */
export async function offersOn(
  tx: TenantTx,
  date: Date,
  itemIds: string[],
  at: Date = new Date(),
): Promise<Map<string, Named[]>> {
  return byItem(
    await tx.salesOffer.findMany({
      where: {
        itemId: { in: itemIds },
        startsOn: { lte: date },
        createdAt: { lte: new Date(at.getTime() + 5 * 60_000) },
        AND: [
          { OR: [{ endsOn: null }, { endsOn: { gte: date } }] },
          { OR: [{ isActive: true }, { stoppedAt: { gt: at } }] },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  );
}

/** What a till or a phone keeps: running and coming offers, each with its days. */
export async function offersFrom(tx: TenantTx, date: Date): Promise<Map<string, Named[]>> {
  return byItem(
    await tx.salesOffer.findMany({
      where: { isActive: true, OR: [{ endsOn: null }, { endsOn: { gte: date } }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  );
}
