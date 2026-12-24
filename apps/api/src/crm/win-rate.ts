import type { Prisma, TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { loginName } from '../auth/staff.js';

interface Group {
  won: number;
  lost: number;
  wonValue: string;
  lostValue: string;
}

const empty = (): Group => ({ won: 0, lost: 0, wonValue: '0', lostValue: '0' });
/** Won out of closed, in percent with one decimal; null when nothing was closed. */
const withRate = (g: Group) => ({
  ...g,
  rate: g.won + g.lost ? Math.round((g.won * 1000) / (g.won + g.lost)) / 10 : null,
});

/** Opportunities closed between two days of the company's calendar, both included. */
export async function winRate(
  tx: TenantTx,
  tenantId: string,
  scope: Prisma.CrmLeadWhereInput,
  from: string,
  to: string,
) {
  const { timezone } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  const [span] = await tx.$queryRaw<{ start: Date; end: Date }[]>`
    SELECT ${from}::date::timestamp AT TIME ZONE ${timezone} AS start,
           (${to}::date + 1)::timestamp AT TIME ZONE ${timezone} AS end`;
  const rows = await tx.crmLead.groupBy({
    by: ['ownerId', 'source', 'status'],
    where: {
      AND: [scope],
      status: { in: ['won', 'lost'] },
      closedAt: { gte: span!.start, lt: span!.end },
    },
    _count: true,
    _sum: { expectedValue: true },
  });
  const total = empty();
  const owners = new Map<string | null, Group>();
  const sources = new Map<string | null, Group>();
  const at = (map: Map<string | null, Group>, key: string | null) => {
    const g = map.get(key) ?? empty();
    map.set(key, g);
    return g;
  };
  for (const r of rows) {
    const status = r.status === 'won' ? 'won' : 'lost';
    for (const g of [total, at(owners, r.ownerId), at(sources, r.source)]) {
      g[status] += r._count;
      g[`${status}Value`] = add(g[`${status}Value`], r._sum.expectedValue?.toFixed() ?? '0');
    }
  }
  const users = new Map(
    (
      await tx.user.findMany({
        where: { id: { in: [...owners.keys()].filter((k): k is string => k !== null) } },
        select: { id: true, email: true },
      })
    ).map((u) => [u.id, loginName(u.email)]),
  );
  return {
    total: withRate(total),
    owners: [...owners].map(([ownerId, g]) => ({
      ownerId,
      email: ownerId ? (users.get(ownerId) ?? null) : null,
      ...withRate(g),
    })),
    sources: [...sources].map(([source, g]) => ({ source, ...withRate(g) })),
  };
}
