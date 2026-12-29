/** What an admitted patient's row is watched for: the latest early warning and late doses. */
import type { TenantTx } from '@trova/db';
import { dueTimes, LATE_MS, HOUR } from './doses.js';
import { news2, type NewsInput } from './news2.js';
import { companyDateOf } from './common.js';

/** A dose left without a record stays on the lists this long. */
export const OVERDUE_MS = 48 * HOUR;

export const ageYears = (birthDate: Date | null, on: string): number | null => {
  if (!birthDate) return null;
  const born = birthDate.toISOString().slice(0, 10);
  const years = Number(on.slice(0, 4)) - Number(born.slice(0, 4));
  return on.slice(5) < born.slice(5) ? years - 1 : years;
};

export const newsOf = (
  v: Omit<NewsInput, 'temperature'> & { temperature: { toNumber(): number } | null },
  age: number | null,
) => news2({ ...v, temperature: v.temperature?.toNumber() ?? null }, age);

export const zoneOf = async (tx: TenantTx, tenantId: string): Promise<string> =>
  (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } }))
    .timezone;

/** The unrecorded due times of the stays' orders in [from, to), by order. */
export async function unrecorded(
  tx: TenantTx,
  tenantId: string,
  admissionIds: string[],
  from: Date,
  to: Date,
) {
  const timeZone = await zoneOf(tx, tenantId);
  const orders = await tx.clinicMedOrder.findMany({
    where: { admissionId: { in: admissionIds }, startAt: { lt: to } },
    include: {
      doses: { where: { voidedAt: null, dueAt: { gte: from, lt: to } }, select: { dueAt: true } },
    },
  });
  return orders.flatMap((order) => {
    const done = new Set(order.doses.map((d) => d.dueAt!.getTime()));
    return dueTimes(order, from, to, timeZone)
      .filter((t) => !done.has(t.getTime()))
      .map((dueAt) => ({ order, dueAt, timeZone }));
  });
}

export async function stayWatch(tx: TenantTx, tenantId: string, admissionIds: string[]) {
  const now = Date.now();
  const late = await unrecorded(
    tx,
    tenantId,
    admissionIds,
    new Date(now - OVERDUE_MS),
    new Date(now - LATE_MS),
  );
  const latest = await tx.clinicVital.findMany({
    where: { admissionId: { in: admissionIds }, voidedAt: null },
    distinct: ['admissionId'],
    orderBy: [{ admissionId: 'asc' }, { takenAt: 'desc' }, { id: 'desc' }],
    include: { admission: { select: { patient: { select: { birthDate: true } } } } },
  });
  const vitals = new Map<string, { at: string; score: number | null; risk: string | null }>();
  for (const v of latest) {
    const on = await companyDateOf(tx, tenantId, v.takenAt);
    const { score, risk } = newsOf(v, ageYears(v.admission.patient.birthDate, on));
    vitals.set(v.admissionId, { at: v.takenAt.toISOString(), score, risk });
  }
  return new Map(
    admissionIds.map((id) => [
      id,
      {
        vitals: vitals.get(id) ?? null,
        overdue: late.filter((l) => l.order.admissionId === id).length,
      },
    ]),
  );
}
