import { Prisma } from '@trova/db';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of schools and training centers. Fees are tax inclusive, as they are agreed. Money of an
// instalment is counted as the fees screens count it (school/fees.service.ts).

const SEES = 'school.reports.view';
const STUDENTS = 'school.students.view';
const NAMES = 'sales.customers.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/**
 * Each instalment with what its invoice less credit notes comes to, what receipts put in and what
 * is still owed. An invoice credited in full counts as none, so the instalment is owed again,
 * except for a student who has left: there the credit note forgave it. Money paid beyond what
 * the invoice still comes to is the customer's credit, not collection of the fee.
 */
const FEES = (q: ReportInput) => Prisma.sql`(
  SELECT e.id AS enrollment_id, e.group_id, e.student_id, e.customer_id, x.due_date,
         b.id IS NOT NULL AS billed, coalesce(b.total, 0) AS invoiced,
         least(coalesce(p.paid, 0), coalesce(b.total, 0)) AS paid,
         greatest(coalesce(p.paid, 0) - coalesce(b.total, 0), 0) AS credit,
         CASE WHEN b.id IS NOT NULL THEN b.open
              WHEN x.invoice_id IS NOT NULL AND e.status = 'withdrawn' THEN 0
              ELSE x.amount END AS open
    FROM installments x
    JOIN sc_enrollments e ON e.tenant_id = x.tenant_id AND e.id = x.source_id
    LEFT JOIN ${BILLS} b ON b.id = x.invoice_id AND b.total > 0
    LEFT JOIN LATERAL (
      SELECT sum(a.amount) AS paid
        FROM sales_receipt_allocations a
       WHERE a.tenant_id = x.tenant_id AND a.invoice_id = x.invoice_id
         AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                          WHERE v.tenant_id = a.tenant_id AND v.receipt_id = a.receipt_id)
    ) p ON true
   WHERE x.source = 'enrollment' AND NOT x.cancelled AND ${q.inBranch(Prisma.sql`x.branch_id`)}
)`;

const enrollment: ReportDef = {
  id: 'school-enrollment',
  module: 'school',
  needs: [SEES],
  period: 'now',
  sums: ['capacity', 'enrolled', 'free'],
  async run(q) {
    const places = Prisma.sql`(
      SELECT g.id, g.branch_id, g.name, g.level, g.teacher, g.capacity,
             coalesce(e.n, 0) AS n,
             -- Running as the classes screen counts it (school/registry.service.ts).
             CASE WHEN NOT g.is_active THEN 'closed'
                  WHEN g.starts_on > ${q.today}::date THEN 'upcoming'
                  WHEN g.ends_on < ${q.today}::date THEN 'ended'
                  ELSE 'running' END AS status
        FROM sc_groups g
        LEFT JOIN (SELECT group_id, count(*)::int AS n FROM sc_enrollments
                    WHERE status = 'active' GROUP BY group_id) e ON e.group_id = g.id
       WHERE g.kind = 'class' AND (g.is_active OR e.n > 0) AND ${q.inBranch(Prisma.sql`g.branch_id`)}
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT br.name_ar AS branch, g.name, g.level, g.teacher,
             g.status, g.capacity, g.n AS enrolled, CASE WHEN g.capacity IS NOT NULL THEN greatest(g.capacity - g.n, 0) END AS free,
             ${percent(Prisma.sql`g.n`, Prisma.sql`g.capacity`)} AS fill
        FROM ${places} g
        JOIN branches br ON br.id = g.branch_id
       ORDER BY br.created_at, br.id, g.level NULLS LAST, g.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT coalesce(sum(g.n), 0)::int AS enrolled,
             ${percent(
               Prisma.sql`sum(g.n) FILTER (WHERE g.status = 'running' AND g.capacity IS NOT NULL)`,
               Prisma.sql`sum(g.capacity) FILTER (WHERE g.status = 'running')`,
             )} AS fill
        FROM ${places} g`;
    return { rows, figures };
  },
};

const movement: ReportDef = {
  id: 'school-movement',
  module: 'school',
  needs: [SEES],
  period: 'range',
  sums: ['start', 'joined', 'left', 'end'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH m AS (
        SELECT e.group_id,
               count(*) FILTER (WHERE e.date < ${q.from}::date
                 AND (e.withdrawn_on IS NULL OR e.withdrawn_on >= ${q.from}::date))::int AS start,
               count(*) FILTER (WHERE ${dates(q, Prisma.sql`e.date`)})::int AS joined,
               count(*) FILTER (WHERE ${dates(q, Prisma.sql`e.withdrawn_on`)})::int AS "left",
               count(*) FILTER (WHERE e.date <= ${q.to}::date
                 AND (e.withdrawn_on IS NULL OR e.withdrawn_on > ${q.to}::date))::int AS "end"
          FROM sc_enrollments e
         WHERE e.date <= ${q.to}::date AND ${q.inBranch(Prisma.sql`e.branch_id`)}
         GROUP BY e.group_id
         HAVING EXISTS (SELECT 1 FROM sc_groups k WHERE k.id = e.group_id AND k.kind = 'class')
      )
      SELECT g.name, g.level, m.start, m.joined, m."left", m."end"
        FROM m
        JOIN sc_groups g ON g.id = m.group_id
       WHERE m.start + m.joined + m."left" > 0
       ORDER BY g.level NULLS LAST, g.name
       LIMIT 5001`;
    return { rows };
  },
};

const ages: ReportDef = {
  id: 'school-ages',
  module: 'school',
  needs: [SEES],
  period: 'now',
  async run(q) {
    const places = Prisma.sql`(
      SELECT g.level, s.id, date_part('year', age(${q.today}::date, s.birth_date)) AS age
        FROM sc_enrollments e
        JOIN sc_groups g ON g.id = e.group_id
        JOIN sc_students s ON s.id = e.student_id
       WHERE e.status = 'active' AND g.is_active AND g.kind = 'class' AND ${q.inBranch(Prisma.sql`e.branch_id`)}
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.level,
             count(DISTINCT x.id) FILTER (WHERE x.age < 6)::int AS under6,
             count(DISTINCT x.id) FILTER (WHERE x.age BETWEEN 6 AND 11)::int AS "from6",
             count(DISTINCT x.id) FILTER (WHERE x.age BETWEEN 12 AND 14)::int AS "from12",
             count(DISTINCT x.id) FILTER (WHERE x.age BETWEEN 15 AND 17)::int AS "from15",
             count(DISTINCT x.id) FILTER (WHERE x.age >= 18)::int AS adults,
             count(DISTINCT x.id) FILTER (WHERE x.age IS NULL)::int AS unknown,
             count(DISTINCT x.id)::int AS students
        FROM ${places} x
       GROUP BY x.level
       ORDER BY x.level NULLS LAST
       LIMIT 5001`;
    // A student in two stages is on two rows and one student.
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT count(DISTINCT x.id)::int AS students FROM ${places} x`;
    return { rows, figures };
  },
};

const fees: ReportDef = {
  id: 'school-fees',
  module: 'school',
  needs: [SEES],
  period: 'now',
  sums: ['agreed', 'invoiced', 'unbilled', 'collected', 'open', 'overdue', 'credit'],
  async run(q) {
    const rate = percent(Prisma.sql`sum(f.paid)`, Prisma.sql`sum(f.paid + f.open)`);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT g.name, g.level, count(DISTINCT f.enrollment_id)::int AS enrollments,
             round(sum(f.paid + f.open), 2)::text AS agreed,
             round(sum(f.invoiced), 2)::text AS invoiced,
             round(coalesce(sum(f.open) FILTER (WHERE NOT f.billed), 0), 2)::text AS unbilled,
             round(sum(f.paid), 2)::text AS collected,
             round(sum(f.open), 2)::text AS open,
             round(coalesce(sum(f.open) FILTER (WHERE f.due_date < ${q.today}::date), 0), 2)::text
               AS overdue,
             round(sum(f.credit), 2)::text AS credit,
             ${rate} AS rate
        FROM ${FEES(q)} f
        JOIN sc_groups g ON g.id = f.group_id
       GROUP BY g.id, g.name, g.level
      HAVING sum(f.paid + f.open + f.invoiced + f.credit) > 0
       ORDER BY sum(f.open) DESC, g.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${rate} AS rate FROM ${FEES(q)} f`;
    return { rows, figures };
  },
};

const overdue: ReportDef = {
  id: 'school-overdue',
  module: 'school',
  needs: [SEES, STUDENTS, NAMES],
  period: 'now',
  personal: true,
  most: MANY,
  sums: ['installments', 'd30', 'd60', 'd90', 'over90', 'open'],
  async run(q) {
    const late = (from: number, to: number | null) => Prisma.sql`
      round(coalesce(sum(f.open) FILTER (WHERE ${q.today}::date - f.due_date >= ${from}::int
        ${to === null ? Prisma.empty : Prisma.sql`AND ${q.today}::date - f.due_date <= ${to}::int`}
      ), 0), 2)::text`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.id::text AS id, s.name AS student, c.name_ar AS guardian, c.phone, g.name,
             count(*)::int AS installments, to_char(min(f.due_date), 'YYYY-MM-DD') AS oldest,
             ${q.today}::date - min(f.due_date) AS days,
             ${late(1, 30)} AS d30, ${late(31, 60)} AS d60, ${late(61, 90)} AS d90,
             ${late(91, null)} AS over90, round(sum(f.open), 2)::text AS open
        FROM ${FEES(q)} f
        JOIN sc_students s ON s.id = f.student_id
        JOIN sc_groups g ON g.id = f.group_id
        JOIN customers c ON c.id = f.customer_id
       WHERE f.open > 0 AND f.due_date < ${q.today}::date
       GROUP BY f.enrollment_id, s.id, s.name, c.name_ar, c.phone, g.name
       ORDER BY min(f.due_date), s.name, g.name
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/**
 * Receipts set against fee invoices (those carrying the school's fee item): taken on the receipt's
 * day, given back on the day it was reversed. A receipt with tax withheld at source brought in
 * only its cash part.
 */
const MONEY = (q: ReportInput) => {
  const isFee = Prisma.sql`EXISTS (
    SELECT 1 FROM sc_settings s
      JOIN sales_invoice_lines l ON l.tenant_id = s.tenant_id AND l.item_id = s.fee_item_id
     WHERE l.tenant_id = a.tenant_id AND l.invoice_id = a.invoice_id)`;
  return Prisma.sql`(
    SELECT r.date, r.account_id, r.id AS receipt_id,
           a.amount * r.amount / nullif(r.amount + r.withheld, 0) AS taken, 0::numeric AS back
      FROM sales_receipts r
      JOIN sales_receipt_allocations a ON a.tenant_id = r.tenant_id AND a.receipt_id = r.id
     WHERE ${dates(q, Prisma.sql`r.date`)} AND ${q.inBranch(Prisma.sql`r.branch_id`)} AND ${isFee}
    UNION ALL
    SELECT v.date, r.account_id, NULL::uuid, 0,
           a.amount * r.amount / nullif(r.amount + r.withheld, 0)
      FROM sales_receipt_reversals v
      JOIN sales_receipts r ON r.tenant_id = v.tenant_id AND r.id = v.receipt_id
      JOIN sales_receipt_allocations a ON a.tenant_id = r.tenant_id AND a.receipt_id = r.id
     WHERE ${dates(q, Prisma.sql`v.date`)} AND ${q.inBranch(Prisma.sql`r.branch_id`)} AND ${isFee}
  )`;
};

const collections: ReportDef = {
  id: 'school-collections',
  module: 'school',
  needs: [SEES],
  period: 'range',
  sums: ['receipts', 'taken', 'back', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, k.name_ar AS account,
             count(DISTINCT m.receipt_id)::int AS receipts,
             round(sum(m.taken), 2)::text AS taken, round(sum(m.back), 2)::text AS back,
             round(sum(m.taken - m.back), 2)::text AS net
        FROM ${MONEY(q)} m
        JOIN accounts k ON k.id = m.account_id
       GROUP BY m.date, k.id, k.name_ar
       ORDER BY m.date, k.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const discounts: ReportDef = {
  id: 'school-discounts',
  module: 'school',
  needs: [SEES, STUDENTS],
  period: 'range',
  personal: true,
  most: MANY,
  sums: ['total', 'discount', 'net'],
  async run(q) {
    const share = percent(Prisma.sql`sum(e.discount)`, Prisma.sql`sum(e.total)`);
    const found = Prisma.sql`
      sc_enrollments e
     WHERE e.discount > 0 AND ${dates(q, Prisma.sql`e.date`)}
       AND ${q.inBranch(Prisma.sql`e.branch_id`)}`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(e.date, 'YYYY-MM-DD') AS day, e.number, s.id::text AS id, s.name AS student,
             g.name, round(e.total, 2)::text AS total, round(e.discount, 2)::text AS discount,
             round(e.total - e.discount, 2)::text AS net,
             ${percent(Prisma.sql`e.discount`, Prisma.sql`e.total`)} AS share
        FROM (SELECT e.* FROM ${found}) e
        JOIN sc_students s ON s.id = e.student_id
        JOIN sc_groups g ON g.id = e.group_id
       ORDER BY e.date, e.number
       LIMIT ${MANY + 1}::int`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${share} AS share FROM ${found}`;
    return { rows, figures };
  },
};

const MARKS = (q: ReportInput) => Prisma.sql`(
  SELECT e.id AS enrollment_id, e.group_id, e.student_id, e.customer_id, a.date, a.status
    FROM sc_attendance a
    JOIN sc_enrollments e ON e.tenant_id = a.tenant_id AND e.id = a.enrollment_id
    JOIN sc_groups k ON k.tenant_id = e.tenant_id AND k.id = e.group_id AND k.kind = 'class'
   WHERE ${dates(q, Prisma.sql`a.date`)} AND ${q.inBranch(Prisma.sql`e.branch_id`)}
     AND (e.withdrawn_on IS NULL OR a.date <= e.withdrawn_on)
)`;

const TALLY = Prisma.sql`
  count(*) FILTER (WHERE m.status = 'present')::int AS present,
  count(*) FILTER (WHERE m.status = 'late')::int AS late,
  count(*) FILTER (WHERE m.status = 'absent')::int AS absent,
  count(*) FILTER (WHERE m.status = 'excused')::int AS excused,
  count(*)::int AS marks,
  ${percent(Prisma.sql`count(*) FILTER (WHERE m.status IN ('present', 'late'))`, Prisma.sql`count(*)`)}
    AS rate`;

const attendance: ReportDef = {
  id: 'school-attendance',
  module: 'school',
  needs: [SEES, STUDENTS],
  period: 'range',
  sums: ['present', 'late', 'absent', 'excused', 'marks'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT g.id::text AS id, g.name, g.level, count(DISTINCT m.date)::int AS days,
             count(DISTINCT m.enrollment_id)::int AS students, ${TALLY}
        FROM ${MARKS(q)} m
        JOIN sc_groups g ON g.id = m.group_id
       GROUP BY g.id, g.name, g.level
       ORDER BY g.level NULLS LAST, g.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${percent(
        Prisma.sql`count(*) FILTER (WHERE m.status IN ('present', 'late'))`,
        Prisma.sql`count(*)`,
      )} AS rate
        FROM ${MARKS(q)} m`;
    return { rows, figures };
  },
};

const absences: ReportDef = {
  id: 'school-absences',
  module: 'school',
  needs: [SEES, STUDENTS, NAMES],
  period: 'range',
  personal: true,
  most: MANY,
  sums: ['absent', 'excused', 'late'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH t AS (
        SELECT m.enrollment_id, m.group_id, m.student_id, m.customer_id, ${TALLY},
               max(m.date) FILTER (WHERE m.status = 'absent') AS last
          FROM ${MARKS(q)} m
         GROUP BY m.enrollment_id, m.group_id, m.student_id, m.customer_id
        HAVING count(*) FILTER (WHERE m.status = 'absent') > 0
      )
      SELECT s.id::text AS id, s.name AS student, g.name, c.name_ar AS guardian, c.phone,
             t.marks, t.absent, t.excused, t.late, t.rate,
             to_char(t.last, 'YYYY-MM-DD') AS "lastAbsence"
        FROM t
        JOIN sc_students s ON s.id = t.student_id
        JOIN sc_groups g ON g.id = t.group_id
        JOIN customers c ON c.id = t.customer_id
       ORDER BY t.absent DESC, s.name, g.name
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** Recorded scores of the period's assessments; a student with no score is not counted. */
const SCORES = (q: ReportInput) => Prisma.sql`(
  SELECT a.id AS assessment_id, a.group_id, u.name AS subject, a.title, a.date, a.max_score, a.created_at,
         e.id AS enrollment_id, e.student_id, c.score
    FROM sc_assessments a
    LEFT JOIN sc_subjects u ON u.tenant_id = a.tenant_id AND u.id = a.subject_id
    JOIN sc_scores c ON c.tenant_id = a.tenant_id AND c.assessment_id = a.id
    JOIN sc_enrollments e ON e.tenant_id = c.tenant_id AND e.id = c.enrollment_id
   WHERE ${dates(q, Prisma.sql`a.date`)} AND ${q.inBranch(Prisma.sql`e.branch_id`)}
)`;

const AVERAGE = percent(Prisma.sql`sum(x.score)`, Prisma.sql`sum(x.max_score)`);
/** The data holds no pass mark, so the line is half of the full mark and the column says so. */
const HALF = percent(
  Prisma.sql`count(*) FILTER (WHERE x.score * 2 >= x.max_score)`,
  Prisma.sql`count(*)`,
);

const results: ReportDef = {
  id: 'school-results',
  module: 'school',
  needs: [SEES, STUDENTS],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT g.id::text AS id, to_char(x.date, 'YYYY-MM-DD') AS day, g.name, x.subject, x.title,
             x.max_score::text AS max, count(*)::int AS students,
             round(avg(x.score), 2)::text AS average, ${AVERAGE} AS "averageShare",
             ${HALF} AS half, max(x.score)::text AS highest, min(x.score)::text AS lowest
        FROM ${SCORES(q)} x
        JOIN sc_groups g ON g.id = x.group_id
       GROUP BY g.id, g.name, x.assessment_id, x.subject, x.title, x.date, x.max_score, x.created_at
       ORDER BY x.date, g.name, x.created_at
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${AVERAGE} AS "averageShare", ${HALF} AS half FROM ${SCORES(q)} x`;
    return { rows, figures };
  },
};

const studentResults: ReportDef = {
  id: 'school-student-results',
  module: 'school',
  needs: [SEES, STUDENTS],
  period: 'range',
  personal: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.id::text AS id, s.name AS student, g.name, count(*)::int AS assessments,
             sum(x.score)::text AS score, sum(x.max_score)::text AS max, ${AVERAGE} AS share
        FROM ${SCORES(q)} x
        JOIN sc_students s ON s.id = x.student_id
        JOIN sc_groups g ON g.id = x.group_id
       GROUP BY x.enrollment_id, s.id, s.name, g.id, g.name
       ORDER BY g.name, sum(x.score) / nullif(sum(x.max_score), 0) DESC, s.name
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** Each teacher's week: the lessons of classes that are on and have not ended. */
const teacherLoad: ReportDef = {
  id: 'school-teacher-load',
  module: 'school',
  needs: [SEES],
  period: 'now',
  sums: ['lessons', 'hours'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT t.name AS teacher, count(DISTINCT p.group_id)::int AS classes,
             string_agg(DISTINCT s.name, '، ') AS subjects, count(*)::int AS lessons,
             round(sum(p.ends_min - p.starts_min) / 60.0, 2)::text AS hours
        FROM sc_periods p
        JOIN sc_groups g ON g.id = p.group_id
        JOIN sc_subjects s ON s.id = p.subject_id
        LEFT JOIN sc_teachers t ON t.id = p.teacher_id
       WHERE g.is_active AND (g.ends_on IS NULL OR g.ends_on >= ${q.today}::date)
         AND ${q.inBranch(Prisma.sql`g.branch_id`)}
       GROUP BY t.id, t.name
       ORDER BY sum(p.ends_min - p.starts_min) DESC, t.name
       LIMIT 5001`;
    return { rows };
  },
};

/** Each bus route with its seats, riders and fees. */
const transport: ReportDef = {
  id: 'school-transport',
  module: 'school',
  needs: [SEES],
  period: 'now',
  sums: ['capacity', 'riders', 'free', 'agreed', 'collected', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT g.name, g.plate, g.teacher AS driver, g.driver_phone AS phone, g.capacity,
             coalesce(r.n, 0) AS riders,
             CASE WHEN g.capacity IS NOT NULL THEN greatest(g.capacity - coalesce(r.n, 0), 0) END
               AS free,
             round(coalesce(f.agreed, 0), 2)::text AS agreed,
             round(coalesce(f.paid, 0), 2)::text AS collected,
             round(coalesce(f.open, 0), 2)::text AS open
        FROM sc_groups g
        LEFT JOIN (SELECT group_id, count(*)::int AS n FROM sc_enrollments
                    WHERE status = 'active' GROUP BY group_id) r ON r.group_id = g.id
        LEFT JOIN (SELECT x.group_id, sum(x.paid + x.open) AS agreed, sum(x.paid) AS paid,
                          sum(x.open) AS open
                     FROM ${FEES(q)} x GROUP BY x.group_id) f ON f.group_id = g.id
       WHERE g.kind = 'bus' AND (g.is_active OR r.n > 0) AND ${q.inBranch(Prisma.sql`g.branch_id`)}
       ORDER BY g.name
       LIMIT 5001`;
    return { rows };
  },
};

export const SCHOOL_REPORTS: readonly ReportDef[] = [
  enrollment,
  movement,
  ages,
  fees,
  overdue,
  collections,
  discounts,
  attendance,
  absences,
  results,
  studentResults,
  teacherLoad,
  transport,
];
