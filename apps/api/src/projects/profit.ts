import type { Prisma, TenantTx } from '@trova/db';
import { add, sub } from '@trova/money';
import { projectFinance } from './projects.service.js';

/**
 * Revenue, cost and profit of each project in `scope`, and of all together. A project with no
 * movement in the range is listed only while it is active.
 */
export async function projectProfit(
  tx: TenantTx,
  scope: Prisma.ProjectWhereInput,
  range: { from?: string; to?: string },
) {
  const projects = await tx.project.findMany({
    where: scope,
    select: { id: true, code: true, name: true, status: true, costCenterId: true },
    orderBy: { code: 'asc' },
  });
  const finance = await projectFinance(
    tx,
    projects.map((p) => p.costCenterId),
    range,
  );
  const rows = projects.flatMap(({ costCenterId, ...p }) => {
    const { revenue, cost, profit, accounts } = finance.get(costCenterId)!;
    return accounts.length || p.status === 'active' ? [{ ...p, revenue, cost, profit }] : [];
  });
  const revenue = add('0', ...rows.map((r) => r.revenue));
  const cost = add('0', ...rows.map((r) => r.cost));
  return { rows, totals: { revenue, cost, profit: sub(revenue, cost) } };
}
