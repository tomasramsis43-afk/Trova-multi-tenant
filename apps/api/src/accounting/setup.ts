import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { chartTemplate } from './chart-template.js';
import { addDays, addMonths, fmt, toDate } from './dates.js';

// What a company's books start with: shared by POST /accounting/setup and the starter.

/** Two set-ups of one company queue here, so the second one finds what the first made. */
export async function lockSetup(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId + 'setup'}))`;
}

/** The starting chart of the company's country. The caller has checked there are no accounts. */
export async function createChart(tx: TenantTx, tenantId: string): Promise<number> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { countryCode: true },
  });
  const template = chartTemplate(tenant.countryCode);
  const ids = new Map<string, string>();
  for (const a of template) {
    const row = await tx.account.create({
      data: {
        tenantId,
        code: a.code,
        nameAr: a.nameAr,
        nameEn: a.nameEn,
        type: a.type,
        parentId: a.parent ? ids.get(a.parent)! : null,
        isPostable: !a.group,
        controlKind: a.control ?? null,
      },
      select: { id: true },
    });
    ids.set(a.code, row.id);
  }
  return template.length;
}

/** How far ahead of today the next year may be opened by itself: what the starter does too. */
const AHEAD_MONTHS = 3;

const lastYear = (tx: TenantTx) =>
  tx.fiscalYear.findFirst({ select: { endDate: true }, orderBy: { endDate: 'desc' } });

/**
 * A company that ran a year never has to open the next one by hand: the first posting dated
 * after it does. Only for dates not far past today (by the company's clock), so a mistyped
 * year makes nothing. A company with no year at all chooses its own first one.
 * Writes nothing: the company it would open for, or null.
 */
export async function yearWouldOpen(
  tx: TenantTx,
  date: Date,
): Promise<{ tenantId: string; userId: string | null } | null> {
  const last = await lastYear(tx);
  if (!last || date <= last.endDate) return null;
  const [ctx] = await tx.$queryRaw<{ tenantId: string; userId: string | null; day: string }[]>`
    SELECT id AS "tenantId", nullif(current_setting('app.user_id', true), '') AS "userId",
           to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS day
      FROM tenants WHERE id = current_setting('app.tenant_id')::uuid`;
  if (!ctx || date >= addMonths(toDate(ctx.day), AHEAD_MONTHS + 1)) return null;
  return ctx;
}

export async function openYearsFor(tx: TenantTx, date: Date): Promise<void> {
  const ctx = await yearWouldOpen(tx, date);
  if (!ctx) return;
  const { tenantId, userId } = ctx;
  await lockSetup(tx, tenantId);
  // Another posting may have opened it while this one waited.
  for (let last = await lastYear(tx); last && date > last.endDate; last = await lastYear(tx)) {
    const id = await createFiscalYear(tx, tenantId, addDays(last.endDate, 1));
    if (!userId) continue;
    await writeAudit(tx, {
      tenantId,
      actorId: userId,
      action: 'fiscal_year.open',
      entity: 'fiscal_year',
      entityId: id,
      after: { firstDate: fmt(date) },
    });
  }
}

/** Twelve monthly periods from `start`, which follows the last year without a gap. */
export async function createFiscalYear(
  tx: TenantTx,
  tenantId: string,
  start: Date,
): Promise<string> {
  if (start.getUTCDate() !== 1) throw new BadRequestException({ code: 'YEAR_MUST_START_ON_DAY_1' });
  const last = await tx.fiscalYear.findFirst({
    select: { endDate: true },
    orderBy: { endDate: 'desc' },
  });
  if (last && fmt(addDays(last.endDate, 1)) !== fmt(start)) {
    throw new ConflictException({
      code: 'YEAR_MUST_FOLLOW_LAST',
      expected: fmt(addDays(last.endDate, 1)),
    });
  }
  const end = addDays(addMonths(start, 12), -1);
  let year: { id: string };
  try {
    year = await tx.fiscalYear.create({
      data: { tenantId, name: `FY${start.getUTCFullYear()}`, startDate: start, endDate: end },
      select: { id: true },
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002')
      throw new ConflictException({ code: 'YEAR_EXISTS' });
    throw err;
  }
  await tx.fiscalPeriod.createMany({
    data: Array.from({ length: 12 }, (_, i) => ({
      tenantId,
      yearId: year.id,
      number: i + 1,
      startDate: addMonths(start, i),
      endDate: addDays(addMonths(start, i + 1), -1),
    })),
  });
  return year.id;
}
