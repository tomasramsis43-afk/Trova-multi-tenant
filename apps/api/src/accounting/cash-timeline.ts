import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { monthEnd } from '../hr/rules.js';
import { INVOICE_OPEN } from '../sales/invoice-overview.js';
import { MONEY_ACCOUNT } from './cash-reports.js';
import { dueDate, MAX_STEPS, type Frequency } from '../recurring/schedule.js';
import { addDays, addMonths, fmt, toDate } from './dates.js';

const DAYS_BACK = 14;
const DAYS_AHEAD = 30;
const OVERDUE_SHOWN = 5;
/** An estimate copies a payroll no older than this many months before the one expected. */
const ESTIMATE_LOOKBACK = 2;

export type CashKind =
  | 'opening'
  | 'receipt'
  | 'payment'
  | 'pos'
  | 'expense'
  | 'payroll'
  | 'other'
  | 'sales_due'
  | 'purchase_due'
  | 'payroll_due'
  | 'recurring_due'
  | 'cheque_in'
  | 'cheque_out';

export interface CashEvent {
  key: string;
  date: string;
  kind: CashKind;
  party: string | null;
  number: string | null;
  memo: string | null;
  count: number;
  amount: string;
  sourceId: string | null;
  estimated: boolean;
  overdue: boolean;
}

/** Money events of one day, kind and direction; `top` is the largest of them. */
interface Group {
  date: Date;
  kind: CashKind;
  count: number;
  /** Signed and exact, base currency. */
  v: string;
  top: string;
  overdue?: boolean;
  estimated?: boolean;
}

interface Named {
  id: string;
  party: string | null;
  number: string | null;
  memo: string | null;
}

/** Entries that changed the money held, each at its net: a transfer nets to nothing. */
function moved(from: Date, to: Date) {
  return Prisma.sql`
    SELECT e.id, e.date, e.source_type, e.source_id, e.purpose, e.reversal_of_id,
           sum(l.debit_base - l.credit_base) AS v
      FROM journal_entries e
      JOIN journal_lines l ON l.entry_id = e.id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date BETWEEN ${from}::date AND ${to}::date AND ${MONEY_ACCOUNT}
     GROUP BY e.id
    HAVING sum(l.debit_base - l.credit_base) <> 0`;
}

/**
 * A reversal keeps the kind of what it undoes. A till's receipts are ordinary receipts that
 * carry the same "POS ..." mark as the invoice they pay.
 */
async function entryGroups(tx: TenantTx, from: Date, to: Date): Promise<Group[]> {
  return tx.$queryRaw<Group[]>`
    WITH moved AS (${moved(from, to)}),
    kinded AS (
      SELECT m.id, m.date, m.v,
             CASE
               WHEN m.purpose = 'opening' OR o.purpose = 'opening' THEN 'opening'
               WHEN EXISTS (SELECT 1 FROM expense_vouchers x
                             WHERE x.entry_id = coalesce(m.reversal_of_id, m.id)) THEN 'expense'
               WHEN coalesce(o.source_type, m.source_type) LIKE 'pos.%' THEN 'pos'
               WHEN r.reference LIKE 'POS %' AND EXISTS (
                      SELECT 1 FROM sales_receipt_allocations al
                        JOIN sales_invoices i ON i.id = al.invoice_id
                       WHERE al.receipt_id = r.id AND i.memo = r.reference) THEN 'pos'
               WHEN m.source_type IN ('sales.receipt', 'sales.receipt_reversal',
                                      'sales.refund', 'sales.refund_reversal')
                    OR (m.source_type = 'cheques.clear' AND m.v > 0) THEN 'receipt'
               WHEN m.source_type IN ('purchases.payment', 'purchases.payment_reversal',
                                      'purchases.refund', 'purchases.refund_reversal',
                                      'cheques.clear')
                 THEN 'payment'
               WHEN coalesce(o.source_type, m.source_type) LIKE 'payroll.%' THEN 'payroll'
               ELSE 'other'
             END AS kind
        FROM moved m
        LEFT JOIN journal_entries o ON o.id = m.reversal_of_id
        LEFT JOIN sales_receipts r ON r.id =
             CASE WHEN m.source_type IN ('sales.receipt', 'sales.receipt_reversal')
                  THEN m.source_id::uuid END
    )
    SELECT date, kind, count(*)::int AS count, sum(v)::text AS v,
           (array_agg(id ORDER BY abs(v) DESC, id))[1] AS top
      FROM kinded
     GROUP BY date, kind, (v > 0)
     ORDER BY date, kind, (v > 0)`;
}

/** Who, which document and what note, for the entries that stand alone or lead a group. */
async function entryNames(tx: TenantTx, ids: string[]): Promise<Named[]> {
  if (ids.length === 0) return [];
  return tx.$queryRaw<Named[]>`
    SELECT e.id,
           coalesce(
             (SELECT coalesce(c.name_ar, s.name_ar)
                FROM journal_lines l
                JOIN accounts a ON a.id = l.account_id AND a.control_kind IN ('ar', 'ap')
                LEFT JOIN customers c ON l.party_type = 'customer' AND c.id = l.party_id
                LEFT JOIN suppliers s ON l.party_type = 'supplier' AND s.id = l.party_id
               WHERE l.entry_id = e.id AND l.party_id IS NOT NULL
               ORDER BY l.line_no LIMIT 1),
             (SELECT coalesce(c.name_ar, s.name_ar)
                FROM cheques q
                LEFT JOIN sales_receipts qr ON qr.id = q.receipt_id
                LEFT JOIN customers c ON c.id = qr.customer_id
                LEFT JOIN supplier_payments qp ON qp.id = q.payment_id
                LEFT JOIN suppliers s ON s.id = qp.supplier_id
               WHERE q.clear_entry_id = e.id),
             (SELECT x.payee FROM expense_vouchers x
               WHERE x.entry_id = coalesce(e.reversal_of_id, e.id))) AS party,
           coalesce(r.number, p.number, e.number) AS number,
           e.memo
      FROM journal_entries e
      LEFT JOIN sales_receipts r ON r.id =
           CASE WHEN e.source_type IN ('sales.receipt', 'sales.receipt_reversal')
                THEN e.source_id::uuid END
      LEFT JOIN supplier_payments p ON p.id =
           CASE WHEN e.source_type IN ('purchases.payment', 'purchases.payment_reversal')
                THEN e.source_id::uuid END
     WHERE e.id = ANY (${ids}::uuid[])`;
}

/**
 * A pending cheque's money that is set against no invoice is still to come as the cheque itself,
 * so it is taken off what the same party has due, oldest first.
 */
function lessPendingCheques(party: 'customer' | 'supplier', open: Prisma.Sql) {
  const c = party === 'customer';
  const doc = Prisma.raw(c ? 'receipt_id' : 'payment_id');
  return Prisma.sql`
    SELECT o.id, o.number, o.memo, o.due_date, o.party_id,
           greatest(0, o.v - greatest(0, coalesce(k.v, 0) - coalesce(
             sum(greatest(o.v, 0)) OVER (PARTITION BY o.party_id ORDER BY o.due_date, o.id
                                         ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))) AS v
      FROM (${open}) o
      LEFT JOIN (
        SELECT d.${Prisma.raw(c ? 'customer_id' : 'supplier_id')} AS party_id,
               sum(d.amount - coalesce(
                 (SELECT sum(a.amount) FROM ${Prisma.raw(c ? 'sales_receipt_allocations' : 'supplier_payment_allocations')} a
                   WHERE a.${doc} = d.id), 0)) AS v
          FROM cheques q
          JOIN ${Prisma.raw(c ? 'sales_receipts' : 'supplier_payments')} d ON d.id = q.${doc}
         WHERE q.cleared_date IS NULL AND d.currency IS NULL
           AND NOT EXISTS (SELECT 1 FROM ${Prisma.raw(c ? 'sales_receipt_reversals' : 'supplier_payment_reversals')} r
                            WHERE r.${doc} = d.id)
         GROUP BY 1) k ON k.party_id = o.party_id`;
}

/** Posted sales invoices due by `to` with something left: the rule of the receipts screen. */
function openSales(to: Date) {
  return lessPendingCheques(
    'customer',
    Prisma.sql`
    SELECT i.id, i.number, i.memo, i.due_date, i.customer_id AS party_id,
           ${INVOICE_OPEN} AS v
      FROM sales_invoices i
     WHERE i.status = 'posted' AND i.due_date <= ${to}::date`,
  );
}

/** The same for purchases: total, less returns, less payments that were not reversed. */
function openPurchases(to: Date) {
  return lessPendingCheques(
    'supplier',
    Prisma.sql`
    SELECT i.id, i.number, i.memo, i.due_date, i.supplier_id AS party_id,
           i.total
           - coalesce((SELECT sum(coalesce(r.settled_base, r.total)) FROM purchase_returns r
                        WHERE r.invoice_id = i.id AND r.status = 'posted'), 0)
           - coalesce((SELECT sum(a.amount) FROM supplier_payment_allocations a
                        WHERE a.invoice_id = i.id
                          AND NOT EXISTS (SELECT 1 FROM supplier_payment_reversals v
                                           WHERE v.payment_id = a.payment_id)), 0) AS v
      FROM purchase_invoices i
     WHERE i.status = 'posted' AND i.due_date <= ${to}::date`,
  );
}

/** Customers: what is due in the window, and apart from it what is already late. */
async function salesDue(tx: TenantTx, date: Date, to: Date) {
  const groups = await tx.$queryRaw<Group[]>`
    WITH open AS (${openSales(to)})
    SELECT due_date AS date, 'sales_due' AS kind, count(*)::int AS count, sum(v)::text AS v,
           (array_agg(id ORDER BY v DESC, id))[1] AS top
      FROM open WHERE v > 0 AND due_date >= ${date}::date
     GROUP BY due_date`;
  const late = await tx.$queryRaw<
    {
      id: string;
      number: string;
      party: string;
      v: string;
      due_date: Date;
      count: number;
      total: string;
    }[]
  >`
    WITH open AS (${openSales(to)})
    SELECT o.id, o.number, c.name_ar AS party, o.v::text AS v, o.due_date,
           (count(*) OVER ())::int AS count, (sum(o.v) OVER ())::text AS total
      FROM open o JOIN customers c ON c.id = o.party_id
     WHERE o.v > 0 AND o.due_date < ${date}::date
     ORDER BY o.v DESC, o.due_date, o.id
     LIMIT ${OVERDUE_SHOWN}`;
  const names = groups.length
    ? await tx.$queryRaw<Named[]>`
        SELECT i.id, c.name_ar AS party, i.number, i.memo
          FROM sales_invoices i JOIN customers c ON c.id = i.customer_id
         WHERE i.id = ANY (${groups.map((g) => g.top)}::uuid[])`
    : [];
  return { groups, names, late };
}

/** Suppliers: late bills have to be paid, so they are expected today. */
async function purchaseDue(tx: TenantTx, date: Date, to: Date) {
  const groups = await tx.$queryRaw<Group[]>`
    WITH open AS (${openPurchases(to)})
    SELECT greatest(due_date, ${date}::date) AS date, 'purchase_due' AS kind,
           (due_date < ${date}::date) AS overdue, count(*)::int AS count, (-sum(v))::text AS v,
           (array_agg(id ORDER BY v DESC, id))[1] AS top
      FROM open WHERE v > 0
     GROUP BY 1, 3`;
  const names = groups.length
    ? await tx.$queryRaw<Named[]>`
        SELECT i.id, s.name_ar AS party, i.number, i.memo
          FROM purchase_invoices i JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.id = ANY (${groups.map((g) => g.top)}::uuid[])`
    : [];
  return { groups, names };
}

/**
 * Cheques the bank has not paid yet, on their due date (today once late). Their invoices are
 * already closed by the receipt or payment, so nothing is counted twice.
 */
async function chequesDue(tx: TenantTx, date: Date, to: Date, side: 'in' | 'out') {
  const list =
    side === 'in'
      ? await tx.$queryRaw<(Named & { due_date: Date; v: string })[]>`
          SELECT d.id, t.name_ar AS party, c.number, c.bank_name AS memo, c.due_date,
                 d.amount::text AS v
            FROM cheques c JOIN sales_receipts d ON d.id = c.receipt_id
            JOIN customers t ON t.id = d.customer_id
           WHERE c.cleared_date IS NULL AND c.due_date <= ${to}::date
             AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = d.id)
           ORDER BY d.amount DESC`
      : await tx.$queryRaw<(Named & { due_date: Date; v: string })[]>`
          SELECT d.id, t.name_ar AS party, c.number, c.bank_name AS memo, c.due_date,
                 (-d.amount)::text AS v
            FROM cheques c JOIN supplier_payments d ON d.id = c.payment_id
            JOIN suppliers t ON t.id = d.supplier_id
           WHERE c.cleared_date IS NULL AND c.due_date <= ${to}::date
             AND NOT EXISTS (SELECT 1 FROM supplier_payment_reversals v WHERE v.payment_id = d.id)
           ORDER BY d.amount DESC`;
  const groups = new Map<string, Group>();
  for (const c of list) {
    const overdue = c.due_date < date;
    const day = overdue ? date : c.due_date;
    const key = `${fmt(day)}:${overdue}`;
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      g.v = add(g.v, c.v);
    } else {
      groups.set(key, {
        date: day,
        kind: side === 'in' ? 'cheque_in' : 'cheque_out',
        count: 1,
        v: c.v,
        top: c.id,
        overdue,
      });
    }
  }
  return { groups: [...groups.values()], names: list };
}

/** Salaries of posted monthly payrolls not paid yet, as the payroll payment screen counts them. */
async function payrollDue(tx: TenantTx, date: Date, to: Date) {
  const groups = await tx.$queryRaw<Group[]>`
    WITH owed AS (
      SELECT p.id, p.date, sum(s.net) AS v
        FROM payroll_runs p
        JOIN payroll_slips s ON s.run_id = p.id AND s.payment_id IS NULL AND s.net > 0
       WHERE p.status = 'posted' AND p.kind = 'monthly' AND p.date <= ${to}::date
       GROUP BY p.id
    )
    SELECT greatest(date, ${date}::date) AS date, 'payroll_due' AS kind,
           (date < ${date}::date) AS overdue, count(*)::int AS count, (-sum(v))::text AS v,
           (array_agg(id ORDER BY v DESC, id))[1] AS top
      FROM owed
     GROUP BY 1, 3`;
  const runs = groups.length
    ? await tx.payrollRun.findMany({
        where: { id: { in: groups.map((g) => g.top) } },
        select: { id: true, number: true },
      })
    : [];
  return { groups, names: runs.map((r) => ({ ...r, party: null, memo: null })) };
}

/**
 * A branch with no monthly payroll yet for this month or the next (a draft counts as one) is
 * expected to pay what its last posted one did, at the end of that month.
 */
async function payrollEstimates(tx: TenantTx, date: Date, to: Date): Promise<Group[]> {
  const current = addMonths(date, 0);
  const expected = [current, addMonths(current, 1)].filter((m) => {
    const end = monthEnd(m);
    return end >= date && end <= to;
  });
  if (expected.length === 0) return [];
  const runs = await tx.payrollRun.findMany({
    where: {
      kind: 'monthly',
      status: { not: 'reversed' },
      month: { gte: addMonths(current, -ESTIMATE_LOOKBACK), lte: addMonths(current, 1) },
    },
    select: { id: true, branchId: true, month: true, status: true },
  });
  const nets = await tx.payrollSlip.groupBy({
    by: ['runId'],
    where: { runId: { in: runs.filter((r) => r.status === 'posted').map((r) => r.id) } },
    _sum: { net: true },
  });
  const netOf = new Map(nets.map((n) => [n.runId, n._sum.net?.toFixed() ?? '0']));
  const branches = [...new Set(runs.map((r) => r.branchId))];
  return expected.flatMap((month) => {
    let count = 0;
    let total = '0';
    for (const branchId of branches) {
      const mine = runs.filter((r) => r.branchId === branchId);
      if (mine.some((r) => r.month.getTime() === month.getTime())) continue;
      const since = addMonths(month, -ESTIMATE_LOOKBACK);
      const before = mine.filter(
        (r) => r.status === 'posted' && r.month < month && r.month >= since,
      );
      if (before.length === 0) continue;
      const last = Math.max(...before.map((r) => r.month.getTime()));
      // A month may have a second run for people added after the first.
      const net = add(
        '0',
        ...before.filter((r) => r.month.getTime() === last).map((r) => netOf.get(r.id) ?? '0'),
      );
      if (compare(net, '0') <= 0) continue;
      count += 1;
      total = add(total, net);
    }
    return count
      ? [
          {
            date: monthEnd(month),
            kind: 'payroll_due' as const,
            count,
            v: sub('0', total),
            top: '',
            estimated: true,
          },
        ]
      : [];
  });
}

/**
 * Expense vouchers still to come from recurring templates: those waiting to be confirmed, and
 * the dates of the running templates up to `to`. Nothing is paid until a person confirms.
 */
async function recurringDue(tx: TenantTx, date: Date, to: Date) {
  const templates = await tx.recurringTemplate.findMany({
    where: { kind: 'expense' },
    select: {
      id: true,
      name: true,
      party: true,
      amount: true,
      frequency: true,
      startDate: true,
      endDate: true,
      nextIndex: true,
      nextDue: true,
      paused: true,
      occurrences: { where: { status: 'pending' }, select: { dueDate: true } },
    },
  });
  const days = new Map<string, Group & { largest: string }>();
  for (const t of templates) {
    const dates = t.occurrences.map((o) => o.dueDate);
    if (!t.paused && t.nextDue) {
      for (let k = t.nextIndex; k < t.nextIndex + MAX_STEPS; k += 1) {
        const d = toDate(dueDate(fmt(t.startDate), t.frequency as Frequency, k));
        if (d > to || (t.endDate && d > t.endDate)) break;
        dates.push(d);
      }
    }
    const amount = t.amount.toFixed();
    for (const d of dates) {
      if (d > to) continue;
      const overdue = d < date;
      const day = overdue ? date : d;
      const key = `${fmt(day)}:${overdue}`;
      const g = days.get(key);
      if (!g) {
        days.set(key, {
          date: day,
          kind: 'recurring_due',
          count: 1,
          v: sub('0', amount),
          top: t.id,
          largest: amount,
          overdue,
          estimated: true,
        });
        continue;
      }
      g.count += 1;
      g.v = sub(g.v, amount);
      if (compare(amount, g.largest) > 0) {
        g.top = t.id;
        g.largest = amount;
      }
    }
  }
  return {
    groups: [...days.values()],
    names: templates.map((t) => ({ id: t.id, party: t.party, number: null, memo: t.name })),
  };
}

function event(g: Group, names: Map<string, Named>, amount: string): CashEvent {
  const date = fmt(g.date);
  const top = names.get(g.top);
  const one = g.count === 1;
  const estimated = g.estimated ?? false;
  const overdue = g.overdue ?? false;
  const direction = compare(g.v, '0') > 0 ? 'in' : 'out';
  return {
    key: [date, g.kind, direction, overdue && 'late', estimated && 'estimated']
      .filter(Boolean)
      .join(':'),
    date,
    kind: g.kind,
    party: top?.party ?? null,
    number: one ? (top?.number ?? null) : null,
    memo: one ? (top?.memo ?? null) : null,
    count: g.count,
    amount,
    sourceId: one && !estimated ? g.top : null,
    estimated,
    overdue,
  };
}

/**
 * The money of the last two weeks and what is expected over the next month. `balance` is the
 * same sum as the home summary's cash, and `opening` plus the past amounts is exactly it.
 */
export async function cashTimeline(tx: TenantTx, tenantId: string, date: Date) {
  const { baseCurrency: currency, cashSafeLimit } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true, cashSafeLimit: true },
  });
  const r = (v: string) => roundToCurrency(v, currency);
  const from = addDays(date, -DAYS_BACK);
  const to = addDays(date, DAYS_AHEAD);
  const on = new Set(
    (await tx.tenantModule.findMany({ select: { moduleKey: true } })).map((m) => m.moduleKey),
  );

  const [o] = await tx.$queryRaw<{ v: string }[]>`
    SELECT coalesce(sum(l.debit_base - l.credit_base), 0)::text AS v
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date < ${from}::date AND ${MONEY_ACCOUNT}`;
  const entries = await entryGroups(tx, from, to);
  const names = new Map(
    (
      await entryNames(
        tx,
        entries.map((g) => g.top),
      )
    ).map((n) => [n.id, n]),
  );

  // Rounding the running balance, not each group, keeps the past adding up to the last coin.
  let running = o!.v;
  const past: CashEvent[] = [];
  const upcoming: CashEvent[] = [];
  for (const g of entries) {
    if (g.date > date) {
      upcoming.push(event(g, names, r(g.v)));
      continue;
    }
    const next = add(running, g.v);
    past.push(event(g, names, r(sub(r(next), r(running)))));
    running = next;
  }

  const expected: { groups: Group[]; names: Named[] }[] = [];
  let late: Awaited<ReturnType<typeof salesDue>>['late'] = [];
  if (on.has('sales')) {
    const sales = await salesDue(tx, date, to);
    expected.push(sales);
    late = sales.late;
  }
  expected.push(await recurringDue(tx, date, to));
  if (on.has('sales')) expected.push(await chequesDue(tx, date, to, 'in'));
  if (on.has('purchases')) expected.push(await chequesDue(tx, date, to, 'out'));
  if (on.has('purchases')) expected.push(await purchaseDue(tx, date, to));
  if (on.has('payroll')) {
    expected.push(await payrollDue(tx, date, to));
    expected.push({ groups: await payrollEstimates(tx, date, to), names: [] });
  }
  for (const { groups, names: found } of expected) {
    const byId = new Map(found.map((n) => [n.id, n]));
    for (const g of groups) {
      if (!isZero(g.v)) upcoming.push(event(g, byId, r(g.v)));
    }
  }
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));

  return {
    currency,
    date: fmt(date),
    from: fmt(from),
    to: fmt(to),
    opening: r(o!.v),
    balance: r(running),
    safeLimit: cashSafeLimit ? r(cashSafeLimit.toFixed()) : null,
    past,
    upcoming,
    overdue: {
      count: late[0]?.count ?? 0,
      total: r(late[0]?.total ?? '0'),
      items: late.map((x) => ({
        id: x.id,
        number: x.number,
        party: x.party,
        amount: r(x.v),
        dueDate: fmt(x.due_date),
      })),
    },
  };
}
