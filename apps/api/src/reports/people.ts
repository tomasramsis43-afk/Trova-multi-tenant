import { Prisma } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { leaveBalance } from '../hr/rules.js';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of staff and payroll. Who only reads employees sees no amount: every report with pay,
// insurance, advances or provisions needs the payroll permission, which the auditor lacks.
// Payroll figures are those of posted runs; a reversed run left the books on its own day.

const STAFF = 'hr.employees.view';
const PAY = 'payroll.runs.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Payroll months touched by the period: a month is taken whole. */
const months = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN date_trunc('month', ${from}::date)::date AND ${to}::date`;

/** Employed on the day. */
const serving = (day: Date) =>
  Prisma.sql`e.hire_date <= ${day}::date AND (e.end_date IS NULL OR e.end_date >= ${day}::date)`;

/** The slips of posted runs in the period, each with its run's branch. */
const SLIPS = (q: ReportInput) => Prisma.sql`(
  SELECT s.id, s.tenant_id, s.employee_id, r.month, r.branch_id, s.gross, s.deductions, s.net,
         s.employer_cost, s.payment_id
    FROM payroll_runs r
    JOIN payroll_slips s ON s.tenant_id = r.tenant_id AND s.run_id = r.id
   WHERE r.status = 'posted' AND ${months(q, Prisma.sql`r.month`)}
     AND ${q.inBranch(Prisma.sql`r.branch_id`)}
)`;

const headcount: ReportDef = {
  id: 'hr-headcount',
  module: 'hr',
  needs: [STAFF],
  period: 'now',
  sums: ['employees', 'fixedTerm'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT b.name_ar AS branch, e.department, e.nationality,
             count(*)::int AS employees,
             count(*) FILTER (WHERE e.contract_type = 'fixed')::int AS "fixedTerm",
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share
        FROM employees e
        JOIN branches b ON b.id = e.branch_id
       WHERE ${serving(q.today)} AND ${q.inBranch(Prisma.sql`e.branch_id`)}
       GROUP BY b.id, b.name_ar, e.department, e.nationality
       ORDER BY b.name_ar, e.department NULLS LAST, count(*) DESC, e.nationality
       LIMIT 5001`;
    return { rows };
  },
};

const movements: ReportDef = {
  id: 'hr-movements',
  module: 'hr',
  needs: [STAFF],
  period: 'range',
  personal: true,
  most: MANY,
  async run(q) {
    const moves = Prisma.sql`(
      SELECT e.hire_date AS day, 'joined' AS kind, e.id
        FROM employees e
       WHERE ${dates(q, Prisma.sql`e.hire_date`)} AND ${q.inBranch(Prisma.sql`e.branch_id`)}
      UNION ALL
      SELECT e.end_date, 'left', e.id
        FROM employees e
       WHERE ${dates(q, Prisma.sql`e.end_date`)} AND ${q.inBranch(Prisma.sql`e.branch_id`)}
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.day, 'YYYY-MM-DD') AS day, m.kind, e.id::text AS id, e.code,
             e.name_ar AS employee, b.name_ar AS branch, e.department, e.job_title AS "jobTitle",
             CASE WHEN m.kind = 'left' THEN e.end_reason::text END AS reason,
             CASE WHEN m.kind = 'left'
                  THEN round((e.end_date - e.hire_date + 1) / 365.25, 1)::text END AS years
        FROM ${moves} m
        JOIN employees e ON e.id = m.id
        JOIN branches b ON b.id = e.branch_id
       ORDER BY m.day, m.kind, e.code
       LIMIT ${MANY + 1}::int`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT count(*) FILTER (WHERE m.kind = 'joined')::int AS joined,
             count(*) FILTER (WHERE m.kind = 'left')::int AS "left"
        FROM ${moves} m`;
    return { rows, figures };
  },
};

const contracts: ReportDef = {
  id: 'hr-contracts',
  module: 'hr',
  needs: [STAFF],
  period: 'now',
  personal: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT e.id::text AS id, e.code, e.name_ar AS employee, b.name_ar AS branch, e.department,
             e.nationality, to_char(e.hire_date, 'YYYY-MM-DD') AS "hireDate",
             to_char(e.contract_end, 'YYYY-MM-DD') AS "contractEnd",
             e.contract_end - ${q.today}::date AS remaining,
             CASE WHEN e.contract_end IS NULL THEN 'no_end'
                  WHEN e.contract_end < ${q.today}::date THEN 'expired'
                  WHEN e.contract_end <= ${q.today}::date + 30 THEN 'd30'
                  WHEN e.contract_end <= ${q.today}::date + 90 THEN 'd90'
                  ELSE 'later' END AS state
        FROM employees e
        JOIN branches b ON b.id = e.branch_id
       WHERE e.contract_type = 'fixed'
         AND (e.end_date IS NULL OR e.end_date >= ${q.today}::date)
         AND ${q.inBranch(Prisma.sql`e.branch_id`)}
       ORDER BY e.contract_end, e.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

interface LeaveRow extends Row {
  id: string;
  hireDate: string;
  endDate: string | null;
  birthDate: string | null;
  annualLeaveDays: number | null;
  openingDays: string;
  openingDate: string | null;
}

const leave: ReportDef = {
  id: 'hr-leave',
  module: 'hr',
  needs: [STAFF],
  period: 'range',
  personal: true,
  most: MANY,
  sums: ['annual', 'sick', 'maternity', 'otherPaid', 'unpaid', 'taken'],
  async run(q) {
    const days = (type: Prisma.Sql) =>
      Prisma.sql`coalesce(sum(l.days) FILTER (WHERE l.type::text = ${type}), 0)::text`;
    const found = await q.tx.$queryRaw<LeaveRow[]>`
      SELECT e.id::text AS id, e.code, e.name_ar AS employee, b.name_ar AS branch, e.department,
             to_char(e.hire_date, 'YYYY-MM-DD') AS "hireDate",
             to_char(e.end_date, 'YYYY-MM-DD') AS "endDate",
             to_char(e.birth_date, 'YYYY-MM-DD') AS "birthDate",
             e.annual_leave_days AS "annualLeaveDays", e.opening_leave_days::text AS "openingDays",
             to_char(e.opening_leave_date, 'YYYY-MM-DD') AS "openingDate",
             ${days(Prisma.sql`'annual'`)} AS annual, ${days(Prisma.sql`'sick'`)} AS sick,
             ${days(Prisma.sql`'maternity'`)} AS maternity,
             ${days(Prisma.sql`'other_paid'`)} AS "otherPaid",
             ${days(Prisma.sql`'unpaid'`)} AS unpaid, coalesce(sum(l.days), 0)::text AS taken
        FROM employees e
        JOIN branches b ON b.id = e.branch_id
        LEFT JOIN employee_leaves l ON l.tenant_id = e.tenant_id AND l.employee_id = e.id
         AND ${dates(q, Prisma.sql`l.start_date`)}
       WHERE e.hire_date <= ${q.to}::date AND (e.end_date IS NULL OR e.end_date >= ${q.from}::date)
         AND ${q.inBranch(Prisma.sql`e.branch_id`)}
       GROUP BY e.id, b.name_ar
       ORDER BY e.code
       LIMIT ${MANY + 1}::int`;

    const { countryCode: country } = await q.tx.tenant.findUniqueOrThrow({
      where: { id: q.ctx.tenantId },
      select: { countryCode: true },
    });
    const annual = await q.tx.employeeLeave.findMany({
      where: { type: 'annual', employeeId: { in: found.map((e) => e.id) } },
      select: { employeeId: true, startDate: true, days: true },
    });
    const taken = new Map<string, { startDate: Date; days: string }[]>();
    for (const l of annual) {
      const list = taken.get(l.employeeId) ?? [];
      list.push({ startDate: l.startDate, days: l.days.toFixed() });
      taken.set(l.employeeId, list);
    }
    const day = (v: string | null) => (v ? toDate(v) : null);
    const rows = found.map(
      ({
        hireDate,
        endDate,
        birthDate,
        annualLeaveDays,
        openingDays,
        openingDate,
        ...row
      }): Row => {
        const end = day(endDate);
        const asOf = end && end < q.to ? end : q.to;
        const opening = day(openingDate);
        return {
          ...row,
          // The law of other countries is not known to the program.
          // Nothing is known of the days before the opening balance.
          balance:
            (country === 'SA' || country === 'EG') && !(opening && asOf < opening)
              ? leaveBalance(
                  {
                    country,
                    hireDate: toDate(hireDate),
                    birthDate: day(birthDate),
                    annualLeaveDays,
                    openingLeaveDays: openingDays,
                    openingLeaveDate: opening,
                  },
                  taken.get(row.id) ?? [],
                  asOf,
                )
              : null,
        };
      },
    );
    return { rows };
  },
};

const payrollMonths: ReportDef = {
  id: 'hr-payroll-months',
  module: 'payroll',
  needs: [PAY],
  period: 'range',
  sums: ['gross', 'deductions', 'net', 'employerCost', 'paid', 'unpaid'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(s.month, 'MM/YYYY') AS month, b.name_ar AS branch,
             count(DISTINCT s.employee_id)::int AS employees,
             round(sum(s.gross), 2)::text AS gross,
             round(sum(s.deductions), 2)::text AS deductions,
             round(sum(s.net), 2)::text AS net,
             round(sum(s.employer_cost), 2)::text AS "employerCost",
             round(coalesce(sum(s.net) FILTER (WHERE s.payment_id IS NOT NULL), 0), 2)::text AS paid,
             round(coalesce(sum(s.net) FILTER (WHERE s.payment_id IS NULL), 0), 2)::text AS unpaid
        FROM ${SLIPS(q)} s
        JOIN branches b ON b.id = s.branch_id
       GROUP BY s.month, b.id, b.name_ar
       ORDER BY s.month, b.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const PAY_SUMS = [
  'basic',
  'allowances',
  'overtime',
  'additions',
  'gross',
  'deductions',
  'net',
  'employerCost',
] as const;

const payByEmployee: ReportDef = {
  id: 'hr-pay-employees',
  module: 'payroll',
  needs: [PAY],
  period: 'range',
  personal: true,
  most: MANY,
  sums: PAY_SUMS,
  async run(q) {
    const part = (kinds: string[]) =>
      Prisma.sql`coalesce(sum(i.amount) FILTER (WHERE i.kind = ANY(${kinds}::text[])), 0)`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT e.id::text AS id, e.code, e.name_ar AS employee, b.name_ar AS branch, e.department,
             count(DISTINCT s.month)::int AS months,
             round(sum(x.basic), 2)::text AS basic,
             round(sum(x.allowances), 2)::text AS allowances,
             round(sum(x.overtime), 2)::text AS overtime,
             round(sum(x.additions), 2)::text AS additions,
             round(sum(s.gross), 2)::text AS gross,
             round(sum(s.deductions), 2)::text AS deductions,
             round(sum(s.net), 2)::text AS net,
             round(sum(s.employer_cost), 2)::text AS "employerCost"
        FROM ${SLIPS(q)} s
        CROSS JOIN LATERAL (
          SELECT ${part(['basic'])} AS basic,
                 ${part(['housing', 'transport', 'other'])} AS allowances,
                 ${part(['overtime', 'overtime_night'])} AS overtime,
                 ${part(['bonus', 'leave_cash', 'end_of_service'])} AS additions
            FROM payroll_slip_items i
           WHERE i.tenant_id = s.tenant_id AND i.slip_id = s.id
        ) x
        JOIN employees e ON e.id = s.employee_id
        JOIN branches b ON b.id = s.branch_id
       GROUP BY e.id, b.id, b.name_ar
       ORDER BY e.code, b.name_ar
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const payItems: ReportDef = {
  id: 'hr-pay-items',
  module: 'payroll',
  needs: [PAY],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.side::text AS side, i.kind, count(DISTINCT s.employee_id)::int AS employees,
             sum(i.quantity)::text AS quantity, round(sum(i.amount), 2)::text AS amount
        FROM ${SLIPS(q)} s
        JOIN payroll_slip_items i ON i.tenant_id = s.tenant_id AND i.slip_id = s.id
       GROUP BY i.side, i.kind
       ORDER BY i.side, sum(i.amount) DESC, i.kind
       LIMIT 5001`;
    return { rows };
  },
};

const insurance: ReportDef = {
  id: 'hr-insurance',
  module: 'payroll',
  needs: [PAY],
  period: 'range',
  personal: true,
  most: MANY,
  sums: ['employeeShare', 'employerShare', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(s.month, 'MM/YYYY') AS month, e.id::text AS id, e.code,
             e.name_ar AS employee, e.national_id AS "nationalId", p.insurance_scheme::text AS scheme,
             round(coalesce(sum(i.amount) FILTER (WHERE i.kind = 'insurance'), 0), 2)::text
               AS "employeeShare",
             round(coalesce(sum(i.amount) FILTER (WHERE i.kind = 'insurance_employer'), 0), 2)::text
               AS "employerShare",
             round(sum(i.amount), 2)::text AS total
        FROM ${SLIPS(q)} s
        JOIN payroll_slip_items i ON i.tenant_id = s.tenant_id AND i.slip_id = s.id
         AND i.kind = ANY(ARRAY['insurance', 'insurance_employer'])
        JOIN employees e ON e.id = s.employee_id
        LEFT JOIN employee_pay p ON p.tenant_id = e.tenant_id AND p.employee_id = e.id
       GROUP BY s.month, e.id, p.insurance_scheme
       ORDER BY s.month, e.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const loans: ReportDef = {
  id: 'hr-loans',
  module: 'payroll',
  needs: [PAY],
  period: 'now',
  personal: true,
  most: MANY,
  sums: ['amount', 'fromPayroll', 'inCash', 'remaining'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH taken AS (
        SELECT i.loan_id, sum(i.amount) AS amount
          FROM payroll_slip_items i
          JOIN payroll_slips s ON s.tenant_id = i.tenant_id AND s.id = i.slip_id
          JOIN payroll_runs r ON r.tenant_id = s.tenant_id AND r.id = s.run_id
         WHERE i.loan_id IS NOT NULL AND r.status = 'posted'
         GROUP BY i.loan_id
      ), returned AS (
        SELECT loan_id, sum(amount) AS amount FROM employee_loan_repayments
         WHERE reversal_entry_id IS NULL GROUP BY loan_id
      )
      SELECT e.id::text AS id, e.code, e.name_ar AS employee, to_char(l.date, 'YYYY-MM-DD') AS day,
             round(l.amount, 2)::text AS amount, round(l.installment, 2)::text AS installment,
             to_char(l.start_month, 'MM/YYYY') AS "startMonth",
             round(coalesce(t.amount, 0), 2)::text AS "fromPayroll",
             round(coalesce(c.amount, 0), 2)::text AS "inCash",
             round(l.amount - coalesce(t.amount, 0) - coalesce(c.amount, 0), 2)::text AS remaining
        FROM employee_loans l
        JOIN employees e ON e.id = l.employee_id
        LEFT JOIN taken t ON t.loan_id = l.id
        LEFT JOIN returned c ON c.loan_id = l.id
       WHERE l.reversal_entry_id IS NULL AND ${q.inBranch(Prisma.sql`e.branch_id`)}
         AND l.amount > coalesce(t.amount, 0) + coalesce(c.amount, 0)
       ORDER BY e.code, l.date, l.id
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const endOfServiceProvision: ReportDef = {
  id: 'hr-eos-provision',
  module: 'payroll',
  needs: [PAY],
  period: 'range',
  personal: true,
  most: MANY,
  sums: ['opening', 'added', 'released', 'closing'],
  async run(q) {
    const total = (where: Prisma.Sql) =>
      Prisma.sql`coalesce(sum(p.amount) FILTER (WHERE ${where}), 0)`;
    const inPeriod = dates(q, Prisma.sql`r.date`);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT e.id::text AS id, e.code, e.name_ar AS employee,
             to_char(e.hire_date, 'YYYY-MM-DD') AS "hireDate",
             round(${total(Prisma.sql`r.date < ${q.from}::date`)}, 2)::text AS opening,
             round(${total(Prisma.sql`${inPeriod} AND p.amount > 0`)}, 2)::text AS added,
             round(-${total(Prisma.sql`${inPeriod} AND p.amount < 0`)}, 2)::text AS released,
             round(sum(p.amount), 2)::text AS closing
        FROM payroll_runs r
        JOIN payroll_provisions p ON p.tenant_id = r.tenant_id AND p.run_id = r.id
        JOIN employees e ON e.id = p.employee_id
       WHERE r.status = 'posted' AND r.date <= ${q.to}::date
         AND ${q.inBranch(Prisma.sql`e.branch_id`)}
       GROUP BY e.id
      HAVING sum(p.amount) <> 0 OR count(*) FILTER (WHERE ${inPeriod}) > 0
       ORDER BY e.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

export const PEOPLE_REPORTS: readonly ReportDef[] = [
  headcount,
  movements,
  contracts,
  leave,
  payrollMonths,
  payByEmployee,
  payItems,
  insurance,
  loans,
  endOfServiceProvision,
];
