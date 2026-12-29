import { Prisma } from '@trova/db';
import { BILLS, percent } from './sql.js';
import type { ReportDef, ReportInput, Row } from './types.js';

// Reports of clinics and hospitals. Money follows the day the service was given (the visit, or
// the discharge), less credit notes since: a claim sent again never counts twice.
// Nothing here names a diagnosis or a patient without the permission that reads them.

const SEES = 'clinic.reports.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Every bill of the period with its doctor: visits, tests and stays, patient's and insurer's. */
const SERVICES = (q: ReportInput) => Prisma.sql`(
  SELECT 'visit' AS kind, b.id AS source_id, b.provider_id, b.patient_id, b.branch_id,
         b.date, x.net, x.total
    FROM bookings b
    LEFT JOIN clinic_claims c ON c.tenant_id = b.tenant_id AND c.booking_id = b.id
    JOIN ${BILLS} x ON x.id IN (b.invoice_id, c.invoice_id)
   WHERE b.patient_id IS NOT NULL AND ${dates(q, Prisma.sql`b.date`)}
     AND ${q.inBranch(Prisma.sql`b.branch_id`)}
  UNION ALL
  SELECT t.kind, t.id, t.provider_id, t.patient_id, t.branch_id, t.date,
         x.net * t.share, x.total * t.share
    FROM (
      -- One invoice covers several tests: each carries its part by list price.
      SELECT o.kind::text AS kind, o.id, b.provider_id, o.patient_id, b.branch_id, b.date, d.bill,
             CASE WHEN sum(o.price) OVER w = 0 THEN 1.0 / count(*) OVER w
                  ELSE o.price / sum(o.price) OVER w END AS share
        FROM clinic_orders o
        JOIN bookings b ON b.tenant_id = o.tenant_id AND b.id = o.booking_id
        LEFT JOIN clinic_extra_claims e ON e.tenant_id = o.tenant_id AND e.id = o.claim_id
        CROSS JOIN LATERAL (VALUES (o.invoice_id), (e.invoice_id)) d(bill)
       WHERE d.bill IS NOT NULL AND ${dates(q, Prisma.sql`b.date`)}
         AND ${q.inBranch(Prisma.sql`b.branch_id`)}
      WINDOW w AS (PARTITION BY d.bill)
    ) t
    JOIN ${BILLS} x ON x.id = t.bill
  UNION ALL
  SELECT 'stay', a.id, a.provider_id, a.patient_id, a.branch_id, a.discharged_day, x.net, x.total
    FROM clinic_admissions a
    CROSS JOIN LATERAL (
      SELECT a.invoice_id AS bill WHERE a.invoice_id IS NOT NULL
      UNION
      SELECT e.invoice_id FROM clinic_extra_claims e
       WHERE e.tenant_id = a.tenant_id AND e.admission_id = a.id
    ) d
    JOIN ${BILLS} x ON x.id = d.bill
   WHERE a.status = 'discharged' AND ${dates(q, Prisma.sql`a.discharged_day`)}
     AND ${q.inBranch(Prisma.sql`a.branch_id`)}
)`;

/** A booking that was ever an appointment: who left the emergency department unseen had none. */
const APPOINTED = Prisma.sql`(b.status <> 'cancelled' OR NOT EXISTS (
  SELECT 1 FROM clinic_emergencies g WHERE g.tenant_id = b.tenant_id AND g.booking_id = b.id))`;

/** The emergency cases that arrived in the period, less those registered by mistake. */
const CASES = (q: ReportInput) => Prisma.sql`(
  SELECT e.id, e.arrival, e.outcome, e.created_at, (e.created_at AT TIME ZONE ${q.timezone})::date AS day,
         -- The level the doctor found: a later assessment does not rewrite the wait.
         coalesce((SELECT t.level FROM clinic_triages t
                    WHERE t.tenant_id = e.tenant_id AND t.emergency_id = e.id
                      AND t.created_at <= e.treated_at
                    ORDER BY t.created_at DESC, t.id DESC LIMIT 1), e.level) AS level,
         extract(epoch FROM e.triaged_at - e.created_at) / 60 AS to_triage,
         extract(epoch FROM e.treated_at - e.created_at) / 60 AS to_doctor,
         extract(epoch FROM e.closed_at - e.created_at) / 60 AS stayed
    FROM clinic_emergencies e
   WHERE e.status <> 'cancelled' AND ${q.inBranch(Prisma.sql`e.branch_id`)}
     AND ${dates(q, Prisma.sql`(e.created_at AT TIME ZONE ${q.timezone})::date`)}
)`;

const daily: ReportDef = {
  id: 'clinic-daily',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['booked', 'seen', 'cancelled', 'noShow', 'newPatients', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(g.day, 'YYYY-MM-DD') AS day,
             coalesce(b.booked, 0) AS booked, coalesce(b.seen, 0) AS seen,
             coalesce(b.cancelled, 0) AS cancelled, coalesce(b.no_show, 0) AS "noShow",
             coalesce(b.first_time, 0) AS "newPatients", round(coalesce(m.net, 0), 2)::text AS net
        FROM generate_series(${q.from}::date, least(${q.to}::date, greatest(${q.today}::date,
               (SELECT max(date) FROM bookings WHERE date <= ${q.to}::date))), '1 day') g(day)
        LEFT JOIN (
          SELECT b.date, count(*)::int AS booked,
                 count(*) FILTER (WHERE b.status = 'done')::int AS seen,
                 count(*) FILTER (WHERE b.status = 'cancelled')::int AS cancelled,
                 count(*) FILTER (WHERE b.status = 'no_show')::int AS no_show,
                 count(DISTINCT b.patient_id) FILTER (WHERE b.status = 'done' AND NOT EXISTS (
                   SELECT 1 FROM bookings p
                    WHERE p.tenant_id = b.tenant_id AND p.patient_id = b.patient_id
                      AND p.status = 'done' AND p.date < b.date))::int AS first_time
            FROM bookings b
           WHERE b.patient_id IS NOT NULL AND ${dates(q, Prisma.sql`b.date`)}
             AND ${q.inBranch(Prisma.sql`b.branch_id`)} AND ${APPOINTED}
           GROUP BY b.date
        ) b ON b.date = g.day
        LEFT JOIN (SELECT s.date, sum(s.net) AS net FROM ${SERVICES(q)} s GROUP BY s.date) m
          ON m.date = g.day
       ORDER BY g.day`;
    return { rows };
  },
};

/** What each doctor or department did and brought in. */
const performance = (by: 'doctor' | 'department') => async (q: ReportInput) => {
  const group = by === 'doctor' ? Prisma.sql`p.id` : Prisma.sql`d.id`;
  const name =
    by === 'doctor'
      ? Prisma.sql`p.name, d.name AS department`
      : Prisma.sql`d.name, count(DISTINCT p.id)::int AS doctors`;
  const names = by === 'doctor' ? Prisma.sql`p.id, p.name, d.name` : Prisma.sql`d.id, d.name`;
  const rows = await q.tx.$queryRaw<Row[]>`
    WITH worked AS (
      SELECT b.provider_id,
             count(*) FILTER (WHERE b.status = 'done')::int AS seen,
             count(*) FILTER (WHERE b.status = 'done' AND b.follow_up)::int AS follow_ups,
             count(*) FILTER (WHERE b.status IN ('cancelled', 'no_show'))::int AS missed,
             count(*)::int AS booked
        FROM bookings b
       WHERE b.patient_id IS NOT NULL AND ${dates(q, Prisma.sql`b.date`)}
         AND ${q.inBranch(Prisma.sql`b.branch_id`)} AND ${APPOINTED}
       GROUP BY b.provider_id
    ), earned AS (
      SELECT s.provider_id,
             coalesce(sum(s.net) FILTER (WHERE s.kind = 'visit'), 0) AS visits,
             coalesce(sum(s.net) FILTER (WHERE s.kind IN ('lab', 'imaging', 'service')), 0) AS tests,
             coalesce(sum(s.net) FILTER (WHERE s.kind = 'stay'), 0) AS stays
        FROM ${SERVICES(q)} s
       GROUP BY s.provider_id
    )
    SELECT ${group}::text AS id, ${name},
           coalesce(sum(w.booked), 0)::int AS booked, coalesce(sum(w.seen), 0)::int AS seen,
           coalesce(sum(w.follow_ups), 0)::int AS "followUps",
           coalesce(sum(w.missed), 0)::int AS missed,
           ${percent(Prisma.sql`sum(w.missed)`, Prisma.sql`sum(w.booked)`)} AS "missedShare",
           round(coalesce(sum(e.visits), 0), 2)::text AS visits,
           round(coalesce(sum(e.tests), 0), 2)::text AS tests,
           round(coalesce(sum(e.stays), 0), 2)::text AS stays,
           round(coalesce(sum(e.visits + e.tests + e.stays), 0), 2)::text AS net
      FROM clinic_doctors x
      JOIN booking_providers p ON p.tenant_id = x.tenant_id AND p.id = x.provider_id
      JOIN clinic_departments d ON d.tenant_id = x.tenant_id AND d.id = x.department_id
      LEFT JOIN worked w ON w.provider_id = p.id
      LEFT JOIN earned e ON e.provider_id = p.id
     WHERE w.provider_id IS NOT NULL OR e.provider_id IS NOT NULL
     GROUP BY ${names}
     ORDER BY coalesce(sum(e.visits + e.tests + e.stays), 0) DESC, 2`;
  return { rows };
};

const PERFORMANCE_SUMS = [
  'booked',
  'seen',
  'followUps',
  'missed',
  'visits',
  'tests',
  'stays',
  'net',
] as const;

const doctors: ReportDef = {
  id: 'clinic-doctors',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: PERFORMANCE_SUMS,
  run: performance('doctor'),
};

const departments: ReportDef = {
  id: 'clinic-departments',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: PERFORMANCE_SUMS,
  run: performance('department'),
};

const services: ReportDef = {
  id: 'clinic-services',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['cases', 'net', 'tax', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.kind, count(DISTINCT s.source_id)::int AS cases, round(sum(s.net), 2)::text AS net,
             round(sum(s.total - s.net), 2)::text AS tax, round(sum(s.total), 2)::text AS total,
             ${percent(Prisma.sql`sum(s.net)`, Prisma.sql`sum(sum(s.net)) OVER ()`)} AS share
        FROM ${SERVICES(q)} s
       GROUP BY s.kind
      HAVING sum(s.total) <> 0
       ORDER BY sum(s.net) DESC`;
    return { rows };
  },
};

/**
 * Whom the clinic bills: its cash patients share one customer, and each insurer has its own. Read
 * from the customer, not from a visit's bill: a visit billed again forgets its first receipt.
 */
const PAYERS = Prisma.sql`(
  SELECT customer_id AS id, 'patients' AS payer FROM clinic_settings WHERE customer_id IS NOT NULL
  UNION ALL SELECT customer_id, 'insurers' FROM clinic_insurers
)`;

const collections: ReportDef = {
  id: 'clinic-collections',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['taken', 'back', 'net'],
  async run(q) {
    // Each move stays on its own day, so a day once closed never reads differently later.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT r.date, r.branch_id, r.account_id, r.customer_id, 1 AS n,
               r.amount AS taken, 0::numeric AS back
          FROM sales_receipts r
        UNION ALL
        SELECT v.date, r.branch_id, r.account_id, r.customer_id, 0, 0, r.amount
          FROM sales_receipts r JOIN sales_receipt_reversals v ON v.receipt_id = r.id
        UNION ALL
        SELECT f.date, f.branch_id, f.account_id, f.customer_id, 0, 0, f.amount
          FROM party_refunds f
        UNION ALL
        SELECT f.reversal_date, f.branch_id, f.account_id, f.customer_id, 0, 0, -f.amount
          FROM party_refunds f WHERE f.reversal_entry_id IS NOT NULL
      )
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account, p.payer,
             sum(m.n)::int AS receipts, round(sum(m.taken), 2)::text AS taken,
             round(sum(m.back), 2)::text AS back, round(sum(m.taken - m.back), 2)::text AS net
        FROM moves m
        JOIN ${PAYERS} p ON p.id = m.customer_id
        JOIN accounts a ON a.id = m.account_id
       WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
       GROUP BY m.date, a.code, a.name_ar, p.payer
       ORDER BY m.date, a.code, p.payer DESC
       LIMIT 5001`;
    return { rows };
  },
};

const uncollected: ReportDef = {
  id: 'clinic-uncollected',
  module: 'clinic',
  needs: [SEES, 'clinic.patients.view'],
  period: 'range',
  personal: true,
  sums: ['fee'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(b.date, 'YYYY-MM-DD') AS day, p.file_no AS "fileNo", p.name AS patient,
             p.phone, v.name AS doctor,
             CASE WHEN g.id IS NOT NULL THEN 'emergency' WHEN b.follow_up THEN 'follow_up'
                  ELSE 'visit' END AS kind,
             round(coalesce(g.fee, d.fee), 2)::text AS fee
        FROM bookings b
        JOIN clinic_patients p ON p.tenant_id = b.tenant_id AND p.id = b.patient_id
        JOIN booking_providers v ON v.tenant_id = b.tenant_id AND v.id = b.provider_id
        JOIN clinic_doctors d ON d.tenant_id = b.tenant_id AND d.provider_id = b.provider_id
        LEFT JOIN clinic_emergencies g ON g.tenant_id = b.tenant_id AND g.booking_id = b.id
        LEFT JOIN clinic_claims c ON c.tenant_id = b.tenant_id AND c.booking_id = b.id
       WHERE b.status = 'done' AND ${dates(q, Prisma.sql`b.date`)}
         AND ${q.inBranch(Prisma.sql`b.branch_id`)}
         -- A free emergency examination owes nothing.
         AND (g.id IS NULL OR g.fee > 0)
         AND NOT EXISTS (SELECT 1 FROM ${BILLS} x
                          WHERE x.id IN (b.invoice_id, c.invoice_id) AND x.total > 0)
       ORDER BY b.date, b.queue_no
       LIMIT 5001`;
    return { rows };
  },
};

/** Whether an invoice still bills something; one fully credited has to be made again. */
const counts = (id: Prisma.Sql) =>
  Prisma.sql`EXISTS (SELECT 1 FROM ${BILLS} l WHERE l.id = ${id} AND l.total > 0)`;

/**
 * What patients owe for stays and tests before the desk makes the invoice, which it does as it
 * collects (stayDebts and testDebts in clinic/billing.service.ts are the same rule). Once a claim
 * went to the insurer only the patient's share is left, and deposits held for a stay come off it.
 */
const UNBILLED = Prisma.sql`(
  SELECT a.id AS admission_id, a.patient_id, a.branch_id, a.discharged_day AS day,
         greatest(coalesce(e.patient_share, a.total) - coalesce(h.held, 0), 0) AS due
    FROM clinic_admissions a
    LEFT JOIN LATERAL (
      SELECT c.patient_share FROM clinic_extra_claims c
       WHERE c.tenant_id = a.tenant_id AND c.admission_id = a.id
         AND ${counts(Prisma.sql`c.invoice_id`)}
       LIMIT 1
    ) e ON true
    LEFT JOIN LATERAL (
      SELECT sum(r.amount
                 - coalesce((SELECT sum(l.amount) FROM sales_receipt_allocations l
                              WHERE l.receipt_id = r.id), 0)
                 - coalesce((SELECT sum(s.amount) FROM party_refund_sources s
                               JOIN party_refunds f
                                 ON f.id = s.refund_id AND f.reversal_entry_id IS NULL
                              WHERE s.receipt_id = r.id), 0)) AS held
        FROM clinic_deposits d JOIN sales_receipts r ON r.id = d.receipt_id
       WHERE d.tenant_id = a.tenant_id AND d.admission_id = a.id
         AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = r.id)
    ) h ON true
   WHERE a.status = 'discharged' AND NOT ${counts(Prisma.sql`a.invoice_id`)}
  UNION ALL
  SELECT NULL, t.patient_id, t.branch_id, t.day, t.due
    FROM (
      -- Tests of one claim share one amount; the others are owed one by one.
      SELECT o.patient_id, b.branch_id, min(b.date) AS day,
             CASE WHEN c.id IS NULL THEN sum(o.price) ELSE max(c.patient_share) END AS due
        FROM clinic_orders o
        JOIN bookings b ON b.tenant_id = o.tenant_id AND b.id = o.booking_id
        LEFT JOIN clinic_extra_claims c ON c.tenant_id = o.tenant_id AND c.id = o.claim_id
         AND ${counts(Prisma.sql`c.invoice_id`)}
       WHERE o.status <> 'cancelled' AND NOT ${counts(Prisma.sql`o.invoice_id`)}
       GROUP BY o.patient_id, b.branch_id, b.id, c.id
    ) t
  UNION ALL
  -- A visit the insurer was billed for, whose patient's own share is to be taken again.
  SELECT NULL, b.patient_id, b.branch_id, b.date, c.patient_share
    FROM clinic_claims c
    JOIN bookings b ON b.tenant_id = c.tenant_id AND b.id = c.booking_id
   WHERE b.status NOT IN ('cancelled', 'no_show') AND ${counts(Prisma.sql`c.invoice_id`)}
     AND NOT ${counts(Prisma.sql`b.invoice_id`)}
)`;

const debts: ReportDef = {
  id: 'clinic-debts',
  module: 'clinic',
  needs: [SEES, 'clinic.patients.view'],
  period: 'now',
  personal: true,
  sums: ['billed', 'unbilled', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.id::text AS id, p.file_no AS "fileNo", p.name AS patient, p.phone,
             to_char(min(d.day), 'YYYY-MM-DD') AS oldest,
             (${q.today}::date - min(d.day))::int AS days,
             round(sum(d.billed), 2)::text AS billed, round(sum(d.unbilled), 2)::text AS unbilled,
             round(sum(d.billed + d.unbilled), 2)::text AS open
        FROM (
          SELECT o.patient_id, x.branch_id, x.date AS day, x.open AS billed, 0::numeric AS unbilled
            FROM (
              SELECT invoice_id, patient_id FROM bookings
               WHERE invoice_id IS NOT NULL AND patient_id IS NOT NULL
              UNION SELECT invoice_id, patient_id FROM clinic_orders WHERE invoice_id IS NOT NULL
              UNION SELECT invoice_id, patient_id FROM clinic_admissions
                     WHERE invoice_id IS NOT NULL
            ) o
            JOIN ${BILLS} x ON x.id = o.invoice_id AND x.open > 0
          UNION ALL
          SELECT u.patient_id, u.branch_id, u.day, 0, u.due FROM ${UNBILLED} u WHERE u.due > 0
        ) d
        JOIN clinic_patients p ON p.id = d.patient_id
       WHERE ${q.inBranch(Prisma.sql`d.branch_id`)}
       GROUP BY p.id, p.file_no, p.name, p.phone
       ORDER BY sum(d.billed + d.unbilled) DESC, p.file_no
       LIMIT 5001`;
    return { rows };
  },
};

const insurers: ReportDef = {
  id: 'clinic-insurers',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['claims', 'claimed', 'patientShare', 'paid', 'open', 'd30', 'd60', 'd90', 'over90'],
  async run(q) {
    const age = (from: number, to: number | null) => {
      const days = Prisma.sql`${q.today}::date - x.date`;
      return Prisma.sql`round(coalesce(sum(x.open) FILTER (WHERE ${days} >= ${from}
        ${to === null ? Prisma.empty : Prisma.sql`AND ${days} <= ${to}`}), 0), 2)::text`;
    };
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.name AS insurer, count(*)::int AS claims,
             round(sum(x.total), 2)::text AS claimed,
             round(sum(c.patient_share), 2)::text AS "patientShare",
             round(sum(x.total - x.open), 2)::text AS paid, round(sum(x.open), 2)::text AS open,
             ${age(-100000, 30)} AS d30, ${age(31, 60)} AS d60, ${age(61, 90)} AS d90,
             ${age(91, null)} AS over90
        FROM (
          SELECT c.insurer_id, c.invoice_id, c.patient_share, b.date, b.branch_id
            FROM clinic_claims c JOIN bookings b ON b.id = c.booking_id
          UNION ALL
          SELECT e.insurer_id, e.invoice_id, e.patient_share,
                 coalesce(b.date, a.discharged_day), coalesce(b.branch_id, a.branch_id)
            FROM clinic_extra_claims e
            LEFT JOIN bookings b ON b.id = e.booking_id
            LEFT JOIN clinic_admissions a ON a.id = e.admission_id
        ) c
        JOIN clinic_insurers i ON i.id = c.insurer_id
        JOIN ${BILLS} x ON x.id = c.invoice_id AND x.total > 0
       WHERE ${dates(q, Prisma.sql`c.date`)} AND ${q.inBranch(Prisma.sql`c.branch_id`)}
       GROUP BY i.id, i.name
       ORDER BY sum(x.open) DESC, i.name`;
    return { rows };
  },
};

const missed: ReportDef = {
  id: 'clinic-missed',
  module: 'clinic',
  needs: ['clinic.appointments.view', 'clinic.patients.view'],
  period: 'range',
  personal: true,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(b.date, 'YYYY-MM-DD') AS day, b.start_minute AS time, v.name AS doctor,
             p.file_no AS "fileNo", p.name AS patient, p.phone, b.status::text AS status,
             -- Booked again since, so nobody needs to call.
             (SELECT to_char(min(n.date), 'YYYY-MM-DD') FROM bookings n
               WHERE n.tenant_id = b.tenant_id AND n.patient_id = b.patient_id
                 AND (n.date, n.created_at) > (b.date, b.created_at)
                 AND n.status NOT IN ('cancelled', 'no_show')) AS next
        FROM bookings b
        JOIN clinic_patients p ON p.tenant_id = b.tenant_id AND p.id = b.patient_id
        JOIN booking_providers v ON v.tenant_id = b.tenant_id AND v.id = b.provider_id
       WHERE b.status IN ('cancelled', 'no_show') AND ${dates(q, Prisma.sql`b.date`)}
         AND ${q.inBranch(Prisma.sql`b.branch_id`)}
         AND ${APPOINTED}
       ORDER BY b.date, b.start_minute NULLS LAST, b.queue_no
       LIMIT 5001`;
    return { rows };
  },
};

const followUps: ReportDef = {
  id: 'clinic-follow-ups',
  module: 'clinic',
  // A follow-up day is the doctor's own note.
  needs: ['clinic.records.view', 'clinic.patients.view'],
  period: 'range',
  personal: true,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.follow_up_date, 'YYYY-MM-DD') AS due, p.file_no AS "fileNo",
             p.name AS patient, p.phone, v.name AS doctor, to_char(b.date, 'YYYY-MM-DD') AS visited,
             CASE WHEN n.done THEN 'came' WHEN n.any THEN 'booked'
                  WHEN t.follow_up_date < ${q.today}::date THEN 'late' ELSE 'waiting' END AS state
        FROM clinic_visits t
        JOIN bookings b ON b.tenant_id = t.tenant_id AND b.id = t.booking_id
        JOIN clinic_patients p ON p.tenant_id = t.tenant_id AND p.id = t.patient_id
        JOIN booking_providers v ON v.tenant_id = b.tenant_id AND v.id = b.provider_id
        CROSS JOIN LATERAL (
          SELECT bool_or(l.status = 'done') AS done, count(*) > 0 AS "any" FROM bookings l
           WHERE l.tenant_id = b.tenant_id AND l.patient_id = b.patient_id
             AND l.provider_id = b.provider_id AND l.date > b.date
             AND l.status NOT IN ('cancelled', 'no_show')) n
       WHERE ${dates(q, Prisma.sql`t.follow_up_date`)} AND ${q.inBranch(Prisma.sql`b.branch_id`)}
       ORDER BY t.follow_up_date, p.file_no
       LIMIT 5001`;
    return { rows };
  },
};

const busy: ReportDef = {
  id: 'clinic-busy',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['arrivals'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.hour * 60 AS hour, count(*)::int AS arrivals,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share,
             count(*) FILTER (WHERE x.dow = 0)::int AS sun, count(*) FILTER (WHERE x.dow = 1)::int AS mon,
             count(*) FILTER (WHERE x.dow = 2)::int AS tue, count(*) FILTER (WHERE x.dow = 3)::int AS wed,
             count(*) FILTER (WHERE x.dow = 4)::int AS thu, count(*) FILTER (WHERE x.dow = 5)::int AS fri,
             count(*) FILTER (WHERE x.dow = 6)::int AS sat
        FROM (
          SELECT extract(hour FROM b.arrived_at AT TIME ZONE ${q.timezone})::int AS hour,
                 extract(dow FROM b.date)::int AS dow
            FROM bookings b
           WHERE b.arrived_at IS NOT NULL AND b.patient_id IS NOT NULL
             AND ${dates(q, Prisma.sql`b.date`)} AND ${q.inBranch(Prisma.sql`b.branch_id`)}
             AND NOT EXISTS (SELECT 1 FROM clinic_emergencies g
                              WHERE g.tenant_id = b.tenant_id AND g.booking_id = b.id)
          UNION ALL
          -- An emergency arrives when it is registered, not when a doctor takes it.
          SELECT extract(hour FROM e.created_at AT TIME ZONE ${q.timezone})::int,
                 extract(dow FROM e.day)::int
            FROM ${CASES(q)} e
        ) x
       GROUP BY x.hour ORDER BY x.hour`;
    return { rows };
  },
};

const demographics: ReportDef = {
  id: 'clinic-demographics',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['male', 'female', 'unknown', 'patients', 'visits'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.band, count(DISTINCT x.id) FILTER (WHERE x.gender = 'male')::int AS male,
             count(DISTINCT x.id) FILTER (WHERE x.gender = 'female')::int AS female,
             count(DISTINCT x.id) FILTER (WHERE x.gender IS NULL)::int AS unknown,
             count(DISTINCT x.id)::int AS patients, count(*)::int AS visits
        FROM (
          -- Age at the end of the period, so nobody is counted in two bands.
          SELECT p.id, p.gender::text AS gender,
                 CASE WHEN p.birth_date IS NULL THEN 'unknown'
                      WHEN a.years < 2 THEN '0-1' WHEN a.years < 13 THEN '2-12'
                      WHEN a.years < 18 THEN '13-17' WHEN a.years < 40 THEN '18-39'
                      WHEN a.years < 60 THEN '40-59' ELSE '60+' END AS band
            FROM bookings b
            JOIN clinic_patients p ON p.tenant_id = b.tenant_id AND p.id = b.patient_id
            CROSS JOIN LATERAL (
              SELECT extract(year FROM age(${q.to}::date, p.birth_date)) AS years) a
           WHERE b.status = 'done' AND ${dates(q, Prisma.sql`b.date`)}
             AND ${q.inBranch(Prisma.sql`b.branch_id`)}
        ) x
       GROUP BY x.band
       ORDER BY array_position(ARRAY['0-1','2-12','13-17','18-39','40-59','60+','unknown'], x.band)`;
    return { rows };
  },
};

const diagnoses: ReportDef = {
  id: 'clinic-diagnoses',
  module: 'clinic',
  needs: [SEES, 'clinic.records.view'],
  period: 'range',
  sums: ['visits'],
  async run(q) {
    // Coded diagnoses count by code; a visit with none of them counts by the words typed in it.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH seen AS (
        SELECT t.tenant_id, t.id, t.patient_id, t.diagnosis
          FROM clinic_visits t
          JOIN bookings b ON b.tenant_id = t.tenant_id AND b.id = t.booking_id
         WHERE ${dates(q, Prisma.sql`b.date`)} AND ${q.inBranch(Prisma.sql`b.branch_id`)}
      ), said AS (
        SELECT v.id, v.patient_id, d.code, d.name
          FROM seen v
          JOIN clinic_diagnoses d ON d.tenant_id = v.tenant_id AND d.visit_id = v.id
        UNION ALL
        SELECT v.id, v.patient_id, NULL, v.diagnosis
          FROM seen v
         WHERE btrim(coalesce(v.diagnosis, '')) <> '' AND NOT EXISTS (
           SELECT 1 FROM clinic_diagnoses d WHERE d.tenant_id = v.tenant_id AND d.visit_id = v.id)
      )
      SELECT code, min(btrim(name)) AS diagnosis, count(DISTINCT id)::int AS visits,
             count(DISTINCT patient_id)::int AS patients,
             ${percent(Prisma.sql`count(DISTINCT id)`, Prisma.sql`sum(count(DISTINCT id)) OVER ()`)} AS share
        FROM said
       GROUP BY code, CASE WHEN code IS NULL
                           THEN lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) END
       ORDER BY count(DISTINCT id) DESC, 2
       LIMIT 5001`;
    return { rows };
  },
};

const prescriptions: ReportDef = {
  id: 'clinic-prescriptions',
  module: 'clinic',
  needs: [SEES, 'clinic.records.view'],
  period: 'range',
  sums: ['times'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT min(btrim(l.drug)) AS drug, count(*)::int AS times,
             count(DISTINCT t.patient_id)::int AS patients,
             count(DISTINCT b.provider_id)::int AS doctors
        FROM clinic_prescription_lines l
        JOIN clinic_visits t ON t.tenant_id = l.tenant_id AND t.id = l.visit_id
        JOIN bookings b ON b.tenant_id = t.tenant_id AND b.id = t.booking_id
       WHERE ${dates(q, Prisma.sql`b.date`)} AND ${q.inBranch(Prisma.sql`b.branch_id`)}
         AND l.removed_at IS NULL
       GROUP BY lower(regexp_replace(btrim(l.drug), '\\s+', ' ', 'g'))
       ORDER BY count(*) DESC, 1
       LIMIT 5001`;
    return { rows };
  },
};

const tests: ReportDef = {
  id: 'clinic-tests',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['requested', 'done', 'pending', 'cancelled', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT t.name AS test, t.kind::text AS kind, count(*)::int AS requested,
             count(*) FILTER (WHERE o.status = 'done')::int AS done,
             count(*) FILTER (WHERE o.status = 'requested')::int AS pending,
             count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
             round(avg(extract(epoch FROM o.result_at - o.created_at) / 60)
               FILTER (WHERE o.status = 'done' AND o.kind <> 'service'))::int AS minutes,
             round(coalesce(sum(m.net), 0), 2)::text AS net
        FROM clinic_orders o
        JOIN clinic_tests t ON t.tenant_id = o.tenant_id AND t.id = o.test_id
        LEFT JOIN bookings b ON b.tenant_id = o.tenant_id AND b.id = o.booking_id
        LEFT JOIN clinic_admissions a ON a.tenant_id = o.tenant_id AND a.id = o.admission_id
        LEFT JOIN (SELECT s.source_id, sum(s.net) AS net FROM ${SERVICES(q)} s
                    WHERE s.kind IN ('lab', 'imaging', 'service') GROUP BY s.source_id) m
          ON m.source_id = o.id
       WHERE ${dates(
         q,
         Prisma.sql`coalesce(b.date, (o.created_at AT TIME ZONE ${q.timezone})::date)`,
       )}
         AND ${q.inBranch(Prisma.sql`coalesce(b.branch_id, a.branch_id)`)}
       GROUP BY t.id, t.name, t.kind
       ORDER BY count(*) DESC, t.name`;
    return { rows };
  },
};

const pendingTests: ReportDef = {
  id: 'clinic-pending-tests',
  module: 'clinic',
  needs: ['clinic.lab.manage'],
  period: 'now',
  personal: true,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(o.created_at AT TIME ZONE ${q.timezone}, 'YYYY-MM-DD') AS day,
             o.name AS test, o.kind::text AS kind, p.file_no AS "fileNo", p.name AS patient,
             v.name AS doctor,
             (extract(epoch FROM now() - o.created_at) / 60)::int AS waiting
        FROM clinic_orders o
        LEFT JOIN bookings b ON b.tenant_id = o.tenant_id AND b.id = o.booking_id
        LEFT JOIN clinic_admissions a ON a.tenant_id = o.tenant_id AND a.id = o.admission_id
        JOIN clinic_patients p ON p.tenant_id = o.tenant_id AND p.id = o.patient_id
        JOIN booking_providers v
          ON v.tenant_id = o.tenant_id AND v.id = coalesce(b.provider_id, a.provider_id)
       WHERE o.status = 'requested'
         AND ${q.inBranch(Prisma.sql`coalesce(b.branch_id, a.branch_id)`)}
       ORDER BY o.created_at
       LIMIT 5001`;
    return { rows };
  },
};

const occupancy: ReportDef = {
  id: 'clinic-occupancy',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['beds', 'used', 'available', 'admitted', 'discharged'],
  async run(q) {
    // A stay is counted on every day it slept, and one that came and left the same day on that day.
    const wards = await q.tx.$queryRaw<
      (Row & { used: number; available: number; discharged: number; nights: number })[]
    >`
      WITH days AS (
        SELECT day::date FROM generate_series(${q.from}::date,
          least(${q.to}::date, ${q.today}::date), '1 day') day
      ), stays AS (
        SELECT a.*, b.ward FROM clinic_admissions a
          JOIN clinic_beds b ON b.tenant_id = a.tenant_id AND b.id = a.bed_id
         WHERE a.status <> 'cancelled' AND ${q.inBranch(Prisma.sql`a.branch_id`)}
      ), wards AS (
        SELECT b.branch_id, b.ward, count(*) FILTER (WHERE b.is_active)::int AS beds
          FROM clinic_beds b WHERE ${q.inBranch(Prisma.sql`b.branch_id`)}
         GROUP BY b.branch_id, b.ward
      )
      SELECT r.name_ar AS branch, w.ward, w.beds,
             (SELECT count(*) FROM stays s JOIN days d ON d.day >= s.admitted_day
                 AND (s.discharged_day IS NULL OR d.day < s.discharged_day OR d.day = s.admitted_day)
               WHERE s.branch_id = w.branch_id AND s.ward = w.ward)::int AS used,
             w.beds * (SELECT count(*) FROM days)::int AS available,
             (SELECT count(*) FROM stays s WHERE s.branch_id = w.branch_id AND s.ward = w.ward
                 AND ${dates(q, Prisma.sql`s.admitted_day`)})::int AS admitted,
             x.discharged, x.nights
        FROM wards w
        JOIN branches r ON r.id = w.branch_id
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS discharged,
                 coalesce(sum(greatest(s.discharged_day - s.admitted_day, 1)), 0)::int AS nights
            FROM stays s WHERE s.branch_id = w.branch_id AND s.ward = w.ward
             AND s.status = 'discharged' AND ${dates(q, Prisma.sql`s.discharged_day`)}) x
       WHERE w.beds > 0 OR x.discharged > 0
       ORDER BY r.created_at, w.ward`;
    const rate = (part: number, whole: number, times = 1) =>
      whole ? (Math.round((part * times * 10) / whole) / 10).toFixed(1) : null;
    const all = { used: 0, available: 0, discharged: 0, nights: 0 };
    const rows = wards.map(({ nights, ...w }): Row => {
      all.used += w.used;
      all.available += w.available;
      all.discharged += w.discharged;
      all.nights += nights;
      return {
        ...w,
        occupancy: rate(w.used, w.available, 100),
        stay: rate(nights, w.discharged),
      };
    });
    return {
      rows,
      figures: {
        occupancy: rate(all.used, all.available, 100),
        stay: rate(all.nights, all.discharged),
        discharged: all.discharged,
      },
    };
  },
};

const census: ReportDef = {
  id: 'clinic-census',
  module: 'clinic',
  needs: ['clinic.inpatient.manage', 'clinic.patients.view'],
  period: 'now',
  personal: true,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT b.ward, b.name AS bed, p.file_no AS "fileNo", p.name AS patient, v.name AS doctor,
             to_char(a.admitted_day, 'YYYY-MM-DD') AS since,
             greatest(${q.today}::date - a.admitted_day, 1)::int AS days, i.name AS insurer
        FROM clinic_admissions a
        JOIN clinic_beds b ON b.tenant_id = a.tenant_id AND b.id = a.bed_id
        JOIN clinic_patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
        JOIN booking_providers v ON v.tenant_id = a.tenant_id AND v.id = a.provider_id
        LEFT JOIN clinic_insurers i ON i.tenant_id = p.tenant_id AND i.id = p.insurer_id
       WHERE a.status = 'admitted' AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       ORDER BY b.ward, b.name
       LIMIT 5001`;
    return { rows, figures: { patients: rows.length } };
  },
};

const stays: ReportDef = {
  id: 'clinic-stays',
  module: 'clinic',
  needs: [SEES, 'clinic.patients.view'],
  period: 'range',
  personal: true,
  sums: ['total', 'billed', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.file_no AS "fileNo", p.name AS patient, v.name AS doctor, b.ward,
             to_char(a.admitted_day, 'YYYY-MM-DD') AS admitted,
             to_char(a.discharged_day, 'YYYY-MM-DD') AS discharged,
             greatest(coalesce(a.discharged_day, ${q.today}::date) - a.admitted_day, 1)::int AS days,
             a.status::text AS status, round(a.total, 2)::text AS total,
             round(coalesce(x.billed, 0), 2)::text AS billed,
             round(coalesce(x.open, 0) + coalesce(u.due, 0), 2)::text AS open
        FROM clinic_admissions a
        LEFT JOIN ${UNBILLED} u ON u.admission_id = a.id
        JOIN clinic_beds b ON b.tenant_id = a.tenant_id AND b.id = a.bed_id
        JOIN clinic_patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
        JOIN booking_providers v ON v.tenant_id = a.tenant_id AND v.id = a.provider_id
        CROSS JOIN LATERAL (
          SELECT sum(x.total) AS billed, sum(x.open) AS open FROM ${BILLS} x
           -- One list of ids: an OR here would read every invoice for every stay.
           WHERE x.id = ANY (ARRAY(
             SELECT a.invoice_id
             UNION SELECT e.invoice_id FROM clinic_extra_claims e
                    WHERE e.tenant_id = a.tenant_id AND e.admission_id = a.id))) x
       WHERE a.status <> 'cancelled' AND ${q.inBranch(Prisma.sql`a.branch_id`)}
         AND (${dates(q, Prisma.sql`a.admitted_day`)} OR ${dates(q, Prisma.sql`a.discharged_day`)})
       ORDER BY a.admitted_day, p.file_no
       LIMIT 5001`;
    return { rows };
  },
};

const operations: ReportDef = {
  id: 'clinic-operations',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['done', 'inProgress', 'scheduled', 'cancelled', 'value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT r.name AS procedure, v.name AS surgeon,
             count(*) FILTER (WHERE o.status = 'done')::int AS done,
             count(*) FILTER (WHERE o.status = 'in_progress')::int AS "inProgress",
             count(*) FILTER (WHERE o.status = 'scheduled')::int AS scheduled,
             count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
             round(coalesce(sum(o.price) FILTER (WHERE o.status = 'done'), 0), 2)::text AS value
        FROM clinic_operations o
        JOIN clinic_admissions a ON a.tenant_id = o.tenant_id AND a.id = o.admission_id
        JOIN clinic_procedures r ON r.tenant_id = o.tenant_id AND r.id = o.procedure_id
        JOIN booking_providers v ON v.tenant_id = o.tenant_id AND v.id = o.surgeon_id
       WHERE ${dates(q, Prisma.sql`o.date`)} AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       GROUP BY r.id, r.name, v.id, v.name
       ORDER BY 3 DESC, r.name, v.name`;
    return { rows };
  },
};

const supplies: ReportDef = {
  id: 'clinic-supplies',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['amount', 'cost'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS item, i.base_unit AS unit, sum(s.qty)::text AS qty,
             count(DISTINCT s.admission_id)::int AS patients,
             round(sum(s.amount), 2)::text AS amount, round(sum(s.cost), 2)::text AS cost
        FROM clinic_supplies s
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
        JOIN clinic_admissions a ON a.tenant_id = s.tenant_id AND a.id = s.admission_id
       WHERE NOT s.returned AND ${dates(q, Prisma.sql`s.date`)}
         AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY sum(s.amount) DESC, i.sku`;
    return { rows };
  },
};

const OUTCOMES = Prisma.sql`
  count(*) FILTER (WHERE e.outcome = 'discharged')::int AS discharged,
  count(*) FILTER (WHERE e.outcome = 'admitted')::int AS admitted,
  count(*) FILTER (WHERE e.outcome = 'transferred')::int AS transferred,
  count(*) FILTER (WHERE e.outcome = 'left')::int AS "left",
  count(*) FILTER (WHERE e.outcome = 'deceased')::int AS deceased,
  count(*) FILTER (WHERE e.outcome IS NULL)::int AS open`;
const OUTCOME_KEYS = ['discharged', 'admitted', 'transferred', 'left', 'deceased', 'open'] as const;

const emergencyLevels: ReportDef = {
  id: 'clinic-emergency-levels',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['cases', ...OUTCOME_KEYS],
  async run(q) {
    // The most minutes to a doctor by level: LEVELS in the web's emergency-board.ts.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT coalesce(e.level::text, 'none') AS level, count(*)::int AS cases,
             round(avg(e.to_triage))::int AS "toTriage", round(avg(e.to_doctor))::int AS "toDoctor",
             ${percent(
               Prisma.sql`count(*) FILTER (WHERE floor(e.to_doctor)
                 <= (ARRAY[0, 15, 30, 60, 120])[e.level])`,
               Prisma.sql`count(*) FILTER (WHERE e.to_doctor IS NOT NULL AND e.level IS NOT NULL)`,
             )} AS "inTarget",
             round(avg(e.stayed))::int AS stayed, ${OUTCOMES}
        FROM ${CASES(q)} e
       GROUP BY e.level
       ORDER BY e.level NULLS LAST`;
    return { rows };
  },
};

const emergencyDaily: ReportDef = {
  id: 'clinic-emergency-daily',
  module: 'clinic',
  needs: [SEES],
  period: 'range',
  sums: ['cases', 'walkIn', 'ambulance', 'police', 'transfer', ...OUTCOME_KEYS],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(e.day, 'YYYY-MM-DD') AS day, count(*)::int AS cases,
             count(*) FILTER (WHERE e.arrival = 'walk_in')::int AS "walkIn",
             count(*) FILTER (WHERE e.arrival = 'ambulance')::int AS ambulance,
             count(*) FILTER (WHERE e.arrival = 'police')::int AS police,
             count(*) FILTER (WHERE e.arrival = 'transfer')::int AS transfer, ${OUTCOMES}
        FROM ${CASES(q)} e
       GROUP BY e.day
       ORDER BY e.day`;
    return { rows };
  },
};

const doses: ReportDef = {
  id: 'clinic-doses',
  module: 'clinic',
  needs: [SEES, 'clinic.records.view'],
  period: 'range',
  sums: ['given', 'held', 'refused', 'missed'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT min(btrim(m.drug)) AS drug, count(DISTINCT m.admission_id)::int AS stays,
             count(*) FILTER (WHERE d.status = 'given')::int AS given,
             count(*) FILTER (WHERE d.status = 'held')::int AS held,
             count(*) FILTER (WHERE d.status = 'refused')::int AS refused,
             count(*) FILTER (WHERE d.status = 'missed')::int AS missed,
             ${percent(
               Prisma.sql`count(*) FILTER (WHERE d.status = 'given')`,
               Prisma.sql`count(*)`,
             )} AS share
        FROM clinic_med_doses d
        JOIN clinic_med_orders m ON m.tenant_id = d.tenant_id AND m.id = d.order_id
        JOIN clinic_admissions a ON a.tenant_id = m.tenant_id AND a.id = m.admission_id
       WHERE d.voided_at IS NULL
         AND ${dates(q, Prisma.sql`(d.at AT TIME ZONE ${q.timezone})::date`)}
         AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       GROUP BY lower(regexp_replace(btrim(m.drug), '\\s+', ' ', 'g'))
       ORDER BY count(*) DESC, 1
       LIMIT 5001`;
    return { rows };
  },
};

export const CLINIC_REPORTS: readonly ReportDef[] = [
  daily,
  doctors,
  departments,
  services,
  collections,
  uncollected,
  debts,
  insurers,
  missed,
  followUps,
  busy,
  demographics,
  diagnoses,
  prescriptions,
  tests,
  pendingTests,
  occupancy,
  census,
  stays,
  operations,
  supplies,
  doses,
  emergencyDaily,
  emergencyLevels,
];
