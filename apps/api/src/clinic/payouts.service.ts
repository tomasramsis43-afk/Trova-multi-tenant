import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { reversalLines } from '../accounting/reversal-lines.js';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { commissionAccounts } from '../sales/commissions.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { audit, companyDay, type Ctx } from './common.js';
import { baseOf, ruleFor, shareOf, type BilledRow, type Rule } from './shares.js';
import { zoneOf } from './watch.js';

/** Who is asking: a manager of payouts, or a doctor looking at their own; and whose names. */
export interface Viewer {
  manage: boolean;
  names: boolean;
}

export interface RuleInput {
  kind: string;
  role?: string;
  testId?: string;
  procedureId?: string;
  mode: string;
  value: string;
  basis?: string;
  effectiveFrom: string;
}

export interface SettleInput {
  until: string;
  amount: string;
  expenseAccountId: string;
  payableAccountId: string;
}

export interface EntryInput {
  requestId: string;
  kind: 'payment' | 'bonus' | 'deduction' | 'opening';
  amount: string;
  date: string;
  note?: string;
  accountId: string;
  payableAccountId?: string;
}

/** One billed line as the database holds it, with what names and dates it. */
interface Raw {
  id: string;
  kind: string;
  amount: string;
  whole: string;
  invoiceId: string;
  sourceId: string;
  operationId: string | null;
  testId: string | null;
  procedureId: string | null;
  day: string;
  invoiced: string;
  performed: boolean;
  doctorId: string | null;
  fileNo: string;
  patient: string;
  service: string | null;
  invoice: string;
  total: string;
  net: string;
  status: string;
}

interface Snapshot {
  mode: string;
  value: string;
  basis: string;
}

/** A change since the last settlements: one doctor's share of one billed line in one role. */
interface Change extends Snapshot {
  providerId: string;
  billedLineId: string;
  role: string;
  base: string;
  amount: string;
  line: Raw;
}

const money = (v: { toFixed(): string }) => v.toFixed();

/** The billed lines of services (nights and supplies give no share), dated and attributed. */
async function billedRows(tx: TenantTx, zone: string, where: Prisma.Sql): Promise<Raw[]> {
  return tx.$queryRaw<Raw[]>(Prisma.sql`
    SELECT * FROM (
      SELECT l.id, l.kind, l.amount::text AS amount, l.whole::text AS whole,
             l.invoice_id AS "invoiceId",
             coalesce(l.booking_id, l.order_id, l.operation_id) AS "sourceId",
             l.operation_id AS "operationId", o.test_id AS "testId",
             op.procedure_id AS "procedureId",
             to_char(coalesce(b.date, ob.date, op.date,
                              (o.created_at AT TIME ZONE ${zone})::date), 'YYYY-MM-DD') AS day,
             to_char(i.date, 'YYYY-MM-DD') AS invoiced,
             (op.id IS NULL OR op.status = 'done')
               AND (b.id IS NULL OR b.status NOT IN ('cancelled', 'no_show')) AS performed,
             coalesce(b.provider_id, ob.provider_id, w.provider_id, h.provider_id, a.provider_id,
                      op.surgeon_id) AS "doctorId",
             p.file_no AS "fileNo", p.name AS patient, coalesce(o.name, op.name) AS service,
             i.number AS invoice, i.total::text AS total, i.net_total::text AS net,
             i.status::text AS status
        FROM clinic_billed_lines l
        JOIN sales_invoices i ON i.id = l.invoice_id
        LEFT JOIN bookings b ON b.id = l.booking_id
        LEFT JOIN clinic_orders o ON o.id = l.order_id
        LEFT JOIN bookings ob ON ob.id = o.booking_id
        LEFT JOIN clinic_admissions a ON a.id = o.admission_id
        -- A stay's order is its own doctor's when a doctor asked for it.
        LEFT JOIN LATERAL (
          SELECT d.provider_id FROM booking_providers pr
            JOIN clinic_doctors d ON d.provider_id = pr.id
           WHERE o.admission_id IS NOT NULL AND pr.user_id = o.created_by
        ) w ON true
        -- After a transfer of care, the doctor who was responsible when it was ordered.
        LEFT JOIN LATERAL (
          SELECT provider_id FROM clinic_stay_doctors
           WHERE admission_id = a.id AND from_at <= o.created_at
           ORDER BY from_at DESC LIMIT 1
        ) h ON true
        LEFT JOIN clinic_operations op ON op.id = l.operation_id
        LEFT JOIN clinic_admissions oa ON oa.id = op.admission_id
        JOIN clinic_patients p ON p.id = coalesce(b.patient_id, o.patient_id, oa.patient_id)
       WHERE l.kind NOT IN ('room', 'supply')
    ) x WHERE ${where}
    ORDER BY x.day, x.invoice, x.id`);
}

const uuids = (ids: string[]) => Prisma.sql`ANY(${ids}::uuid[])`;

/**
 * What every doctor's share of every billed line comes to today, less what live settlements
 * already counted for it: so a credit note, a reversed receipt or a late payment corrects itself
 * in the next one, and nothing is paid twice.
 */
async function changes(tx: TenantTx, tenantId: string, until: string) {
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  const rules = new Map<string, Rule[]>();
  let earliest = '9999-12-31';
  for (const r of await tx.clinicShareRule.findMany()) {
    const from = fmt(r.effectiveFrom);
    if (from < earliest) earliest = from;
    const list = rules.get(r.providerId) ?? [];
    list.push({
      ...r,
      mode: r.mode as Rule['mode'],
      basis: r.basis as Rule['basis'],
      value: money(r.value),
      from,
      createdAt: r.createdAt.getTime(),
    });
    rules.set(r.providerId, list);
  }

  const counted = new Map<string, Snapshot & { amount: string }>();
  for (const l of await tx.clinicShareSettlementLine.findMany({
    where: { settlement: { reversedAt: null } },
    include: { settlement: { select: { providerId: true } } },
    orderBy: { settlement: { number: 'asc' } },
  })) {
    const key = `${l.settlement.providerId}|${l.billedLineId}|${l.role}`;
    counted.set(key, {
      mode: l.mode,
      value: money(l.value),
      basis: l.basis,
      amount: add(counted.get(key)?.amount ?? '0', money(l.amount)),
    });
  }
  const before = [...new Set([...counted.keys()].map((k) => k.split('|')[1]!))];
  const rows = await billedRows(
    tx,
    await zoneOf(tx, tenantId),
    Prisma.sql`x.day >= ${earliest} OR x.id = ${uuids(before)}`,
  );

  const invoiceIds = [...new Set(rows.map((r) => r.invoiceId))];
  const credited = new Map(
    (
      await tx.salesCreditNote.groupBy({
        by: ['invoiceId'],
        where: { invoiceId: { in: invoiceIds }, status: 'posted' },
        _sum: { total: true },
      })
    ).map((n) => [n.invoiceId, money(n._sum.total!)]),
  );
  // Money that came in up to the day; a reversed receipt never counts.
  const paid = new Map(
    (
      await tx.salesReceiptAllocation.groupBy({
        by: ['invoiceId'],
        where: {
          invoiceId: { in: invoiceIds },
          receipt: { date: { lte: toDate(until) }, reversal: { is: null } },
        },
        _sum: { amount: true },
      })
    ).map((a) => [a.invoiceId, money(a._sum.amount!)]),
  );
  const figures = (r: Raw): BilledRow => {
    const taken = credited.get(r.invoiceId) ?? '0';
    return {
      id: r.id,
      amount: r.amount,
      whole: r.whole,
      total: r.total,
      net: r.net,
      credited: taken,
      paid: paid.get(r.invoiceId) ?? '0',
      dead: r.status === 'rejected' || (!isZero(r.total) && compare(taken, r.total) >= 0),
    };
  };

  const operations = [...new Set(rows.flatMap((r) => r.operationId ?? []))];
  const team = await tx.clinicOperationTeam.findMany({
    where: { operationId: { in: operations }, providerId: { not: null } },
    select: { operationId: true, providerId: true, role: true },
  });

  // Each service with the lines it was billed on, among those of up to the day.
  const services = new Map<string, Raw[]>();
  for (const r of rows) {
    if (!r.performed || r.invoiced > until || r.day > until) continue;
    const list = services.get(r.sourceId) ?? [];
    list.push(r);
    services.set(r.sourceId, list);
  }
  const current = new Map<string, Omit<Change, 'line'>>();
  for (const lines of services.values()) {
    const first = lines[0]!;
    const who = first.operationId
      ? [
          { providerId: first.doctorId!, role: 'surgeon' },
          ...team
            .filter((m) => m.operationId === first.operationId)
            .map((m) => ({ providerId: m.providerId!, role: m.role as string })),
        ]
      : [{ providerId: first.doctorId!, role: 'doctor' }];
    for (const { providerId, role } of who) {
      const rule = ruleFor(rules.get(providerId) ?? [], {
        kind: first.kind,
        role: first.operationId ? role : null,
        testId: first.testId,
        procedureId: first.procedureId,
        day: first.day,
      });
      if (!rule) continue;
      for (const share of shareOf(lines.map(figures), rule, baseCurrency)) {
        current.set(`${providerId}|${share.id}|${role}`, {
          providerId,
          billedLineId: share.id,
          role,
          base: share.base,
          amount: share.amount,
          mode: rule.mode,
          value: rule.value,
          basis: rule.basis,
        });
      }
    }
  }

  const byId = new Map(rows.map((r) => [r.id, r]));
  const result: Change[] = [];
  for (const key of new Set([...current.keys(), ...counted.keys()])) {
    const [providerId, billedLineId, role] = key.split('|') as [string, string, string];
    const now = current.get(key);
    const old = counted.get(key);
    const amount = sub(now?.amount ?? '0', old?.amount ?? '0');
    if (isZero(amount)) continue;
    const line = byId.get(billedLineId)!;
    result.push({
      providerId,
      billedLineId,
      role,
      base: now?.base ?? '0',
      ...(now ?? old!),
      amount,
      line,
    });
  }
  result.sort(
    (a, b) => a.line.day.localeCompare(b.line.day) || a.line.invoice.localeCompare(b.line.invoice),
  );

  // Shares of one operation's line that add up to more than the line itself.
  const given = new Map<string, string>();
  for (const s of current.values()) {
    if (byId.get(s.billedLineId)!.operationId) {
      given.set(s.billedLineId, add(given.get(s.billedLineId) ?? '0', s.amount));
    }
  }
  const over = new Set(
    [...given]
      .filter(([id, sum]) => {
        const row = figures(byId.get(id)!);
        return compare(sum, baseOf(row, 'billed', baseCurrency)) > 0;
      })
      .map(([id]) => id),
  );
  return { changes: result, over, currency: baseCurrency };
}

/** What we owe one doctor, or every doctor: settlements and entries that were not reversed. */
async function balances(tx: TenantTx, providerId?: string): Promise<Map<string, string>> {
  const where = { providerId, reversedAt: null };
  const result = new Map<string, string>();
  const put = (id: string, v: string) => result.set(id, add(result.get(id) ?? '0', v));
  for (const s of await tx.clinicShareSettlement.findMany({ where })) {
    put(s.providerId, money(s.total));
  }
  for (const e of await tx.clinicDoctorEntry.findMany({ where })) {
    put(e.providerId, signed(e.kind, money(e.amount)));
  }
  return result;
}

const signed = (kind: string, amount: string) =>
  kind === 'payment' || kind === 'deduction' ? sub('0', amount) : amount;

/** One line as the screen shows it; names only for who reads medical files. */
function view(l: Raw, role: string, v: Viewer) {
  return {
    date: l.day,
    fileNo: l.fileNo,
    kind: l.kind,
    role,
    invoice: l.invoice,
    service: v.names ? l.service : null,
    patient: v.names ? l.patient : null,
  };
}

/** Doctors' shares: rules, settlements, payments and each doctor's statement. */
@Injectable()
export class PayoutsService {
  constructor(private readonly journal: JournalService) {}

  /** One change of a doctor's money at a time in a company: numbers and balances stay true. */
  private async lock(tx: TenantTx, ctx: Ctx) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_payouts:${ctx.tenantId}`}, 0))`;
  }

  /** The doctor the signed-in user is, if any. */
  private async own(tx: TenantTx, ctx: Ctx): Promise<string | null> {
    const found = await tx.clinicDoctor.findFirst({
      where: { provider: { userId: ctx.userId } },
      select: { providerId: true },
    });
    return found?.providerId ?? null;
  }

  /** A manager reads anyone's; a doctor only their own. */
  private async doctor(tx: TenantTx, ctx: Ctx, providerId: string, v: Viewer) {
    if (!v.manage && (await this.own(tx, ctx)) !== providerId) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'clinic.payouts.manage',
      });
    }
    const found = await tx.clinicDoctor.findFirst({
      where: { providerId },
      select: { provider: { select: { name: true } } },
    });
    if (!found) throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND' });
    return { id: providerId, name: found.provider.name };
  }

  private async currency(tx: TenantTx, ctx: Ctx) {
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    return baseCurrency;
  }

  private async branch(tx: TenantTx) {
    // Company-wide, so it sits on the first branch, as commissions do.
    const { id } = await tx.branch.findFirstOrThrow({
      where: { isActive: true },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select: { id: true },
    });
    return id;
  }

  private async lastSettled(tx: TenantTx, providerId: string): Promise<string | null> {
    const last = await tx.clinicShareSettlement.findFirst({
      where: { providerId, reversedAt: null },
      orderBy: { until: 'desc' },
      select: { until: true },
    });
    return last ? fmt(last.until) : null;
  }

  async list(tx: TenantTx, ctx: Ctx, v: Viewer) {
    const own = v.manage ? null : await this.own(tx, ctx);
    if (!v.manage && !own) return { rows: [] };
    const doctors = await tx.clinicDoctor.findMany({
      where: own ? { providerId: own } : {},
      select: { providerId: true, provider: { select: { name: true, isActive: true } } },
      orderBy: { provider: { name: 'asc' } },
    });
    const { changes: all } = await changes(tx, ctx.tenantId, await companyDay(tx, ctx.tenantId));
    const owed = await balances(tx, own ?? undefined);
    const pending = new Map<string, string>();
    for (const c of all) {
      pending.set(c.providerId, add(pending.get(c.providerId) ?? '0', c.amount));
    }
    return {
      rows: doctors
        .map((d) => ({
          providerId: d.providerId,
          name: d.provider.name,
          active: d.provider.isActive,
          pending: pending.get(d.providerId) ?? '0',
          balance: owed.get(d.providerId) ?? '0',
        }))
        // A doctor who left stays while money is open.
        .filter((r) => r.active || !isZero(r.pending) || !isZero(r.balance)),
    };
  }

  /** The accounts the forms offer, with the last choice. */
  private async accounts(tx: TenantTx, ctx: Ctx) {
    const currency = await this.currency(tx, ctx);
    const { expense, payable } = await commissionAccounts(tx, currency);
    const where = {
      isActive: true,
      isPostable: true,
      controlKind: null,
      type: 'equity' as const,
      OR: [{ currency: null }, { currency }],
    };
    const equity = await tx.account.findMany({ where, orderBy: { code: 'asc' } });
    const cash = (await receivingAccounts(tx, COMPANY_SCOPE)).filter(
      (a) => a.isActive && (!a.currency || a.currency === currency),
    );
    const last = await tx.clinicShareSettlement.findFirst({ orderBy: { number: 'desc' } });
    const list = (rows: { id: string; code: string; nameAr: string }[]) =>
      rows.map((a) => ({ id: a.id, code: a.code, name: a.nameAr }));
    return {
      expense,
      payable,
      equity: list(equity),
      cash: list(cash),
      last: last
        ? { expense: last.expenseAccountId, payable: last.payableAccountId }
        : { expense: null, payable: null },
    };
  }

  /** Settlements, bonuses, deductions and payments in order, with the balance after each. */
  async statement(
    tx: TenantTx,
    ctx: Ctx,
    providerId: string,
    v: Viewer,
    period: { from?: string; to?: string },
  ) {
    const doctor = await this.doctor(tx, ctx, providerId, v);
    const settlements = await tx.clinicShareSettlement.findMany({ where: { providerId } });
    const entries = await tx.clinicDoctorEntry.findMany({ where: { providerId } });
    const all = [
      ...settlements.map((s) => ({
        id: s.id,
        type: 'settlement' as string,
        number: s.number as number | null,
        date: fmt(s.until),
        note: null as string | null,
        amount: money(s.total),
        reversed: s.reversedAt !== null,
        reason: s.reversalReason,
        at: s.createdAt,
      })),
      ...entries.map((e) => ({
        id: e.id,
        type: e.kind,
        number: null,
        date: fmt(e.date),
        note: e.note,
        amount: signed(e.kind, money(e.amount)),
        reversed: e.reversedAt !== null,
        reason: e.reversalReason,
        at: e.createdAt,
      })),
    ].sort((a, b) => a.date.localeCompare(b.date) || a.at.getTime() - b.at.getTime());
    let running = '0';
    let brought = '0';
    const items = [];
    for (const row of all) {
      const item = { ...row, at: undefined };
      if (!item.reversed) running = add(running, item.amount);
      if (period.from && item.date < period.from) brought = running;
      else if (!period.to || item.date <= period.to) items.push({ ...item, balance: running });
    }
    return {
      doctor,
      brought,
      items,
      // What we owe now, whatever the period shown.
      balance: running,
      settledUntil: await this.lastSettled(tx, providerId),
      opened: entries.some((e) => e.kind === 'opening' && !e.reversedAt),
      accounts: v.manage ? await this.accounts(tx, ctx) : null,
    };
  }

  private async untilDay(tx: TenantTx, ctx: Ctx, providerId: string, asked?: string) {
    const today = await companyDay(tx, ctx.tenantId);
    const until = asked ?? today;
    toDate(until);
    if (until > today) throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    // Earlier than a settlement, everything it counted since would look taken back.
    const settled = await this.lastSettled(tx, providerId);
    if (settled && until < settled) {
      throw new ConflictException({ code: 'UNTIL_BEFORE_SETTLED', day: settled });
    }
    return until;
  }

  private async pending(tx: TenantTx, ctx: Ctx, providerId: string, until: string) {
    const all = await changes(tx, ctx.tenantId, until);
    const own = all.changes.filter((c) => c.providerId === providerId);
    return { own, over: all.over, total: add('0', ...own.map((c) => c.amount)) };
  }

  /** What the next settlement would hold, line by line. */
  async preview(tx: TenantTx, ctx: Ctx, providerId: string, v: Viewer, asked?: string) {
    await this.doctor(tx, ctx, providerId, v);
    const until = await this.untilDay(tx, ctx, providerId, asked);
    const { own, over, total } = await this.pending(tx, ctx, providerId, until);
    if (v.names && own.length) await audit(tx, ctx, 'payout.view', 'booking_provider', providerId);
    return {
      until,
      total,
      lines: own.map((c) => ({
        ...view(c.line, c.role, v),
        base: c.base,
        mode: c.mode,
        value: c.value,
        basis: c.basis,
        amount: c.amount,
        over: over.has(c.billedLineId),
      })),
    };
  }

  async settle(tx: TenantTx, ctx: Ctx, providerId: string, input: SettleInput) {
    await this.lock(tx, ctx);
    const doctor = await this.doctor(tx, ctx, providerId, { manage: true, names: false });
    const until = await this.untilDay(tx, ctx, providerId, input.until);
    const { own, total } = await this.pending(tx, ctx, providerId, until);
    if (compare(total, input.amount) !== 0) throw new ConflictException({ code: 'SHARE_CHANGED' });
    if (isZero(total)) throw new BadRequestException({ code: 'NOTHING_TO_SETTLE' });
    const accounts = await commissionAccounts(tx, await this.currency(tx, ctx));
    if (
      !accounts.expense.some((a) => a.id === input.expenseAccountId) ||
      !accounts.payable.some((a) => a.id === input.payableAccountId)
    ) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const id = randomUUID();
    const number = (await tx.clinicShareSettlement.count()) + 1;
    // A total below zero takes back what earlier settlements booked.
    const up = compare(total, '0') > 0;
    const amount = up ? total : sub('0', total);
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: toDate(until),
      branchId: await this.branch(tx),
      memo: `مستحقات ${doctor.name} حتى ${until}`,
      sourceType: 'clinic.share_settlement',
      sourceId: id,
      lines: [
        { accountId: up ? input.expenseAccountId : input.payableAccountId, debit: amount },
        { accountId: up ? input.payableAccountId : input.expenseAccountId, credit: amount },
      ],
    });
    await tx.clinicShareSettlement.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        number,
        providerId,
        until: toDate(until),
        total,
        expenseAccountId: input.expenseAccountId,
        payableAccountId: input.payableAccountId,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.clinicShareSettlementLine.createMany({
      data: own.map((c) => ({
        tenantId: ctx.tenantId,
        settlementId: id,
        billedLineId: c.billedLineId,
        role: c.role,
        base: c.base,
        mode: c.mode,
        value: c.value,
        basis: c.basis,
        amount: c.amount,
      })),
    });
    await audit(tx, ctx, 'payout.settle', 'clinic_share_settlement', id, {
      providerId,
      amount: total,
    });
    return { id, number };
  }

  async settlement(tx: TenantTx, ctx: Ctx, id: string, v: Viewer) {
    const s = await tx.clinicShareSettlement.findUnique({
      where: { id },
      include: { lines: true },
    });
    if (!s) throw new NotFoundException({ code: 'SETTLEMENT_NOT_FOUND' });
    const doctor = await this.doctor(tx, ctx, s.providerId, v);
    const rows = new Map(
      (
        await billedRows(
          tx,
          await zoneOf(tx, ctx.tenantId),
          Prisma.sql`x.id = ${uuids(s.lines.map((l) => l.billedLineId))}`,
        )
      ).map((r) => [r.id, r]),
    );
    if (v.names) await audit(tx, ctx, 'payout.view', 'clinic_share_settlement', id);
    return {
      id: s.id,
      number: s.number,
      doctor,
      until: fmt(s.until),
      total: money(s.total),
      reversed: s.reversedAt !== null,
      lines: s.lines
        .map((l) => ({
          ...view(rows.get(l.billedLineId)!, l.role, v),
          base: money(l.base),
          mode: l.mode,
          value: money(l.value),
          basis: l.basis,
          amount: money(l.amount),
          over: false,
        }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.invoice.localeCompare(b.invoice)),
    };
  }

  /** The reversing entry, dated today. */
  private async undo(
    tx: TenantTx,
    ctx: Ctx,
    source: { entryId: string; type: string; id: string; reason: string },
  ) {
    const lines: LineInput[] = await reversalLines(tx, ctx.tenantId, source.entryId, source.reason);
    return this.journal.postSystemEntry(tx, ctx, {
      date: toDate(await companyDay(tx, ctx.tenantId)),
      branchId: await this.branch(tx),
      memo: source.reason,
      sourceType: `${source.type}_reversal`,
      sourceId: source.id,
      lines,
    });
  }

  /** What was paid out of a sum cannot leave the books below it. */
  private async keep(tx: TenantTx, providerId: string, taking: string) {
    if (compare(taking, '0') <= 0) return;
    const balance = (await balances(tx, providerId)).get(providerId) ?? '0';
    if (compare(balance, taking) < 0) throw new ConflictException({ code: 'BALANCE_USED' });
  }

  async reverseSettlement(tx: TenantTx, ctx: Ctx, id: string, reason: string) {
    await this.lock(tx, ctx);
    const s = await tx.clinicShareSettlement.findUnique({ where: { id } });
    if (!s) throw new NotFoundException({ code: 'SETTLEMENT_NOT_FOUND' });
    if (s.reversedAt) throw new ConflictException({ code: 'ALREADY_REVERSED' });
    const newer = await tx.clinicShareSettlement.count({
      where: { providerId: s.providerId, reversedAt: null, number: { gt: s.number } },
    });
    if (newer) throw new ConflictException({ code: 'NOT_NEWEST' });
    await this.keep(tx, s.providerId, money(s.total));
    const entry = await this.undo(tx, ctx, {
      entryId: s.journalEntryId,
      type: 'clinic.share_settlement',
      id,
      reason,
    });
    await tx.clinicShareSettlement.update({
      where: { id },
      data: {
        reversedAt: new Date(),
        reversedBy: ctx.userId,
        reversalReason: reason,
        reversalEntryId: entry.id,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'payout.reverse', 'clinic_share_settlement', id);
  }

  async addEntry(tx: TenantTx, ctx: Ctx, providerId: string, input: EntryInput) {
    await this.lock(tx, ctx);
    const doctor = await this.doctor(tx, ctx, providerId, { manage: true, names: false });
    const sent = await tx.clinicDoctorEntry.findFirst({ where: { requestId: input.requestId } });
    if (sent) {
      const same =
        sent.providerId === providerId &&
        sent.kind === input.kind &&
        compare(money(sent.amount), input.amount) === 0;
      if (!same) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      return { id: sent.id };
    }
    const currency = await this.currency(tx, ctx);
    if (
      compare(input.amount, '0') <= 0 ||
      compare(input.amount, roundToCurrency(input.amount, currency)) !== 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const date = toDate(input.date);
    if (input.date > (await companyDay(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    }
    const { kind, note, accountId } = input;
    if ((kind === 'bonus' || kind === 'deduction') && !note) {
      throw new BadRequestException({ code: 'REASON_REQUIRED' });
    }
    let payable = input.payableAccountId;
    const accounts = await this.accounts(tx, ctx);
    if (kind === 'payment') {
      const balance = (await balances(tx, providerId)).get(providerId) ?? '0';
      if (compare(input.amount, balance) > 0) {
        throw new ConflictException({ code: 'PAYMENT_EXCEEDS_BALANCE', balance });
      }
      // It clears the account the doctor's latest dues were booked to.
      const where = { providerId, reversedAt: null };
      const settled = await tx.clinicShareSettlement.findFirst({
        where,
        orderBy: { number: 'desc' },
      });
      const entered = await tx.clinicDoctorEntry.findFirst({
        where: { ...where, kind: { in: ['bonus', 'opening'] } },
        orderBy: { createdAt: 'desc' },
      });
      payable = (settled ?? entered)?.payableAccountId;
    } else if (!accounts.payable.some((a) => a.id === payable)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    if (kind === 'opening') {
      const where = { providerId, reversedAt: null };
      if (await tx.clinicDoctorEntry.count({ where: { ...where, kind: 'opening' } })) {
        throw new ConflictException({ code: 'OPENING_EXISTS' });
      }
      if (await tx.clinicShareSettlement.count({ where })) {
        throw new ConflictException({ code: 'OPENING_AFTER_SETTLEMENT' });
      }
    }
    const offered =
      kind === 'payment' ? accounts.cash : kind === 'opening' ? accounts.equity : accounts.expense;
    if (!payable || !offered.some((a) => a.id === accountId)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const id = randomUUID();
    // Dues go up by Dr the other account / Cr payable, and down the opposite way.
    const up = kind === 'bonus' || kind === 'opening';
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: await this.branch(tx),
      memo: `${ENTRY_MEMO[kind]} ${doctor.name}`,
      sourceType: 'clinic.doctor_entry',
      sourceId: id,
      lines: [
        { accountId: up ? accountId : payable, debit: input.amount },
        { accountId: up ? payable : accountId, credit: input.amount },
      ],
    });
    await tx.clinicDoctorEntry.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        requestId: input.requestId,
        providerId,
        kind,
        amount: input.amount,
        date,
        note,
        accountId,
        payableAccountId: payable,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'payout.entry', 'clinic_doctor_entry', id, {
      providerId,
      amount: input.amount,
    });
    return { id };
  }

  async reverseEntry(tx: TenantTx, ctx: Ctx, id: string, reason: string) {
    await this.lock(tx, ctx);
    const e = await tx.clinicDoctorEntry.findUnique({ where: { id } });
    if (!e) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (e.reversedAt) throw new ConflictException({ code: 'ALREADY_REVERSED' });
    await this.keep(tx, e.providerId, signed(e.kind, money(e.amount)));
    const entry = await this.undo(tx, ctx, {
      entryId: e.journalEntryId,
      type: 'clinic.doctor_entry',
      id,
      reason,
    });
    await tx.clinicDoctorEntry.update({
      where: { id },
      data: {
        reversedAt: new Date(),
        reversedBy: ctx.userId,
        reversalReason: reason,
        reversalEntryId: entry.id,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'payout.entry_reverse', 'clinic_doctor_entry', id);
  }

  /** The doctor's rules, newest first, and what a rule can name. */
  async rules(tx: TenantTx, ctx: Ctx, providerId: string, v: Viewer) {
    await this.doctor(tx, ctx, providerId, v);
    const rows = await tx.clinicShareRule.findMany({
      where: { providerId },
      include: { test: { select: { name: true } }, procedure: { select: { name: true } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
    const named = { select: { id: true, name: true }, orderBy: { name: 'asc' } } as const;
    return {
      rules: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        role: r.role,
        testId: r.testId,
        procedureId: r.procedureId,
        // Price-list names, not anything about a patient.
        service: (r.test ?? r.procedure)?.name ?? null,
        mode: r.mode,
        value: money(r.value),
        basis: r.basis,
        effectiveFrom: fmt(r.effectiveFrom),
      })),
      settledUntil: await this.lastSettled(tx, providerId),
      tests: v.manage
        ? await tx.clinicTest.findMany({
            ...named,
            select: { id: true, name: true, kind: true },
          })
        : [],
      procedures: v.manage ? await tx.clinicProcedure.findMany(named) : [],
    };
  }

  async addRule(tx: TenantTx, ctx: Ctx, providerId: string, input: RuleInput) {
    await this.lock(tx, ctx);
    await this.doctor(tx, ctx, providerId, { manage: true, names: false });
    const { kind, role, testId, procedureId } = input;
    const fits =
      (kind === 'operation') === Boolean(role) &&
      (!procedureId || kind === 'operation') &&
      (!testId || (await tx.clinicTest.count({ where: { id: testId, kind: kind as 'lab' } }))) &&
      (!procedureId || (await tx.clinicProcedure.count({ where: { id: procedureId } })));
    if (!fits || (input.mode === 'percent' && compare(input.value, '100') > 0)) {
      throw new BadRequestException({ code: 'RULE_INVALID' });
    }
    const from = toDate(input.effectiveFrom);
    // What was settled stays as it was computed.
    const settled = await this.lastSettled(tx, providerId);
    if (settled && input.effectiveFrom <= settled) {
      throw new ConflictException({ code: 'RULE_DATE_SETTLED', day: settled });
    }
    const { id } = await tx.clinicShareRule.create({
      data: {
        tenantId: ctx.tenantId,
        providerId,
        kind,
        role,
        testId,
        procedureId,
        mode: input.mode,
        value: input.mode === 'none' ? '0' : input.value,
        basis: input.basis ?? 'collected',
        effectiveFrom: from,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'payout.rule', 'booking_provider', providerId, { ruleId: id });
    return { id };
  }
}

const ENTRY_MEMO: Record<EntryInput['kind'], string> = {
  payment: 'دفعة إلى',
  bonus: 'مكافأة',
  deduction: 'خصم من مستحقات',
  opening: 'رصيد افتتاحي لمستحقات',
};
