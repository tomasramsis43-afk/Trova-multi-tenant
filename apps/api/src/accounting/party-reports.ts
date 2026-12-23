import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';

export type Party = 'customer' | 'supplier';

/** Upper bound of each age bucket in days; the last takes everything older. */
const BUCKETS = [30, 60, 90];

export interface AgingRow {
  partyId: string;
  code: string;
  name: string;
  /** What is owed; below zero is an advance or a credit. */
  balance: string;
  /** 0-30, 31-60, 61-90 and over 90 days. Empty when nothing is owed. */
  buckets: string[];
}

export async function partyExists(tx: TenantTx, party: Party, id: string): Promise<boolean> {
  const where = { id };
  const found =
    party === 'customer' ? await tx.customer.count({ where }) : await tx.supplier.count({ where });
  return found > 0;
}

export async function partyList(tx: TenantTx, party: Party) {
  const args = {
    select: { id: true, code: true, nameAr: true },
    orderBy: { code: 'asc' as const },
  };
  return party === 'customer' ? tx.customer.findMany(args) : tx.supplier.findMany(args);
}

/** A customer owes by debits, a supplier is owed by credits. */
const signOf = (party: Party) => (party === 'customer' ? 1 : -1);
/** Only the debt itself: goods received and not yet billed also name the supplier. */
const controlOf = (party: Party) => (party === 'customer' ? 'ar' : 'ap');

export async function statement(
  tx: TenantTx,
  party: Party,
  partyId: string,
  from: Date,
  to: Date,
  currency: string,
) {
  const sign = signOf(party);
  const control = controlOf(party);
  const r = (v: string) => roundToCurrency(v, currency);
  const before = await tx.$queryRaw<{ v: string }[]>`
    SELECT COALESCE(sum(l.debit_base - l.credit_base) * ${sign}::int, 0)::text AS v
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id AND a.control_kind = ${control}
     WHERE l.party_type = ${party} AND l.party_id = ${partyId}::uuid
       AND e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date < ${from}::date`;
  const rows = await tx.$queryRaw<
    { date: Date; number: string; memo: string | null; description: string | null; v: string }[]
  >`
    SELECT e.date, e.number, e.memo, l.description,
           ((l.debit_base - l.credit_base) * ${sign}::int)::text AS v
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id AND a.control_kind = ${control}
     WHERE l.party_type = ${party} AND l.party_id = ${partyId}::uuid
       AND e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date BETWEEN ${from}::date AND ${to}::date
     ORDER BY e.date, e.number, l.line_no`;
  let running = before[0]!.v;
  const lines = rows.map((x) => {
    running = add(running, x.v);
    const up = compare(x.v, '0') >= 0;
    return {
      date: x.date.toISOString().slice(0, 10),
      number: x.number,
      description: x.description ?? x.memo,
      charge: r(up ? x.v : '0'),
      payment: r(up ? '0' : sub('0', x.v)),
      balance: r(running),
    };
  });
  return { opening: r(before[0]!.v), lines, closing: r(running) };
}

/**
 * Debt aging from the ledger, so opening balances and journals count too: each party's
 * payments and credits settle their oldest charges first, and what is left is aged by the
 * date of its document.
 */
export async function aging(tx: TenantTx, party: Party, asOf: Date, currency: string) {
  const sign = signOf(party);
  // A payment that bounced, or an entry that was reversed, is as if it never happened:
  // left in, it would settle an old debt and bring it back as a new one.
  const control = controlOf(party);
  const rows = await tx.$queryRaw<{ party_id: string; date: Date; v: string }[]>`
    SELECT l.party_id, e.date, (sum(l.debit_base - l.credit_base) * ${sign}::int)::text AS v
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id AND a.control_kind = ${control}
     WHERE l.party_type = ${party} AND e.status IN ('posted', 'reversed')
       AND e.source_type <> 'year_close' AND e.date <= ${asOf}::date
       AND NOT EXISTS (
         SELECT 1 FROM journal_entries x
          WHERE x.status IN ('posted', 'reversed') AND x.date <= ${asOf}::date
            AND (
              x.reversal_of_id = e.id OR x.id = e.reversal_of_id
              OR (x.source_id = e.source_id
                  AND e.source_type IN ('sales.receipt', 'purchases.payment')
                  AND x.source_type = e.source_type || '_reversal')
              OR (x.source_id = e.source_id
                  AND e.source_type IN ('sales.receipt_reversal', 'purchases.payment_reversal')
                  AND x.source_type || '_reversal' = e.source_type)
            ))
     GROUP BY l.party_id, e.date
     ORDER BY l.party_id, e.date`;
  const byParty = new Map<string, { date: Date; v: string }[]>();
  for (const row of rows) {
    const list = byParty.get(row.party_id);
    if (list) list.push(row);
    else byParty.set(row.party_id, [row]);
  }
  const names = new Map((await partyList(tx, party)).map((p) => [p.id, p]));
  const r = (v: string) => roundToCurrency(v, currency);
  const totals = BUCKETS.map(() => '0').concat('0');
  let total = '0';
  const out: AgingRow[] = [];
  for (const [partyId, moves] of byParty) {
    let credit = sub('0', add('0', ...moves.filter((m) => compare(m.v, '0') < 0).map((m) => m.v)));
    const buckets = totals.map(() => '0');
    let balance = sub('0', credit);
    for (const m of moves) {
      if (compare(m.v, '0') <= 0) continue;
      balance = add(balance, m.v);
      const used = compare(credit, m.v) < 0 ? credit : m.v;
      credit = sub(credit, used);
      const left = sub(m.v, used);
      const days = Math.round((asOf.getTime() - m.date.getTime()) / 86_400_000);
      const at = BUCKETS.findIndex((max) => days <= max);
      const i = at === -1 ? BUCKETS.length : at;
      buckets[i] = add(buckets[i]!, left);
    }
    if (compare(balance, '0') === 0) continue;
    total = add(total, balance);
    buckets.forEach((b, i) => (totals[i] = add(totals[i]!, b)));
    const who = names.get(partyId);
    out.push({
      partyId,
      code: who?.code ?? '',
      name: who?.nameAr ?? '',
      balance: r(balance),
      buckets: buckets.map(r),
    });
  }
  out.sort((a, b) => a.code.localeCompare(b.code));
  return { rows: out, totals: totals.map(r), total: r(total) };
}
