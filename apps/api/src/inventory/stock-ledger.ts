import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';

/**
 * What the stock is worth on the shelves, what the inventory account says, and how many moves
 * made them. One statement, so a document posted meanwhile shows in all of them or in none.
 */
export async function stockAndLedger(
  tx: TenantTx,
): Promise<{ total: string; ledger: string; moves: number }> {
  // The inventory lines are picked first: joined the other way round, Postgres reads
  // every line of the company's journal (1.2 s on 500,000 lines, against 0.1 s).
  const [row] = await tx.$queryRaw<{ total: string; ledger: string; moves: number }[]>`
    WITH inv AS MATERIALIZED (
      SELECT tenant_id, entry_id, debit_base - credit_base AS amount
        FROM journal_lines
       WHERE account_id = ANY (ARRAY(SELECT id FROM accounts WHERE control_kind = 'inventory'))
    )
    SELECT (SELECT COALESCE(sum(value), 0) FROM stock_balances)::text AS total,
           (SELECT COALESCE(sum(inv.amount), 0)
              FROM inv
              JOIN journal_entries e ON e.tenant_id = inv.tenant_id AND e.id = inv.entry_id
             WHERE e.status <> 'draft')::text AS ledger,
           (SELECT count(*) FROM stock_moves)::int AS moves`;
  return { total: add('0', row!.total), ledger: add('0', row!.ledger), moves: row!.moves };
}
